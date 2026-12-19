import Link from "next/link";
import { Card } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import type { OrgContext } from "@/lib/org";
import { canAccess } from "@/lib/integration/permissions";
import { fetchCustomer360 } from "@/lib/integration/tool-service";
import { fmtDateTime } from "@/lib/utils";

const inr = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/**
 * Customer 360 (Phase 4, §18.11): one authorised cross-app profile —
 * deals, quotes, invoices, tickets, tasks, form submissions and a
 * merged timeline, every entry linking to its source record. Sections
 * the viewer's role cannot see are omitted by fetchCustomer360.
 */
export async function Customer360Card({
  org, kind, id,
}: {
  org: OrgContext;
  kind: "lead" | "contact" | "account";
  id: string;
}) {
  if (!canAccess(org, "crm", "view")) return null;
  const supabase = await createClient();
  const profile = await fetchCustomer360(org, supabase, kind, id)
    .catch(() => null);
  if (!profile) return null;
  const { sections, totals } = profile;
  const stats: [string, string][] = [
    ["Open deals", inr(totals.openDealPaise)],
    ["Invoiced", inr(totals.invoicedPaise)],
    ["Outstanding", inr(totals.outstandingPaise)],
    ["Open tickets", String(totals.openTickets)],
    ["Open tasks", String(totals.openTasks)],
  ];
  const lists: { title: string; items: { label: string; href: string }[] }[] = [
    {
      title: "Deals",
      items: sections.deals.map((d) => ({
        label: `${d.title} · ${d.stage} · ${inr(d.amount_paise)}`, href: d.href,
      })),
    },
    {
      title: "Quotes",
      items: sections.quotes.map((q) => ({ label: `Quote · ${q.status}`, href: q.href })),
    },
    {
      title: "Invoices",
      items: sections.invoices.map((i) => ({
        label: `${i.number} · ${i.status} · ${inr(i.total_paise)}`, href: i.href,
      })),
    },
    {
      title: "Desk tickets",
      items: sections.tickets.map((t) => ({
        label: `${t.subject} · ${t.status}`, href: t.href,
      })),
    },
    {
      title: "Form submissions",
      items: sections.submissions.map((s) => ({ label: "Submission", href: s.href })),
    },
  ].filter((list) => list.items.length > 0);

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Customer 360</h2>
      <p className="mt-1 text-sm text-slate-500">
        {profile.name}
        {profile.company && profile.company !== profile.name
          ? ` · ${profile.company}` : ""}
        {profile.email ? ` · ${profile.email}` : ""}
        {profile.phone ? ` · ${profile.phone}` : ""}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-xl bg-slate-50 p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {label}
            </p>
            <p className="mt-1 text-base font-bold text-slate-900">{value}</p>
          </div>
        ))}
      </div>
      {lists.length > 0 && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {lists.map((list) => (
            <div key={list.title}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                {list.title}
              </h3>
              <ul className="mt-1 space-y-1 text-sm">
                {list.items.slice(0, 6).map((item) => (
                  <li key={item.href + item.label}>
                    <Link href={item.href} className="text-indigo-700 hover:underline">
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {profile.timeline.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Cross-app timeline
          </h3>
          <ul className="mt-2 space-y-2 text-sm">
            {profile.timeline.slice(0, 12).map((entry, i) => (
              <li key={`${entry.at}-${i}`} className="flex flex-wrap gap-x-2">
                <span className="text-slate-400">{fmtDateTime(entry.at)}</span>
                <span className="font-medium text-slate-700">{entry.app}</span>
                <Link href={entry.source.href} className="text-indigo-700 hover:underline">
                  {entry.title}
                </Link>
                {entry.detail && <span className="text-slate-500">{entry.detail}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
