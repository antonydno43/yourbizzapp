/**
 * Disabled, faithful mock of a functional page-flow block's fields,
 * shared by the draft preview (real viewport / preview iframe) and
 * the editor canvas (device-width container). One implementation so
 * both views show the same form the public page renders — at every
 * width — instead of a bare heading/placeholder. Fields are disabled
 * (fieldset) so a preview can never create a record.
 *
 * The caller supplies the grid/span classes: the draft preview uses
 * viewport breakpoints (grid-cols-1 sm:grid-cols-2), the editor
 * canvas passes device-driven columns, because Tailwind breakpoints
 * respond to the window, not to the 390px/768px canvas frame.
 */
import {
  ConsentField, FieldControl, SelectField, TextAreaField, TextField,
} from "./fields";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const recs = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    : [];

/** Block types whose public rendering is a working form/flow section. */
export const FLOW_PREVIEW_TYPES = [
  "live-menu", "order", "reservation", "enquiry", "catering",
  "support", "newsletter", "reviews", "reviews-submit", "location",
  "whatsapp-cta", "quote", "appointment", "carousel", "custom-list",
] as const;

export const FLOW_PREVIEW_LABELS: Record<string, string> = {
  "live-menu": "Menu", order: "Order online", reservation: "Reserve a table",
  enquiry: "Send an enquiry", catering: "Catering & custom orders",
  support: "Support", newsletter: "Join our newsletter", reviews: "Reviews",
  "reviews-submit": "Leave a review", location: "Location & hours",
  "whatsapp-cta": "Chat on WhatsApp", quote: "Request a quote",
  appointment: "Book an appointment", carousel: "Highlights",
  "custom-list": "Explore",
};

const SUBMIT_LABELS: Record<string, string> = {
  order: "Place order", reservation: "Request reservation",
  enquiry: "Send enquiry", catering: "Request catering quote",
  support: "Send support request", newsletter: "Subscribe",
  "reviews-submit": "Submit review", quote: "Request quote",
  appointment: "Request appointment",
};

