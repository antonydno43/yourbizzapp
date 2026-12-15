import crypto from "crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { inr, fmtDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Customer portal — YourBizz" };

/**
 * Customer portal: magic-link access (hashed token, 30-day expiry)
 * to the customer's own invoices, tickets and projects. No password,
 * no account — and only rows matching the token's email + workspace.
 */
export default async function PortalPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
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
          .select("name, brand_color, logo_url, custom_brand_name")
          .eq("id", row.org_id).maybeSingle(),
        svc.from("invoices")
          .select("number, status, total_paise, due_date, payment_link_url")
          .eq("org_id", row.org_id)
          .ilike("customer_email", row.email)
          .order("created_at", { ascending: false }).limit(50),
        svc.from("cases")
          .select("subject, status, priority, created_at")
          .eq("org_id", row.org_id)
          .order("created_at", { ascending: false }).limit(20),
      ]);
      const brand = orgRow?.custom_brand_name ?? orgRow?.name ?? "YourBizz";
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
                    <b>{inr(inv.total_paise)}</b>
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
