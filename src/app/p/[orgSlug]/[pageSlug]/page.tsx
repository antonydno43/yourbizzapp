import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { createServiceClient, createClient } from "@/lib/supabase/server";
import { resolveDesign, type PageBlock, type PageDesign } from "@/lib/urbis/generate";
import { scoreLead } from "@/lib/ai-engine";
import { cleanText, isValidEmail } from "@/lib/security";
import { rateLimitRequest } from "@/lib/rate-limit";
import {
  ENQUIRY_RATE_LIMIT,
  ENQUIRY_RATE_WINDOW_MS,
  classifyLeadInsertError,
  enquiryErrorMessage,
  enquiryRateKey,
  enquiryRedirectPath,
  validateEnquiry,
} from "@/lib/page-enquiry";
import { redirect } from "next/navigation";

async function loadPage(orgSlug: string, pageSlug: string) {
  let supabase;
  try { supabase = await createServiceClient(); } catch { supabase = await createClient(); }
  const { data: org } = await supabase.from("organizations").select("id, name, slug").eq("slug", orgSlug).maybeSingle();
  if (!org) return null;
  let { data: page } = await supabase.from("pages").select("*")
    .eq("org_id", org.id).eq("slug", pageSlug).eq("is_published", true).is("deleted_at", null).maybeSingle()
    .then((r) => r, () => ({ data: null }));
  if (!page) {
    // Pre Pages-pro migration fallback (no deleted_at column).
    ({ data: page } = await supabase.from("pages").select("*")
      .eq("org_id", org.id).eq("slug", pageSlug).eq("is_published", true).maybeSingle());
  }
  if (!page) return null;
  const [{ data: testimonials }, { data: products }] = await Promise.all([
    supabase.from("testimonials").select("customer_name, quote").eq("org_id", org.id).eq("approved", true).limit(6)
      .then((r) => r, () => ({ data: [] })),
    supabase.from("products").select("name, price_paise, description").eq("org_id", org.id).eq("active", true).limit(12)
      .then((r) => r, () => ({ data: [] })),
  ]);
  return { org, page, testimonials: testimonials ?? [], products: products ?? [] };
}

export async function generateMetadata({ params }: { params: Promise<{ orgSlug: string; pageSlug: string }> }): Promise<Metadata> {
  const { orgSlug, pageSlug } = await params;
  const data = await loadPage(orgSlug, pageSlug);
  if (!data) return { title: "Page not found" };
  const page = data.page as Record<string, unknown>;
  return {
    title: data.page.seo_title || data.page.title,
    description: data.page.seo_description || undefined,
    robots: page.noindex ? { index: false, follow: false } : undefined,
    openGraph: page.social_image_url
      ? { title: data.page.seo_title || data.page.title,
          description: data.page.seo_description || undefined,
          images: [String(page.social_image_url)] }
      : undefined,
  };
}

