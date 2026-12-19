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
import { PublicNav } from "@/components/public-page/PublicNav";
import { Reveal } from "@/components/public-page/Reveal";
import { HoneypotFields } from "@/components/honeypot";
import { DynamicFormFields } from "@/components/dynamic-form-fields";
import type { FormField } from "@/lib/form-fields";
import { submitWebForm } from "@/app/f/actions";
import { subscribeNewsletter } from "@/app/p/actions";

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
  // Connected enquiry form (page-level slug wins, else first form block's):
  // load its real fields so the form block renders inline instead of
  // linking away. Org-checked so a slug can never embed another
  // workspace's form; inactive/missing falls back to built-in fields.
  const blocks = Array.isArray(page.blocks) ? page.blocks : [];
  const formSlug = String((page as Record<string, unknown>).connected_form_slug ?? "") ||
    String(blocks.find((b: PageBlock) => b?.type === "form" && b.formSlug)?.formSlug ?? "");
  let connectedForm: { slug: string; fields: FormField[]; mode: string; submitLabel: string | null } | null = null;
  if (formSlug) {
    const { data: wf } = await supabase.from("web_forms")
      .select("org_id, is_active, status, fields, display_mode, submit_label")
      .eq("slug", formSlug).maybeSingle().then((r) => r, () => ({ data: null }));
    if (wf && wf.org_id === org.id && wf.is_active &&
        (!wf.status || wf.status === "published") &&
        Array.isArray(wf.fields) && wf.fields.length) {
      connectedForm = { slug: formSlug, fields: wf.fields as FormField[],
        mode: wf.display_mode ?? "classic", submitLabel: wf.submit_label ?? null };
    }
  }
  return { org, page, testimonials: testimonials ?? [], products: products ?? [], connectedForm };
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
  if (String(formData.get("website") ?? "") || String(formData.get("company_website") ?? "")) redirect(enquiryRedirectPath(back, "sent")); // honeypot
  // rateLimitRequest returns true when the request is ALLOWED (count <= limit).
  // Fail open if the limiter itself errors — never block a real enquiry on it.
  const allowed = await rateLimitRequest(
    enquiryRateKey(pageId), ENQUIRY_RATE_LIMIT, ENQUIRY_RATE_WINDOW_MS
  ).catch(() => true);
  if (!allowed) redirect(enquiryRedirectPath(back, "rate"));
  const name = cleanText(formData.get("name"), 120);
  const phone = cleanText(formData.get("phone"), 20);
  const email = cleanText(formData.get("email"), 160);
  // Built-in form blocks can carry extra fields (date, guests, choice…):
  // fold every answer beyond the core four into the message so nothing
  // the visitor typed is lost on its way to the CRM lead.
  const extras: string[] = [];
  for (const [key, value] of formData.entries()) {
    if (["name", "phone", "email", "message", "website",
         "company_website", "form_started_at"].includes(key)) continue;
    const v = cleanText(value, 300);
    if (v && v !== "on") extras.push(`${key.replace(/[_-]+/g, " ")}: ${v}`);
    else if (v === "on") extras.push(key.replace(/[_-]+/g, " "));
  }
  const message = [cleanText(formData.get("message"), 1000), ...extras]
    .filter(Boolean).join("\n").slice(0, 1000);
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

// ---- block rendering helpers (layout/image/variant are all optional;
// older blocks without them render as before, unknown values fall back) ----
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const HERO_LAYOUTS = ["center", "left", "split", "banner", "minimal", "grid"];
const VARIANTS: Record<string, string[]> = {
  services: ["cards", "list", "grid"],
  pricing: ["grid", "cards", "list"],
  testimonials: ["quotes", "grid", "list"],
  faq: ["accordion", "open", "grid"],
  gallery: ["grid", "masonry", "list"],
};
type Theme = ReturnType<typeof resolveDesign>;

/** Image over a gradient: a broken URL hides (script below) and the
 *  gradient + initial shows instead of a broken-image icon. */
function PageImg({ src, alt, className, theme, label, eager = false, style }: {
  src: string; alt: string; className: string; theme: Theme; label: string;
  eager?: boolean; style?: React.CSSProperties;
}) {
  return (
    <div className={`relative overflow-hidden ${className}`}
      style={{ background: `linear-gradient(135deg, ${theme.primary}, ${theme.accent})`, ...style }}>
      <span aria-hidden className="absolute inset-0 flex items-center justify-center text-5xl font-bold text-white/70">
        {(label.trim()[0] ?? "✦").toUpperCase()}
      </span>
      {src && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} data-fb loading={eager ? "eager" : "lazy"}
          className="absolute inset-0 h-full w-full object-cover" />
      )}
    </div>
  );
}

/** Canvas spacing: block.imageWidth (40-100%) caps hero/about/gallery
 *  imagery, centred. Absent/invalid = full width as before. */
function imageWidthStyle(b: PageBlock): React.CSSProperties | undefined {
  const w = Number(b.imageWidth);
  if (!Number.isFinite(w) || w >= 100) return undefined;
  return { maxWidth: `${Math.max(40, Math.min(100, w))}%`, marginInline: "auto" };
}

