/**
 * Cross-app embeds: single-source references between Pages blocks and
 * the app that owns the record (Forms, Inventory, Reviews, Desk,
 * Campaigns). Pure helpers only — no DB, no React — so the public
 * renderer, both editors and the tests all share one definition of
 * "embedded where" and "which form does this block show".
 *
 * The rule: a block REFERENCES the owning record (formSlug, live
 * menu/products/reviews/KB reads). It never carries a copied snapshot
 * that can drift. Inline `fields` on a form block are the legacy
 * exception; converting them to a Forms record (see embed-actions)
 * removes the snapshot and leaves only the reference.
 */
import type { FormField } from "./form-fields";

export interface EmbedBlock {
  type?: unknown;
  formSlug?: unknown;
  fields?: unknown;
  [key: string]: unknown;
}

export interface EmbedPage {
  id: string;
  title?: string | null;
  slug?: string | null;
  is_published?: boolean | null;
  blocks?: unknown;
  draft_blocks?: unknown;
  connected_form_slug?: string | null;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export const blocksOf = (v: unknown): EmbedBlock[] =>
  (Array.isArray(v) ? v.filter((b): b is EmbedBlock =>
    !!b && typeof b === "object") : []);

/** Every distinct Forms slug a page embeds: page-level connected form
 *  first, then each form block's own reference, in block order. */
export function embeddedFormSlugs(
  blocks: unknown, connectedFormSlug?: string | null,
): string[] {
  const out: string[] = [];
  const add = (slug: string) => { if (slug && !out.includes(slug)) out.push(slug); };
  add(str(connectedFormSlug));
  for (const b of blocksOf(blocks))
    if (b.type === "form") add(str(b.formSlug));
  return out;
}

export interface EmbeddedForm<T> { slug: string; fields: T[] }

/**
 * Which Forms record a form block renders. A block with its own
 * formSlug shows THAT form and no other (previously the page loaded
 * one connected form and every block rendered it or fell back to a
 * stale inline snapshot). A block with no reference uses the
 * page-level connected form, else its inline fields / built-in
 * enquiry (null here).
 */
export function resolveEmbeddedForm<F extends { slug: string }>(
  block: EmbedBlock,
  formsBySlug: ReadonlyMap<string, F>,
  connectedFormSlug?: string | null,
): F | null {
  const own = str(block.formSlug);
  if (own) return formsBySlug.get(own) ?? null;
  const connected = str(connectedFormSlug);
  return connected ? formsBySlug.get(connected) ?? null : null;
}

export interface PageEmbedRef {
  id: string; title: string; slug: string;
  isPublished: boolean;
  /** Reference is in the live blocks / page-level connected form. */
  live: boolean;
  /** Reference is only (or also) in the unpublished draft. */
  draft: boolean;
  editorHref: string;
}

const pageRef = (p: EmbedPage, live: boolean, draft: boolean): PageEmbedRef => ({
  id: p.id,
  title: str(p.title) || "Untitled page",
  slug: str(p.slug),
  isPublished: p.is_published === true,
  live, draft,
  editorHref: pageEditorHref(p.id),
});

/** Pages embedding a given form (live and/or draft), for the Forms
 *  builder's "Embedded on pages" back-link list. */
export function pagesEmbeddingForm(
  pages: readonly EmbedPage[], formSlug: string,
): PageEmbedRef[] {
  const slug = str(formSlug);
  if (!slug) return [];
  const out: PageEmbedRef[] = [];
  for (const p of pages) {
    const live = embeddedFormSlugs(p.blocks, p.connected_form_slug).includes(slug);
    const draft = embeddedFormSlugs(p.draft_blocks, p.connected_form_slug)
      .includes(slug);
    if (live || draft) out.push(pageRef(p, live, draft && !live));
  }
  return out;
}

/** Pages containing any of the given block types (live and/or draft),
 *  for Inventory / Desk / Campaigns / Settings back-link lists. */
export function pagesWithBlockTypes(
  pages: readonly EmbedPage[], types: readonly string[],
): PageEmbedRef[] {
  const wanted = new Set(types);
  const has = (v: unknown) =>
    blocksOf(v).some((b) => typeof b.type === "string" && wanted.has(b.type));
  const out: PageEmbedRef[] = [];
  for (const p of pages) {
    const live = has(p.blocks);
    const draft = has(p.draft_blocks);
    if (live || draft) out.push(pageRef(p, live, draft && !live));
  }
  return out;
}

// ---- bidirectional link targets -------------------------------------

export const formBuilderHref = (formId: string) =>
  `/dashboard/forms/${encodeURIComponent(formId)}/builder`;
export const formResponsesHref = (formId: string) =>
  `/dashboard/forms/${encodeURIComponent(formId)}/responses`;
export const pageEditorHref = (pageId: string) =>
  `/dashboard/pages/${encodeURIComponent(pageId)}`;

export interface EmbedSource {
  app: string;
  /** Where the owning record is edited. */
  href: string;
  linkLabel: string;
  /** One plain sentence: what is single-sourced, what stays page copy. */
  note: string;
  /** Block types that embed this app's records. */
  blockTypes: string[];
}

/**
 * Owning app per embedded block type. Services/pricing/faq items are
 * deliberately absent: they are page copy (a price list written for
 * this page), not records owned elsewhere — the panel says so instead
 * of pretending they sync with Inventory/Desk.
 */
export const EMBED_SOURCES: Record<string, EmbedSource> = {
  inventory: {
    app: "Inventory",
    href: "/dashboard/inventory",
    linkLabel: "Edit products & prices in Inventory",
    note: "Menu and product sections read live Inventory records — change a price or stock there and this page shows it. Nothing is copied into the page.",
    blockTypes: ["live-menu", "order", "products"],
  },
  reviews: {
    app: "Reviews",
    href: "/dashboard/modules/reviews",
    linkLabel: "Moderate reviews",
    note: "Approved customer reviews appear here automatically from the Reviews module. Quotes typed into this section are page copy that overrides them.",
    blockTypes: ["reviews", "reviews-submit", "testimonials"],
  },
  desk: {
    app: "Desk",
    href: "/dashboard/cases",
    linkLabel: "Edit help articles & tickets in Desk",
    note: "The support section shows your published Desk help articles live. FAQ questions typed into this page are page copy only.",
    blockTypes: ["support", "faq"],
  },
  campaigns: {
    app: "Campaigns",
    href: "/dashboard/campaigns",
    linkLabel: "Manage subscribers & campaigns",
    note: "Newsletter signups from this page join the same audience Campaigns sends to — one subscriber list, no copy on the page.",
    blockTypes: ["newsletter"],
  },
};

export const embedSourceForBlock = (type: string): EmbedSource | null =>
  Object.values(EMBED_SOURCES).find((s) => s.blockTypes.includes(type)) ?? null;

// ---- form quick-edit (Pages panel writes the same Forms record) -----

export interface FormQuickEdit {
  /** Label/required changes keyed by existing field id. */
  fieldEdits?: { id: string; label?: string; required?: boolean }[];
  /** New fields to append (id generated when omitted). */
  addFields?: { id?: string; label: string; type?: string; required?: boolean }[];
  removeFieldIds?: string[];
}

export type QuickEditResult =
  | { ok: true; fields: FormField[] }
  | { ok: false; error: string };

const slugId = (label: string, taken: Set<string>) => {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "").slice(0, 40) || "field";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
  return id;
};