async function submitEnquiry(orgId: string, pageId: string, back: string, formData: FormData) {
  "use server";
  if (String(formData.get("website") ?? "")) redirect(enquiryRedirectPath(back, "sent")); // honeypot
  // rateLimitRequest returns true when the request is ALLOWED (count <= limit).
  // Fail open if the limiter itself errors — never block a real enquiry on it.
  const allowed = await rateLimitRequest(
    enquiryRateKey(pageId), ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true);
  if (!allowed) redirect(enquiryRedirectPath(back, "rate"));
  const name = cleanText(formData.get("name"), 120);
  const phone = cleanText(formData.get("phone"), 20);
  const email = cleanText(formData.get("email"), 160);
  const message = cleanText(formData.get("message"), 1000);
  if (validateEnquiry({ name, phone, email })) redirect(enquiryRedirectPath(back, "fields"));
  const validEmail = isValidEmail(email) ? email : null;
  try {
    const svc = await createServiceClient();
    const parts = name.split(/\s+/);
    const lead = {
      org_id: orgId, first_name: parts[0], last_name: parts.slice(1).join(" ") || "-",
      phone: phone || null, email: validEmail, source: "website",
      rating: "warm", score: scoreLead({ source: "website", status: "new", hasEmail: !!validEmail, hasPhone: !!phone,
        hasCompany: false, daysSinceCreated: 0, activityCount: 0, lastActivityDaysAgo: 0 }).score,
      ...(message ? { company: message.slice(0, 120) } : {}),
    };
    // Attribute the lead to this page; if leads.page_id is not migrated yet,
    // retry without it rather than losing the enquiry.
    let { error } = await svc.from("leads").insert({ ...lead, page_id: pageId });
    if (classifyLeadInsertError(error) === "missing-page-id") {
      ({ error } = await svc.from("leads").insert(lead));
    }
    const kind = classifyLeadInsertError(error);
    if (kind === "duplicate") {
      // Same email already a lead for this org (unique index): the enquiry
      // counts as received. Best-effort refresh of phone/message on the
      // existing lead so the new enquiry details are not lost.
      if (validEmail) {
        const patch: Record<string, string> = { updated_at: new Date().toISOString() };
        if (phone) patch.phone = phone;
        if (message) patch.company = message.slice(0, 120);
        await svc.from("leads").update(patch).eq("org_id", orgId)
          .ilike("email", validEmail.replace(/[%_\\]/g, "\\$&"))
          .then(() => undefined, () => undefined);
      }
    } else if (kind) {
      redirect(enquiryRedirectPath(back, "unavailable"));
    }
  } catch (err) {
    // redirect() throws NEXT_REDIRECT — let it through; anything else is a
    // real failure (e.g. service client unavailable).
    if (err && typeof err === "object" && "digest" in err &&
        String((err as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")) throw err;
    redirect(enquiryRedirectPath(back, "unavailable"));
  }
  redirect(enquiryRedirectPath(back, "sent"));
}

export default async function PublicPage({ params, searchParams }: {
  params: Promise<{ orgSlug: string; pageSlug: string }>;
  searchParams: Promise<{ sent?: string; error?: string }>;
}) {
  const { orgSlug, pageSlug } = await params;
  const sp = await searchParams;
  const data = await loadPage(orgSlug, pageSlug);
  if (!data) notFound();
  const { org, page, testimonials, products } = data;
  const theme = resolveDesign(page.theme, (page as Record<string, unknown>).design as PageDesign | null);
  const blocks = ((page.blocks ?? []) as PageBlock[]).filter((b) => !b.hidden);
  // Best-effort view count (Pages-pro migration); never blocks rendering.
  try {
    const svc = await createServiceClient();
    await svc.rpc("increment_page_view", { p_org_id: org.id, p_slug: pageSlug });
  } catch { /* pre-migration */ }
  const back = `/p/${orgSlug}/${pageSlug}`;
  const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
  const errorMessage = enquiryErrorMessage(sp.error);
  const hasEnquiryForm = blocks.some((b) => b.type === "form" && !b.formSlug && !(page as Record<string, unknown>).connected_form_slug);
  // Shown at the form (the #enquire anchor target); at the top only when the
  // page has no inline enquiry form to anchor to.
  const enquiryBanner = sp.sent ? (
    <p role="status" className="my-6 rounded-2xl bg-emerald-900 px-5 py-3 text-center font-medium text-yellow-200">✓ Thanks! We received your enquiry and will contact you shortly.</p>
  ) : errorMessage ? (
    <p role="alert" className="my-6 rounded-2xl bg-red-100 px-5 py-3 text-center font-medium text-red-800">{errorMessage}</p>
  ) : null;
  return (
    <main style={{ background: theme.bg, color: theme.text, fontFamily: theme.bodyFont }} className="min-h-dvh">
      <div className="mx-auto max-w-5xl px-5 py-10 sm:py-16">
        {!hasEnquiryForm && enquiryBanner}
        {(sp.sent || sp.error) && (
          // Strip ?sent/?error from the URL once shown, so a refresh or a
          // shared link does not reshow a stale banner. Keeps #enquire.
          <script dangerouslySetInnerHTML={{ __html:
            "history.replaceState(null,'',location.pathname+location.hash)" }} />
        )}
        <div className="space-y-14">
          {blocks.map((b) => {
            const items = (b.items as Record<string, unknown>[]) ?? [];
            const wrapCls = `${b.align === "center" ? "text-center [&_h2]:text-center" : b.align === "right" ? "text-right" : ""} ${b.bg && b.bg !== "none" ? "rounded-3xl p-6 sm:p-8" : ""}`;
            const wrapStyle = b.bg === "surface" ? { background: theme.surface } : b.bg === "accent" ? { background: theme.accent } : undefined;
            const inner = (() => {
            switch (b.type) {
              case "hero": return (
                <section key={b.id} className="text-center">
                  <h1 className="text-4xl font-bold tracking-tight sm:text-6xl">{String(b.heading ?? page.title)}</h1>
                  {b.sub ? <p className="mx-auto mt-4 max-w-2xl text-lg" style={{ color: theme.muted }}>{String(b.sub)}</p> : null}
                  <a href="#enquire" className="mt-7 inline-block rounded-full px-7 py-3.5 font-semibold shadow"
                    style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>{String(b.cta ?? "Enquire now")}</a>
                </section>);
              case "about": return (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "About")}</h2>
                  <p className="mt-3 leading-relaxed" style={{ color: theme.muted }}>{String(b.text ?? "")}</p></section>);
              case "services": return (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "Services")}</h2>
                  <div className="mt-5 grid gap-4 sm:grid-cols-2">
                    {items.map((it, i) => (
                      <div key={i} className="flex items-center justify-between rounded-2xl p-5" style={{ background: theme.surface }}>
                        <span className="font-medium">{String(it.name)}</span>
                        {Number(it.price) > 0 && <span className="font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
                      </div>))}
                  </div></section>);
              case "pricing": return (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "Pricing")}</h2>
                  <div className="mt-5 grid gap-4 sm:grid-cols-3">
                    {items.map((it, i) => (
                      <div key={i} className="rounded-3xl p-6 text-center shadow-sm" style={{ background: theme.surface }}>
                        <p className="font-semibold">{String(it.name)}</p>
                        <p className="mt-2 text-3xl font-bold">{inr(Number(it.price ?? 0))}</p>
                        <a href="#enquire" className="mt-4 inline-block rounded-full px-5 py-2 text-sm font-semibold"
                          style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>Choose</a>
                      </div>))}
                  </div></section>);
              case "gallery": return (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "Gallery")}</h2>
                  <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {((b.images as string[]) ?? []).map((src, i) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={i} src={src} alt="" className="aspect-square w-full rounded-2xl object-cover" loading="lazy" />))}
                  </div></section>);
              case "testimonials": return testimonials.length ? (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "What customers say")}</h2>
                  <div className="mt-5 grid gap-4 sm:grid-cols-2">
                    {testimonials.map((t, i) => (
                      <blockquote key={i} className="rounded-2xl p-5" style={{ background: theme.surface }}>
                        <p>“{t.quote}”</p><footer className="mt-2 text-sm font-semibold">— {t.customer_name}</footer>
                      </blockquote>))}
                  </div></section>) : null;
              case "faq": return (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "FAQs")}</h2>
                  <div className="mt-4 space-y-3">
                    {items.map((it, i) => (
                      <details key={i} className="rounded-2xl p-4" style={{ background: theme.surface }}>
                        <summary className="cursor-pointer font-medium">{String(it.q)}</summary>
                        <p className="mt-2" style={{ color: theme.muted }}>{String(it.a)}</p>
                      </details>))}
                  </div></section>);
              case "products": return products.length ? (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "Products")}</h2>
                  <div className="mt-5 grid gap-4 sm:grid-cols-3">
                    {products.map((p, i) => (
                      <div key={i} className="rounded-2xl p-5" style={{ background: theme.surface }}>
                        <p className="font-semibold">{p.name}</p>
                        {p.description && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{p.description}</p>}
                        <p className="mt-2 font-bold">{inr(Math.round(p.price_paise / 100))}</p>
                      </div>))}
                  </div></section>) : null;
              case "form": return (
                <section key={b.id} id="enquire" className="rounded-3xl p-6 sm:p-8" style={{ background: theme.surface }}>
                  <h2 className="text-2xl font-bold">{String(b.heading ?? "Send an enquiry")}</h2>
                  {!b.formSlug && !(page as Record<string, unknown>).connected_form_slug && enquiryBanner}
                  {(b.formSlug || (page as Record<string, unknown>).connected_form_slug) ? (
                    <p className="mt-3"><a className="font-semibold underline" href={`/f/${String(b.formSlug || (page as Record<string, unknown>).connected_form_slug)}`}>Open the enquiry form →</a></p>
                  ) : (
                    <form action={submitEnquiry.bind(null, org.id, String(page.id), back)} className="mt-5 grid gap-3 sm:grid-cols-2">
                      <input name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden />
                      <input name="name" required placeholder="Your name" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <input name="phone" placeholder="Phone / WhatsApp" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <input name="email" type="email" placeholder="Email" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <input name="message" placeholder="What do you need?" className="rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900" />
                      <button className="rounded-full px-6 py-3 font-semibold sm:col-span-2" style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
                        Send enquiry</button>
                    </form>)}
                </section>);
              case "contact": return (
                <section key={b.id}><h2 className="text-2xl font-bold">{String(b.heading ?? "Contact")}</h2>
                  <div className="mt-3 space-y-1" style={{ color: theme.muted }}>
                    {b.phone ? <p>📞 {String(b.phone)}</p> : null}
                    {b.email ? <p>✉️ {String(b.email)}</p> : null}
                    {b.address ? <p>📍 {String(b.address)}</p> : null}
                  </div></section>);
              case "cta": return (
                <section key={b.id} className="rounded-3xl p-8 text-center" style={{ background: theme.primary, color: theme.accent }}>
                  <h2 className="text-2xl font-bold">{String(b.heading ?? "Ready to start?")}</h2>
                  {b.sub ? <p className="mt-2 opacity-90">{String(b.sub)}</p> : null}
                  <a href="#enquire" className="mt-5 inline-block rounded-full bg-white px-6 py-3 font-semibold text-emerald-950">{String(b.cta ?? "Enquire")}</a>
                </section>);
              case "whatsapp": return b.phone ? (
                <a key={b.id} href={`https://wa.me/${String(b.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                  className="fixed bottom-5 right-5 z-40 rounded-full bg-[#25D366] px-5 py-3 font-semibold text-white shadow-xl">
                  💬 WhatsApp</a>) : null;
              case "footer": return (
                <footer key={b.id} className="border-t border-black/10 pt-6 text-center text-sm" style={{ color: theme.muted }}>
                  {String(b.text ?? `© ${org.name}`)} · Powered by YourBizz</footer>);
              default: return null;
            }
            })();
            return inner ? <div key={b.id} className={wrapCls} style={wrapStyle}>{inner}</div> : null;
          })}
        </div>
      </div>
    </main>
  );
}
