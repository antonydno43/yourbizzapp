import { createClient } from "@/lib/supabase/server";
import { Card, Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";

/**
 * Unified record timeline: notes + activities + files in one
 * chronological feed. Presentation only — data already exists.
 */
export async function RecordTimeline({
  orgId,
  relatedType,
  relatedId,
}: {
  orgId: string;
  relatedType: string;
  relatedId: string;
}) {
  const supabase = await createClient();
  const [{ data: notes }, { data: activities }, { data: files }] = await Promise.all([
    supabase.from("notes").select("id, body, created_at")
      .eq("org_id", orgId).eq("related_type", relatedType).eq("related_id", relatedId)
      .order("created_at", { ascending: false }).limit(50),
    supabase.from("activities").select("id, kind, subject, body, created_at")
      .eq("org_id", orgId).eq("related_type", relatedType).eq("related_id", relatedId)
      .order("created_at", { ascending: false }).limit(50),
    supabase.from("record_files").select("id, file_name, created_at")
      .eq("org_id", orgId).eq("related_type", relatedType).eq("related_id", relatedId)
      .order("created_at", { ascending: false }).limit(50),
  ]);
  const events = [
    ...(notes ?? []).map((n) => ({
      id: `n-${n.id}`, kind: "note", title: n.body.slice(0, 200), at: n.created_at,
    })),
    ...(activities ?? []).map((a) => ({
      id: `a-${a.id}`, kind: a.kind, title: a.subject, at: a.created_at,
    })),
    ...(files ?? []).map((f) => ({
      id: `f-${f.id}`, kind: "file", title: `Attached ${f.file_name}`, at: f.created_at,
    })),
  ].sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime());

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Timeline</h2>
      {events.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">
          No activity yet — notes, calls, emails, WhatsApp and files will appear here in order.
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
