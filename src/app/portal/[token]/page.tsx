import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { formatMoney, fmtDate } from "@/lib/utils";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customer portal — YourBizz" };

/**
 * Customer portal: magic-link access (hashed token, 30-day expiry)
 * to the customer's own invoices, tickets and projects. No password,
 * no account — and only rows matching the token's email + workspace.
 */
/** Escape LIKE wildcards so an email containing % or _ matches only
 *  itself — ilike is used for case-insensitive email matching, and an
 *  unescaped pattern could match other customers' rows. */
function emailPattern(email: string): string {
  return email.replace(/[\\%_]/g, (c) => `\\${c}`);
}

async function portalRow(token: string) {
  const svc = await createServiceClient();
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const { data: row } = await svc.from("portal_tokens")
    .select("org_id, email, expires_at").eq("token_hash", hash).maybeSingle();
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) return null;
  return { svc, row };
}

async function raiseTicket(token: string, formData: FormData) {
  "use server";
  const ctx = await portalRow(token).catch(() => null);
  if (!ctx) redirect(`/portal/${token}`);
  const subject = String(formData.get("subject") ?? "").trim().slice(0, 200);
  const description = String(formData.get("description") ?? "").trim().slice(0, 2000);
  if (subject) {
    await ctx.svc.from("cases").insert({
      org_id: ctx.row.org_id, subject, description: description || null,
      customer_email: ctx.row.email,
      sla_due_at: new Date(Date.now() + 24 * 3600000).toISOString(),
    }).then(() => undefined, () =>
      ctx.svc.from("cases").insert({
        org_id: ctx.row.org_id, subject, description: description || null,
      }).then(() => undefined, () => undefined));
  }
  redirect(`/portal/${token}?ticket=1`);
}

async function acceptPortalQuote(token: string, quoteId: string) {
  "use server";
  const ctx = await portalRow(token).catch(() => null);
  if (!ctx) redirect(`/portal/${token}`);
  const { data: quote } = await ctx.svc.from("quotes")
    .select("id, status, customer_name, customer_email, total_paise")
    .eq("id", quoteId).eq("org_id", ctx.row.org_id)
    .ilike("customer_email", emailPattern(ctx.row.email)).maybeSingle();
  if (quote && quote.status !== "accepted") {
    await ctx.svc.from("quotes")
      .update({ status: "accepted", accepted_at: new Date().toISOString() })
      .eq("id", quote.id);
    if (quote.total_paise > 0) {
      const { count } = await ctx.svc.from("invoices")
        .select("id", { count: "exact", head: true }).eq("org_id", ctx.row.org_id);
      const tax = Math.round(quote.total_paise * 18 / 118);
      await ctx.svc.from("invoices").insert({
        org_id: ctx.row.org_id, quote_id: quote.id,
        number: `INV-${String((count ?? 0) + 1).padStart(4, "0")}`,
        customer_name: quote.customer_name ?? "Customer",
        customer_email: quote.customer_email, status: "sent",
        subtotal_paise: quote.total_paise - tax, tax_percent: 18,
        tax_paise: tax, total_paise: quote.total_paise,
        due_date: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
      }).then(() => undefined, () => undefined);
    }
  }
  redirect(`/portal/${token}?quote=1`);
}

async function requestCallback(token: string, formData: FormData) {
  "use server";
  const ctx = await portalRow(token).catch(() => null);
  if (!ctx) redirect(`/portal/${token}`);
  const when = String(formData.get("when") ?? "").trim().slice(0, 60);
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 20);
  await ctx.svc.from("tasks").insert({
    org_id: ctx.row.org_id,
    title: `Callback requested by ${ctx.row.email}`,
    description: `Preferred time: ${when || "any"}${phone ? ` · Phone: ${phone}` : ""}`,
    priority: "high", status: "open",
    due_at: new Date(Date.now() + 86400000).toISOString(),
  }).then(() => undefined, () => undefined);
  redirect(`/portal/${token}?callback=1`);
}

