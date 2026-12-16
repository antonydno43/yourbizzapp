/** Desk depth shared constants. */

export const TICKET_TYPES = [
  { key: "question", label: "Question", icon: "❓" },
  { key: "problem", label: "Problem", icon: "🛠" },
  { key: "incident", label: "Incident", icon: "🚨" },
  { key: "task", label: "Task", icon: "✅" },
  { key: "refund", label: "Refund", icon: "↩️" },
  { key: "feature_request", label: "Feature request", icon: "💡" },
] as const;

export const CHANNELS = [
  { key: "manual", label: "Manual", icon: "✍️" },
  { key: "email", label: "Email", icon: "✉️" },
  { key: "whatsapp", label: "WhatsApp", icon: "💬" },
  { key: "phone", label: "Phone", icon: "📞" },
  { key: "web", label: "Web form", icon: "🌐" },
  { key: "portal", label: "Portal", icon: "👤" },
] as const;

export const STATUSES = [
  { key: "open", label: "Open", tone: "bg-red-50 text-red-700" },
  { key: "in_progress", label: "In progress", tone: "bg-amber-50 text-amber-700" },
  { key: "waiting", label: "Waiting on customer", tone: "bg-violet-50 text-violet-700" },
  { key: "resolved", label: "Resolved", tone: "bg-emerald-50 text-emerald-700" },
  { key: "closed", label: "Closed", tone: "bg-slate-100 text-slate-600" },
] as const;

export function typeMeta(key: string | null | undefined) {
  return TICKET_TYPES.find((t) => t.key === key) ?? TICKET_TYPES[0];
}
export function channelMeta(key: string | null | undefined) {
  return CHANNELS.find((c) => c.key === key) ?? CHANNELS[0];
}
export function statusMeta(key: string | null | undefined) {
  return STATUSES.find((s) => s.key === key) ?? STATUSES[0];
}

export const DEFAULT_SLA: Record<string, { frt: number; res: number }> = {
  urgent: { frt: 1, res: 8 },
  high: { frt: 2, res: 24 },
  medium: { frt: 4, res: 48 },
  low: { frt: 8, res: 120 },
};

/** Human SLA countdown: "3h left", "2d overdue", "—". */
export function slaLabel(dueAt: string | null | undefined): {
  text: string; breached: boolean; soon: boolean;
} {
  if (!dueAt) return { text: "No SLA", breached: false, soon: false };
  const ms = new Date(dueAt).getTime() - Date.now();
  const absHours = Math.abs(ms) / 3600000;
  const amount = absHours >= 48
    ? `${Math.round(absHours / 24)}d`
    : absHours >= 1
      ? `${Math.round(absHours)}h`
      : `${Math.max(1, Math.round(Math.abs(ms) / 60000))}m`;
  return ms < 0
    ? { text: `${amount} overdue`, breached: true, soon: false }
    : { text: `${amount} left`, breached: false, soon: ms < 4 * 3600000 };
}