/** Dietary badges on menu/service items (dietary?: string[]). */
const DIETARY: Record<string, { label: string; cls: string }> = {
  vegan: { label: "Vegan", cls: "bg-emerald-700 text-white" },
  vegetarian: { label: "Vegetarian", cls: "border border-emerald-700 text-emerald-800" },
  "gluten-free": { label: "Gluten-free", cls: "bg-amber-200 text-amber-900" },
};
function DietaryBadges({ item }: { item: Record<string, unknown> }) {
  const tags = strArr(item.dietary)
    .map((d) => d.toLowerCase().replace(/[\s_]+/g, "-"))
    .filter((d, i, a) => DIETARY[d] && a.indexOf(d) === i);
  if (!tags.length) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5">
      {tags.map((d) => (
        <span key={d} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${DIETARY[d].cls}`}>
          {DIETARY[d].label}
        </span>
      ))}
    </span>
  );
}

/** Menu descs often repeat their category ("Coffee · rich...") —
 *  drop that prefix under the category heading. */
function stripCategoryPrefix(desc: string, category: string): string {
  const at = desc.indexOf("·");
  if (at > 0 && desc.slice(0, at).trim().toLowerCase() === category.trim().toLowerCase())
    return desc.slice(at + 1).trim();
  return desc;
}

/** Gallery images may be plain URLs or {src|url, alt} objects. */
function galleryImages(b: PageBlock, brand: string): { src: string; alt: string }[] {
  const alts = strArr(b.alts);
  const raw = Array.isArray(b.images) ? b.images : [];
  return raw.flatMap((img, i) => {
    if (typeof img === "string" && img.trim())
      return [{ src: img, alt: alts[i] || `${brand} — photo ${i + 1}` }];
    if (img && typeof img === "object") {
      const o = img as Record<string, unknown>;
      const src = str(o.src) || str(o.url);
      if (src) return [{ src, alt: str(o.alt) || alts[i] || `${brand} — photo ${i + 1}` }];
    }
    return [];
  });
}

/** Unedited placeholder copy ("123 Your Street…") renders muted, and is
 *  never sent to the map embed as if it were a real address. */
const isPlaceholder = (v: string) =>
  /your (address|street|city|location)|placeholder|example\.|123 (main|your)|address (here|line)|tbd|xxx|lorem/i.test(v);

/** Keyless map embed for an address/query (Google output=embed needs no
 *  API key; OSM's embed needs coordinates we do not have). Blocked by
 *  CSP frame-src until next.config allows it — see coordinator note. */
const mapEmbedUrl = (q: string) =>
  `https://www.google.com/maps?q=${encodeURIComponent(q)}&output=embed`;
const directionsUrl = (q: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

const inputCls =
  "w-full rounded-xl border border-black/10 bg-white px-4 py-3 text-slate-900";

/** One built-in form field (block.fields) as a real, labelled input. */
function BuiltInField({ field }: { field: Record<string, unknown> }) {
  const key = str(field.key) || str(field.id);
  const type = str(field.type) || "text";
  const label = str(field.label) || key;
  if (!key || type === "hidden") return null;
  const required = field.required === true;
  const options = strArr(field.options);
  const wrap = (control: React.ReactNode) => (
    <label className="block text-left text-sm font-medium">
      {label}{required && <span aria-hidden> *</span>}
      <span className="mt-1 block">{control}</span>
    </label>
  );
  if (type === "textarea" || type === "message")
    return wrap(<textarea name={key} required={required} rows={3}
      placeholder={str(field.placeholder)} className={inputCls} />);
  if ((type === "dropdown" || type === "select") && options.length)
    return wrap(
      <select name={key} required={required} className={inputCls} defaultValue="">
        <option value="" disabled>Choose…</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>);
  if ((type === "radio" || type === "yes_no") && (options.length || type === "yes_no"))
    return (
      <fieldset className="text-left text-sm font-medium">
        <legend>{label}{required && <span aria-hidden> *</span>}</legend>
        <span className="mt-1 flex flex-wrap gap-4">
          {(options.length ? options : ["Yes", "No"]).map((o) => (
            <label key={o} className="flex items-center gap-1.5 font-normal">
              <input type="radio" name={key} value={o} required={required} /> {o}
            </label>
          ))}
        </span>
      </fieldset>);
  if (type === "checkbox" || type === "consent" || type === "terms")
    return (
      <label className="flex items-start gap-2 text-left text-sm">
        <input type="checkbox" name={key} required={required} className="mt-0.5 h-4 w-4" />
        <span>{label}{required && <span aria-hidden> *</span>}</span>
      </label>);
  const inputType =
    type === "email" ? "email" : type === "phone" ? "tel"
    : type === "date" ? "date" : type === "number" || type === "currency" ? "number"
    : "text";
  return wrap(<input name={key} type={inputType} required={required}
    placeholder={str(field.placeholder)}
    autoComplete={key === "name" ? "name" : key === "email" ? "email" : key === "phone" ? "tel" : undefined}
    className={inputCls} />);
}

export default async function PublicPage({ params, searchParams }: {
  params: Promise<{ orgSlug: string; pageSlug: string }>;
  searchParams: Promise<{ sent?: string; error?: string; subscribed?: string; nerror?: string }>;
}) {
  const { orgSlug, pageSlug } = await params;
  const sp = await searchParams;
  const data = await loadPage(orgSlug, pageSlug);
  if (!data) notFound();
  const { org, page, testimonials, products, connectedForm } = data;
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
  const hasEnquiryForm = blocks.some((b) => b.type === "form") ||
    blocks.some((b) => b.type === "contact" && b.showForm === true);
  const hero = blocks.find((b) => b.type === "hero");
  const whatsappPhone = str(blocks.find((b) => b.type === "whatsapp")?.phone).replace(/\D/g, "");
  const contactPhone = str(blocks.find((b) => b.type === "contact")?.phone).replace(/[^\d+]/g, "");
  const ctaHref = hasEnquiryForm ? "#enquire"
    : whatsappPhone ? `https://wa.me/${whatsappPhone}`
    : contactPhone ? `tel:${contactPhone}` : "#enquire";
  const brand = theme.brandName || org.name || page.title;
  const navLabels: Record<string, string> = {
    about: "About", services: "Services", pricing: "Pricing", products: "Products",
    gallery: "Gallery", testimonials: "Reviews", faq: "FAQs", contact: "Contact",
  };
  // Section links in page order, first block of each type (the one that
  // gets the #section-<type> anchor), labelled by its heading if short.
  const navSeen = new Set<string>();
  const navLinks = blocks.flatMap((b) => {
    if (!navLabels[b.type] || navSeen.has(b.type)) return [];
    navSeen.add(b.type);
    const heading = str(b.heading);
    return [{ label: heading && heading.length <= 24 ? heading : navLabels[b.type],
      href: `#section-${b.type}` }];
  });
  // Multi-page site nav (Studio): sibling pages stored on the hero block.
  const siteNav = (Array.isArray(hero?.navLinks) ? hero.navLinks : [])
    .filter((n): n is Record<string, unknown> => !!n && typeof n === "object")
    .map((n) => ({ label: str(n.label), slug: str(n.slug) }))
    .filter((n) => n.label && /^[a-z0-9][a-z0-9-]{0,79}$/.test(n.slug));
  // Secondary buttons added by chat edits (buttons[1..] / secondaryCta).
  const extraButtons = (b: PageBlock) => {
    const btns = (Array.isArray(b.buttons) ? b.buttons : [])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .slice(1)
      .map((x) => ({ label: str(x.label), href: str(x.href) }))
      .filter((x) => x.label && /^(https:\/\/|mailto:|tel:|#|\/)/.test(x.href));
    if (!btns.length && str(b.secondaryCta) && str(b.secondaryHref))
      btns.push({ label: str(b.secondaryCta), href: str(b.secondaryHref) });
    return btns.map((x) => (
      <a key={x.label + x.href} href={x.href} className="mt-7 ml-3 inline-block border-2 px-7 py-3.5 font-semibold"
        style={{ borderColor: theme.primary, color: theme.primary, borderRadius: theme.radius }}>{x.label}</a>
    ));
  };
  // Shown at the form (the #enquire anchor target); at the top only when the
  // page has no inline enquiry form to anchor to.
  const enquiryBanner = sp.sent ? (
    <p role="status" className="my-6 rounded-2xl bg-emerald-900 px-5 py-3 text-center font-medium text-yellow-200">✓ Thanks! We received your enquiry and will contact you shortly.</p>
  ) : errorMessage ? (
    <p role="alert" className="my-6 rounded-2xl bg-red-100 px-5 py-3 text-center font-medium text-red-800">{errorMessage}</p>
  ) : null;
  const newsletterBanner = sp.subscribed ? (
    <p role="status" className="my-4 rounded-2xl bg-emerald-900 px-5 py-3 text-center font-medium text-yellow-200">✓ You are on the list — thanks for subscribing!</p>
  ) : sp.nerror ? (
    <p role="alert" className="my-4 rounded-2xl bg-red-100 px-5 py-3 text-center font-medium text-red-800">
      {sp.nerror === "rate"
        ? "You've tried a few times already — please wait a little while before subscribing."
        : sp.nerror === "fields"
          ? "Please add a valid email and tick the consent box to subscribe."
          : "Sorry, we couldn't subscribe you just now. Please try again in a moment."}
    </p>
  ) : null;
  const hasNewsletter = blocks.some((b) =>
    (b.type === "form" && str(b.purpose) === "newsletter") ||
    (b.type === "contact" && b.newsletter === true));
  // Newsletter signup: email + explicit consent -> campaign subscriber
  // (contacts row + suppression cleared, see src/app/p/actions.ts).
  const newsletterForm = (anchor: string, withName = false) => (
    <form action={subscribeNewsletter.bind(null, org.id, String(page.id), back, anchor)}
      className="relative mt-5 grid gap-3 sm:grid-cols-[1fr_auto]">
      <HoneypotFields />
      {withName && (
        <label className="block text-left text-sm font-medium sm:col-span-2">Your name
          <span className="mt-1 block"><input name="name" autoComplete="name" className={inputCls} /></span>
        </label>)}
      <label className="block text-left text-sm font-medium">Email for our newsletter *
        <span className="mt-1 block">
          <input name="email" type="email" required autoComplete="email"
            placeholder="you@example.com" className={inputCls} />
        </span>
      </label>
      <button className="self-end px-6 py-3 font-semibold"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
        Subscribe</button>
      <label className="flex items-start gap-2 text-left text-sm sm:col-span-2" style={{ color: theme.muted }}>
        <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4" />
        <span>I agree to receive occasional emails from {brand}. Unsubscribe anytime.</span>
      </label>
    </form>
  );
  // Contact/enquiry fields: name, phone, message (+ optional email when
  // the block asks for the fuller set). Posts to the existing enquiry
  // action, which creates/updates the CRM lead.
  const enquiryForm = (withEmail: boolean) => (
    <form action={submitEnquiry.bind(null, org.id, String(page.id), back)}
      className="relative mt-5 grid gap-3 sm:grid-cols-2">
      <HoneypotFields />
      <label className="block text-left text-sm font-medium">Your name *
        <span className="mt-1 block"><input name="name" required autoComplete="name" className={inputCls} /></span>
      </label>
      <label className="block text-left text-sm font-medium">Phone / WhatsApp{withEmail ? "" : " *"}
        <span className="mt-1 block"><input name="phone" type="tel" required={!withEmail} autoComplete="tel" className={inputCls} /></span>
      </label>
      {withEmail && (
        <label className="block text-left text-sm font-medium sm:col-span-2">Email (optional)
          <span className="mt-1 block"><input name="email" type="email" autoComplete="email" className={inputCls} /></span>
        </label>)}
      <label className="block text-left text-sm font-medium sm:col-span-2">Message
        <span className="mt-1 block"><textarea name="message" rows={3}
          placeholder="What do you need?" className={inputCls} /></span>
      </label>
      <button className="px-6 py-3 font-semibold sm:col-span-2"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
        Send enquiry</button>
    </form>
  );
  const seenTypes = new Set<string>();
  let formBlockCount = 0;
  let newsletterBannerShown = false;
  const sectionId = (type: string) => {
    if (seenTypes.has(type)) return undefined;
    seenTypes.add(type);
    return `section-${type}`;
  };
  const head = (b: PageBlock, fallback: string) => (
    <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
      {str(b.heading) || fallback}
    </h2>
  );
  const ctaButton = (label: string, b?: PageBlock) => (
    <>
      <a href={str(b?.ctaHref) || ctaHref} className="mt-7 inline-block px-7 py-3.5 font-semibold shadow"
        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>{label}</a>
      {b ? extraButtons(b) : null}
    </>
  );

  const heroSection = (b: PageBlock) => {
    const image = str(b.image);
    const images = strArr(b.images);
    const layout = HERO_LAYOUTS.includes(str(b.layout))
      ? str(b.layout) : image || images.length ? "split" : "center";
    const eyebrow = str(b.eyebrow) ? (
      <p className="mb-3 text-xs font-bold uppercase tracking-[0.2em]" style={{ color: theme.primary }}>
        {str(b.eyebrow)}</p>) : null;
    const heading = (
      <>{eyebrow}
      <h1 className="text-4xl font-bold tracking-tight sm:text-6xl" style={{ fontFamily: theme.headingFont }}>
        {str(b.heading) || page.title}
      </h1>
      {str(b.tagline) && (
        <p className="mt-3 text-lg font-medium" style={{ color: theme.primary }}>{str(b.tagline)}</p>)}
      </>);
    const sub = (cls: string, style?: React.CSSProperties) =>
      str(b.sub) ? <p className={cls} style={style}>{str(b.sub)}</p> : null;
    const cta = ctaButton(str(b.cta) || "Enquire now", b);
    switch (layout) {
      case "left": return (
        <section>
          <div className="max-w-2xl">{heading}{sub("mt-4 text-lg", { color: theme.muted })}{cta}</div>
          {image && <PageImg src={image} alt="" label={brand} theme={theme} eager
            style={imageWidthStyle(b)}
            className="mt-10 aspect-video w-full rounded-3xl shadow-lg" />}
        </section>);
      case "split": return (
        <section className="grid items-center gap-10 sm:grid-cols-2">
          <div>{heading}{sub("mt-4 text-lg", { color: theme.muted })}{cta}</div>
          <PageImg src={image} alt="" label={brand} theme={theme} eager
            style={imageWidthStyle(b)}
            className="aspect-[4/3] w-full rounded-3xl shadow-lg" />
        </section>);
      case "banner": return (
        <section className="relative left-1/2 w-screen max-w-[100vw] -translate-x-1/2">
          <PageImg src={image} alt="" label={brand} theme={theme} eager
            className="absolute inset-0 h-full w-full" />
          <div aria-hidden className="absolute inset-0"
            style={{ background: "linear-gradient(to top, rgba(0,0,0,.72), rgba(0,0,0,.25) 55%, transparent)" }} />
          <div className="relative mx-auto flex min-h-[440px] max-w-5xl flex-col justify-end px-5 py-12 text-white sm:min-h-[520px] [&_h1+p]:!text-white/90">
            {heading}{sub("mt-3 max-w-2xl text-lg text-white/90")}<div>{cta}</div>
          </div>
        </section>);
      case "minimal": return (
        <section className="py-6">
          <p className="text-xs font-bold uppercase tracking-[0.2em]" style={{ color: theme.primary }}>{str(b.eyebrow) || brand}</p>
          <div className="mt-3 max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight sm:text-5xl" style={{ fontFamily: theme.headingFont }}>
              {str(b.heading) || page.title}
            </h1>
            {str(b.tagline) && <p className="mt-2 text-lg font-medium" style={{ color: theme.primary }}>{str(b.tagline)}</p>}
            {sub("mt-3 text-lg", { color: theme.muted })}
            <a href={ctaHref} className="mt-5 inline-block font-semibold underline underline-offset-4"
              style={{ color: theme.primary }}>{str(b.cta) || "Enquire now"} →</a>
          </div>
          {image && <PageImg src={image} alt="" label={brand} theme={theme} eager
            style={imageWidthStyle(b)} className="mt-10 h-52 w-full rounded-3xl" />}
        </section>);
      case "grid": {
        const tiles = (images.length ? images : image ? [image] : []).slice(0, 4);
        return (
          <section className="text-center">
            {heading}{sub("mx-auto mt-4 max-w-2xl text-lg", { color: theme.muted })}{cta}
            <div className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-4" style={imageWidthStyle(b)}>
              {tiles.map((src, i) => (
                <PageImg key={`${src}-${i}`} src={src} alt="" label={brand} theme={theme}
                  className="aspect-square w-full rounded-2xl" />
              ))}
              {Array.from({ length: Math.max(0, 4 - tiles.length) }).map((_, i) => (
                <PageImg key={`tile-${i}`} src="" alt="" label={i % 2 ? "✦" : brand} theme={theme}
                  className="aspect-square w-full rounded-2xl" />
              ))}
            </div>
          </section>);
      }
      default: return ( // center
        <section className="text-center">
          {heading}{sub("mx-auto mt-4 max-w-2xl text-lg", { color: theme.muted })}{cta}
          {image && <PageImg src={image} alt="" label={brand} theme={theme} eager
            style={imageWidthStyle(b)}
            className="mt-10 aspect-video w-full rounded-3xl shadow-lg" />}
        </section>);
    }
  };

  const pricedSection = (b: PageBlock, kind: "services" | "pricing") => {
    const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
    const v = VARIANTS[kind].includes(str(b.variant)) ? str(b.variant) : kind === "pricing" ? "grid" : "cards";
    const desc = (it: Record<string, unknown>) => str(it.desc) || str(it.description);
    let body: React.ReactNode;
    if (v === "list") {
      body = (
        <div className="mt-4 divide-y divide-black/10">
          {items.map((it, i) => (
            <div key={i} className="flex items-baseline justify-between gap-4 py-4">
              <span><span className="font-medium">{str(it.name)}</span>
                {desc(it) && <span className="block text-sm" style={{ color: theme.muted }}>{desc(it)}</span>}
                <DietaryBadges item={it} /></span>
              {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
            </div>))}
        </div>);
    } else if (v === "grid") {
      body = (
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {items.map((it, i) => (
            <div key={i} className="rounded-3xl p-6 text-center shadow-sm" style={{ background: theme.surface }}>
              <p className="font-semibold">{str(it.name)}</p>
              <span className="flex justify-center"><DietaryBadges item={it} /></span>
              {Number(it.price) > 0 && <p className="mt-2 text-3xl font-bold">{inr(Number(it.price))}</p>}
              {desc(it) && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{desc(it)}</p>}
              {strArr(it.features).length > 0 && (
                <ul className="mt-3 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
              {kind === "pricing" && (
                <a href={ctaHref} className="mt-4 inline-block px-5 py-2 text-sm font-semibold"
                  style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>Choose</a>)}
            </div>))}
        </div>);
    } else { // cards
      body = (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {items.map((it, i) => (
            <div key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">{str(it.name)}</span>
                {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
              </div>
              {desc(it) && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{desc(it)}</p>}
              <DietaryBadges item={it} />
              {strArr(it.features).length > 0 && (
                <ul className="mt-2 space-y-1 text-sm" style={{ color: theme.muted }}>
                  {strArr(it.features).map((f) => <li key={f}>✓ {f}</li>)}
                </ul>)}
            </div>))}
        </div>);
    }
    const categories = (Array.isArray(b.categories) ? b.categories : [])
      .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
      .map((c) => ({ name: str(c.name),
        items: (Array.isArray(c.items) ? c.items : []) as Record<string, unknown>[] }))
      .filter((c) => c.items.length);
    if (categories.length) {
      return (
        <section>{head(b, "Our menu")}
          {categories.map((cat) => (
            <div key={cat.name} className="mt-8">
              {cat.name && <h3 className="text-lg font-bold" style={{ fontFamily: theme.headingFont }}>{cat.name}</h3>}
              <div className="mt-2 divide-y divide-black/10">
                {cat.items.map((it, i) => (
                  <div key={i} className="flex items-baseline justify-between gap-4 py-3.5">
                    <span><span className="font-medium">{str(it.name)}</span>
                      {desc(it) && <span className="block text-sm" style={{ color: theme.muted }}>
                        {stripCategoryPrefix(desc(it), cat.name)}
                      </span>}
                      <DietaryBadges item={it} /></span>
                    {Number(it.price) > 0 && <span className="shrink-0 font-bold" style={{ color: theme.primary }}>{inr(Number(it.price))}</span>}
                  </div>))}
              </div>
            </div>))}
        </section>
      );
    }
    return (
      <section>{head(b, kind === "pricing" ? "Pricing" : "Services")}{body}</section>
    );
  };

  return (
    <main id="top" style={{ background: theme.bg, color: theme.text, fontFamily: theme.bodyFont }}
      className="min-h-dvh overflow-x-clip">
      <PublicNav brand={brand}
        links={siteNav.length
          ? siteNav.map((n) => ({ label: n.label, href: `/p/${orgSlug}/${n.slug}`,
              current: n.slug === pageSlug }))
          : navLinks}
        ctaLabel={str(hero?.cta) || "Enquire"} ctaHref={ctaHref}
        bg={theme.bg} text={theme.text} muted={theme.muted}
        button={theme.button} buttonText={theme.buttonText}
        radius={theme.radius} headingFont={theme.headingFont} />
      <div className="mx-auto max-w-5xl px-5 py-10 sm:py-14">
        {!hasEnquiryForm && enquiryBanner}
        {!hasNewsletter && newsletterBanner}
        <script dangerouslySetInnerHTML={{ __html:
          // Smooth anchor scrolling; hide broken images (gradient behind
          // shows); strip ?sent/?error once shown so a refresh or shared
          // link does not reshow a stale banner. Keeps #enquire.
          "document.querySelectorAll('img[data-fb]').forEach(function(i){" +
          "var hide=function(){i.style.display='none'};" +
          "i.addEventListener('error',hide);" +
          "if(i.complete&&i.naturalWidth===0)hide()});" +
          ((sp.sent || sp.error || sp.subscribed || sp.nerror) ? "history.replaceState(null,'',location.pathname+location.hash)" : "")
        }} />
        <div className="space-y-16 sm:space-y-20">
          {blocks.map((b) => {
            const items = (Array.isArray(b.items) ? b.items : []) as Record<string, unknown>[];
            const isBanner = b.type === "hero" && str(b.layout) === "banner";
            const wrapCls = `${b.type !== "hero" && b.align === "center" ? "text-center [&_h2]:text-center" : b.type !== "hero" && b.align === "right" ? "text-right" : ""} ${!isBanner && b.bg && b.bg !== "none" ? "rounded-3xl p-6 sm:p-8" : ""} scroll-mt-24`;
            const padY = Number(b.paddingY);
            const wrapStyle: React.CSSProperties = {
              ...(b.bg === "surface" ? { background: theme.surface }
                : b.bg === "accent" ? { background: theme.accent } : {}),
              ...(Number.isFinite(padY)
                ? { paddingTop: Math.max(0, Math.min(96, padY)),
                    paddingBottom: Math.max(0, Math.min(96, padY)) }
                : {}),
            };
            const inner = (() => {
            switch (b.type) {
              case "hero": return heroSection(b);
              case "about": {
                const image = str(b.image);
                const text = (
                  <div>{head(b, "About")}
                    <p className="mt-3 leading-relaxed whitespace-pre-line" style={{ color: theme.muted }}>{str(b.text)}</p>
                  </div>);
                if (!image) return <section>{text}</section>;
                const img = <PageImg src={image} alt="" label={brand} theme={theme}
                  style={imageWidthStyle(b)}
                  className="aspect-[4/3] w-full rounded-3xl shadow" />;
                return (
                  <section className="grid items-center gap-10 sm:grid-cols-2">
                    {str(b.variant) === "image-left" ? <>{img}{text}</> : <>{text}{img}</>}
                  </section>);
              }
              case "services": return pricedSection(b, "services");
              case "pricing": return pricedSection(b, "pricing");
              case "gallery": {
                const images = galleryImages(b, brand);
                if (!images.length) return null;
                const v = VARIANTS.gallery.includes(str(b.variant)) ? str(b.variant) : "grid";
                const tile = (img: { src: string; alt: string }, i: number, cls: string) => (
                  <PageImg key={`${img.src}-${i}`} src={img.src} alt={img.alt}
                    label={brand} theme={theme} className={cls} />
                );
                return (
                  <section>{head(b, "Gallery")}
                    <div style={imageWidthStyle(b)}>
                    {v === "masonry" ? (
                      <div className="mt-6 columns-2 gap-3 sm:columns-3">
                        {images.map((img, i) => tile(img, i,
                          `mb-3 w-full break-inside-avoid rounded-2xl ${["aspect-[4/3]", "aspect-square", "aspect-[3/4]"][i % 3]}`))}
                      </div>
                    ) : v === "list" ? (
                      <div className="mt-6 space-y-4">
                        {images.map((img, i) => tile(img, i, "aspect-video w-full rounded-3xl"))}
                      </div>
                    ) : (
                      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {images.map((img, i) => tile(img, i, "aspect-square w-full rounded-2xl"))}
                      </div>
                    )}
                    </div>
                  </section>);
              }
              case "testimonials": {
                const blockSample = b.sample === true;
                const own = items
                  .map((it) => ({ quote: str(it.quote) || str(it.text),
                    name: str(it.name) || str(it.author) || str(it.customer_name),
                    sample: blockSample || it.sample === true,
                    rating: Number(it.rating) > 0 ? Math.min(5, Math.round(Number(it.rating))) : 0 }))
                  .filter((q) => q.quote);
                const quotes = own.length ? own
                  : testimonials.map((t) => ({ quote: t.quote, name: t.customer_name,
                      sample: false, rating: 0 }));
                if (!quotes.length) return null;
                const v = VARIANTS.testimonials.includes(str(b.variant)) ? str(b.variant) : "quotes";
                return (
                  <section>{head(b, "What customers say")}
                    {v === "list" ? (
                      <div className="mt-4 divide-y divide-black/10">
                        {quotes.map((q, i) => (
                          <blockquote key={i} className="py-5">
                            <p className="text-lg">“{q.quote}”</p>
                            {q.name && <footer className="mt-1 text-sm font-semibold">— {q.name}
                              {q.sample && <span className="ml-2 rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide opacity-70">Sample</span>}
                            </footer>}
                          </blockquote>))}
                      </div>
                    ) : (
                      <div className={`mt-6 grid gap-4 ${v === "grid" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                        {quotes.map((q, i) => (
                          <blockquote key={i} className="rounded-3xl p-6 shadow-sm" style={{ background: theme.surface }}>
                            {!q.sample && q.rating > 0 && (
                              <p aria-label={`${q.rating} out of 5 stars`} className="text-2xl leading-none" style={{ color: theme.primary }}>
                                {"★".repeat(q.rating)}{"☆".repeat(5 - q.rating)}</p>)}
                            <p className="mt-2">“{q.quote}”</p>
                            {q.name && <footer className="mt-3 text-sm font-semibold">— {q.name}
                              {q.sample && <span className="ml-2 rounded-full border border-current px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide opacity-70">Sample review</span>}
                            </footer>}
                          </blockquote>))}
                      </div>
                    )}
                  </section>);
              }
              case "faq": {
                const v = VARIANTS.faq.includes(str(b.variant)) ? str(b.variant) : "accordion";
                const qa = items.map((it, i) => (
                  <details key={i} open={v === "open"} className="rounded-2xl p-4" style={{ background: theme.surface }}>
                    <summary className="cursor-pointer font-medium">{str(it.q)}</summary>
                    <p className="mt-2" style={{ color: theme.muted }}>{str(it.a)}</p>
                  </details>));
                return (
                  <section>{head(b, "FAQs")}
                    {v === "grid"
                      ? <div className="mt-5 grid items-start gap-3 sm:grid-cols-2">{qa}</div>
                      : <div className="mt-5 space-y-3">{qa}</div>}
                  </section>);
              }
              case "products": return products.length ? (
                <section>{head(b, "Products")}
                  <div className="mt-6 grid gap-4 sm:grid-cols-3">
                    {products.map((p, i) => (
                      <div key={i} className="rounded-3xl p-5 shadow-sm" style={{ background: theme.surface }}>
                        <p className="font-semibold">{p.name}</p>
                        {p.description && <p className="mt-1 text-sm" style={{ color: theme.muted }}>{p.description}</p>}
                        <p className="mt-2 font-bold">{inr(Math.round(p.price_paise / 100))}</p>
                      </div>))}
                  </div></section>) : null;
              case "form": {
                formBlockCount += 1;
                const formId = formBlockCount === 1 ? "enquire" : `enquire-${formBlockCount}`;
                const purpose = str(b.purpose);
                const fields = (Array.isArray(b.fields) ? b.fields : [])
                  .filter((f): f is Record<string, unknown> =>
                    !!f && typeof f === "object" && !!(str(f.key) || str(f.id)));
                const showNlBanner = purpose === "newsletter" && !newsletterBannerShown;
                if (showNlBanner) newsletterBannerShown = true;
                return (
                <section id={formId}
                  className="scroll-mt-24 rounded-3xl p-6 shadow-sm sm:p-8" style={{ background: theme.surface }}>
                  {head(b, purpose === "newsletter" ? "Join our newsletter" : "Send an enquiry")}
                  {str(b.sub) && <p className="mt-2" style={{ color: theme.muted }}>{str(b.sub)}</p>}
                  {purpose === "newsletter" ? (
                    <>{showNlBanner && newsletterBanner}
                      {newsletterForm(formId, fields.some((f) => (str(f.key) || str(f.id)) === "name"))}</>
                  ) : connectedForm && (str(b.formSlug) === connectedForm.slug || !str(b.formSlug)) ? (
                    <form action={submitWebForm.bind(null, connectedForm.slug)}
                      className="relative mt-5 space-y-4">
                      <HoneypotFields />
                      <DynamicFormFields fields={connectedForm.fields}
                        mode={connectedForm.mode} submitLabel={connectedForm.submitLabel}
                        startSlug={connectedForm.slug} />
                    </form>
                  ) : fields.length ? (
                    <>{formBlockCount === 1 && enquiryBanner}
                    <form action={submitEnquiry.bind(null, org.id, String(page.id), back)}
                      className="relative mt-5 grid gap-3 sm:grid-cols-2">
                      <HoneypotFields />
                      {fields.map((f, i) => (
                        <div key={str(f.key) || str(f.id) || i}
                          className={str(f.type) === "textarea" || str(f.type) === "message" ? "sm:col-span-2" : ""}>
                          <BuiltInField field={f} />
                        </div>))}
                      <button className="px-6 py-3 font-semibold sm:col-span-2"
                        style={{ background: theme.button, color: theme.buttonText, borderRadius: theme.radius }}>
                        {str(b.cta) || "Send enquiry"}</button>
                    </form></>
                  ) : (
                    <>{formBlockCount === 1 && enquiryBanner}{enquiryForm(true)}</>
                  )}
                </section>);
              }
              case "contact": {
                const hours = str(b.hours);
                let address = str(b.address);
                if (hours && address.endsWith(hours))
                  address = address.slice(0, -hours.length).replace(/[\s·-]+$/, "");
                const phone = str(b.phone);
                const email = str(b.email);
                const city = str(b.city) || str(b.location);
                const showForm = b.showForm === true;
                const showNewsletter = b.newsletter === true;
                if (!address && !phone && !email && !hours && !showForm && !showNewsletter)
                  return null;
                const mapQuery = str(b.mapQuery) ||
                  (address && !isPlaceholder(address) ? address : "") ||
                  (city && !isPlaceholder(city) ? `${brand} ${city}` : "");
                const telHref = phone.replace(/[^\d+]/g, "");
                const details = (
                  <div className="space-y-3">
                    {address && (
                      <p className={isPlaceholder(address) ? "italic" : ""}
                        style={{ color: theme.muted }}>
                        📍 <span className="whitespace-pre-line">{address}</span>
                      </p>)}
                    {phone && (
                      <p>📞 <a href={`tel:${telHref}`} className="font-semibold underline-offset-4 hover:underline">
                        {phone}</a></p>)}
                    {email && (
                      <p>✉️ <a href={`mailto:${email}`} className="underline-offset-4 hover:underline">{email}</a></p>)}
                    {hours && <p style={{ color: theme.muted }}>🕐 {hours}</p>}
                    {mapQuery && (
                      <>
                        <iframe title={`Map — ${brand}${city ? `, ${city}` : ""}`}
                          src={mapEmbedUrl(mapQuery)} loading="lazy"
                          referrerPolicy="no-referrer-when-downgrade"
                          className="h-64 w-full rounded-2xl border border-black/10" />
                        <p><a href={directionsUrl(mapQuery)} target="_blank" rel="noreferrer"
                          className="text-sm font-semibold underline underline-offset-4"
                          style={{ color: theme.primary }}>Get directions →</a></p>
                      </>)}
                  </div>
                );
                const showNlBanner = showNewsletter && !newsletterBannerShown;
                if (showNewsletter) newsletterBannerShown = true;
                const side = (showForm || showNewsletter) ? (
                  <div id={!blocks.some((x) => x.type === "form") && showForm ? "enquire" : undefined}
                    className="scroll-mt-24 rounded-3xl p-6 shadow-sm" style={{ background: theme.surface }}>
                    {showForm && <>{enquiryBanner}{enquiryForm(false)}</>}
                    {showNewsletter && (
                      <div className={showForm ? "mt-8 border-t border-black/10 pt-6" : ""}>
                        <h3 className="font-bold" style={{ fontFamily: theme.headingFont }}>
                          Join our newsletter</h3>
                        {showNlBanner && newsletterBanner}
                        {newsletterForm("section-contact")}
                      </div>)}
                  </div>
                ) : null;
                return (
                  <section>{head(b, "Contact")}
                    <div className={`mt-5 grid gap-8 ${side ? "md:grid-cols-2" : "max-w-2xl"}`}>
                      {details}{side}
                    </div>
                  </section>);
              }
              case "cta": return (
                <section className="rounded-3xl p-8 text-center shadow sm:p-12" style={{ background: theme.primary, color: theme.accent }}>
                  <h2 className="text-2xl font-bold sm:text-3xl" style={{ fontFamily: theme.headingFont }}>
                    {str(b.heading) || "Ready to start?"}
                  </h2>
                  {str(b.sub) && <p className="mt-2 opacity-90">{str(b.sub)}</p>}
                  <a href={str(b.ctaHref) || ctaHref} className="mt-6 inline-block bg-white px-6 py-3 font-semibold text-emerald-950"
                    style={{ borderRadius: theme.radius }}>{str(b.cta) || "Enquire"}</a>
                  {extraButtons(b)}
                </section>);
              case "whatsapp": return b.phone ? (
                <a key={b.id} href={`https://wa.me/${str(b.phone).replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                  className="fixed bottom-5 right-5 z-40 rounded-full bg-[#25D366] px-5 py-3 font-semibold text-white shadow-xl">
                  💬 WhatsApp</a>) : null;
              case "footer": {
                const credits = [...new Set(blocks.flatMap((x) => [
                  ...(typeof x.imageCredit === "string" ? [x.imageCredit] : []),
                  ...(Array.isArray(x.credits) ? x.credits.filter((c): c is string => typeof c === "string") : []),
                ]))];
                // Socials: socialLinks [{label, href|url}] and/or social [label].
                // Only real https URLs become links; a bare label renders as
                // text (never a guessed profile URL).
                const rawSocial = [
                  ...(Array.isArray(b.socialLinks) ? b.socialLinks : []),
                  ...strArr(b.social).map((label) => ({ label })),
                ];
                const socials: { label: string; href: string }[] = [];
                for (const entry of rawSocial) {
                  const o = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
                  const label = str(o.label) || str(o.name);
                  if (!label || socials.some((x) => x.label.toLowerCase() === label.toLowerCase())) continue;
                  const href = str(o.href) || str(o.url);
                  socials.push({ label, href: /^https:\/\//.test(href) ? href : "" });
                }
                const socialIcon = (label: string) =>
                  /instagram/i.test(label) ? "◎" : /facebook/i.test(label) ? "f"
                  : /youtube/i.test(label) ? "▶" : /twitter|\bx\b/i.test(label) ? "𝕏"
                  : /linkedin/i.test(label) ? "in" : /whatsapp/i.test(label) ? "✆" : "↗";
                return (
                <footer className="border-t border-black/10 pt-6 text-center text-sm" style={{ color: theme.muted }}>
                  {socials.length > 0 && (
                    <nav aria-label="Social links" className="mb-4 flex flex-wrap justify-center gap-2">
                      {socials.map((x) => x.href ? (
                        <a key={x.label} href={x.href} target="_blank" rel="noreferrer"
                          className="rounded-full border border-black/10 px-4 py-2 font-semibold hover:underline"
                          style={{ background: theme.surface, color: theme.text }}>
                          <span aria-hidden className="mr-1.5">{socialIcon(x.label)}</span>{x.label}
                        </a>
                      ) : (
                        <span key={x.label} className="rounded-full border border-black/10 px-4 py-2 font-semibold"
                          style={{ background: theme.surface }}>
                          <span aria-hidden className="mr-1.5">{socialIcon(x.label)}</span>{x.label}
                        </span>
                      ))}
                    </nav>)}
                  {str(b.text) || `© ${org.name}`} · Powered by YourBizz
                  {credits.length > 0 && (
                    <span className="mt-1 block text-xs opacity-80">{credits.join(" · ")}</span>)}
                </footer>); }
              default: return null;
            }
            })();
            if (!inner) return null;
            if (b.type === "whatsapp") return <div key={b.id}>{inner}</div>;
            return (
              <Reveal key={b.id} id={sectionId(b.type)} className={wrapCls} style={wrapStyle}>
                {inner}
              </Reveal>
            );
          })}
        </div>
      </div>
    </main>
  );
}
