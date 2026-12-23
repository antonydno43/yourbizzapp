import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { Card, Badge } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";
import { buildLifecycleTrace } from "@/lib/crm-lifecycle";

type Row = Record<string, unknown>;

/**
 * Lead → qualify → deal → follow-up → quote → invoice → payment,
 * traceable from the lead, contact or deal page (Phase 2-A).
 * Records are gathered through the canonical FKs (deals.lead_id,
 * quotes.deal_id/contact_id, invoices.quote_id/contact_id,
 * invoice_payments.invoice_id) with the legacy deals.source marker
 * and customer_email as pre-migration fallbacks. Every present
 * stage links to its record; missing stages say so plainly.
 */
export async function LifecycleTraceCard({
  orgId,
  leadId,
  contactId,
  dealId,
}: {
  orgId: string;
  leadId?: string | null;
  contactId?: string | null;
  dealId?: string | null;
}) {
  const supabase = await createClient();
  const one = async (table: string, id?: string | null) => {
    if (!id) return null;
    const { data } = await supabase.from(table).select("*")
      .eq("id", id).eq("org_id", orgId).maybeSingle()
      .then((r) => r, () => ({ data: null }));
    return (data as Row | null) ?? null;
  };

  let deal = await one("deals", dealId);
  let lead = await one("leads", leadId ??
    ((deal?.lead_id as string | undefined) ??
      (typeof deal?.source === "string" && deal.source.startsWith("lead:")
        ? deal.source.slice(5) : null)));
  let contact = await one("contacts", contactId ??
    ((deal?.contact_id as string | undefined) ??
      (lead?.converted_contact_id as string | undefined) ?? null));
  if (!lead && contact) {
    const { data } = await supabase.from("leads").select("*")
      .eq("org_id", orgId).eq("converted_contact_id", contact.id)
      .limit(1).maybeSingle().then((r) => r, () => ({ data: null }));
    lead = (data as Row | null) ?? null;
  }
  if (!contact && lead?.converted_contact_id)
    contact = await one("contacts", lead.converted_contact_id as string);

  // Deals in this chain: the deal itself, deals from the lead
  // (FK or legacy marker), or the contact's deals.
  let deals: Row[] = deal ? [deal] : [];
  if (!deal && (lead || contact)) {
    const filters: string[] = [];
    if (lead) filters.push(`lead_id.eq.${lead.id}`, `source.eq.lead:${lead.id}`);
    if (contact) filters.push(`contact_id.eq.${contact.id}`);
    const { data } = await supabase.from("deals").select("*")
      .eq("org_id", orgId).or(filters.join(","))
      .order("created_at", { ascending: false }).limit(10)
      .then((r) => r, () => ({ data: null }));
    deals = (data as Row[] | null) ?? [];
    if (!deals.length && lead) {
      // Pre-migration: deals.lead_id does not exist yet.
      const retry = await supabase.from("deals").select("*")
        .eq("org_id", orgId).eq("source", `lead:${lead.id}`)
        .order("created_at", { ascending: false }).limit(10)
        .then((r) => r, () => ({ data: null }));
      deals = (retry.data as Row[] | null) ?? [];
    }
    deal = deals[0] ?? null;
  }
  const dealIds = deals.map((d) => String(d.id));

  const relatedPairs: [string, string][] = [
    ...(lead ? [["lead", String(lead.id)] as [string, string]] : []),
    ...(contact ? [["contact", String(contact.id)] as [string, string]] : []),
    ...dealIds.map((id) => ["deal", id] as [string, string]),
  ];
  const followUps: Row[] = [];
  for (const [type, id] of relatedPairs) {
    const { data } = await supabase.from("tasks").select("*")
      .eq("org_id", orgId).eq("related_type", type).eq("related_id", id)
      .order("due_at", { ascending: true }).limit(10)
      .then((r) => r, () => ({ data: null }));
    followUps.push(...(((data as Row[] | null) ?? [])));
  }

  const quoteFilters: string[] = [
    ...dealIds.map((id) => `deal_id.eq.${id}`),
    ...(contact ? [`contact_id.eq.${contact.id}`] : []),
    ...(lead ? [`lead_id.eq.${lead.id}`] : []),
  ];
  let quotes: Row[] = [];
  if (quoteFilters.length) {
    const { data } = await supabase.from("quotes").select("*")
      .eq("org_id", orgId).or(quoteFilters.join(","))
      .order("created_at", { ascending: false }).limit(10)
      .then((r) => r, () => ({ data: null }));
    quotes = (data as Row[] | null) ?? [];
    if (!quotes.length && lead) {
      const retry = await supabase.from("quotes").select("*")
        .eq("org_id", orgId)
        .or([
          ...dealIds.map((id) => `deal_id.eq.${id}`),
          ...(contact ? [`contact_id.eq.${contact.id}`] : []),
          ...(lead.email ? [`customer_email.ilike.${String(lead.email)}`] : []),
        ].join(","))
        .order("created_at", { ascending: false }).limit(10)
        .then((r) => r, () => ({ data: null }));
      quotes = (retry.data as Row[] | null) ?? [];
    }
  }
  const quoteIds = quotes.map((q) => String(q.id));

  const invoiceFilters: string[] = [
    ...quoteIds.map((id) => `quote_id.eq.${id}`),
    ...(contact ? [`contact_id.eq.${contact.id}`] : []),
    ...(lead ? [`lead_id.eq.${lead.id}`] : []),
  ];
  let invoices: Row[] = [];
  if (invoiceFilters.length) {
    const { data } = await supabase.from("invoices").select("*")
      .eq("org_id", orgId).or(invoiceFilters.join(","))
      .order("created_at", { ascending: false }).limit(10)
      .then((r) => r, () => ({ data: null }));
    invoices = (data as Row[] | null) ?? [];
    if (!invoices.length && (lead?.email || contact?.email)) {
      const email = String(contact?.email ?? lead?.email);
      const retry = await supabase.from("invoices").select("*")
        .eq("org_id", orgId).ilike("customer_email", email)
        .order("created_at", { ascending: false }).limit(10)
        .then((r) => r, () => ({ data: null }));
      invoices = (retry.data as Row[] | null) ?? [];
    }
  }

  let payments: Row[] = [];
  if (invoices.length) {
    const { data } = await supabase.from("invoice_payments").select("*")
      .eq("org_id", orgId)
      .in("invoice_id", invoices.map((i) => String(i.id)))
      .order("created_at", { ascending: false }).limit(20)
      .then((r) => r, () => ({ data: null }));
    payments = (data as Row[] | null) ?? [];
  }

  const steps = buildLifecycleTrace({
    lead, contact, deals, followUps, quotes, invoices, payments,
  });
  if (!steps.length) return null;

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Lifecycle — lead to payment</h2>
      <p className="mt-1 text-xs text-slate-500">
        One traceable chain: qualify, deal, follow-up, quote, invoice and
        payment stay linked to this customer.
      </p>
      <ol className="mt-4 space-y-3 border-l-2 border-slate-100 pl-4">
        {steps.map((step) => (
          <li key={step.key} className="relative">
            <span className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${step.done ? "bg-emerald-500" : "bg-slate-300"}`} />
            <p className="text-sm text-slate-800">
              {step.href ? (
                <Link href={step.href} className="font-semibold text-indigo-700 hover:underline">
                  {step.label}
                </Link>
              ) : (
                <span className="font-semibold text-slate-500">{step.label}</span>
              )}{" "}
              <Badge tone={step.done ? "green" : "slate"}>
                {step.done ? "done" : "pending"}
              </Badge>
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {step.detail}
              {step.at ? ` · ${fmtDateTime(step.at)}` : ""}
            </p>
          </li>
        ))}
      </ol>
    </Card>
  );
}