/**
 * Apply a Pages-panel quick edit to a form's field list. Pure: the
 * input is never mutated, unknown field ids are ignored (the form may
 * have changed in Forms since the page loaded), and the result is
 * what gets written back to the SAME web_forms record.
 */
export function applyFormQuickEdit(
  fields: readonly FormField[], edit: FormQuickEdit,
): QuickEditResult {
  const remove = new Set(edit.removeFieldIds ?? []);
  let next = fields.filter((f) => !remove.has(f.id)).map((f) => ({ ...f }));
  for (const e of edit.fieldEdits ?? []) {
    const field = next.find((f) => f.id === e.id);
    if (!field) continue;
    if (e.label !== undefined) {
      const label = e.label.trim().slice(0, 160);
      if (!label) return { ok: false, error: "A field label cannot be empty." };
      field.label = label;
    }
    if (e.required !== undefined) field.required = e.required;
  }
  const taken = new Set(next.map((f) => f.id));
  for (const add of edit.addFields ?? []) {
    const label = add.label.trim().slice(0, 160);
    if (!label) return { ok: false, error: "A new field needs a label." };
    const id = add.id && !taken.has(add.id) ? add.id : slugId(label, taken);
    taken.add(id);
    next = [...next, {
      id, label, type: add.type || "text",
      ...(add.required ? { required: true } : {}),
    }];
  }
  if (!next.length)
    return { ok: false, error: "A form needs at least one field — remove the section instead, or edit the form in Forms." };
  if (next.length > 200)
    return { ok: false, error: "Form is too large (max 200 fields)." };
  return { ok: true, fields: next };
}

/**
 * Legacy inline block fields ({key|id,label,type,required,options})
 * converted to real Forms fields, so "Move to Forms" creates the
 * single record the block then references. Unknown/empty input falls
 * back to the built-in enquiry fields the block showed before.
 */
export function inlineFieldsToFormFields(inline: unknown): FormField[] {
  const taken = new Set<string>();
  const out: FormField[] = [];
  for (const raw of blocksOf(inline)) {
    const label = str(raw.label) || str(raw.key) || str(raw.id);
    if (!label) continue;
    const wanted = str(raw.key) || str(raw.id);
    const id = wanted && !taken.has(wanted) ? wanted : slugId(label, taken);
    taken.add(id);
    const type = str(raw.type) === "message" ? "textarea" : str(raw.type) || "text";
    out.push({
      id, label: label.slice(0, 160), type,
      ...(raw.required === true ? { required: true } : {}),
      ...(Array.isArray(raw.options)
        ? { options: raw.options.filter((o): o is string =>
            typeof o === "string" && !!o.trim()).slice(0, 50) }
        : {}),
      ...(str(raw.placeholder) ? { placeholder: str(raw.placeholder) } : {}),
    });
    if (out.length >= 50) break;
  }
  if (out.length) return out;
  return [
    { id: "name", label: "Your name", type: "name", required: true, mapTo: "name" },
    { id: "phone", label: "Phone / WhatsApp", type: "phone", required: true, mapTo: "phone" },
    { id: "email", label: "Email", type: "email", mapTo: "email" },
    { id: "message", label: "What do you need?", type: "textarea", mapTo: "message" },
  ];
}
