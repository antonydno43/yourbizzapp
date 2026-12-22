/**
 * Non-form functional blocks: a visible WhatsApp call-to-action
 * section (in addition to the existing floating WhatsApp button) and
 * a location block with address, hours, phone and a keyless map
 * embed. Server-renderable (no hooks).
 */

import type { FlowBlockContext } from "./types";

/** Unedited placeholder copy is never sent to the map as a real place. */
const isPlaceholder = (v: string) =>
  /your (address|street|city|location)|placeholder|example\.|123 (main|your)|address (here|line)|tbd|xxx|lorem/i.test(v);

const mapEmbedUrl = (q: string) =>
  `https://www.google.com/maps?q=${encodeURIComponent(q)}&output=embed`;
const directionsUrl = (q: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

export function WhatsAppCtaBlock({
  ctx, heading, sub, phone, message, label,
}: {
  ctx: FlowBlockContext; heading: string; sub?: string;
  phone: string; message?: string; label?: string;
}) {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  const href = `https://wa.me/${digits}${
    message ? `?text=${encodeURIComponent(message)}` : ""}`;
  return (
    <section className="rounded-3xl p-6 text-center shadow-sm sm:p-10"
      style={{ background: ctx.theme.surface }}>
      <h2 className="text-2xl font-bold sm:text-3xl"
        style={{ fontFamily: ctx.theme.headingFont }}>{heading}</h2>
      {sub && <p className="mx-auto mt-2 max-w-xl" style={{ color: ctx.theme.muted }}>{sub}</p>}
      <a href={href} target="_blank" rel="noreferrer"
        className="mt-6 inline-flex max-w-full flex-wrap items-center justify-center gap-2 bg-[#25D366] px-6 py-3.5 text-center font-semibold break-words text-white shadow focus-visible:outline-2 focus-visible:outline-offset-2 sm:px-7"
        style={{ borderRadius: ctx.theme.radius }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.2 14.2c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.4-.7-2.9-1.2-4.7-4.1-4.9-4.3-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.4.5c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1.1 2.2 1.4 2.5 1.6.3.1.5.1.7-.1l1-1.2c.2-.3.4-.2.7-.1l2.1 1c.3.2.5.3.6.4 0 .1 0 .7-.2 1.3Z" />
        </svg>
        {label || "Chat on WhatsApp"}
      </a>
      <p className="mt-3 text-sm" style={{ color: ctx.theme.muted }}>
        {phone}
      </p>
    </section>
  );
}

export function LocationBlock({
  ctx, heading, address, hours, hoursPlaceholder, phone, email, city, mapQuery,
  mapEmbedUrl: embedOverride, directionsHref,
}: {
  ctx: FlowBlockContext; heading: string; address?: string;
  hours?: string | string[]; hoursPlaceholder?: boolean;
  phone?: string; email?: string;
  city?: string; mapQuery?: string;
  mapEmbedUrl?: string; directionsHref?: string;
}) {
  const hourLines = (Array.isArray(hours) ? hours : hours ? [hours] : [])
    .filter((h) => h && h.trim());
  const query = mapQuery ||
    (address && !isPlaceholder(address) ? address : "") ||
    (city && !isPlaceholder(city) ? `${ctx.brand} ${city}` : "");
  const embed = embedOverride && /^https:\/\/www\.google\.com\/maps/.test(embedOverride)
    ? embedOverride : query ? mapEmbedUrl(query) : "";
  const directions = directionsHref && /^https:\/\//.test(directionsHref)
    ? directionsHref : query ? directionsUrl(query) : "";
  if (!address && !hourLines.length && !phone && !email && !embed) return null;
  const telHref = (phone ?? "").replace(/[^\d+]/g, "");
  return (
    <section>
      <h2 className="text-2xl font-bold sm:text-3xl"
        style={{ fontFamily: ctx.theme.headingFont }}>{heading}</h2>
      <div className={`mt-5 grid grid-cols-1 gap-8 [&>*]:min-w-0 ${embed ? "md:grid-cols-2" : "max-w-2xl"}`}>
        <div className="space-y-3">
          {address && (
            <p className={isPlaceholder(address) ? "italic" : ""}
              style={{ color: ctx.theme.muted }}>
              📍 <span className="whitespace-pre-line">{address}</span>
            </p>
          )}
          {phone && (
            <p>📞 <a href={`tel:${telHref}`}
              className="font-semibold break-all underline-offset-4 hover:underline">{phone}</a></p>
          )}
          {email && (
            <p>✉️ <a href={`mailto:${email}`}
              className="break-all underline-offset-4 hover:underline">{email}</a></p>
          )}
          {hourLines.length > 0 && (
            <div style={{ color: ctx.theme.muted }}>
              <p className="font-semibold" style={{ color: ctx.theme.text }}>🕐 Opening hours</p>
              {hourLines.map((h) => <p key={h} className="whitespace-pre-line">{h}</p>)}
              {hoursPlaceholder && (
                <p className="text-sm italic">
                  Hours to be confirmed — edit in Pages.
                </p>
              )}
            </div>
          )}
        </div>
        {embed && (
          <div>
            <iframe title={`Map — ${ctx.brand}${city ? `, ${city}` : ""}`}
              src={embed} loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              className="h-72 w-full rounded-2xl border border-black/10" />
            {directions && (
            <p className="mt-2">
              <a href={directions} target="_blank" rel="noreferrer"
                className="text-sm font-semibold underline underline-offset-4"
                style={{ color: ctx.theme.primary }}>Get directions →</a>
            </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