export function FlowPreviewFields({
  type, block, gridCls = "grid-cols-1 sm:grid-cols-2",
  spanCls = "sm:col-span-2", muted, button, buttonText, radius,
}: {
  type: string;
  block: Record<string, unknown>;
  /** Column classes for the field grid (viewport- or device-driven). */
  gridCls?: string;
  /** Full-row span class matching gridCls (never sm:col-span-2 in a
   *  single-column device frame — that creates a phantom column). */
  spanCls?: string;
  muted?: string; button?: string; buttonText?: string;
  radius?: string | number;
}) {
  const name = <TextField name="name" label="Your name" required autoComplete="name" />;
  const phone = (
    <TextField name="phone" label="Mobile / WhatsApp (+91)" required type="tel"
      autoComplete="tel" inputMode="tel" placeholder="+91 98765 43210" />);
  const email = (label: string, required = false) => (
    <TextField name="email" label={label} required={required} type="email"
      autoComplete="email" className={spanCls} />);
  const consent = (text: string) => (
    <ConsentField muted={muted} className={spanCls}>{text}</ConsentField>);

  let fields: React.ReactNode = null;
  switch (type) {
    case "reservation":
      fields = (<>{name}{phone}{email("Email (optional)")}
        <TextField name="date" label="Date" required type="date" />
        <TextField name="time" label="Time" required type="time" />
        <TextField name="guests" label="Guests" required type="number" min="1" inputMode="numeric" placeholder="2" />
        <SelectField name="seating" label="Seating preference (optional)" options={[
          { value: "indoor", label: "Indoor" }, { value: "outdoor", label: "Outdoor" },
          { value: "window", label: "Window" }, { value: "private", label: "Private / family" },
        ]} />
        <TextAreaField name="notes" label="Notes (optional)" className={spanCls} />
        {consent("I agree to be contacted to confirm this reservation.")}</>);
      break;
    case "quote": case "appointment": case "enquiry": {
      const visible = recs(block.fields).filter((f) =>
        (str(f.key) || str(f.id)) && str(f.type || "text") !== "hidden");
      fields = visible.length ? (<>
        {visible.map((f, i) => (
          <div key={str(f.key) || str(f.id) || i} className="min-w-0">
            <FieldControl field={f} />
          </div>))}
        {consent("I agree to be contacted about this enquiry on phone/WhatsApp/email.")}</>
      ) : (<>{name}{phone}{email("Email (optional)")}
        <TextAreaField name="message" label="Message" placeholder="What do you need?" className={spanCls} />
        {consent("I agree to be contacted about this enquiry on phone/WhatsApp/email.")}</>);
      break;
    }
    case "catering":
      fields = (<>{name}{phone}{email("Email (optional)")}
        <SelectField name="event_type" label="Event type" required options={[
          { value: "wedding", label: "Wedding" }, { value: "corporate", label: "Corporate" },
          { value: "birthday", label: "Birthday / party" }, { value: "other", label: "Other" },
        ]} />
        <TextField name="event_date" label="Event date" required type="date" />
        <TextField name="guests" label="Expected guests" required type="number" min="1" inputMode="numeric" placeholder="100" />
        <TextField name="budget" label="Budget per plate (₹, optional)" type="number" min="0" inputMode="numeric" placeholder="500" />
        <TextAreaField name="notes" label="Anything else? (optional)" className={spanCls} />
        {consent("I agree to be contacted with a catering quote.")}</>);
      break;
    case "support":
      fields = (<>{name}
        <TextField name="email" label="Email" required type="email" autoComplete="email" />
        {phone}
        <SelectField name="category" label="Category" required options={[
          { value: "order", label: "Order issue" }, { value: "billing", label: "Billing / payment" },
          { value: "booking", label: "Booking / reservation" }, { value: "other", label: "Other" },
        ]} />
        <TextField name="subject" label="Subject" required className={spanCls} />
        <TextAreaField name="message" label="How can we help?" required rows={4} className={spanCls} />
        {consent("I agree to be contacted about this support request.")}</>);
      break;
    case "newsletter": {
      const withName = recs(block.fields).some((f) =>
        (str(f.key) || str(f.id)) === "name");
      fields = (<>
        {withName && <TextField name="name" label="Your name" autoComplete="name" className={spanCls} />}
        {email("Email for our newsletter", true)}
        {consent("I agree to receive occasional emails. Unsubscribe anytime.")}</>);
      break;
    }
    case "reviews-submit":
      fields = (<>
        <div className={`min-w-0 ${spanCls}`}>
          <span className="text-sm font-medium">Your rating *</span>
          <span aria-hidden className="mt-1 flex gap-1 text-4xl leading-none text-slate-300">
            ★★★★★</span>
        </div>
        {name}
        <TextField name="email" label="Email (optional, not published)" type="email" autoComplete="email" />
        <TextAreaField name="review" label="Your review" required rows={4} className={spanCls} />
        {consent("I agree that my review may be published with my name.")}</>);
      break;
    case "order":
      fields = (<>
        <p className={`rounded-2xl border border-dashed border-black/15 p-4 text-center text-sm ${spanCls}`}
          style={muted ? { color: muted } : undefined}>
          Your cart is empty — add items from the menu above to place an order.</p>
        {name}{phone}{email("Email (for confirmation & invoice)", true)}
        <SelectField name="order_type" label="Order type" required options={[
          { value: "pickup", label: "Pickup" }, { value: "dine-in", label: "Dine-in" },
          { value: "delivery", label: "Delivery" },
        ]} />
        <SelectField name="payment_method" label="Payment method" required options={[
          { value: "cod", label: "Pay at counter / on delivery" },
          { value: "upi", label: "UPI on pickup / delivery" },
        ]} />
        <TextAreaField name="notes" label="Notes (optional)" className={spanCls} />
        {consent("I agree to be contacted about this order on phone/WhatsApp/email.")}</>);
      break;
    case "live-menu": {
      const cats = recs(block.categories)
        .map((c) => ({ name: str(c.name), items: recs(c.items) }))
        .filter((c) => c.items.length);
      const flat = recs(block.items);
      const groups = cats.length ? cats
        : flat.length ? [{ name: "", items: flat }] : [];
      return (
        <fieldset disabled className="mt-4 min-w-0">
          {groups.length ? groups.map((cat) => (
            <div key={cat.name || "menu"} className="mt-4 first:mt-0">
              {cat.name && <h3 className="font-bold">{cat.name}</h3>}
              <div className="mt-1 divide-y divide-black/10">
                {cat.items.slice(0, 8).map((it, i) => (
                  <div key={i} className="flex items-start justify-between gap-4 py-3">
                    <span className="min-w-0">
                      <span className="font-medium">{str(it.name)}</span>
                      {(str(it.desc) || str(it.description)) && (
                        <span className="block text-sm" style={muted ? { color: muted } : undefined}>
                          {str(it.desc) || str(it.description)}</span>)}
                      {Number(it.price) > 0 && (
                        <span className="mt-1 block font-bold">
                          ₹{Number(it.price).toLocaleString("en-IN")}</span>)}
                    </span>
                    <button type="button" className="shrink-0 rounded-full px-4 py-2 text-sm font-semibold"
                      style={{ background: button, color: buttonText }}>Add +</button>
                  </div>))}
              </div>
            </div>)) : (
            <p className="rounded-2xl border border-dashed border-black/15 p-4 text-sm"
              style={muted ? { color: muted } : undefined}>
              Live menu items from Inventory appear here on the published page,
              each with an Add button for ordering.</p>)}
        </fieldset>
      );
    }
    case "location": {
      const hours = Array.isArray(block.hours)
        ? block.hours.filter((h): h is string => typeof h === "string")
        : str(block.hours) ? [str(block.hours)] : [];
      return (
        <div className="mt-4 space-y-2 break-words">
          {str(block.address) && <p>📍 {str(block.address)}</p>}
          {str(block.phone) && <p>📞 {str(block.phone)}</p>}
          {str(block.email) && <p className="break-all">✉️ {str(block.email)}</p>}
          {hours.map((h) => <p key={h}>🕐 {h}</p>)}
          {!str(block.address) && !str(block.phone) && !hours.length && (
            <p className="text-sm" style={muted ? { color: muted } : undefined}>
              Address, hours, phone and a map appear here on the published page.</p>)}
        </div>
      );
    }
    case "whatsapp-cta":
      return (
        <p className="mt-4">
          <span className="inline-block max-w-full rounded-full bg-[#25D366] px-6 py-3 text-center font-semibold text-white shadow">
            💬 {str(block.label) || str(block.cta) || "Chat on WhatsApp"}</span>
          {str(block.phone) && (
            <span className="mt-2 block text-sm" style={muted ? { color: muted } : undefined}>
              {str(block.phone)}</span>)}
        </p>
      );
    case "reviews": {
      const quotes = recs(block.items)
        .map((it) => ({ quote: str(it.quote) || str(it.text), name: str(it.name) }))
        .filter((q) => q.quote);
      return (
        <div className={`mt-4 grid gap-4 ${gridCls}`}>
          {(quotes.length ? quotes : [{ quote: "Approved customer reviews appear here on the published page.", name: "" }])
            .map((q, i) => (
              <blockquote key={i} className="min-w-0 rounded-2xl border border-black/10 p-4">
                <p>“{q.quote}”</p>
                {q.name && <footer className="mt-2 text-sm font-semibold">— {q.name}</footer>}
              </blockquote>))}
        </div>
      );
    }
    case "carousel": {
      const slides = recs(block.slides);
      const titles = slides.length
        ? slides.map((s) => str(s.title) || str(s.quote) || str(s.text)).filter(Boolean)
        : Array.isArray(block.images)
          ? block.images.filter((x): x is string => typeof x === "string")
              .map((_, i) => `Photo ${i + 1}`)
          : recs(block.items).map((it) => str(it.name) || str(it.quote)).filter(Boolean);
      return (
        <div className="mt-4 rounded-2xl border border-black/10 p-4">
          <p className="font-semibold">{titles[0] || "Carousel"}</p>
          <p className="mt-1 text-sm" style={muted ? { color: muted } : undefined}>
            {titles.length
              ? `‹ ${titles.length} slides, auto-playing with arrows, dots and swipe ›`
              : "Add slides or photos in the section settings — the carousel appears here."}
          </p>
          {titles.length > 1 && (
            <p aria-hidden className="mt-2 flex gap-1.5">
              {titles.slice(0, 8).map((_, i) => (
                <span key={i} className="h-2.5 rounded-full"
                  style={{ width: i === 0 ? 24 : 10,
                    background: i === 0 ? (button || "#14532D") : "#00000033" }} />
              ))}
            </p>
          )}
        </div>
      );
    }
    case "custom-list": {
      const items = recs(block.items).filter((it) => str(it.name) || str(it.title));
      return (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {(items.length ? items : [{ name: "Your items appear here" }])
            .slice(0, 6).map((it, i) => (
              <div key={i} className="min-w-0 rounded-2xl border border-black/10 p-4">
                <p className="font-semibold">{str(it.name) || str(it.title)}</p>
                {(str(it.desc) || str(it.description)) && (
                  <p className="mt-1 text-sm" style={muted ? { color: muted } : undefined}>
                    {str(it.desc) || str(it.description)}</p>
                )}
              </div>
            ))}
        </div>
      );
    }
    default:
      return null;
  }

  return (
    <fieldset disabled className="mt-4 min-w-0">
      <div className={`grid gap-3 [&>*]:min-w-0 ${gridCls}`}>
        {fields}
        {SUBMIT_LABELS[type] && (
          <span className={`px-6 py-3 text-center font-semibold ${spanCls}`}
            style={{ background: button, color: buttonText, borderRadius: radius }}>
            {SUBMIT_LABELS[type]}</span>)}
      </div>
    </fieldset>
  );
}
