import type { SupabaseClient } from "@supabase/supabase-js";
import { planMergeFill, type CrmEntity } from "./crm-depth";

/**
 * Merge duplicate CRM records WITHOUT losing history (audit R8:
 * the old mergeDuplicateLeads deleted dupes and orphaned their
 * notes/activities/tasks/enrollments).
 *
 * Order matters:
 *  1. verify survivor + duplicates all belong to the org;
 *  2. repoint every related record to the survivor (any real error
 *     aborts BEFORE anything is deleted; tables/columns that do not
 *     exist yet pre-migration are skipped and reported);
 *  3. delete duplicates (checked — zero rows is a failure);
 *  4. fill survivor blanks from duplicates (after delete, so the
 *     unique email index cannot collide);
 *  5. audit note on the survivor.
 */

export type MergeEntity = "leads" | "contacts" | "accounts";

const RELATED_TYPE: Record<MergeEntity, string> = {
  leads: "lead",
  contacts: "contact",
  accounts: "account",
};

/** FK columns elsewhere that point at each entity. campaign_members
 *  has no org_id column; scoping by the org-verified duplicate ids
 *  themselves is equivalent. */
const FK_REPOINTS: Record<
  MergeEntity,
  { table: string; column: string; orgScoped?: boolean }[]
> = {
  leads: [
    { table: "sequence_enrollments", column: "lead_id" },
    { table: "campaign_members", column: "lead_id", orgScoped: false },
    { table: "form_submissions", column: "lead_id" },
  ],
  contacts: [
    { table: "deals", column: "contact_id" },
    { table: "quotes", column: "contact_id" },
    { table: "invoices", column: "contact_id" },
    { table: "cases", column: "contact_id" },
    { table: "sequence_enrollments", column: "contact_id" },
    { table: "campaign_members", column: "contact_id", orgScoped: false },
    { table: "custom_records", column: "contact_id" },
    { table: "loyalty_points", column: "contact_id" },
    { table: "whatsapp_conversations", column: "contact_id" },
    { table: "pos_orders", column: "contact_id" },
    { table: "appointments", column: "contact_id" },
    { table: "leads", column: "converted_contact_id" },
  ],
  accounts: [
    { table: "contacts", column: "account_id" },
    { table: "deals", column: "account_id" },
    { table: "quotes", column: "account_id" },
    { table: "invoices", column: "account_id" },
    { table: "cases", column: "account_id" },
    { table: "projects", column: "account_id" },
    { table: "custom_records", column: "account_id" },
    { table: "accounts", column: "parent_account_id" },
    { table: "leads", column: "converted_account_id" },
  ],
};

const FILLABLE: Record<MergeEntity, string[]> = {
  leads: ["email", "phone", "company", "territory", "owner_id"],
  contacts: ["email", "phone", "title", "account_id", "owner_id"],
  accounts: [
    "industry", "website", "phone", "billing_city", "billing_country",
    "territory", "owner_id",
  ],
};

/** Postgres/PostgREST codes for "schema not applied yet". */
function isMissingSchema(error: { code?: string; message: string }): boolean {
  return (
    error.code === "42P01" || // undefined_table
    error.code === "42703" || // undefined_column
    error.code === "PGRST204" || // column not in schema cache
    error.code === "PGRST205" || // table not in schema cache
    /does not exist|schema cache/i.test(error.message)
  );
}

export interface MergeSummary {
  merged: number;
  repointed: number;
  filledFields: string[];
  skipped: string[];
}

