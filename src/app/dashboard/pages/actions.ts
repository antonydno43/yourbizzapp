"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { generatePageDraft, generateGuidedPage, PAGE_THEMES, blockId, dbSafePageTheme, effectivePageTheme, isPageThemeConstraintError, pageThemeDesign, pageThemeWriteAttempts, type GuidedAnswers, type WorkspaceContext } from "@/lib/urbis/generate";
import { enrichPageDraftImages } from "@/lib/urbis/images";
import { titleValidationError } from "@/lib/title-validation";
import { applyNavLinksToBlocks, sanitizeNavLinks } from "@/lib/page-links";

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "page";
async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return { org, supabase: await createClient() };
}
export async function createPage(formData: FormData) {
  const { org } = await ctx();
  const title = String(formData.get("title") ?? "").trim().slice(0, 120);
  const invalid = titleValidationError(title, "page title");
  if (invalid) redirect(`/dashboard/pages?error=${encodeURIComponent(invalid)}`);
  const draft = await enrichPageDraftImages(generatePageDraft(title, title));
  const r = await insertPageDraft(org.orgId, draft, title);
  if ("error" in r) redirect(`/dashboard/pages?error=${encodeURIComponent(r.error.includes("pages") ? "Apply migration 20261218180000_urbis_ai_pages.sql in Supabase first." : r.error)}`);
  redirect(`/dashboard/pages/${r.id}?created=1`);
}
/**
 * Blank page: empty draft (no blocks) straight into the canvas, where
 * "add a section" / Ask Urbis fills it. Title is optional — blank
 * becomes "Untitled page"; a typed title still passes junk validation.
 */
