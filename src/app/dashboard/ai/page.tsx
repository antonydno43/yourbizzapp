import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canManage, getOrgContext, type OrgRole } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, DoneErrorBanner } from "@/components/ui";
import { UrbisPanel } from "@/components/urbis";
import { urbisSuggestions } from "../urbis-actions";
import { listProjects } from "@/lib/studio/projects";
import { providerState } from "@/lib/studio/provider";
import {
  classifyStudioError,
  PROJECT_TYPES,
  STUDIO_MIGRATION_FILE,
  type ProjectStatus,
} from "@/lib/studio/types";
import { createStudioProject } from "../studio/actions";
import { fmtDateTime, inrShort, daysAgo } from "@/lib/utils";
import {
  scoreLead,
  winProbability,
  nextBestActions,
  stringSimilarity,
  forecastPipeline,
} from "@/lib/ai-engine";

export default async function AIPage({ searchParams }: { searchParams: Promise<{ q?: string; done?: string; error?: string }> }) {
  const sp = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: leads }, { data: deals }, { data: stages }, { data: activities }, { data: invoices }, { data: accounts }, { data: openCases }] = await Promise.all([
    supabase.from("leads").select("*").eq("org_id", org.orgId).neq("status", "converted").order("created_at", { ascending: false }).limit(200),
    supabase.from("deals").select("*").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(200),
    supabase.from("deal_stages").select("name, probability_default, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    supabase.from("activities").select("related_type, related_id, created_at").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(1000),
      supabase.from("invoices").select("id, number, customer_name, status, total_paise, due_date").eq("org_id", org.orgId).in("status", ["sent", "partially_paid", "overdue"]).limit(500),
    supabase.from("accounts").select("id, name, created_at").eq("org_id", org.orgId).limit(200),
    supabase.from("cases").select("id, subject, status, priority, sla_due_at").eq("org_id", org.orgId).neq("status", "closed").limit(100),
  ]);

  const lastActivityFor = (type: string, id: string) => {
    const a = (activities ?? []).find((x) => x.related_type === type && x.related_id === id);
    return a ? daysAgo(a.created_at) : null;
  };

  // Lead scores, recomputed live.
  const scoredLeads = (leads ?? []).map((l) => ({
    ...l,
    live: scoreLead({
      source: l.source, status: l.status, hasEmail: !!l.email, hasPhone: !!l.phone, hasCompany: !!l.company,
      daysSinceCreated: daysAgo(l.created_at) ?? 0,
      activityCount: (activities ?? []).filter((a) => a.related_type === "lead" && a.related_id === l.id).length,
      lastActivityDaysAgo: lastActivityFor("lead", l.id),
    }),
    next: nextBestActions({
      type: "lead", status: l.status, daysSinceActivity: lastActivityFor("lead", l.id), daysOpen: daysAgo(l.created_at) ?? 0,
    }),
  })).sort((a, b) => b.live.score - a.live.score);

  const wonStage = (stages ?? []).find((s) => s.is_closed_won)?.name;
  const lostStage = (stages ?? []).find((s) => s.is_closed_lost)?.name;
  const openDeals = (deals ?? []).filter((d) => d.stage !== wonStage && d.stage !== lostStage);
  const scoredDeals = openDeals.map((d) => {
    const stageRow = (stages ?? []).find((s) => s.name === d.stage);
    const win = winProbability({
      stageProbability: stageRow?.probability_default ?? d.probability,
      amountPaise: d.amount_paise,
      daysOpen: daysAgo(d.created_at) ?? 0,
      daysSinceActivity: lastActivityFor("deal", d.id),
      expectedClosePassed: d.expected_close_date ? new Date(d.expected_close_date).getTime() < Date.now() : false,
      hasContact: !!d.contact_id,
      hasAccount: !!d.account_id,
    });
    return {
      ...d,
      win,
      next: nextBestActions({
        type: "deal", status: d.stage, daysSinceActivity: lastActivityFor("deal", d.id),
        daysOpen: daysAgo(d.created_at) ?? 0, stage: d.stage,
      }),
    };
  });
  const atRisk = scoredDeals.filter((d) => d.win.probability < 30 || (lastActivityFor("deal", d.id) ?? 99) > 21);

  // Phase 3: cash-flow forecast — receivables by due window + weighted pipeline.
  const now = Date.now();
  const bucket = (days: number) =>
    (invoices ?? [])
      .filter((i) => i.due_date && new Date(i.due_date).getTime() <= now + days * 86400000)
      .reduce((sum, i) => sum + i.total_paise, 0);
  const cashflow = [
    { label: "Overdue now", amount: (invoices ?? []).filter((i) => i.due_date && new Date(i.due_date).getTime() < now).reduce((s2, i) => s2 + i.total_paise, 0) },
    { label: "Due in 7 days", amount: bucket(7) },
    { label: "Due in 30 days", amount: bucket(30) },
    { label: "Weighted pipeline", amount: forecastPipeline(openDeals).weighted },
  ];
  const hotUntouched = scoredLeads.filter(
    (l) => l.live.score >= 60 && (lastActivityFor("lead", l.id) ?? 99) >= 3
  );
  const churnRisk = (accounts ?? []).filter((a) => {
    const last = lastActivityFor("account", a.id);
    return (last ?? 999) > 60 && (daysAgo(a.created_at) ?? 0) > 60;
  });
  const slaRisk = (openCases ?? []).filter(
    (c) => c.sla_due_at && new Date(c.sla_due_at).getTime() < now + 24 * 3600000
  );
  const forecast = forecastPipeline(openDeals);

  // Duplicate detection: same email/phone, or very similar names.
  const dupes: { a: string; b: string; reason: string }[] = [];
  const all = leads ?? [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const x = all[i];
      const y = all[j];
      if (x.email && y.email && x.email.toLowerCase() === y.email.toLowerCase()) {
        dupes.push({ a: `${x.first_name} ${x.last_name}`, b: `${y.first_name} ${y.last_name}`, reason: "Same email" });
      } else if (x.phone && y.phone && x.phone.replace(/\D/g, "") === y.phone.replace(/\D/g, "")) {
        dupes.push({ a: `${x.first_name} ${x.last_name}`, b: `${y.first_name} ${y.last_name}`, reason: "Same phone" });
      } else if (stringSimilarity(`${x.first_name} ${x.last_name}`, `${y.first_name} ${y.last_name}`) > 0.85) {
        dupes.push({ a: `${x.first_name} ${x.last_name}`, b: `${y.first_name} ${y.last_name}`, reason: "Very similar name" });
      }
      if (dupes.length >= 10) break;
    }
    if (dupes.length >= 10) break;
  }

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <PageHeader
        title="✦ Urbis AI"
        sub="Your own AI, trained on your business — zero external AI calls, every action confirmed by you first."
      />
      <UrbisPanel initial={sp.q ?? ""} />
      <BuildProjects orgId={org.orgId} role={org.role} done={sp.done} error={sp.error} />
      <UrbisExtras orgId={org.orgId} />

      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Hot leads (70+)</p>
          <p className="mt-2 text-3xl font-extrabold text-slate-900">{scoredLeads.filter((l) => l.live.score >= 70).length}</p>
          <p className="mt-1 text-xs text-slate-500">Call these first — they convert fastest.</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Deals at risk</p>
          <p className="mt-2 text-3xl font-extrabold text-red-600">{atRisk.length}</p>
          <p className="mt-1 text-xs text-slate-500">Low win probability or quiet 21+ days.</p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Weighted forecast</p>
          <p className="mt-2 text-3xl font-extrabold text-slate-900">{inrShort(forecast.weighted)}</p>
          <p className="mt-1 text-xs text-slate-500">from {inrShort(forecast.total)} open pipeline.</p>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Top scored leads</h2>
          {scoredLeads.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No open leads yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {scoredLeads.slice(0, 8).map((l) => (
                <li key={l.id}>
                  <Link href={`/dashboard/leads/${l.id}`} className="block rounded-xl bg-slate-50 px-4 py-3 transition hover:bg-indigo-50">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-slate-900">{l.first_name} {l.last_name} <span className="text-slate-500">· {l.company ?? "—"}</span></span>
                      <Badge tone={l.live.score >= 70 ? "red" : l.live.score >= 40 ? "amber" : "slate"}>{l.live.score} · {l.live.band}</Badge>
                    </div>
                    {l.next[0] && <p className="mt-1 text-xs text-indigo-700">→ {l.next[0]}</p>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Deals that need attention</h2>
          {atRisk.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">Nothing at risk — your pipeline is healthy.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {atRisk.slice(0, 8).map((d) => (
                <li key={d.id}>
                  <Link href={`/dashboard/deals/${d.id}`} className="block rounded-xl bg-slate-50 px-4 py-3 transition hover:bg-indigo-50">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-slate-900">{d.title}</span>
                      <Badge tone="red">{d.win.probability}% win</Badge>
                    </div>
                    {d.next[0] && <p className="mt-1 text-xs text-indigo-700">→ {d.next[0]}</p>}
                    {d.win.reasons[0] && <p className="mt-0.5 text-xs text-slate-500">{d.win.reasons.join(" · ")}</p>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Possible duplicates</h2>
        <p className="mt-1 text-xs text-slate-500">Same email/phone or near-identical names — merge them before they split your pipeline.</p>
        {dupes.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">No duplicates found. Clean data, clean pipeline.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {dupes.map((d, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 px-4 py-3 text-sm">
                <span className="font-medium text-slate-900">{d.a}</span>
                <span className="text-slate-400">≈</span>
                <span className="font-medium text-slate-900">{d.b}</span>
                <Badge tone="amber">{d.reason}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Cash-flow forecast</h2>
          <p className="mt-1 text-xs text-slate-500">Receivables by due window, plus probability-weighted pipeline.</p>
          <ul className="mt-4 space-y-2.5">
            {cashflow.map((c) => (
              <li key={c.label} className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 text-sm">
                <span className="font-medium text-slate-700">{c.label}</span>
                <span className="font-bold text-slate-900">{inrShort(c.amount)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500">
            Tip: send payment links from Books for overdue invoices — paid links mark themselves paid.
          </p>
        </Card>

        <Card className="p-5">
          <h2 className="font-semibold text-slate-900">Needs attention now</h2>
          <ul className="mt-4 space-y-2.5 text-sm">
            <li className="rounded-xl bg-red-50 px-4 py-3">
              <b>{hotUntouched.length} hot leads untouched</b> for 3+ days
              {hotUntouched.length > 0 && (
                <span className="block text-xs text-slate-600">
                  Start with {hotUntouched[0].first_name} {hotUntouched[0].last_name} (score {hotUntouched[0].live.score}).
                </span>
              )}
            </li>
            <li className="rounded-xl bg-amber-50 px-4 py-3">
              <b>{churnRisk.length} accounts quiet</b> for 60+ days — churn risk.
              {churnRisk.length > 0 && (
                <span className="block text-xs text-slate-600">Quietest: {churnRisk[0].name}.</span>
              )}
            </li>
            <li className="rounded-xl bg-indigo-50 px-4 py-3">
              <b>{slaRisk.length} tickets</b> breach SLA within 24 hours.
              {slaRisk.length > 0 && (
                <span className="block text-xs text-slate-600">First: {slaRisk[0].subject}.</span>
              )}
            </li>
            <li className="rounded-xl bg-slate-50 px-4 py-3">
              <b>{atRisk.length} deals at risk</b> — low win probability or 21+ days silent.
            </li>
          </ul>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">How the engine works</h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Lead score = source quality (referral 25, website 15…) + profile completeness
          (email/phone/company, up to 30) + status (qualified +20) + recent activity
          (active in 2 days +15) − staleness penalties. Win probability starts at the
          stage default and adjusts for activity recency, deal age, passed close dates
          and linked records. All formulas live in <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">src/lib/ai-engine.ts</code> —
          read them, audit them, tune them.
        </p>
      </Card>
    </div>
  );
}

const PROJECT_STATUS_TONE: Record<ProjectStatus, "slate" | "green" | "amber" | "red" | "indigo" | "cyan"> = {
  idea: "slate", planning: "indigo", building: "cyan", needs_review: "amber",
  testing: "amber", published: "green", paused: "slate", failed: "red", archived: "slate",
};

/**
 * Build projects — the one-AI home for project-based building (formerly
 * the separate Studio list). Every website, form or app keeps its brief,
 * chat history and versions in one place, so you can continue days later.
 * Project detail still lives at /dashboard/studio/<id>.
 */
async function BuildProjects({ orgId, role, done, error: bannerError }: {
  orgId: string; role: OrgRole; done?: string; error?: string;
}) {
  const supabase = await createClient();
  let result = await listProjects(supabase, orgId);
  // Post-migration schema-cache lag: retry once before alarming (Pages pattern).
  if (!result.ok && classifyStudioError(result.error) === "migration_missing") {
    await new Promise((r) => setTimeout(r, 1200));
    result = await listProjects(supabase, orgId);
  }
  const projects = result.ok ? result.data : [];
  const error = result.ok ? null : result.error;
  const missing = error && classifyStudioError(error) === "migration_missing";
  const provider = providerState();
  const editable = canManage(role);

  return (
    <section id="projects" aria-label="Build projects" className="scroll-mt-6 space-y-4">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Build projects</h2>
        <p className="mt-1 text-sm text-slate-500">
          Project-based building with Urbis — every website, form or app keeps its
          brief, chat history and versions in one place, so you can continue days later.
        </p>
      </div>
      <DoneErrorBanner done={done} error={bannerError} />
      {missing && (
        <Card>
          <p className="text-sm text-amber-800">
            Build project tables not found yet. If you just applied migration{" "}
            <b>{STUDIO_MIGRATION_FILE}</b>, wait ~30 seconds and refresh
            (Supabase schema cache). If you have not applied it, paste it in
            the Supabase SQL editor once. Everything else keeps working.
          </p>
        </Card>
      )}
      {error && !missing && (
        <Card>
          <p className="text-sm text-red-800">
            Build projects could not load: {error.message}
            {error.code ? ` (${error.code})` : ""}. This is not a missing
            migration — send this message to support/your admin.
          </p>
        </Card>
      )}

      {editable ? (
        <Card>
          <form action={createStudioProject} className="space-y-3">
            <label className="block text-sm font-medium text-slate-800" htmlFor="project-brief">
              Build project — saved with history &amp; versions
            </label>
            <p className="text-xs text-slate-500">
              Describe a website, form or app. Unlike Quick ask above, this
              keeps the brief, chat and every version so you can plan,
              build, review and publish step by step.
            </p>
            <textarea
              id="project-brief"
              name="brief"
              rows={3}
              required
              minLength={3}
              placeholder="e.g. Website for my salon with services, prices and online booking"
              className="w-full rounded-xl border border-slate-200 px-4 py-2.5 text-sm"
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                name="type"
                defaultValue=""
                className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                aria-label="Project type"
              >
                <option value="">Auto-detect type</option>
                {PROJECT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace("_", " ")}
                  </option>
                ))}
              </select>
              <button className="rounded-xl bg-emerald-900 px-5 py-2.5 text-sm font-semibold text-yellow-200">
                + Create project
              </button>
              <span className="text-xs text-slate-500">
                Creates the project and opens it — then generate a plan, review it, build the draft and publish.
              </span>
            </div>
          </form>
        </Card>
      ) : (
        <Card>
          <p className="text-sm text-slate-600">
            You can view build projects in this workspace. Creating or editing
            projects needs an owner, admin or manager role.
          </p>
        </Card>
      )}

      <details className="rounded-2xl border border-[#e7dfd0] bg-[#fffdf7] px-4 py-2.5 text-xs text-slate-500">
        <summary className="cursor-pointer font-medium text-slate-600">
          AI provider: {provider.active === "local" ? provider.local.label : provider.external.label}
          {" · "}
          {provider.active === "local" ? provider.local.costNote : provider.external.costNote}
        </summary>
        {!provider.external.configured && (
          <p className="mt-1.5">{provider.external.setupHint}</p>
        )}
      </details>

      {!projects.length && !error ? (
        <EmptyState
          icon="✦"
          title="No build projects yet"
          sub="Describe a website, form or app above — its brief and conversation will be saved here so you can continue any time."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <Card key={p.id}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-slate-900">{p.name}</h3>
                <Badge tone={PROJECT_STATUS_TONE[p.status]}>{p.status.replace("_", " ")}</Badge>
              </div>
              <p className="mt-1 line-clamp-2 text-sm text-slate-500">{p.goal ?? "No goal recorded."}</p>
              <p className="mt-2 text-xs text-slate-400">
                {p.type.replace("_", " ")} · updated{" "}
                {new Date(p.updated_at).toLocaleDateString("en-IN", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
                {p.page_id ? " · linked page" : ""}
              </p>
              <div className="mt-4">
                <Link
                  href={`/dashboard/studio/${p.id}`}
                  className="rounded-lg bg-emerald-900 px-3 py-1.5 text-sm font-semibold text-yellow-200"
                >
                  Open project
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

async function UrbisExtras({ orgId }: { orgId: string }) {
  const supabase = await createClient();
  const [suggestions, history] = await Promise.all([
    urbisSuggestions(),
    supabase.from("ai_actions").select("id, prompt, intent, entity, status, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).limit(12)
      .then((r) => r.data ?? [], () => []),
  ]);
  const caps = [
    ["Create", "leads, deals, contacts, accounts, tasks, invoices, tickets, products, employees, appointments"],
    ["Update", "move deal stage, mark task complete, invoice paid, change phone/priority/dates"],
    ["Delete", "any record — with warning card and undo"],
    ["Ask", "overdue invoices, hot leads, pipeline value, open tasks/tickets, search records"],
    ["Generate", "pages (salon/clinic/agency/trader/restaurant), forms, custom modules/apps, workflows"],
    ["Learn", "edit a field before confirming and Urbis remembers it for next time; voice input supported"],
  ];
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">What Urbis can do</h2>
        <ul className="mt-3 space-y-2 text-sm text-slate-600">
          {caps.map(([k, v]) => <li key={k}><b className="text-emerald-900">{k}:</b> {v}</li>)}
        </ul>
        {suggestions.length > 0 && <>
          <h3 className="mt-5 font-semibold text-slate-900">Urbis noticed</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <a key={s.label} href={`/dashboard/ai?q=${encodeURIComponent(s.prompt)}`}
                className="rounded-full border border-yellow-300 bg-yellow-50 px-3 py-1.5 text-xs font-medium">✦ {s.label}</a>
            ))}
          </div></>}
      </Card>
      <Card className="p-5">
        <h2 className="font-semibold text-slate-900">Recent Urbis actions</h2>
        {history.length === 0
          ? <p className="mt-3 text-sm text-slate-500">Nothing yet — try a prompt above. (History needs migration 20261218180000.)</p>
          : <ul className="mt-3 space-y-2 text-sm">
              {history.map((h: { id: string; prompt: string; intent: string; entity: string | null; status: string; created_at: string }) => (
                <li key={h.id} className="flex items-start justify-between gap-3 rounded-xl bg-[#faf6ec] px-3 py-2">
                  <span className="min-w-0"><span className="block truncate font-medium text-slate-800">{h.prompt}</span>
                    <span className="text-xs text-slate-500">{h.intent}{h.entity ? ` · ${h.entity}` : ""} · {fmtDateTime(h.created_at)}</span></span>
                  <Badge tone={h.status === "done" ? "green" : h.status === "failed" ? "red" : "amber"}>{h.status}</Badge>
                </li>))}
            </ul>}
      </Card>
    </div>
  );
}
