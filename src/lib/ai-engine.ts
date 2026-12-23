/**
 * YourBizz Intelligence — the built-in AI engine.
 *
 * IMPORTANT: this engine runs entirely inside your own backend. It makes
 * ZERO calls to external AI services (no OpenAI, no third-party models).
 * Every score below is a transparent, deterministic rule computed from
 * your own CRM data: source quality, engagement recency, record
 * completeness, pipeline stage, deal age and activity. The formulas are
 * documented here so any result can be explained and audited.
 */

export interface LeadSignals {
  source: string;
  status: string;
  hasEmail: boolean;
  hasPhone: boolean;
  hasCompany: boolean;
  daysSinceCreated: number;
  activityCount: number;
  lastActivityDaysAgo: number | null;
}

export interface ScoreWeights {
  sourcePoints: Record<string, number>;
  qualifiedPoints: number;
  contactedPoints: number;
  hotThreshold: number;
  warmThreshold: number;
}

export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  sourcePoints: {
    referral: 25, event: 20, website: 15, social: 12, advertisement: 10, cold_call: 5, other: 8,
  },
  qualifiedPoints: 20,
  contactedPoints: 10,
  hotThreshold: 70,
  warmThreshold: 40,
};

/** Lead score 0–100. Weights default to the built-in model; a
 *  workspace may override them in Settings (lead_scoring_settings). */
export function scoreLead(
  s: LeadSignals,
  weights: ScoreWeights = DEFAULT_SCORE_WEIGHTS
): { score: number; band: "hot" | "warm" | "cold"; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];

  const sourcePoints = weights.sourcePoints;
  score += sourcePoints[s.source] ?? 8;
  if (s.source === "referral") reasons.push("Referred lead");

  if (s.hasEmail) score += 10;
  if (s.hasPhone) score += 10;
  if (s.hasCompany) score += 10;
  if (s.hasEmail && s.hasPhone && s.hasCompany) reasons.push("Complete contact profile");

  if (s.status === "qualified") { score += weights.qualifiedPoints; reasons.push("Marked qualified"); }
  else if (s.status === "contacted") { score += weights.contactedPoints; }
  else if (s.status === "unqualified") { score -= 20; }

  // Engagement: recent activity is the strongest live signal.
  if (s.lastActivityDaysAgo !== null) {
    if (s.lastActivityDaysAgo <= 2) { score += 15; reasons.push("Active in the last 2 days"); }
    else if (s.lastActivityDaysAgo <= 7) { score += 8; }
    else if (s.lastActivityDaysAgo > 30) { score -= 10; reasons.push("No activity for 30+ days"); }
  }
  score += Math.min(10, s.activityCount * 2);

  // Freshness decay for untouched new leads.
  if (s.status === "new" && s.daysSinceCreated > 14) {
    score -= 10;
    reasons.push("Untouched for 2+ weeks");
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const band = score >= weights.hotThreshold ? "hot" : score >= weights.warmThreshold ? "warm" : "cold";
  return { score, band, reasons };
}

export interface DealSignals {
  stageProbability: number; // stage default probability 0–100
  amountPaise: number;
  daysOpen: number;
  daysSinceActivity: number | null;
  expectedClosePassed: boolean;
  hasContact: boolean;
  hasAccount: boolean;
}

/** Win probability 0–100 for an open deal. */
export function winProbability(s: DealSignals): { probability: number; reasons: string[] } {
  let p = s.stageProbability;
  const reasons: string[] = [];

  if (s.daysSinceActivity === null || s.daysSinceActivity > 21) {
    p -= 15;
    reasons.push("No recent activity");
  } else if (s.daysSinceActivity <= 3) {
    p += 8;
    reasons.push("Recently active");
  }

  // Long-open deals decay.
  if (s.daysOpen > 90) { p -= 10; reasons.push("Open 90+ days"); }
  else if (s.daysOpen > 45) { p -= 5; }

  if (s.expectedClosePassed) { p -= 12; reasons.push("Expected close date passed"); }
  if (!s.hasContact) { p -= 5; reasons.push("No contact linked"); }
  if (!s.hasAccount) { p -= 5; reasons.push("No account linked"); }

  return { probability: Math.max(1, Math.min(99, Math.round(p))), reasons };
}

/** Next-best-action suggestions for a record. */
export function nextBestActions(input: {
  type: "lead" | "deal" | "contact";
  status: string;
  daysSinceActivity: number | null;
  daysOpen: number;
  stage?: string;
}): string[] {
  const actions: string[] = [];
  const idle = input.daysSinceActivity === null || input.daysSinceActivity > 7;

  if (input.type === "lead") {
    if (input.status === "new") actions.push("Call or WhatsApp within 24h — fresh leads convert fastest");
    if (idle) actions.push("Follow up: no activity in 7+ days");
    if (input.status === "contacted") actions.push("Send a tailored quote or case study");
    if (input.status === "qualified") actions.push("Convert to contact + deal before momentum fades");
  }
  if (input.type === "deal") {
    if (idle) actions.push("Re-engage: deal has gone quiet");
    if (input.daysOpen > 60) actions.push("Review stalled deal — update stage or close as lost");
    if (input.stage === "Proposal") actions.push("Send proposal follow-up and confirm decision date");
    if (input.stage === "Negotiation") actions.push("Prepare discount guardrails before the next call");
  }
  if (input.type === "contact" && idle) actions.push("Check in — share something useful, not a pitch");
  return actions.slice(0, 3);
}

/** Normalize a name/email/phone for duplicate detection. */
export function normalizeContactKey(email: string | null, phone: string | null, name: string): string {
  const e = (email ?? "").trim().toLowerCase();
  const p = (phone ?? "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  return [e, p, name.trim().toLowerCase()].filter(Boolean).join("|");
}

/** Simple similarity: 0–1 between two strings (Jaccard on bigrams). */
export function stringSimilarity(a: string, b: string): number {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "");
  const grams = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const ga = grams(norm(a));
  const gb = grams(norm(b));
  if (ga.size === 0 || gb.size === 0) return a === b ? 1 : 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  return inter / (ga.size + gb.size - inter);
}

/** Weighted pipeline forecast for open deals (DB rows: amount_paise). */
export function forecastPipeline(
  deals: { amount_paise: number; probability: number }[]
): { total: number; weighted: number } {
  const total = deals.reduce((s, d) => s + d.amount_paise, 0);
  const weighted = deals.reduce((s, d) => s + Math.round(d.amount_paise * (d.probability / 100)), 0);
  return { total, weighted };
}