export async function createBlankPage(formData: FormData) {
  const { org } = await ctx();
  const typed = String(formData.get("title") ?? "").trim().slice(0, 120);
  if (typed) {
    const invalid = titleValidationError(typed, "page title");
    if (invalid) redirect(`/dashboard/pages?error=${encodeURIComponent(invalid)}`);
  }
  const title = typed || "Untitled page";
  const r = await insertPageDraft(org.orgId, { blocks: [] }, title);
  if ("error" in r) redirect(`/dashboard/pages?error=${encodeURIComponent(
    r.error.includes("pages") ? "Apply migration 20261218180000_urbis_ai_pages.sql in Supabase first." : r.error)}`);
  redirect(`/dashboard/pages/${r.id}?created=1`);
}
export async function savePage(id: string, payload: { title: string; slug: string; theme: string; blocks: unknown[]; seo_title: string; seo_description: string }) {
  const { org, supabase } = await ctx();
  const row: Record<string, unknown> = {
    title: payload.title.slice(0, 160), slug: slugify(payload.slug), theme: payload.theme,
    blocks: payload.blocks, seo_title: payload.seo_title.slice(0, 160), seo_description: payload.seo_description.slice(0, 300),
    design: pageThemeDesign(payload.theme),
  };
  let { error } = await supabase.from("pages").update(row).eq("id", id).eq("org_id", org.orgId);
  if (error && isPageThemeConstraintError(error.message))
    ({ error } = await supabase.from("pages")
      .update({ ...row, theme: dbSafePageTheme(payload.theme) })
      .eq("id", id).eq("org_id", org.orgId));
  if (error && /design|column|schema cache|PGRST204/i.test(error.message)) {
    // Pre-canvas schema has no design column: DB-safe theme alone.
    const { design: _design, ...legacy } = row;
    ({ error } = await supabase.from("pages")
      .update({ ...legacy, theme: dbSafePageTheme(payload.theme) })
      .eq("id", id).eq("org_id", org.orgId));
  }
  revalidatePath("/dashboard/pages");
  return error ? { ok: false, message: error.message } : { ok: true, message: "Saved." };
}
export async function togglePublish(formData: FormData) {
  const { org, supabase } = await ctx();
  const id = String(formData.get("id")); const publish = formData.get("publish") === "1";
  if (publish) {
    const r = await publishPageDraft(id);
    redirect(`/dashboard/pages?${r.ok ? "done=Page published" : `error=${encodeURIComponent(r.message)}`}`);
  }
  const { error } = await supabase.from("pages").update({ is_published: false }).eq("id", id).eq("org_id", org.orgId);
  redirect(`/dashboard/pages?${error ? `error=${encodeURIComponent(error.message)}` : `done=${publish ? "Page published" : "Page unpublished"}`}`);
}
export async function duplicatePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const { data } = await supabase.from("pages").select("*").eq("id", String(formData.get("id"))).eq("org_id", org.orgId).maybeSingle();
  if (!data) redirect("/dashboard/pages?error=Page not found in this workspace.");
  const src = data as Record<string, unknown>;
  const trueTheme = effectivePageTheme(src.theme,
    (src.draft_design ?? src.design) as Record<string, unknown> | null);
  const copyRow: Record<string, unknown> = {
    org_id: org.orgId, title: `${data.title} copy`, slug: `${data.slug}-copy-${Math.random().toString(36).slice(2, 5)}`,
    theme: trueTheme, blocks: (data.blocks as Record<string, unknown>[]).map((b) => ({ ...b, id: blockId() })),
    design: pageThemeDesign(trueTheme, src.design as Record<string, unknown> | null),
    draft_design: pageThemeDesign(trueTheme, src.draft_design as Record<string, unknown> | null),
    seo_title: data.seo_title, seo_description: data.seo_description,
  };
  let copy: { id: string } | null = null; let error: { message: string } | null = null;
  for (const attempt of pageThemeWriteAttempts(copyRow)) {
    const r = await supabase.from("pages").insert(attempt).select("id").single()
      .then((x) => x, () => ({ data: null, error: { message: "design" } }));
    if (!r.error && r.data) { copy = r.data as { id: string }; error = null; break; }
    error = r.error;
    if (!isPageThemeConstraintError(error?.message ?? "")) break;
  }
  if (!copy && error && /design|column|schema cache|PGRST204/i.test(error.message)) {
    const { design: _d, draft_design: _dd, ...legacy } = copyRow;
    const r = await supabase.from("pages")
      .insert({ ...legacy, theme: dbSafePageTheme(trueTheme) }).select("id").single();
    copy = r.data as { id: string } | null; error = r.error;
  }
  if (error || !copy) redirect(`/dashboard/pages?error=${encodeURIComponent(error?.message ?? "Could not duplicate the page.")}`);
  // Land straight in the duplicated page's canvas, ready to edit.
  redirect(`/dashboard/pages/${copy.id}`);
}
export async function deletePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const id = String(formData.get("id"));
  // Soft delete (undo-able) when the Pages-pro migration is applied;
  // hard delete as pre-migration fallback.
  const soft = await supabase.from("pages")
    .update({ deleted_at: new Date().toISOString(), is_published: false })
    .eq("id", id).eq("org_id", org.orgId);
  if (soft.error) {
    const { error } = await supabase.from("pages").delete().eq("id", id).eq("org_id", org.orgId);
    redirect(`/dashboard/pages?${error ? `error=${encodeURIComponent(error.message)}` : "done=Page deleted"}`);
  }
  redirect("/dashboard/pages?done=Page deleted — restore it from Recently deleted below if needed");
}
export async function restorePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const { error } = await supabase.from("pages").update({ deleted_at: null })
    .eq("id", String(formData.get("id"))).eq("org_id", org.orgId);
  redirect(`/dashboard/pages?${error ? `error=${encodeURIComponent(error.message)}` : "done=Page restored (as draft)"}`);
}
export async function createFromTemplate(formData: FormData) {
  const { org } = await ctx();
  const industry = String(formData.get("industry") ?? "generic");
  const title = String(formData.get("title") ?? "").trim().slice(0, 120) || org.orgName;
  const invalid = titleValidationError(title, "page title");
  if (invalid) redirect(`/dashboard/pages?error=${encodeURIComponent(invalid)}`);
  const draft = await enrichPageDraftImages(generatePageDraft(`${industry} page for ${title}`, title));
  const r = await insertPageDraft(org.orgId, draft, title);
  if ("error" in r) redirect(`/dashboard/pages?error=${encodeURIComponent(r.error)}`);
  redirect(`/dashboard/pages/${r.id}?created=1`);
}


