import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge } from "@/components/ui";
import type { FormField } from "@/lib/form-fields";
import { formAnalytics } from "@/lib/forms/schema";
import { listFormVersions } from "@/lib/forms/publish";

export default async function FormResponsesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: form } = await supabase.from("web_forms")
    .select("*")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!form) redirect("/dashboard/forms");
  const fields = (Array.isArray(form.fields) ? form.fields : []) as FormField[];
  const { data: submissions } = await supabase.from("form_submissions")
    .select("*").eq("org_id", org.orgId).eq("form_id", id)
    .order("created_at", { ascending: false }).limit(200)
    .then((r) => r, () => ({ data: null }));
  const list = submissions ?? [];
  const views = (form as { view_count?: number }).view_count ?? 0;
  const starts = (form as { start_count?: number }).start_count ?? 0;
  const funnel = formAnalytics({ views, starts, completions: list.length });
  const durations = list
    .map((x) => (x as { duration_seconds?: number | null }).duration_seconds)
    .filter((d): d is number => typeof d === "number" && d > 0);
  const avgDuration = durations.length
    ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
    : null;
  // Answer labels come from the version each submission answered.
  const versionsResult = await listFormVersions(supabase, org.orgId, id);
  const fieldsByVersion = new Map<string, FormField[]>();
  if (versionsResult.ok)
    for (const v of versionsResult.data) {
      const snapFields = (v.snapshot as { fields?: FormField[] }).fields;
      if (Array.isArray(snapFields)) fieldsByVersion.set(v.id, snapFields);
    }

  const chartFields = fields.filter((f) =>
    ["dropdown", "radio", "checkboxes", "yes_no", "rating", "nps", "scale"]
      .includes(f.type));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title={`Responses: ${form.name}`}
        sub={`${list.length} submission(s) · ${views} views · ${starts} starts${funnel.conversionRate !== null ? ` · ${funnel.conversionRate}% view→submit` : ""}${funnel.completionRate !== null ? ` · ${funnel.completionRate}% start→submit` : ""}${avgDuration !== null ? ` · avg ${avgDuration}s to complete` : ""}`}
        action={
          <div className="flex gap-2">
            <a href="/api/export?entity=form_submissions"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Export CSV
            </a>
            <Link href={`/dashboard/forms/${form.id}/builder`}
              className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Edit form
            </Link>
          </div>
        }
      />

      {chartFields.length > 0 && list.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          {chartFields.map((field) => {
            const counts = new Map<string, number>();
            for (const sub of list) {
              const answers = (sub.answers ?? {}) as Record<string, string>;
              const raw = answers[field.id] ?? "";
              for (const part of raw.split(", ").filter(Boolean)) {
                counts.set(part, (counts.get(part) ?? 0) + 1);
              }
            }
            const max = Math.max(1, ...counts.values());
            const numeric = [...counts.entries()]
              .filter(([k]) => !Number.isNaN(Number(k)));
            const avg = numeric.length
              ? (numeric.reduce((s, [k, c]) => s + Number(k) * c, 0) /
                 numeric.reduce((s, [, c]) => s + c, 0)).toFixed(1)
              : null;
            return (
              <Card key={field.id} className="p-5">
                <h3 className="font-semibold text-slate-900">
                  {field.label}{avg ? ` · avg ${avg}` : ""}
                </h3>
                <div className="mt-3 space-y-2">
                  {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([answer, count]) => (
                    <div key={answer} className="flex items-center gap-3 text-sm">
                      <span className="w-32 truncate text-slate-600">{answer}</span>
                      <span className="h-4 flex-1 overflow-hidden rounded-full bg-slate-100">
                        <span className="block h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400"
                          style={{ width: `${Math.round((count / max) * 100)}%` }} />
                      </span>
                      <b className="w-8 text-right">{count}</b>
                    </div>
                  ))}
                  {counts.size === 0 && <p className="text-sm text-slate-400">No answers yet.</p>}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="divide-y divide-slate-100">
        {list.map((sub) => {
          const answers = (sub.answers ?? {}) as Record<string, string>;
          return (
            <div key={sub.id} className="px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-slate-900">
                  {sub.name ?? "Anonymous"}
                  {sub.email ? <span className="font-normal text-slate-500"> · {sub.email}</span> : ""}
                  {sub.phone ? <span className="font-normal text-slate-500"> · {sub.phone}</span> : ""}
                </p>
                <span className="flex items-center gap-2 text-xs text-slate-400">
                  {(sub as { score?: number | null }).score != null && (
                    <Badge tone="indigo">Score {(sub as { score?: number }).score}</Badge>
                  )}
                  {(sub as { form_version_number?: number | null }).form_version_number != null && (
                    <Badge tone="slate">v{(sub as { form_version_number?: number }).form_version_number}</Badge>
                  )}
                  {(sub as { lead_action?: string | null }).lead_action && (
                    <Badge tone={(sub as { lead_action?: string }).lead_action === "review" ? "amber" : "green"}>
                      lead {(sub as { lead_action?: string }).lead_action}
                    </Badge>
                  )}
                  {(sub as { consent?: boolean | null }).consent != null && (
                    <Badge tone={(sub as { consent?: boolean }).consent ? "green" : "red"}>
                      consent {(sub as { consent?: boolean }).consent ? "yes" : "no"}
                    </Badge>
                  )}
                  {new Date(sub.created_at).toLocaleString("en-IN")}
                </span>
              </div>
              {(() => { const subFields =
                  fieldsByVersion.get((sub as { form_version_id?: string }).form_version_id ?? "") ?? fields;
                return subFields.length > 0 ? (
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {subFields
                    .filter((f) => answers[f.id])
                    .map((f) => (
                      <div key={f.id} className="flex gap-2">
                        <dt className="shrink-0 font-medium text-slate-500">{f.label}:</dt>
                        <dd className="truncate text-slate-800">
                          {answers[f.id].startsWith("data:image")
                            ? "✍️ signed"
                            : answers[f.id]}
                        </dd>
                      </div>
                    ))}
                </dl>
              ) : (
                sub.message && <p className="mt-1 text-sm text-slate-600">{sub.message}</p>
              ); })()}
            </div>
          );
        })}
        {list.length === 0 && (
          <p className="px-5 py-10 text-center text-sm text-slate-500">
            No responses yet — share the form link or QR code.
          </p>
        )}
      </Card>
    </div>
  );
}
