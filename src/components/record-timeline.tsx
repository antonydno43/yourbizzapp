import { createClient } from "@/lib/supabase/server";
import { Card, Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";

type Row = Record<string, unknown>;

/**
 * Unified record timeline: notes + activities + files + email
 * activity (Resend sent/delivered/opened/clicked/bounced and
 * inbound replies) + WhatsApp, in one chronological feed.
 *
 * Conversion aliases (Phase 2-A): a converted lead and its contact
 * are the same customer, so each side reads the other's history —
 * repointing on conversion can never make history disappear from
 * either page. A deal likewise reads its lead/contact history.
 * Email rows are matched by related_*, by canonical contact/lead
 * FK, or by the record's email address (cadence/campaign mail that
 * predates FK linking). The duplicate activity row written beside
 * a record email is suppressed when the email log itself is shown.
 */
export async function RecordTimeline({
  orgId,
  relatedType,
  relatedId,
  email,
}: {
  orgId: string;
  relatedType: string;
  relatedId: string;
  email?: string | null;
}) {
  const supabase = await createClient();

  // Resolve same-customer aliases.
  const pairs: [string, string][] = [[relatedType, relatedId]];
  let recordEmail = email?.trim().toLowerCase() || null;
  const addPair = (type: string, id: unknown) => {
    if (typeof id === "string" && id &&
        !pairs.some(([t, i]) => t === type && i === id))
      pairs.push([type, id]);
  };
  if (relatedType === "lead") {
    const { data } = await supabase.from("leads")
      .select("converted_contact_id, email")
      .eq("id", relatedId).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    addPair("contact", (data as Row | null)?.converted_contact_id);
    recordEmail ??= ((data as Row | null)?.email as string)?.toLowerCase() ?? null;
  } else if (relatedType === "contact") {
    const [{ data: contact }, { data: lead }] = await Promise.all([
      supabase.from("contacts").select("email")
        .eq("id", relatedId).eq("org_id", orgId).maybeSingle()
        .then((r) => r, () => ({ data: null })),
      supabase.from("leads").select("id")
        .eq("org_id", orgId).eq("converted_contact_id", relatedId)
        .limit(1).maybeSingle().then((r) => r, () => ({ data: null })),
    ]);
    recordEmail ??= ((contact as Row | null)?.email as string)?.toLowerCase() ?? null;
    addPair("lead", (lead as Row | null)?.id);
  } else if (relatedType === "deal") {
    const { data } = await supabase.from("deals").select("*")
      .eq("id", relatedId).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    const deal = data as Row | null;
    addPair("contact", deal?.contact_id);
    addPair("lead", deal?.lead_id ??
      (typeof deal?.source === "string" && deal.source.startsWith("lead:")
        ? deal.source.slice(5) : null));
  }

  const fetchRelated = async (table: string, cols: string) => {
    const rows: Row[] = [];
    for (const [type, id] of pairs) {
      const { data } = await supabase.from(table).select(cols)
        .eq("org_id", orgId).eq("related_type", type).eq("related_id", id)
        .order("created_at", { ascending: false }).limit(50)
        .then((r) => r, () => ({ data: null }));
      rows.push(...(((data as Row[] | null) ?? [])));
    }
    return rows;
  };

  const [notes, activities, files, whatsapp] = await Promise.all([
    fetchRelated("notes", "id, body, created_at"),
    fetchRelated("activities", "id, kind, subject, body, direction, created_at"),
    fetchRelated("record_files", "id, file_name, created_at"),
    fetchRelated("whatsapp_messages", "id, direction, body, status, created_at"),
  ]);

  // Email activity: related_*, canonical FK, or recipient address.
  const emailRows = new Map<string, Row>();
  const emailQueries: PromiseLike<{ data: unknown }>[] = pairs.map(
    ([type, id]) => supabase.from("email_logs").select("*")
      .eq("org_id", orgId).eq("related_type", type).eq("related_id", id)
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })));
  for (const [type, id] of pairs) {
    if (type === "contact" || type === "lead") {
      emailQueries.push(supabase.from("email_logs").select("*")
        .eq("org_id", orgId).eq(`${type}_id`, id)
        .order("created_at", { ascending: false }).limit(50)
        .then((r) => r, () => ({ data: null })));
    }
  }
  if (recordEmail) {
    emailQueries.push(supabase.from("email_logs").select("*")
      .eq("org_id", orgId).ilike("to_email", recordEmail)
      .order("created_at", { ascending: false }).limit(50)
      .then((r) => r, () => ({ data: null })));
  }
  for (const result of await Promise.all(emailQueries)) {
    for (const row of ((result.data as Row[] | null) ?? []))
      emailRows.set(String(row.id), row);
  }
  const emails = [...emailRows.values()];

  // A record email writes both an email_log and an activity; show
  // the log (it carries Resend engagement status) and drop the
  // same-subject activity twin within two minutes.
  const emailSubjects = emails.map((e) => ({
    subject: String(e.subject ?? ""),
    at: new Date(String(e.created_at)).getTime(),
  }));
  const visibleActivities = activities.filter((a) => {
    if (a.kind !== "email") return true;
    const at = new Date(String(a.created_at)).getTime();
    return !emailSubjects.some(
      (e) => e.subject === String(a.subject ?? "") &&
        Math.abs(e.at - at) < 120_000);
  });

  const dedupe = (rows: Row[]) => {
    const seen = new Map<string, Row>();
    for (const row of rows) seen.set(String(row.id), row);
    return [...seen.values()];
  };

  const events = [
    ...dedupe(notes).map((n) => ({
      id: `n-${n.id}`, kind: "note", title: String(n.body).slice(0, 200),
      at: String(n.created_at),
    })),
    ...dedupe(visibleActivities).map((a) => ({
      id: `a-${a.id}`, kind: String(a.kind),
      title: `${a.direction === "inbound" ? "Received: " : ""}${a.subject}`,
      at: String(a.created_at),
    })),
    ...dedupe(files).map((f) => ({
      id: `f-${f.id}`, kind: "file", title: `Attached ${f.file_name}`,
      at: String(f.created_at),
    })),
    ...emails.map((e) => ({
      id: `e-${e.id}`, kind: "email",
      title: `${e.direction === "inbound" ? "Email received" : "Email"}: ${e.subject} — ${e.status}`,
      at: String(e.created_at),
    })),
    ...dedupe(whatsapp).map((w) => ({
      id: `w-${w.id}`, kind: "whatsapp",
      title: `${w.direction === "inbound" ? "WhatsApp received" : "WhatsApp"}: ${String(w.body).slice(0, 160)} — ${w.status}`,
      at: String(w.created_at),
    })),
  ].sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime())
    .slice(0, 60);

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Timeline</h2>
      {events.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">
          No activity yet — notes, calls, emails (with open/click status),
          WhatsApp and files will appear here in order.
        </p>
      ) : (
        <ol className="mt-4 space-y-3 border-l-2 border-slate-100 pl-4">
          {events.map((e) => (
            <li key={e.id} className="relative">
              <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-indigo-500" />
              <p className="text-sm text-slate-800">
                <Badge tone={e.kind === "whatsapp" ? "green" : e.kind === "email" ? "blue" : e.kind === "file" ? "amber" : "slate"}>
                  {e.kind}
                </Badge>{" "}
                <span className="whitespace-pre-wrap">{e.title}</span>
              </p>
              <p className="mt-0.5 text-xs text-slate-400">{fmtDateTime(e.at)}</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