/** Workspace data so generated pages use real products/contact, not filler. */
export async function workspacePageContext(): Promise<WorkspaceContext> {
  const { org, supabase } = await ctx();
  const [{ data: products }, { data: orgRow }, { count: testimonials }] = await Promise.all([
    supabase.from("products").select("name, price_paise").eq("org_id", org.orgId).eq("active", true)
      .order("created_at", { ascending: false }).limit(8).then((r) => r, () => ({ data: [] })),
    supabase.from("organizations").select("settings").eq("id", org.orgId).maybeSingle()
      .then((r) => r, () => ({ data: null })),
    supabase.from("testimonials").select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).eq("approved", true).then((r) => r, () => ({ count: 0 })),
  ]);
  const s = ((orgRow as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as Record<string, unknown>;
  const str = (k: string) => typeof s[k] === "string" && s[k] ? String(s[k]) : undefined;
  return {
    orgName: org.orgName,
    products: ((products ?? []) as { name: string; price_paise: number }[])
      .map((p) => ({ name: p.name, price: Math.round(p.price_paise / 100) })),
    phone: str("phone") ?? str("whatsapp") ?? str("contact_phone"),
    email: str("email") ?? str("contact_email"),
    address: str("address"),
    hasTestimonials: (testimonials ?? 0) > 0,
  };
}

/**
 * Insert a generated page draft, storing theme/design/meta where the
 * schema allows. pages.theme is a checked text key; design/draft_design
 * jsonb arrive with the canvas migration (20261218210000), so a
 * missing-column error retries without them instead of failing.
 * generateGuidedPage may return design + meta (seoTitle/seoDescription)
 * alongside theme — read defensively so older drafts keep working.
 */
export interface PageDraftLike {
  title?: string; blocks: unknown[]; theme?: unknown;
  design?: Record<string, unknown>;
  meta?: { seoTitle?: string; seo_title?: string; title?: string;
           seoDescription?: string; seo_description?: string; description?: string };
}
const PAGE_THEME_KEYS = Object.keys(PAGE_THEMES);
export async function insertPageDraft(orgId: string, draft: PageDraftLike, title: string):
  Promise<{ id: string } | { error: string }> {
  const supabase = await createClient();
  const theme = typeof draft.theme === "string" && PAGE_THEME_KEYS.includes(draft.theme)
    ? draft.theme : "cream";
  const design: Record<string, unknown> = pageThemeDesign(theme, {
    ...(draft.design ?? {}),
    ...(draft.theme && typeof draft.theme === "object" ? draft.theme as Record<string, unknown> : {}),
  });
  const seoTitle = (draft.meta?.seoTitle ?? draft.meta?.seo_title ?? draft.meta?.title ?? title).slice(0, 160);
  const seoDescription = (draft.meta?.seoDescription ?? draft.meta?.seo_description
    ?? draft.meta?.description ?? `${title} — services, pricing and enquiries.`).slice(0, 300);
  const slug = `${slugify(title)}-${Math.random().toString(36).slice(2, 5)}`;
  // Real theme first; DB-safe fallback (tokens in design jsonb) if
  // pages_theme_check rejects it; legacy row if design columns are
  // missing. Guided builds died on the constraint Dec 21 — never again.
  const full: Record<string, unknown> = { org_id: orgId, title, slug, theme,
    blocks: draft.blocks, draft_blocks: draft.blocks, design, draft_design: design,
    seo_title: seoTitle, seo_description: seoDescription };
  const legacy: Record<string, unknown> = { org_id: orgId, title, slug, theme,
    blocks: draft.blocks, seo_title: seoTitle, seo_description: seoDescription };
  const attempts = [...pageThemeWriteAttempts(full), ...pageThemeWriteAttempts(legacy)];
  let lastError = "Could not create the page.";
  for (const row of attempts) {
    const { data, error } = await supabase.from("pages").insert(row)
      .select("id").single().then((r) => r, () => ({ data: null, error: { message: "draft_blocks" } }));
    if (!error && data) return { id: data.id as string };
    lastError = error?.message ?? lastError;
    if (!isPageThemeConstraintError(lastError) &&
        !/draft_blocks|draft_design|design|column|schema cache|PGRST204/i.test(lastError)) break;
  }
  return { error: lastError };
}

/** Guided creation: prompt + answers -> draft page shaped by both. */
export async function createGuidedPage(prompt: string, name: string, answers: GuidedAnswers) {
  const invalidPrompt = titleValidationError(prompt, "description of your page");
  if (invalidPrompt) return { ok: false, message: invalidPrompt };
  // A shop name typed in the guided wizard wins over the name field;
  // the "workspace" sentinel means "use my workspace name".
  const answerName = answers.businessName?.trim();
  const typedName = answerName && answerName !== "workspace" ? answerName : name.trim();
  if (typedName) {
    const invalidName = titleValidationError(typedName, "page title");
    if (invalidName) return { ok: false, message: invalidName };
  }
  const { org } = await ctx();
  const title = typedName.slice(0, 120) || org.orgName;
  const context = await workspacePageContext();
  const draft = await enrichPageDraftImages(generateGuidedPage(prompt, title, answers, context));
  const r = await insertPageDraft(org.orgId, draft, title);
  return "error" in r ? { ok: false, message: r.error } : { ok: true, id: r.id };
}

export interface PageDraftPayload {
  title: string; slug: string; theme: string; blocks: unknown[];
  seo_title: string; seo_description: string;
  design?: Record<string, unknown>;
  social_image_url?: string; noindex?: boolean; connected_form_slug?: string;
}
/** Autosave editor working copy — never touches the live page. */
export async function savePageDraft(id: string, payload: PageDraftPayload) {
  const { org, supabase } = await ctx();
  const full = {
    title: payload.title.slice(0, 160), slug: slugify(payload.slug), theme: payload.theme,
    draft_blocks: payload.blocks,
    draft_design: pageThemeDesign(payload.theme, payload.design ?? {}),
    seo_title: payload.seo_title.slice(0, 160), seo_description: payload.seo_description.slice(0, 300),
    social_image_url: payload.social_image_url?.slice(0, 500) || null,
    noindex: !!payload.noindex,
    connected_form_slug: payload.connected_form_slug?.slice(0, 120) || null,
  };
  let { error } = await supabase.from("pages").update(full).eq("id", id).eq("org_id", org.orgId);
  if (error && isPageThemeConstraintError(error.message))
    ({ error } = await supabase.from("pages")
      .update({ ...full, theme: dbSafePageTheme(payload.theme) })
      .eq("id", id).eq("org_id", org.orgId));
  if (!error) { revalidatePath("/dashboard/pages"); return { ok: true, message: "Draft saved." }; }
  if (/draft_blocks|draft_design|social_image|noindex|connected_form/.test(error.message)) {
    // Pre-canvas migration: save straight to live blocks (old behaviour).
    const legacy = await savePage(id, payload);
    return { ok: legacy.ok, message: legacy.ok ? "Saved (apply Pages canvas migration for draft/publish)." : legacy.message };
  }
  return { ok: false, message: error.message };
}
/** Publish: copy draft -> live and mark published. */
export async function publishPageDraft(id: string) {
  const { org, supabase } = await ctx();
  const { data: page, error: loadError } = await supabase.from("pages").select("*")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (loadError || !page) return { ok: false, message: loadError?.message ?? "Page not found." };
  const row = page as Record<string, unknown>;
  const patch: Record<string, unknown> = {
    is_published: true,
    blocks: (row.draft_blocks as unknown[]) ?? row.blocks,
  };
  if (row.draft_design) patch.design = row.draft_design;
  patch.theme = effectivePageTheme(row.theme,
    (row.draft_design ?? row.design) as Record<string, unknown> | null);
  const { error } = await supabase.from("pages")
    .update({ ...patch, published_at: new Date().toISOString() })
    .eq("id", id).eq("org_id", org.orgId)
    .then((r) => r, () => ({ error: { message: "published_at" } }));
  if (error) {
    let retry = await supabase.from("pages").update(patch).eq("id", id).eq("org_id", org.orgId);
    if (retry.error && isPageThemeConstraintError(retry.error.message))
      retry = await supabase.from("pages")
        .update({ ...patch, theme: dbSafePageTheme(patch.theme) })
        .eq("id", id).eq("org_id", org.orgId);
    if (retry.error) return { ok: false, message: retry.error.message };
  }
  revalidatePath("/dashboard/pages");
  return { ok: true, message: "Published — your live page is updated." };
}

/**
 * Menu replication: put this page's site menu (navLinks) on every
 * other page of the workspace, so visitors get the same menu
 * everywhere. Only the navLinks config is copied — into both the
 * draft and the live blocks, so a published sibling shows the menu
 * immediately while its other unpublished edits stay unpublished.
 * Pages with no hero/footer to carry a menu are skipped and counted,
 * never given a surprise section. Org-scoped throughout.
 */
export async function syncSiteNavToSiblings(pageId: string, rawNav: unknown) {
  const { org, supabase } = await ctx();
  const { data: pages, error } = await supabase.from("pages")
    .select("id, slug, blocks, draft_blocks")
    .eq("org_id", org.orgId).limit(100);
  if (error || !pages) return { ok: false, updated: 0, skipped: 0,
    message: error?.message ?? "Could not load this workspace's pages." };
  const rows = pages as { id: string; slug: string;
    blocks: unknown; draft_blocks: unknown }[];
  if (!rows.some((r) => r.id === pageId))
    return { ok: false, updated: 0, skipped: 0, message: "Page not found in this workspace." };
  const navLinks = sanitizeNavLinks(rawNav, rows.map((r) => r.slug));
  if (!navLinks.length)
    return { ok: false, updated: 0, skipped: 0,
      message: "Tick at least one page for the menu first." };
  let updated = 0; let skipped = 0;
  for (const row of rows) {
    if (row.id === pageId) continue;
    const patch: Record<string, unknown> = {};
    for (const key of ["blocks", "draft_blocks"] as const) {
      const blocks = row[key];
      if (!Array.isArray(blocks)) continue;
      const applied = applyNavLinksToBlocks(
        blocks as Record<string, unknown>[], navLinks);
      if (applied.touched) patch[key] = applied.blocks;
    }
    if (!Object.keys(patch).length) { skipped++; continue; }
    const { error: updateError } = await supabase.from("pages")
      .update(patch).eq("id", row.id).eq("org_id", org.orgId);
    if (updateError) { skipped++; continue; }
    updated++;
  }
  revalidatePath("/dashboard/pages");
  return { ok: true, updated, skipped,
    message: `Menu applied to ${updated} other page${updated === 1 ? "" : "s"}` +
      (skipped ? ` · ${skipped} skipped (no hero/footer section to carry it)` : "") +
      " — published pages show it now." };
}
