/** CRM depth shared constants (pipelines, gating, forecast, playbooks). */

export const REQUIRED_FIELD_OPTIONS = [
  { key: "amount", label: "Deal amount" },
  { key: "expected_close_date", label: "Expected close date" },
  { key: "account", label: "Account" },
  { key: "contact", label: "Contact" },
  { key: "next_step", label: "Next step" },
  { key: "decision_maker", label: "Decision maker" },
  { key: "source", label: "Source" },
] as const;

export const FORECAST_CATEGORIES = [
  { key: "pipeline", label: "Pipeline", tone: "bg-slate-100 text-slate-700", bar: "from-slate-400 to-slate-500" },
  { key: "best_case", label: "Best case", tone: "bg-cyan-50 text-cyan-700", bar: "from-cyan-400 to-sky-500" },
  { key: "most_likely", label: "Most likely", tone: "bg-violet-50 text-violet-700", bar: "from-violet-400 to-purple-500" },
  { key: "commit", label: "Commit", tone: "bg-emerald-50 text-emerald-700", bar: "from-emerald-400 to-teal-500" },
  { key: "closed", label: "Closed", tone: "bg-indigo-50 text-indigo-700", bar: "from-indigo-400 to-indigo-600" },
  { key: "omitted", label: "Omitted", tone: "bg-red-50 text-red-600", bar: "from-red-300 to-red-400" },
] as const;

export function forecastMeta(key: string | null | undefined) {
  return FORECAST_CATEGORIES.find((c) => c.key === key) ?? FORECAST_CATEGORIES[0];
}

export interface PipelineRow {
  id: string; name: string; color: string; is_default: boolean; position: number;
}

export interface StageRow {
  id?: string;
  name: string;
  position?: number;
  probability_default?: number;
  is_closed_won: boolean;
  is_closed_lost: boolean;
  pipeline_id?: string | null;
  required_fields?: string[];
  requires_note?: boolean;
  forecast_category?: string;
  playbook?: string[];
}

export interface ModuleField {
  key: string; label: string; type: string;
  options?: string[]; required?: boolean;
}

/** Pipeline colour -> visible classes (pill dot, hero accent, card header). */
export const PIPELINE_COLOR: Record<string, { dot: string; hero: string; header: string }> = {
  indigo: { dot: "bg-indigo-500", hero: "from-indigo-700 via-indigo-600 to-cyan-500", header: "from-indigo-50 to-cyan-50" },
  emerald: { dot: "bg-emerald-500", hero: "from-emerald-800 via-emerald-600 to-teal-500", header: "from-emerald-50 to-teal-50" },
  cyan: { dot: "bg-cyan-500", hero: "from-cyan-800 via-cyan-600 to-sky-500", header: "from-cyan-50 to-sky-50" },
  violet: { dot: "bg-violet-500", hero: "from-violet-800 via-violet-600 to-fuchsia-500", header: "from-violet-50 to-fuchsia-50" },
  amber: { dot: "bg-amber-500", hero: "from-amber-700 via-amber-600 to-yellow-500", header: "from-amber-50 to-yellow-50" },
  rose: { dot: "bg-rose-500", hero: "from-rose-800 via-rose-600 to-pink-500", header: "from-rose-50 to-pink-50" },
};
export function pipelineColor(color?: string | null) {
  return PIPELINE_COLOR[color ?? "indigo"] ?? PIPELINE_COLOR.indigo;
}