export default async function PortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ ticket?: string; quote?: string; callback?: string }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  let content: React.ReactNode = (
    <div className="text-center">
      <h1 className="text-xl font-bold text-slate-900">This portal link has expired</h1>
      <p className="mt-2 text-sm text-slate-500">
        Ask the business to send you a fresh link.
      </p>
    </div>
  );

  try {
    const svc = await createServiceClient();
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const { data: row } = await svc
      .from("portal_tokens")
      .select("org_id, email, expires_at")
      .eq("token_hash", hash)
      .maybeSingle();
    if (row && new Date(row.expires_at).getTime() > Date.now()) {
      const [{ data: orgRow }, { data: invoices }, { data: cases }] = await Promise.all([
        svc.from("organizations")
          .select("name, brand_color, logo_url, custom_brand_name, currency")
          .eq("id", row.org_id).maybeSingle(),
        svc.from("invoices")
          .select("number, status, total_paise, due_date, payment_link_url")
          .eq("org_id", row.org_id)
          .ilike("customer_email", emailPattern(row.email))
          .order("created_at", { ascending: false }).limit(50),
        // P0 privacy: tickets are scoped to THIS customer's email,
        // like invoices/quotes above. Filtering by org alone leaked
        // the workspace's 20 latest ticket subjects to any portal
        // customer (MASTER_AUDIT §2.1). Tickets with no customer
        // email stay staff-only rather than leaking.
        svc.from("cases")
          .select("subject, status, priority, created_at")
          .eq("org_id", row.org_id)
          .ilike("customer_email", emailPattern(row.email))
          .order("created_at", { ascending: false }).limit(20),
      ]);
      const { data: paymentHistory } = await svc.from("invoices")
        .select("number, total_paise, amount_paid_paise, paid_at, status")
        .eq("org_id", row.org_id).ilike("customer_email", emailPattern(row.email))
        .gt("amount_paid_paise", 0)
        .order("paid_at", { ascending: false }).limit(20)
        .then((r) => r, () => ({ data: null }));
      const { data: portalQuotes } = await svc.from("quotes")
        .select("id, status, total_paise, valid_until")
        .eq("org_id", row.org_id).ilike("customer_email", emailPattern(row.email))
        .in("status", ["sent", "accepted"])
        .order("created_at", { ascending: false }).limit(10)
        .then((r) => r, () => ({ data: null }));
      const brand = orgRow?.custom_brand_name ?? orgRow?.name ?? "YourBizz";
      const money = (paise: number) => formatMoney(paise, orgRow?.currency ?? "INR");
      content = (
        <div>
          <div className="flex items-center gap-3">
            {orgRow?.logo_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={orgRow.logo_url} alt="" className="h-10 w-auto" />
            )}
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight" style={{ color: orgRow?.brand_color ?? "#0f172a" }}>
                {brand}
              </h1>
              <p className="text-sm text-slate-500">Customer portal for {row.email}</p>
            </div>
          </div>

          <h2 className="mt-8 font-bold text-slate-900">Your invoices</h2>
          {(invoices ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No invoices yet.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(invoices ?? []).map((inv) => (
                <li key={inv.number} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                  <span>
                    <b>{inv.number}</b>{" "}
                    <span className="text-xs capitalize text-slate-500">
                      {inv.status.replace("_", " ")}{inv.due_date ? ` · due ${fmtDate(inv.due_date)}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-3">
                    <b>{money(inv.total_paise)}</b>
                    {inv.payment_link_url && inv.status !== "paid" && (
                      <a href={inv.payment_link_url} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700">
                        Pay now
                      </a>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {(query.ticket || query.quote || query.callback) && (
            <p className="mt-6 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
              {query.ticket
                ? "Ticket raised — the team will respond soon."
                : query.callback
                  ? "Callback requested — the team will call you."
                  : "Quote accepted — your invoice is below."}
            </p>
          )}
          {(portalQuotes ?? []).length > 0 && (
            <>
              <h2 className="mt-8 font-bold text-slate-900">Your quotes</h2>
              <ul className="mt-3 space-y-2">
                {(portalQuotes ?? []).map((q) => (
                  <li key={q.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                    <span>
                      <b>{money(q.total_paise)}</b>{" "}
                      <span className="text-xs capitalize text-slate-500">
                        {q.status}{q.valid_until ? ` · valid until ${fmtDate(q.valid_until)}` : ""}
                      </span>
                    </span>
                    {q.status === "sent" && (
                      <form action={acceptPortalQuote.bind(null, token, q.id)}>
                        <button className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                          Accept quote
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}

          <h2 className="mt-8 font-bold text-slate-900">Support tickets</h2>
          {(cases ?? []).length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No open tickets.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {(cases ?? []).map((c, i) => (
                <li key={i} className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                  <span className="font-medium text-slate-800">{c.subject}</span>
                  <span className="text-xs capitalize text-slate-500">{c.status.replace("_", " ")}</span>
                </li>
              ))}
            </ul>
          )}
          {(paymentHistory ?? []).length > 0 && (
            <>
              <h2 className="mt-8 font-bold text-slate-900">Payment history</h2>
              <ul className="mt-3 space-y-2">
                {(paymentHistory ?? []).map((pay) => (
                  <li key={pay.number} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                    <span><b>{pay.number}</b>{" "}
                      <span className="text-xs text-slate-500">
                        {pay.paid_at ? `paid ${fmtDate(pay.paid_at)}` : pay.status}
                      </span>
                    </span>
                    <b className="text-emerald-600">{money(pay.amount_paid_paise)}</b>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-400">
                Tip: use your browser&apos;s Print → Save as PDF on any invoice for a PDF copy.
              </p>
            </>
          )}

          <form action={requestCallback.bind(null, token)}
            className="mt-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="font-bold text-slate-900">Book a callback</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <input name="when" placeholder="Preferred time, e.g. Tomorrow 11 AM"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500" />
              <input name="phone" placeholder="Your phone / WhatsApp"
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500" />
            </div>
            <button className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">
              Request callback
            </button>
          </form>

          <p className="mt-6 rounded-2xl border border-indigo-100 bg-indigo-50 px-5 py-4 text-sm text-indigo-900">
            Before raising a ticket, check the{" "}
            <a href="/help" className="font-bold underline">help centre</a>{" "}
            — most questions are answered there in a minute.
          </p>
          <form action={raiseTicket.bind(null, token)}
            className="mt-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="font-bold text-slate-900">Raise a support ticket</h3>
            <input name="subject" required maxLength={200} placeholder="What do you need help with?"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500" />
            <textarea name="description" rows={3} maxLength={2000} placeholder="Details (optional)"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-indigo-500" />
            <button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
              Submit ticket
            </button>
          </form>
          <p className="mt-8 text-center text-xs text-slate-400">
            Powered by {brand === "YourBizz" ? "YourBizz" : `${brand} · YourBizz`}
          </p>
        </div>
      );
    }
  } catch {
    /* fall through to expired message */
  }

  return (
    <main className="min-h-full bg-slate-50 px-4 py-12">
      <div className="mx-auto max-w-2xl">{content}</div>
    </main>
  );
}
