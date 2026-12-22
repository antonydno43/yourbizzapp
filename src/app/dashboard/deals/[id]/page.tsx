import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { ensureDefaultPipeline } from "@/lib/pipeline-heal";
import { Card, Badge, Field, inputCls } from "@/components/ui";
import { fmtDate, fmtDateTime, inr, inrShort, daysAgo } from "@/lib/utils";
import { winProbability, nextBestActions } from "@/lib/ai-engine";
import { moveDealStage, deleteDeal, updateDeal, addNote, refreshDealProbability, sendWhatsAppMessage } from "../../actions";
import { addDealItem, deleteDealItem } from "../../phase2-actions";
import { togglePlaybookItem, updateDealCrmFields } from "../../crm-actions";
import { forecastMeta } from "@/lib/crm";
import { SubmitButton } from "@/components/submit-button";
import { CustomFieldsCard } from "@/components/custom-fields-card";

export default async function DealDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ done?: string; error?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  await ensureDefaultPipeline(org.orgId);
  const { id } = await params;
  const query = await searchParams;
  const supabase = await createClient();
  const { data: deal } = await supabase
    .from("deals")
    .select("*, accounts(name), contacts(first_name, last_name, phone)")
    .eq("id", id)
    .eq("org_id", org.orgId)
    .single();
  const { data: dealItems } = await supabase
    .from("deal_items").select("*").eq("deal_id", id).eq("org_id", org.orgId)
    .order("created_at");
  if (!deal) notFound();
  const [{ data: stages }, { data: notes }, { data: activities }] = await Promise.all([
    (deal.pipeline_id
      ? supabase.from("deal_stages").select("name, probability_default, required_fields, requires_note, forecast_category, playbook").eq("org_id", org.orgId).eq("pipeline_id", deal.pipeline_id).order("position")
      : supabase.from("deal_stages").select("name, probability_default, required_fields, requires_note, forecast_category, playbook").eq("org_id", org.orgId).order("position"))
      .then((r) => r, () => ({ data: null })),
    supabase.from("notes").select("*").eq("org_id", org.orgId).eq("related_type", "deal").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("activities").select("*").eq("org_id", org.orgId).eq("related_type", "deal").eq("related_id", id).order("created_at", { ascending: false }).limit(20),
  ]);
  const stageList = (stages ?? (await supabase.from("deal_stages")
    .select("name, probability_default").eq("org_id", org.orgId).order("position")).data ?? []) as
    { name: string; probability_default: number; required_fields?: string[];
      requires_note?: boolean; forecast_category?: string; playbook?: string[] }[];
  const lastAct = activities?.[0]?.created_at as string | undefined;
  const stageRow = stageList.find((s) => s.name === deal.stage);
  const win = winProbability({
    stageProbability: stageRow?.probability_default ?? deal.probability,
    amountPaise: deal.amount_paise,
    daysOpen: daysAgo(deal.created_at) ?? 0,
    daysSinceActivity: lastAct ? daysAgo(lastAct) : null,
    expectedClosePassed: deal.expected_close_date ? new Date(deal.expected_close_date).getTime() < Date.now() : false,
    hasContact: !!deal.contact_id,
    hasAccount: !!deal.account_id,
  });
  const actions = nextBestActions({
    type: "deal",
    status: deal.stage,
    daysSinceActivity: lastAct ? daysAgo(lastAct) : null,
    daysOpen: daysAgo(deal.created_at) ?? 0,
    stage: deal.stage,
  });

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <Link href="/dashboard/deals" className="text-sm font-medium text-indigo-600 hover:text-indigo-800">← All deals</Link>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">{deal.title}</h1>
        <p className="mt-1 text-sm text-slate-500">
          {(deal.accounts as unknown as { name: string } | null)?.name ?? "No account"}
          {(deal.contacts as unknown as { first_name: string; last_name: string } | null)
            ? ` · ${(deal.contacts as unknown as { first_name: string; last_name: string }).first_name} ${(deal.contacts as unknown as { first_name: string; last_name: string }).last_name}`
            : ""}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge tone="indigo">{deal.stage}</Badge>
          <Badge tone="slate">{inr(deal.amount_paise)}</Badge>
          <Badge tone="green">{deal.probability}% probability</Badge>
          <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${forecastMeta(deal.forecast_category ?? stageRow?.forecast_category).tone}`}>
            {forecastMeta(deal.forecast_category ?? stageRow?.forecast_category).label} forecast
          </span>
          {deal.territory && <Badge tone="cyan">📍 {deal.territory}</Badge>}
        </div>
      </div>
      {query.done && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{query.done}</p>}
      {query.error && <p role="alert" className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">🔒 {query.error}</p>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">✦ Win probability — {win.probability}%</h2>
            <p className="mt-1 text-xs text-slate-500">Recomputed live from stage, age, activity and close date.</p>
            {win.reasons.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {win.reasons.map((r) => (
                  <li key={r} className="text-sm text-slate-700">• {r}</li>
                ))}
              </ul>
            )}
            <div className="mt-4 h-3 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-cyan-400" style={{ width: `${win.probability}%` }} />
            </div>
            {actions.length > 0 && (
              <div className="mt-4 rounded-xl bg-indigo-50 px-4 py-3">
                <p className="text-xs font-bold uppercase tracking-wide text-indigo-700">Next best actions</p>
                <ul className="mt-1.5 space-y-1">
                  {actions.map((a) => (
                    <li key={a} className="text-sm text-indigo-900">→ {a}</li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Move stage</h2>
            <form action={async (fd: FormData) => {
              "use server";
              const result = await moveDealStage(deal.id, String(fd.get("stage")));
              const { redirect: go } = await import("next/navigation");
              go(result.ok
                ? `/dashboard/deals/${deal.id}?done=${encodeURIComponent("Stage updated.")}`
                : `/dashboard/deals/${deal.id}?error=${encodeURIComponent(result.error ?? "Move blocked.")}`);
            }} className="mt-3 flex flex-wrap gap-2">
              <select name="stage" defaultValue={deal.stage} className={`${inputCls} max-w-xs`}>
                {stageList.map((s) => (
                  <option key={s.name} value={s.name}>{s.name} ({s.probability_default}%)</option>
                ))}
              </select>
              <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Move</button>
              <button
                formAction={refreshDealProbability.bind(null, deal.id)}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Refresh probability
              </button>
            </form>
            <p className="mt-2 text-xs text-slate-400">
              Expected close: {deal.expected_close_date ? fmtDate(deal.expected_close_date) : "—"} · Open {daysAgo(deal.created_at)} days · Weighted value {inrShort(Math.round(deal.amount_paise * (deal.probability / 100)))}
            </p>
          </Card>

          {(stageRow?.playbook?.length ?? 0) > 0 && (
            <Card className="p-5">
              <h2 className="font-semibold text-slate-900">
                📋 {deal.stage} playbook
                <span className="ml-2 text-sm font-normal text-slate-400">
                  {stageRow!.playbook!.filter((item) =>
                    (deal.playbook_done as Record<string, Record<string, boolean>> | null)
                      ?.[deal.stage]?.[item]).length}/{stageRow!.playbook!.length} done
                </span>
              </h2>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-gradient-to-r from-violet-500 to-cyan-400 transition-all"
                  style={{ width: `${Math.round(100 * stageRow!.playbook!.filter((item) =>
                    (deal.playbook_done as Record<string, Record<string, boolean>> | null)
                      ?.[deal.stage]?.[item]).length / stageRow!.playbook!.length)}%` }} />
              </div>
              <ul className="mt-4 space-y-2">
                {stageRow!.playbook!.map((item) => {
                  const done = !!(deal.playbook_done as
                    Record<string, Record<string, boolean>> | null)?.[deal.stage]?.[item];
                  return (
                    <li key={item}>
                      <form action={togglePlaybookItem.bind(null, deal.id, deal.stage, item, !done)}>
                        <button className={`flex w-full items-center gap-3 rounded-xl border px-4 py-2.5 text-left text-sm transition ${
                          done
                            ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                            : "border-slate-200 bg-white text-slate-700 hover:border-violet-300 hover:bg-violet-50/50"}`}>
                          <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                            done ? "bg-emerald-500 text-white" : "border-2 border-slate-300 text-transparent"}`}>
                            ✓
                          </span>
                          <span className={done ? "line-through opacity-70" : ""}>{item}</span>
                        </button>
                      </form>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Edit deal</h2>
            <form action={updateDeal.bind(null, deal.id)} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Title"><input name="title" required defaultValue={deal.title} className={inputCls} /></Field>
              <Field label="Amount (₹)"><input name="amount_rupees" type="number" min={0} step="0.01" required defaultValue={deal.amount_paise / 100} className={inputCls} /></Field>
              <Field label="Expected close date"><input name="expected_close_date" type="date" defaultValue={deal.expected_close_date ?? ""} className={inputCls} /></Field>
              <Field label="Probability (%)"><input name="probability" type="number" min={0} max={100} defaultValue={deal.probability} className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <SubmitButton pendingText="Saving…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save deal</SubmitButton>
              </div>
            </form>
          </Card>

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Deal details</h2>
            <p className="mt-1 text-xs text-slate-500">
              Next step and decision maker can be required by stage rules before a deal moves.
            </p>
            <form action={updateDealCrmFields.bind(null, deal.id)}
              className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Next step">
                <input name="next_step" defaultValue={deal.next_step ?? ""}
                  placeholder="Send revised quote Friday" className={inputCls} />
              </Field>
              <Field label="Decision maker">
                <input name="decision_maker" defaultValue={deal.decision_maker ?? ""}
                  placeholder="Owner / MD name" className={inputCls} />
              </Field>
              <Field label="Competitors">
                <input name="competitors" defaultValue={deal.competitors ?? ""}
                  placeholder="Zoho, local vendor…" className={inputCls} />
              </Field>
              <Field label="Territory">
                <input name="territory" defaultValue={deal.territory ?? ""}
                  placeholder="Tamil Nadu" className={inputCls} />
              </Field>
              <div className="sm:col-span-2">
                <SubmitButton pendingText="Saving…"
                  className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Save details
                </SubmitButton>
              </div>
            </form>
          </Card>

          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">Timeline</h2>
            {(notes ?? []).length === 0 && (activities ?? []).length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No activity yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {(notes ?? []).map((n) => (
                  <li key={n.id} className="rounded-xl bg-amber-50 px-4 py-3 text-sm">📝 {n.body}<span className="block text-xs text-slate-400">{fmtDateTime(n.created_at)}</span></li>
                ))}
                {(activities ?? []).map((a) => (
                  <li key={a.id} className="rounded-xl bg-slate-50 px-4 py-3 text-sm"><Badge tone="slate">{a.kind}</Badge> <span className="ml-1 font-medium">{a.subject}</span><span className="block text-xs text-slate-400">{fmtDateTime(a.created_at)}</span></li>
                ))}
              </ul>
            )}
            <form action={addNote} className="mt-4 flex gap-2">
              <input type="hidden" name="related_type" value="deal" />
              <input type="hidden" name="related_id" value={deal.id} />
              <input name="body" required placeholder="Add a private note…" className={`${inputCls} flex-1`} />
              <button className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Add</button>
            </form>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">WhatsApp the contact</h2>
            <form action={sendWhatsAppMessage} className="mt-4 space-y-3">
              <input type="hidden" name="related_type" value="deal" />
              <input type="hidden" name="related_id" value={deal.id} />
              <input type="hidden" name="to" value={(deal.contacts as unknown as { phone?: string } | null)?.phone ?? ""} />
              <Field label="Message"><textarea name="body" required rows={3} placeholder="Hi! Quick update on your proposal…" className={inputCls} /></Field>
              <button className="w-full rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">Send WhatsApp</button>
            </form>
          </Card>
          <Card className="p-5">
            <h2 className="font-semibold text-red-700">Danger zone</h2>
            <details className="mt-3">
              <summary className="cursor-pointer rounded-xl bg-red-600 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-red-700">Delete deal</summary>
              <form action={deleteDeal.bind(null, deal.id)} className="mt-3">
                <p className="text-sm text-slate-600">Are you sure? This permanently deletes “{deal.title}”.</p>
                <button className="mt-2 rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800">Yes, delete deal</button>
              </form>
            </details>
          </Card>
        </div>
      </div>
      <CustomFieldsCard orgId={org.orgId} entity="deal" recordId={deal.id} values={deal.custom_values as Record<string, unknown> | null} />
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Line items</h2>
        <p className="mt-1 text-xs text-slate-500">Deal amount updates automatically from items.</p>
        {(dealItems ?? []).length > 0 && (
          <ul className="mt-3 space-y-2 text-sm">
            {(dealItems ?? []).map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5">
                <span>{item.name} · {Number(item.qty)} × {inr(item.unit_price_paise)}</span>
                <span className="flex items-center gap-3">
                  <b>{inr(Math.round(Number(item.qty) * item.unit_price_paise))}</b>
                  <form action={deleteDealItem.bind(null, item.id, deal.id)}>
                    <button className="text-xs font-semibold text-red-600">Remove</button>
                  </form>
                </span>
              </li>
            ))}
          </ul>
        )}
        <form action={addDealItem} className="mt-4 grid gap-3 sm:grid-cols-4">
          <input type="hidden" name="deal_id" value={deal.id} />
          <Field label="Item"><input name="name" required placeholder="Website design" className={inputCls} /></Field>
          <Field label="Qty"><input name="qty" type="number" min="0.01" step="0.01" defaultValue={1} className={inputCls} /></Field>
          <Field label="Unit price (₹)"><input name="unit_price_rupees" type="number" min={0} step="0.01" required className={inputCls} /></Field>
          <div className="flex items-end">
            <SubmitButton pendingText="Adding…" className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Add item
            </SubmitButton>
          </div>
        </form>
      </Card>
    </div>
  );
}