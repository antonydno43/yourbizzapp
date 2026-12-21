import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canManage, getOrgContext, type OrgRole } from "@/lib/org";
import { Badge, DoneErrorBanner } from "@/components/ui";
import { Icon, type IconName } from "@/components/icons";
import { UrbisConsole, type UrbisConsoleChip } from "@/components/urbis/console";
import { UrbisOrb } from "@/components/urbis/orb";
import { ProjectCreateForm } from "@/components/urbis/project-create";
import { urbisChips, urbisSuggestions } from "../urbis-actions";
import { listProjects } from "@/lib/studio/projects";
import { providerState } from "@/lib/studio/provider";
import {
  classifyStudioError,
  STUDIO_MIGRATION_FILE,
  type ProjectStatus,
  type ProjectType,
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

/**
 * Urbis AI — the one AI surface. Hero prompt console (confirm cards,
 * workspace chips, capabilities), Build projects (merged Studio list),
 * recent actions, then workspace insights. All data logic unchanged;
 * presentation lives in src/components/urbis/*.
 */
export default async function AIPage({ searchParams }: { searchParams: Promise<{ q?: string; done?: string; error?: string }> }) {
  const sp = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const [{ data: leads }, { data: deals }, { data: stages }, { data: activities }, { data: invoices }, { data: accounts }, { data: openCases }, suggestions, workspaceChips, history] = await Promise.all([
    supabase.from("leads").select("*").eq("org_id", org.orgId).neq("status", "converted").order("created_at", { ascending: false }).limit(200),
    supabase.from("deals").select("*").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(200),
    supabase.from("deal_stages").select("name, probability_default, is_closed_won, is_closed_lost").eq("org_id", org.orgId).order("position"),
    supabase.from("activities").select("related_type, related_id, created_at").eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(1000),
      supabase.from("invoices").select("id, number, customer_name, status, total_paise, due_date").eq("org_id", org.orgId).in("status", ["sent", "partially_paid", "overdue"]).limit(500),
    supabase.from("accounts").select("id, name, created_at").eq("org_id", org.orgId).limit(200),
    supabase.from("cases").select("id, subject, status, priority, sla_due_at").eq("org_id", org.orgId).neq("status", "closed").limit(100),
    urbisSuggestions().catch(() => []),
    urbisChips().catch(() => []),
    supabase.from("ai_actions").select("id, prompt, intent, entity, status, created_at")
      .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(12)
      .then((r) => r.data ?? [], () => []),
  ]);

  // Hero chips: proactive "Urbis noticed" signals first, then the regular
  // workspace chips — deduped by prompt, both from this workspace only.
  const chips: UrbisConsoleChip[] = [];
  const seenChips = new Set<string>();
  for (const s of suggestions) {
    const key = s.prompt.toLowerCase();
    if (!seenChips.has(key)) { seenChips.add(key); chips.push({ ...s, noticed: true }); }
  }
  for (const c of workspaceChips) {
    const key = c.prompt.toLowerCase();
    if (!seenChips.has(key)) { seenChips.add(key); chips.push(c); }
  }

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
  const cashflowMax = Math.max(1, ...cashflow.map((c) => c.amount));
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
  const hotLeads = scoredLeads.filter((l) => l.live.score >= 70).length;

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
    <div className="mx-auto w-full max-w-6xl space-y-10 pb-4 sm:space-y-12">
      <UrbisConsole
        title="✦ Urbis AI"
        orgName={org.orgName}
        initial={sp.q ?? ""}
        chips={chips.slice(0, 6)}
      />

      <BuildProjects orgId={org.orgId} role={org.role} done={sp.done} error={sp.error} />

      <RecentActions history={history} />

      {/* ---------- Workspace insights ---------- */}
      <section aria-label="Workspace insights" className="anim-rise-3 space-y-4">
        <SectionHeading
          icon="reports"
          title="Workspace insights"
          sub="Scored live from your own records — tap anything to open it, or ask Urbis above to act on it."
        />

        <div className="grid gap-3 sm:grid-cols-3 sm:gap-4">
          <InsightStat
            icon="activities"
            label="Hot leads (70+)"
            value={String(hotLeads)}
            sub="Call these first — they convert fastest."
            tone="hot"
          />
          <InsightStat
            icon="alert"
            label="Deals at risk"
            value={String(atRisk.length)}
            sub="Low win probability or quiet 21+ days."
            tone={atRisk.length > 0 ? "risk" : "calm"}
          />
          <InsightStat
            icon="trend"
            label="Weighted forecast"
            value={inrShort(forecast.weighted)}
            sub={`from ${inrShort(forecast.total)} open pipeline.`}
            tone="calm"
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Top scored leads" icon="leads">
            {scoredLeads.length === 0 ? (
              <EmptyNote text="No open leads yet — ask Urbis to create your first one." />
            ) : (
              <ul className="space-y-2">
                {scoredLeads.slice(0, 8).map((l) => (
                  <li key={l.id}>
                    <Link
                      href={`/dashboard/leads/${l.id}`}
                      className="block rounded-2xl bg-[#faf6ec] px-4 py-3 ring-1 ring-transparent transition hover:bg-[#eef6ee] hover:ring-[#b9dfc2]"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate text-sm font-semibold text-[#1b1c19]">
                          {l.first_name} {l.last_name}{" "}
                          <span className="font-normal text-[#7d7260]">· {l.company ?? "—"}</span>
                        </span>
                        <Badge tone={l.live.score >= 70 ? "red" : l.live.score >= 40 ? "amber" : "slate"}>
                          {l.live.score} · {l.live.band}
                        </Badge>
                      </div>
                      <ScoreBar
                        value={l.live.score}
                        className={l.live.score >= 70 ? "bg-red-500" : l.live.score >= 40 ? "bg-amber-500" : "bg-[#a89a7d]"}
                      />
                      {l.next[0] && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-[#12572f]">
                          <Icon name="arrow" className="h-3 w-3" /> {l.next[0]}
                        </p>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Deals that need attention" icon="deals">
            {atRisk.length === 0 ? (
              <EmptyNote text="Nothing at risk — your pipeline is healthy." good />
            ) : (
              <ul className="space-y-2">
                {atRisk.slice(0, 8).map((d) => (
                  <li key={d.id}>
                    <Link
                      href={`/dashboard/deals/${d.id}`}
                      className="block rounded-2xl bg-[#faf6ec] px-4 py-3 ring-1 ring-transparent transition hover:bg-red-50 hover:ring-red-200"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate text-sm font-semibold text-[#1b1c19]">{d.title}</span>
                        <Badge tone="red">{d.win.probability}% win</Badge>
                      </div>
                      <ScoreBar value={d.win.probability} className="bg-red-500" />
                      {d.next[0] && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-[#12572f]">
                          <Icon name="arrow" className="h-3 w-3" /> {d.next[0]}
                        </p>
                      )}
                      {d.win.reasons[0] && (
                        <p className="mt-0.5 text-xs text-[#7d7260]">{d.win.reasons.join(" · ")}</p>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <Panel title="Possible duplicates" icon="contacts">
          <p className="-mt-1 text-xs text-[#7d7260]">
            Same email/phone or near-identical names — merge them before they split your pipeline.
          </p>
          {dupes.length === 0 ? (
            <EmptyNote text="No duplicates found. Clean data, clean pipeline." good />
          ) : (
            <ul className="mt-3 space-y-2">
              {dupes.map((d, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-sm ring-1 ring-amber-100">
                  <span className="font-semibold text-[#1b1c19]">{d.a}</span>
                  <span className="text-[#a89a7d]">≈</span>
                  <span className="font-semibold text-[#1b1c19]">{d.b}</span>
                  <Badge tone="amber">{d.reason}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Cash-flow forecast" icon="billing">
            <p className="-mt-1 text-xs text-[#7d7260]">
              Receivables by due window, plus probability-weighted pipeline.
            </p>
            <ul className="mt-4 space-y-3">
              {cashflow.map((c) => (
                <li key={c.label}>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium text-[#453f33]">{c.label}</span>
                    <span className="font-bold text-[#1b1c19]">{inrShort(c.amount)}</span>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#f3ecdc]">
                    <div
                      className={`h-full rounded-full transition-all ${c.label === "Overdue now" && c.amount > 0 ? "bg-red-500" : "bg-gradient-to-r from-[#176b3a] to-[#57a86e]"}`}
                      style={{ width: `${Math.max(c.amount > 0 ? 4 : 0, Math.round((c.amount / cashflowMax) * 100))}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs leading-relaxed text-[#7d7260]">
              Tip: send payment links from Books for overdue invoices — paid links mark themselves paid.
            </p>
          </Panel>

          <Panel title="Needs attention now" icon="bell">
            <ul className="space-y-2.5 text-sm">
              <AttentionRow
                tone="red"
                headline={`${hotUntouched.length} hot leads untouched for 3+ days`}
                detail={hotUntouched.length > 0
                  ? `Start with ${hotUntouched[0].first_name} ${hotUntouched[0].last_name} (score ${hotUntouched[0].live.score}).`
                  : undefined}
              />
              <AttentionRow
                tone="amber"
                headline={`${churnRisk.length} accounts quiet for 60+ days — churn risk`}
                detail={churnRisk.length > 0 ? `Quietest: ${churnRisk[0].name}.` : undefined}
              />
              <AttentionRow
                tone="green"
                headline={`${slaRisk.length} tickets breach SLA within 24 hours`}
                detail={slaRisk.length > 0 ? `First: ${slaRisk[0].subject}.` : undefined}
              />
              <AttentionRow
                tone="cream"
                headline={`${atRisk.length} deals at risk — low win probability or 21+ days silent`}
              />
            </ul>
          </Panel>
        </div>

        <details className="group rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] px-5 py-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-bold text-[#1b1c19] [&::-webkit-details-marker]:hidden">
            <span className="inline-flex items-center gap-2">
              <Icon name="ai" className="h-4 w-4 text-[#176b3a]" /> How the engine works
            </span>
            <Icon name="chevron" className="h-4 w-4 text-[#a89a7d] transition group-open:rotate-180" />
          </summary>
          <p className="mt-3 text-sm leading-relaxed text-[#5d5546]">
            Lead score = source quality (referral 25, website 15…) + profile completeness
            (email/phone/company, up to 30) + status (qualified +20) + recent activity
            (active in 2 days +15) − staleness penalties. Win probability starts at the
            stage default and adjusts for activity recency, deal age, passed close dates
            and linked records. All formulas live in{" "}
            <code className="rounded-md bg-[#f3ecdc] px-1.5 py-0.5 text-xs">src/lib/ai-engine.ts</code>{" "}
            — read them, audit them, tune them. Urbis itself is your own engine: it
            composes from your words and your workspace data, clarifies instead of
            guessing, and never calls an external AI.
          </p>
        </details>
      </section>
    </div>
  );
}

/* ============================ shared bits ============================ */

function SectionHeading({ icon, title, sub }: { icon: IconName; title: string; sub: string }) {
  return (
    <div className="flex items-start gap-3 px-1">
      <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#0b3820] text-[#ffd964]">
        <Icon name={icon} className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <h2 className="text-lg font-bold tracking-tight text-[#1b1c19] sm:text-xl">{title}</h2>
        <p className="mt-0.5 text-sm leading-relaxed text-[#7d7260]">{sub}</p>
      </div>
    </div>
  );
}

function Panel({ title, icon, children }: { title: string; icon: IconName; children: React.ReactNode }) {
  return (
    <div className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 shadow-[0_1px_2px_rgba(27,28,25,0.04)] sm:p-5">
      <h3 className="mb-3 flex items-center gap-2 font-bold text-[#1b1c19]">
        <Icon name={icon} className="h-[18px] w-[18px] text-[#176b3a]" /> {title}
      </h3>
      {children}
    </div>
  );
}

function EmptyNote({ text, good = false }: { text: string; good?: boolean }) {
  return (
    <p className={`mt-1 flex items-center gap-2 rounded-2xl px-4 py-3 text-sm ${good ? "bg-[#eef6ee] font-medium text-[#12572f]" : "bg-[#faf6ec] text-[#7d7260]"}`}>
      {good && <Icon name="check" className="h-4 w-4 shrink-0" />}
      {text}
    </p>
  );
}

function ScoreBar({ value, className }: { value: number; className: string }) {
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#f3ecdc]" aria-hidden>
      <div
        className={`h-full rounded-full ${className}`}
        style={{ width: `${Math.min(100, Math.max(2, value))}%` }}
      />
    </div>
  );
}

function InsightStat({
  icon, label, value, sub, tone,
}: {
  icon: IconName; label: string; value: string; sub: string;
  tone: "hot" | "risk" | "calm";
}) {
  const tones = {
    hot: "bg-[#ffd964]/25 text-[#7a5b00]",
    risk: "bg-red-50 text-red-700",
    calm: "bg-[#eef6ee] text-[#12572f]",
  } as const;
  return (
    <div className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-5 shadow-[0_1px_2px_rgba(27,28,25,0.04)] transition hover:-translate-y-0.5 hover:shadow-[0_14px_34px_-18px_rgba(11,56,32,0.4)]">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-[0.12em] text-[#7d7260]">{label}</p>
        <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${tones[tone]}`}>
          <Icon name={icon} className="h-4 w-4" />
        </span>
      </div>
      <p className={`mt-2 text-3xl font-extrabold tracking-tight ${tone === "risk" ? "text-red-600" : "text-[#1b1c19]"}`}>
        {value}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-[#7d7260]">{sub}</p>
    </div>
  );
}

function AttentionRow({
  tone, headline, detail,
}: {
  tone: "red" | "amber" | "green" | "cream"; headline: string; detail?: string;
}) {
  const tones = {
    red: "bg-red-50 ring-red-100",
    amber: "bg-amber-50 ring-amber-100",
    green: "bg-[#eef6ee] ring-[#dcefe0]",
    cream: "bg-[#faf6ec] ring-[#e7dfd0]",
  } as const;
  const dots = {
    red: "bg-red-500", amber: "bg-amber-500", green: "bg-[#176b3a]", cream: "bg-[#a89a7d]",
  } as const;
  return (
    <li className={`flex items-start gap-2.5 rounded-2xl px-4 py-3 ring-1 ${tones[tone]}`}>
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dots[tone]}`} aria-hidden />
      <span className="min-w-0">
        <b className="font-semibold text-[#1b1c19]">{headline}</b>
        {detail && <span className="block truncate text-xs text-[#5d5546]">{detail}</span>}
      </span>
    </li>
  );
}

/* ============================ build projects ============================ */

const PROJECT_STATUS_TONE: Record<ProjectStatus, "slate" | "green" | "amber" | "red" | "indigo" | "cyan"> = {
  idea: "slate", planning: "indigo", building: "cyan", needs_review: "amber",
  testing: "amber", published: "green", paused: "slate", failed: "red", archived: "slate",
};

const PROJECT_TYPE_ICON: Record<ProjectType, IconName> = {
  website: "globe", form: "edit", custom_app: "grid",
  workflow: "automation", dashboard: "reports", mixed: "sparkles",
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
    <section id="projects" aria-label="Build projects" className="anim-rise-1 scroll-mt-6 space-y-4">
      <SectionHeading
        icon="sparkles"
        title="Build projects"
        sub="Project-based building with Urbis — every website, form or app keeps its brief, chat history and versions in one place, so you can continue days later."
      />
      <DoneErrorBanner done={done} error={bannerError} />
      {missing && (
        <div role="alert" className="flex items-start gap-2.5 rounded-3xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm leading-relaxed text-amber-900">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Build project tables not found yet. If you just applied migration{" "}
            <b>{STUDIO_MIGRATION_FILE}</b>, wait ~30 seconds and refresh
            (Supabase schema cache). If you have not applied it, paste it in
            the Supabase SQL editor once. Everything else keeps working.
          </p>
        </div>
      )}
      {error && !missing && (
        <div role="alert" className="flex items-start gap-2.5 rounded-3xl border border-red-200 bg-red-50 px-5 py-4 text-sm leading-relaxed text-red-800">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Build projects could not load: {error.message}
            {error.code ? ` (${error.code})` : ""}. This is not a missing
            migration — send this message to support/your admin.
          </p>
        </div>
      )}

      {editable ? (
        <ProjectCreateForm action={createStudioProject} />
      ) : (
        <div className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] px-5 py-4 text-sm text-[#5d5546]">
          You can view build projects in this workspace. Creating or editing
          projects needs an owner, admin or manager role.
        </div>
      )}

      <details className="group rounded-2xl border border-[#e7dfd0] bg-[#fffdf7] px-4 py-2.5 text-xs text-[#7d7260]">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-[#5d5546] [&::-webkit-details-marker]:hidden">
          <span>
            AI provider: {provider.active === "local" ? provider.local.label : provider.external.label}
            {" · "}
            {provider.active === "local" ? provider.local.costNote : provider.external.costNote}
          </span>
          <Icon name="chevron" className="h-3.5 w-3.5 shrink-0 text-[#a89a7d] transition group-open:rotate-180" />
        </summary>
        {!provider.external.configured && (
          <p className="mt-1.5 leading-relaxed">{provider.external.setupHint}</p>
        )}
      </details>

      {!projects.length && !error ? (
        <div className="flex flex-col items-center rounded-3xl border border-dashed border-[#d8cdb6] bg-[#fffdf7]/60 px-6 py-12 text-center">
          <UrbisOrb size={52} idSuffix="empty-projects" halo />
          <h3 className="mt-4 font-bold text-[#1b1c19]">No build projects yet</h3>
          <p className="mt-1 max-w-sm text-sm leading-relaxed text-[#7d7260]">
            Describe a website, form or app above — its brief and conversation
            will be saved here so you can continue any time.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
          {projects.map((p) => (
            <article
              key={p.id}
              className="group flex flex-col rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-5 shadow-[0_1px_2px_rgba(27,28,25,0.04)] transition duration-200 hover:-translate-y-0.5 hover:border-[#b9dfc2] hover:shadow-[0_16px_38px_-18px_rgba(11,56,32,0.45)]"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#eef6ee] text-[#12572f] ring-1 ring-[#dcefe0] transition group-hover:bg-[#0b3820] group-hover:text-[#ffd964]">
                  <Icon name={PROJECT_TYPE_ICON[p.type]} className="h-5 w-5" />
                </span>
                <Badge tone={PROJECT_STATUS_TONE[p.status]}>{p.status.replace("_", " ")}</Badge>
              </div>
              <h3 className="mt-3 font-bold leading-snug text-[#1b1c19]">{p.name}</h3>
              <p className="mt-1 line-clamp-2 flex-1 text-sm leading-relaxed text-[#7d7260]">
                {p.goal ?? "No goal recorded."}
              </p>
              <p className="mt-3 text-xs capitalize text-[#a89a7d]">
                {p.type.replace("_", " ")} · updated{" "}
                {new Date(p.updated_at).toLocaleDateString("en-IN", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
                {p.page_id ? " · linked page" : ""}
              </p>
              <Link
                href={`/dashboard/studio/${p.id}`}
                className="mt-4 inline-flex items-center justify-center gap-1.5 rounded-full bg-[#0b3820] px-4 py-2 text-sm font-bold text-[#ffd964] transition hover:bg-[#12572f] active:scale-[0.98]"
              >
                Open project <Icon name="arrow" className="h-3.5 w-3.5" />
              </Link>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

/* ============================ recent actions ============================ */

interface HistoryRow {
  id: string; prompt: string; intent: string;
  entity: string | null; status: string; created_at: string;
}

function RecentActions({ history }: { history: HistoryRow[] }) {
  return (
    <section aria-label="Recent Urbis actions" className="anim-rise-2 space-y-4">
      <SectionHeading
        icon="clock"
        title="Recent Urbis actions"
        sub="Everything Urbis proposed, confirmed or completed in this workspace. Tap one to load it back into the prompt box."
      />
      {history.length === 0 ? (
        <div className="flex flex-col items-center rounded-3xl border border-dashed border-[#d8cdb6] bg-[#fffdf7]/60 px-6 py-10 text-center">
          <UrbisOrb size={44} idSuffix="empty-history" />
          <h3 className="mt-3 font-bold text-[#1b1c19]">Nothing yet</h3>
          <p className="mt-1 max-w-sm text-sm leading-relaxed text-[#7d7260]">
            Ask Urbis above — every action lands here with its status.
            (History needs migration 20261218180000.)
          </p>
        </div>
      ) : (
        <ol className="relative space-y-2 before:absolute before:bottom-3 before:left-[15px] before:top-3 before:w-px before:bg-[#e7dfd0] sm:before:left-[19px]">
          {history.map((h) => {
            const dot =
              h.status === "done" ? "bg-[#176b3a]" :
              h.status === "failed" ? "bg-red-500" : "bg-amber-500";
            return (
              <li key={h.id} className="relative pl-10 sm:pl-12">
                <span
                  className={`absolute left-[11px] top-4 h-2.5 w-2.5 rounded-full ring-4 ring-[#faf6ec] sm:left-[15px] ${dot}`}
                  aria-hidden
                />
                <a
                  href={`/dashboard/ai?q=${encodeURIComponent(h.prompt)}`}
                  title="Load into the prompt box"
                  className="group flex items-start justify-between gap-3 rounded-2xl border border-[#e7dfd0] bg-[#fffdf7] px-4 py-3 shadow-[0_1px_2px_rgba(27,28,25,0.04)] transition hover:border-[#b9dfc2] hover:bg-[#eef6ee]/60"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-[#1b1c19]">
                      {h.prompt}
                    </span>
                    <span className="mt-0.5 block text-xs capitalize text-[#7d7260]">
                      {h.intent}{h.entity ? ` · ${h.entity}` : ""} · {fmtDateTime(h.created_at)}
                      <span className="ml-2 font-semibold normal-case text-[#12572f] opacity-0 transition group-hover:opacity-100">
                        Ask again →
                      </span>
                    </span>
                  </span>
                  <Badge tone={h.status === "done" ? "green" : h.status === "failed" ? "red" : "amber"}>
                    {h.status}
                  </Badge>
                </a>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