export async function mergeCrmRecords(
  supabase: SupabaseClient,
  orgId: string,
  entity: MergeEntity,
  survivorId: string,
  duplicateIds: string[]
): Promise<{ summary?: MergeSummary; error?: string }> {
  const dupes = [...new Set(duplicateIds)].filter((id) => id && id !== survivorId);
  if (!survivorId || dupes.length === 0) {
    return { error: "Pick a record to keep and at least one duplicate to merge into it. Nothing was merged." };
  }
  if (dupes.length > 50) {
    return { error: "Merge at most 50 duplicates at a time. Nothing was merged." };
  }

  const { data: rows, error: loadError } = await supabase
    .from(entity)
    .select("*")
    .eq("org_id", orgId)
    .in("id", [survivorId, ...dupes]);
  if (loadError) return { error: `Could not load the records: ${loadError.message} Nothing was merged.` };
  const survivor = (rows ?? []).find((r) => r.id === survivorId) as
    | Record<string, unknown>
    | undefined;
  const dupeRows = dupes
    .map((id) => (rows ?? []).find((r) => r.id === id))
    .filter(Boolean) as Record<string, unknown>[];
  if (!survivor || dupeRows.length !== dupes.length) {
    return {
      error:
        "Some of those records are not in this workspace (or were already merged). Nothing was merged.",
    };
  }

  const skipped: string[] = [];
  let repointed = 0;

  const repoint = async (
    table: string,
    column: string,
    extra?: (q: ReturnType<SupabaseClient["from"]>) => unknown,
    orgScoped = true
  ): Promise<string | null> => {
    let query = supabase.from(table).update({ [column]: survivorId });
    if (orgScoped) query = query.eq("org_id", orgId);
    query = query.in(column, dupes);
    if (extra) query = extra(query as never) as typeof query;
    const { data, error } = await query.select("id");
    if (error) {
      if (isMissingSchema(error)) {
        skipped.push(table);
        return null;
      }
      if (error.code === "23505") {
        // Unique clash (e.g. both enrolled in the same sequence):
        // the survivor already has that row, so the duplicate's
        // copy is redundant — remove it instead of failing the merge.
        let del = supabase.from(table).delete();
        if (orgScoped) del = del.eq("org_id", orgId);
        del = del.in(column, dupes);
        if (extra) del = extra(del as never) as typeof del;
        const { error: delError } = await del.select("id");
        if (delError && !isMissingSchema(delError)) {
          return `Could not clear duplicate ${table} rows: ${delError.message}`;
        }
        return null;
      }
      return `Could not move ${table} to the kept record: ${error.message}`;
    }
    repointed += data?.length ?? 0;
    return null;
  };

  // Polymorphic history: notes / activities / tasks / record files.
  for (const table of ["notes", "activities", "tasks", "record_files"]) {
    const failure = await repoint(table, "related_id", (q) =>
      (q as unknown as { eq: (c: string, v: string) => unknown }).eq(
        "related_type",
        RELATED_TYPE[entity]
      )
    );
    if (failure) return { error: `${failure} Nothing was merged or deleted.` };
  }
  for (const { table, column, orgScoped } of FK_REPOINTS[entity]) {
    const failure = await repoint(table, column, undefined, orgScoped ?? true);
    if (failure) return { error: `${failure} Nothing was merged or deleted.` };
  }

  const fill = planMergeFill(survivor, dupeRows, FILLABLE[entity]);

  const deleted = await supabase
    .from(entity)
    .delete()
    .eq("org_id", orgId)
    .in("id", dupes)
    .select("id");
  if (deleted.error) {
    return {
      error: `History was moved but the duplicates could not be deleted: ${deleted.error.message} They were NOT merged away — retry the merge.`,
    };
  }
  if (!deleted.data || deleted.data.length !== dupes.length) {
    return {
      error: `Only ${deleted.data?.length ?? 0} of ${dupes.length} duplicates were deleted — your role may not delete some of them. The merge is NOT complete.`,
    };
  }

  let filledFields: string[] = [];
  if (Object.keys(fill).length > 0) {
    const { data: updated, error: fillError } = await supabase
      .from(entity)
      .update(fill)
      .eq("id", survivorId)
      .eq("org_id", orgId)
      .select("id");
    if (fillError || !updated?.length) {
      return {
        error: `Duplicates were merged and deleted, but copying their missing fields onto the kept record failed${fillError ? `: ${fillError.message}` : ""}. Check the kept record and fill any blanks manually.`,
      };
    }
    filledFields = Object.keys(fill);
  }

  // Visible audit trail on the survivor itself.
  const names = dupeRows
    .map((r) =>
      entity === "accounts"
        ? String(r.name ?? r.id)
        : `${String(r.first_name ?? "")} ${String(r.last_name ?? "")}`.trim() ||
          String(r.id)
    )
    .join(", ");
  await supabase.from("notes").insert({
    org_id: orgId,
    related_type: RELATED_TYPE[entity],
    related_id: survivorId,
    body: `Merged ${dupes.length} duplicate${dupes.length === 1 ? "" : "s"} into this record (${names}). Their notes, activities, tasks and linked records were moved here.`,
  });

  return {
    summary: { merged: dupes.length, repointed, filledFields, skipped },
  };
}

export function isMergeEntity(v: string): v is MergeEntity {
  return v === "leads" || v === "contacts" || v === "accounts";
}

export type { CrmEntity };
