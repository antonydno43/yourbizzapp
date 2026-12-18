import type { createClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createClient>>;

export const DO_NOT_CONTACT_ERROR =
  "This person is marked Do not contact — message not sent. Remove the Do not contact flag on their record first if they have agreed to hear from you.";

function digits(v: string | null | undefined): string {
  return (v ?? "").replace(/\D/g, "");
}

/**
 * True when a lead/contact in this workspace flagged do_not_contact
 * matches the recipient by record id, email, or phone (last 10 digits,
 * so +91/0 prefixes don't matter). Degrades to false before the
 * do_not_contact migration is applied (query errors, no rows).
 */
export async function isDoNotContact(
  supabase: Db,
  orgId: string,
  target: {
    relatedType?: string | null;
    relatedId?: string | null;
    email?: string | null;
    phone?: string | null;
  },
): Promise<boolean> {
  const [leads, contacts] = await Promise.all([
    supabase.from("leads").select("id, email, phone")
      .eq("org_id", orgId).eq("do_not_contact", true).limit(2000)
      .then((r) => r, () => ({ data: null })),
    supabase.from("contacts").select("id, email, phone")
      .eq("org_id", orgId).eq("do_not_contact", true).limit(2000)
      .then((r) => r, () => ({ data: null })),
  ]);
  const rows = [
    ...((leads.data ?? []) as { id: string; email: string | null; phone: string | null }[]),
    ...((contacts.data ?? []) as { id: string; email: string | null; phone: string | null }[]),
  ];
  const email = (target.email ?? "").trim().toLowerCase();
  const phoneTail = digits(target.phone).slice(-10);
  return rows.some((r) =>
    (target.relatedId && r.id === target.relatedId) ||
    (email && (r.email ?? "").trim().toLowerCase() === email) ||
    (phoneTail.length === 10 && digits(r.phone).slice(-10) === phoneTail),
  );
}
