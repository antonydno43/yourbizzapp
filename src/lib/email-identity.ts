/**
 * DB-backed sender identity resolution — the one place send paths
 * turn (org, page, form) into the From display name + Reply-To that
 * customers see. Pure precedence/sanitising lives in src/lib/email.ts
 * (resolveSenderIdentity); this module only loads the candidates,
 * always tenant-scoped (org_id on every query), and degrades
 * gracefully pre-migration (missing custom_brand_name /
 * connected_form_slug columns simply drop that candidate).
 *
 * Name precedence: page/website title > explicit business name >
 * organizations.custom_brand_name > organizations.name (workspace
 * name, skipped when slug-like or a test label) > form name.
 * Reply-to precedence: explicit hint > org-settings business/support
 * inbox > form notify_email > workspace owner/admin profile email.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  resolveSenderIdentity, type SenderIdentity,
} from "./email.ts";

export interface SenderIdentityHints {
  /** Page the mail originated from — its title is the website name. */
  pageId?: string | null;
  /** Already-known page title (skips the pages lookup). */
  pageTitle?: string | null;
  /** Explicit business name from the flow/brief, when known. */
  businessName?: string | null;
  /** Form the submission came through (name + connected page). */
  formName?: string | null;
  formSlug?: string | null;
  /** Form notify_email inbox. */
  notifyEmail?: string | null;
  /** Explicit reply-to (e.g. the customer, on owner-alert mail). */
  replyTo?: string | null;
  /** Skip the owner-email lookup when the caller already knows it
   *  (or the recipient IS the owner, e.g. owner alerts). */
  ownerEmail?: string | null;
}

export interface ResolvedSenderIdentity extends SenderIdentity {
  name: string;
  replyTo: string | null;
  /** Same as `name`, named for subject/body copy at call sites. */
  businessName: string;
}

type Row = Record<string, unknown>;

async function maybeRow(
  query: PromiseLike<{ data: unknown }>,
): Promise<Row | null> {
  const { data } = await query.then((r) => r, () => ({ data: null }));
  return (data as Row | null) ?? null;
}

function settingsEmail(settings: Row): string | null {
  for (const key of ["business_email", "contact_email", "support_email",
                     "reply_to_email", "reply_to"]) {
    const value = settings[key];
    if (typeof value === "string" && value.includes("@")) return value;
  }
  const books = (settings.books ?? {}) as Row;
  for (const key of ["business_email", "contact_email", "support_email"]) {
    const value = books[key];
    if (typeof value === "string" && value.includes("@")) return value;
  }
  return null;
}

async function ownerEmail(
  client: SupabaseClient, orgId: string,
): Promise<string | null> {
  const { data: members } = await client.from("organization_members")
    .select("profile_id, role").eq("org_id", orgId)
    .in("role", ["owner", "admin"])
    .then((r) => r, () => ({ data: null }));
  const rows = ((members ?? []) as Row[])
    .sort((a, b) => (a.role === "owner" ? -1 : 0) -
                    (b.role === "owner" ? -1 : 0));
  if (!rows.length) return null;
  const { data: profiles } = await client.from("profiles")
    .select("id, email").in("id", rows.map((r) => String(r.profile_id)))
    .then((r) => r, () => ({ data: null }));
  const byId = new Map(((profiles ?? []) as Row[])
    .map((p) => [String(p.id), String(p.email ?? "")]));
  for (const row of rows) {
    const email = byId.get(String(row.profile_id));
    if (email) return email;
  }
  return null;
}

/**
 * Resolve the sender identity for one org + origin. Never throws:
 * a failed lookup drops that candidate and the pure resolver falls
 * back (ultimately to YourBizz) rather than blocking the email.
 */
export async function loadSenderIdentity(
  client: SupabaseClient,
  orgId: string,
  hints: SenderIdentityHints = {},
): Promise<ResolvedSenderIdentity> {
  const org = await maybeRow(client.from("organizations")
    .select("name, slug, custom_brand_name, settings")
    .eq("id", orgId).maybeSingle())
    ?? await maybeRow(client.from("organizations")
      .select("name, slug, settings").eq("id", orgId).maybeSingle());
  const settings = ((org?.settings ?? {}) as Row) || {};

  let pageTitle = hints.pageTitle ?? null;
  if (!pageTitle && hints.pageId) {
    const page = await maybeRow(client.from("pages")
      .select("title, seo_title").eq("id", hints.pageId)
      .eq("org_id", orgId).maybeSingle());
    pageTitle = (page?.title as string) ?? null;
  }
  if (!pageTitle && hints.formSlug) {
    // A form connected to a published page inherits that website's
    // name — this is the form-submission case ram reported.
    const page = await maybeRow(client.from("pages")
      .select("title").eq("org_id", orgId)
      .eq("connected_form_slug", hints.formSlug)
      .limit(1).maybeSingle());
    pageTitle = (page?.title as string) ?? null;
  }

  const identity = resolveSenderIdentity({
    pageTitle,
    businessName: hints.businessName,
    brandName: (org?.custom_brand_name as string) ?? null,
    orgName: (org?.name as string) ?? null,
    formName: hints.formName,
    replyTo: hints.replyTo,
    businessEmail: settingsEmail(settings),
    notifyEmail: hints.notifyEmail,
    ownerEmail: hints.ownerEmail !== undefined
      ? hints.ownerEmail
      : (hints.replyTo ? null : await ownerEmail(client, orgId)),
  });
  return { ...identity, businessName: identity.name };
}
