import { createClient } from "@/lib/supabase/server";
import { canDelete, type OrgRole } from "@/lib/org";
import {
  findDuplicateGroups,
  type DedupeRecord,
} from "@/lib/crm-depth";
import { mergeDuplicates } from "@/app/dashboard/crm-depth-actions";
import { SubmitButton } from "@/components/submit-button";

/**
 * Duplicate finder + merge UI for leads/contacts/accounts.
 * Managers+ only (merge deletes records). The earliest record is
 * kept; merging moves notes/activities/tasks/linked records to it
 * and fills its blanks — history is never deleted with a duplicate.
 * Hidden fields (field-level permissions) are not selected/shown.
 */
export async function CrmDedupePanel({
  orgId,
  role,
  entity,
  hidden,
}: {
  orgId: string;
  role: OrgRole;
  entity: "leads" | "contacts" | "accounts";
  hidden: Set<string>;
}) {
  if (!canDelete(role)) return null;
  const supabase = await createClient();
  const columns =
    entity === "accounts"
      ? ["id", "name", "website", "phone", "created_at"]
      : entity === "leads"
        ? ["id", "first_name", "last_name", "email", "phone", "company", "created_at"]
        : ["id", "first_name", "last_name", "email", "phone", "created_at"];
  const select = columns.filter((c) => !hidden.has(c)).join(", ");
  const { data } = await supabase
    .from(entity)
    .select(select)
    .eq("org_id", orgId)
    .order("created_at", { ascending: true })
    .limit(1000);
  const records: (DedupeRecord & { label: string })[] = (
    (data ?? []) as unknown as Record<string, unknown>[]
  ).map((r) => ({
    id: String(r.id),
    created_at: (r.created_at as string) ?? null,
    email: (r.email as string) ?? null,
    phone: (r.phone as string) ?? null,
    company: (r.company as string) ?? null,
    website: (r.website as string) ?? null,
    name:
      entity === "accounts"
        ? String(r.name ?? "")
        : `${String(r.first_name ?? "")} ${String(r.last_name ?? "")}`.trim(),
    label:
      entity === "accounts"
        ? String(r.name ?? "Account")
        : `${String(r.first_name ?? "")} ${String(r.last_name ?? "")}`.trim(),
  }));
  const groups = findDuplicateGroups(records).slice(0, 10);
  if (groups.length === 0) return null;

  const noun = entity.slice(0, -1);
  return (
    <section
      aria-label={`Possible duplicate ${entity}`}
      className="rounded-2xl border border-amber-200 bg-amber-50 p-4"
    >
      <h2 className="text-sm font-bold text-amber-900">
        Possible duplicates ({groups.length} group{groups.length === 1 ? "" : "s"})
      </h2>
      <p className="mt-1 text-xs text-amber-800">
        Merging keeps the earliest {noun} and moves every note, activity,
        task and linked record from the duplicates onto it — nothing is
        lost. Check the group first: same phone can be a shared office line.
      </p>
      <ul className="mt-3 space-y-2">
        {groups.map((group) => {
          const [survivor, ...dupes] = group.records;
          return (
            <li
              key={survivor.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white px-4 py-3 text-sm"
            >
              <span className="text-slate-700">
                <strong>{survivor.label}</strong>
                {dupes.map((d) => (
                  <span key={d.id}> · {d.label}</span>
                ))}
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                  {group.reason}
                </span>
                <span className="block text-xs text-slate-500">
                  {[survivor.email, survivor.phone, survivor.company, survivor.website]
                    .filter(Boolean)
                    .join(" · ") || "No contact details"}
                </span>
              </span>
              <form action={mergeDuplicates}>
                <input type="hidden" name="entity" value={entity} />
                <input type="hidden" name="survivor_id" value={survivor.id} />
                {dupes.map((d) => (
                  <input key={d.id} type="hidden" name="duplicate_ids" value={d.id} />
                ))}
                <SubmitButton
                  pendingText="Merging…"
                  className="rounded-full bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                >
                  Merge into earliest
                </SubmitButton>
              </form>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
