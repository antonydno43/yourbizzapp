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
type Supabase = Awaited<ReturnType<typeof createClient>>;
type DbError = { message: string; code?: string };
/** RLS (can_edit_org) blocks rep/viewer writes as 0-row updates with
 *  no error — every write below checks the returned row count so a
 *  blocked save/publish/delete is never reported as success. */
const PAGE_NO_ACCESS_MESSAGE =
  "Nothing was changed — you don't have permission to edit pages in this workspace (ask an owner, admin or manager), or the page was deleted.";
const isSlugCollision = (e: DbError | null | undefined) =>
  !!e && (e.code === "23505" || /duplicate key|unique constraint/i.test(e.message));
/** Update one page row, returning how many rows actually changed. */
async function updatePageRow(
  supabase: Supabase, orgId: string, id: string, row: Record<string, unknown>,
  opts?: { excludeDeleted?: boolean },
): Promise<{ error: DbError | null; rows: number }> {
  const run = (excludeDeleted: boolean) => {
    let q = supabase.from("pages").update(row).eq("id", id).eq("org_id", orgId);
    if (excludeDeleted) q = q.is("deleted_at", null);
    return q.select("id")
      .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  };
  let { data, error } = await run(!!opts?.excludeDeleted);
  // Drop the deleted filter only if that column does not exist yet.
  if (error && opts?.excludeDeleted &&
      /deleted_at|column|schema cache|PGRST204/i.test((error as DbError).message) &&
      !/draft_blocks|draft_design|design|social_image|noindex|connected_form|published_at/i.test((error as DbError).message))
    ({ data, error } = await run(false));
  return { error: error as DbError | null, rows: Array.isArray(data) ? data.length : 0 };
}
/** updatePageRow + one deterministic slug-collision retry (suffix
 *  from the page id, so repeat autosaves land on the same address
 *  instead of churning a new random slug every time). */
async function updatePageRowSlugRetry(
  supabase: Supabase, orgId: string, id: string, row: Record<string, unknown>,
): Promise<{ error: DbError | null; rows: number; slugUsed?: string }> {
  const first = await updatePageRow(supabase, orgId, id, row, { excludeDeleted: true });
  if (!isSlugCollision(first.error) || typeof row.slug !== "string") return first;
  const slug = `${row.slug.slice(0, 70)}-${id.replace(/-/g, "").slice(0, 4).toLowerCase()}`;
  const retry = await updatePageRow(supabase, orgId, id, { ...row, slug }, { excludeDeleted: true });
  return { ...retry, slugUsed: retry.error ? undefined : slug };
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
  let r = await updatePageRowSlugRetry(supabase, org.orgId, id, row);
  if (r.error && isPageThemeConstraintError(r.error.message))
    r = await updatePageRowSlugRetry(supabase, org.orgId, id,
      { ...row, theme: dbSafePageTheme(payload.theme) });
  if (r.error && /design|column|schema cache|PGRST204/i.test(r.error.message)) {
    // Pre-canvas schema has no design column: DB-safe theme alone.
    const { design: _design, ...legacy } = row;
    r = await updatePageRowSlugRetry(supabase, org.orgId, id,
      { ...legacy, theme: dbSafePageTheme(payload.theme) });
  }
  if (r.error) return { ok: false, message: r.error.message };
  if (!r.rows) return { ok: false, message: PAGE_NO_ACCESS_MESSAGE };
  revalidatePath("/dashboard/pages");
  return { ok: true, message: r.slugUsed
    ? `Saved — that web address was taken, so this page uses /${r.slugUsed}.`
    : "Saved." };
}
export async function togglePublish(formData: FormData) {
  const { org, supabase } = await ctx();
  const id = String(formData.get("id")); const publish = formData.get("publish") === "1";
  if (publish) {
    const r = await publishPageDraft(id);
    redirect(`/dashboard/pages?${r.ok ? "done=Page published" : `error=${encodeURIComponent(r.message)}`}`);
  }
  const r = await updatePageRow(supabase, org.orgId, id, { is_published: false }, { excludeDeleted: true });
  if (r.error) redirect(`/dashboard/pages?error=${encodeURIComponent(r.error.message)}`);
  if (!r.rows) redirect(`/dashboard/pages?error=${encodeURIComponent(PAGE_NO_ACCESS_MESSAGE)}`);
  redirect("/dashboard/pages?done=Page unpublished");
}
export async function duplicatePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const { data } = await supabase.from("pages").select("*").eq("id", String(formData.get("id"))).eq("org_id", org.orgId).maybeSingle();
  if (!data) redirect("/dashboard/pages?error=Page not found in this workspace.");
  const src = data as Record<string, unknown>;
  if (src.deleted_at)
    redirect("/dashboard/pages?error=That page is deleted — restore it first, then duplicate it.");
  const trueTheme = effectivePageTheme(src.theme,
    (src.draft_design ?? src.design) as Record<string, unknown> | null);
  // Copy the DRAFT (what the editor shows), not just the live blocks —
  // a Studio-built unpublished page has empty live blocks and used to
  // duplicate blank. Both copies get the draft, with fresh block ids.
  const sourceBlocks = (Array.isArray(src.draft_blocks) ? src.draft_blocks
    : Array.isArray(src.blocks) ? src.blocks : []) as Record<string, unknown>[];
  const freshBlocks = () => sourceBlocks.map((b) => ({ ...b, id: blockId() }));
  const draftCopy = freshBlocks();
  const liveCopy = draftCopy.map((b) => ({ ...b }));
  const copyRow: Record<string, unknown> = {
    org_id: org.orgId, title: `${String(data.title ?? "Untitled page")} copy`.slice(0, 160),
    slug: `${String(data.slug ?? "page").slice(0, 68)}-copy-${Math.random().toString(36).slice(2, 5)}`,
    theme: trueTheme, blocks: liveCopy, draft_blocks: draftCopy,
    design: pageThemeDesign(trueTheme, src.design as Record<string, unknown> | null),
    draft_design: pageThemeDesign(trueTheme, src.draft_design as Record<string, unknown> | null),
    seo_title: data.seo_title, seo_description: data.seo_description,
    social_image_url: src.social_image_url ?? null,
    noindex: !!src.noindex,
    connected_form_slug: src.connected_form_slug ?? null,
  };
  let copy: { id: string } | null = null; let error: DbError | null = null;
  // Slug collision (23505): regenerate the suffix and retry, a few times.
  for (let slugTry = 0; slugTry < 4 && !copy; slugTry++) {
    if (slugTry > 0)
      copyRow.slug = `${String(data.slug ?? "page").slice(0, 68)}-copy-${Math.random().toString(36).slice(2, 7)}`;
    for (const attempt of pageThemeWriteAttempts(copyRow)) {
      const r = await supabase.from("pages").insert(attempt).select("id").single()
        .then((x) => x, () => ({ data: null, error: { message: "design" } }));
      if (!r.error && r.data) { copy = r.data as { id: string }; error = null; break; }
      error = r.error as DbError;
      if (!isPageThemeConstraintError(error?.message ?? "")) break;
    }
    if (!copy && error && /design|draft_blocks|draft_design|social_image|noindex|connected_form|column|schema cache|PGRST204/i.test(error.message)) {
      // Pre-canvas schema: strip the newer columns and retry once.
      const { design: _d, draft_design: _dd, draft_blocks: _db,
        social_image_url: _si, noindex: _ni, connected_form_slug: _cf,
        ...legacy } = copyRow;
      const r = await supabase.from("pages")
        .insert({ ...legacy, theme: dbSafePageTheme(trueTheme) }).select("id").single();
      copy = r.data as { id: string } | null; error = r.error as DbError | null;
    }
    if (copy || !isSlugCollision(error)) break;
  }
  if (error || !copy) redirect(`/dashboard/pages?error=${encodeURIComponent(
    isSlugCollision(error)
      ? "Could not duplicate the page — its web address kept colliding. Try again."
      : error?.message ?? "Could not duplicate the page.")}`);
  // Land straight in the duplicated page's canvas, ready to edit.
  redirect(`/dashboard/pages/${copy.id}`);
}
export async function deletePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const id = String(formData.get("id"));
  // Soft delete (undo-able) when the Pages-pro migration is applied;
  // hard delete as pre-migration fallback. 0 rows = RLS blocked it —
  // never report "deleted" for a page that is still there.
  const soft = await updatePageRow(supabase, org.orgId, id,
    { deleted_at: new Date().toISOString(), is_published: false });
  if (!soft.error) {
    if (!soft.rows) redirect(`/dashboard/pages?error=${encodeURIComponent(PAGE_NO_ACCESS_MESSAGE)}`);
    redirect("/dashboard/pages?done=Page deleted — restore it from Recently deleted below if needed");
  }
  if (!/deleted_at|column|schema cache|PGRST204/i.test(soft.error.message))
    redirect(`/dashboard/pages?error=${encodeURIComponent(soft.error.message)}`);
  const { data: gone, error } = await supabase.from("pages").delete()
    .eq("id", id).eq("org_id", org.orgId).select("id");
  if (error) redirect(`/dashboard/pages?error=${encodeURIComponent(error.message)}`);
  if (!gone?.length) redirect(`/dashboard/pages?error=${encodeURIComponent(PAGE_NO_ACCESS_MESSAGE)}`);
  redirect("/dashboard/pages?done=Page deleted");
}
export async function restorePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const r = await updatePageRow(supabase, org.orgId, String(formData.get("id")),
    { deleted_at: null });
  if (r.error) redirect(`/dashboard/pages?error=${encodeURIComponent(r.error.message)}`);
  if (!r.rows) redirect(`/dashboard/pages?error=${encodeURIComponent(PAGE_NO_ACCESS_MESSAGE)}`);
  redirect("/dashboard/pages?done=Page restored (as draft)");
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
  // Real theme first; DB-safe fallback (tokens in design jsonb) if
  // pages_theme_check rejects it; legacy row if design columns are
  // missing. Guided builds died on the constraint Dec 21 — never again.
  // Slug collision (23505) regenerates the suffix instead of failing.
  let lastError = "Could not create the page.";
  for (let slugTry = 0; slugTry < 4; slugTry++) {
    const slug = `${slugify(title)}-${Math.random().toString(36).slice(2, slugTry ? 7 : 5)}`;
    const full: Record<string, unknown> = { org_id: orgId, title, slug, theme,
      blocks: draft.blocks, draft_blocks: draft.blocks, design, draft_design: design,
      seo_title: seoTitle, seo_description: seoDescription };
    const legacy: Record<string, unknown> = { org_id: orgId, title, slug, theme,
      blocks: draft.blocks, seo_title: seoTitle, seo_description: seoDescription };
    const attempts = [...pageThemeWriteAttempts(full), ...pageThemeWriteAttempts(legacy)];
    let collided = false;
    for (const row of attempts) {
      const { data, error } = await supabase.from("pages").insert(row)
        .select("id").single().then((r) => r, () => ({ data: null, error: { message: "draft_blocks" } }));
      if (!error && data) return { id: data.id as string };
      lastError = error?.message ?? lastError;
      if (isSlugCollision(error as DbError | null)) { collided = true; break; }
      if (!isPageThemeConstraintError(lastError) &&
          !/draft_blocks|draft_design|design|column|schema cache|PGRST204/i.test(lastError)) break;
    }
    if (!collided) break;
  }
  return { error: isSlugCollision({ message: lastError })
    ? "Could not create the page — its web address kept colliding. Try again."
    : lastError };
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
  const full: Record<string, unknown> = {
    title: payload.title.slice(0, 160), slug: slugify(payload.slug), theme: payload.theme,
    draft_blocks: payload.blocks,
    draft_design: pageThemeDesign(payload.theme, payload.design ?? {}),
    seo_title: payload.seo_title.slice(0, 160), seo_description: payload.seo_description.slice(0, 300),
    social_image_url: payload.social_image_url?.slice(0, 500) || null,
    noindex: !!payload.noindex,
    connected_form_slug: payload.connected_form_slug?.slice(0, 120) || null,
  };
  let r = await updatePageRowSlugRetry(supabase, org.orgId, id, full);
  if (r.error && isPageThemeConstraintError(r.error.message))
    r = await updatePageRowSlugRetry(supabase, org.orgId, id,
      { ...full, theme: dbSafePageTheme(payload.theme) });
  if (!r.error) {
    if (!r.rows) return { ok: false, message: PAGE_NO_ACCESS_MESSAGE };
    revalidatePath("/dashboard/pages");
    return { ok: true, message: r.slugUsed
      ? `Draft saved — that web address was taken, so this page uses /${r.slugUsed}.`
      : "Draft saved." };
  }
  if (/draft_blocks|draft_design|social_image|noindex|connected_form/.test(r.error.message)) {
    // Pre-canvas migration: save straight to live blocks (old behaviour).
    const legacy = await savePage(id, payload);
    return { ok: legacy.ok, message: legacy.ok ? "Saved (apply Pages canvas migration for draft/publish)." : legacy.message };
  }
  return { ok: false, message: r.error.message };
}
/** Publish: copy draft -> live and mark published. */
export async function publishPageDraft(id: string) {
  const { org, supabase } = await ctx();
  const { data: page, error: loadError } = await supabase.from("pages").select("*")
    .eq("id", id).eq("org_id", org.orgId).maybeSingle();
  if (loadError || !page) return { ok: false, message: loadError?.message ?? "Page not found." };
  const row = page as Record<string, unknown>;
  if (row.deleted_at)
    return { ok: false, message: "This page is deleted — restore it from Recently deleted before publishing." };
  const draftBlocks = (Array.isArray(row.draft_blocks) ? row.draft_blocks
    : Array.isArray(row.blocks) ? row.blocks : []) as Record<string, unknown>[];
  if (!draftBlocks.some((b) => b && !b.hidden))
    return { ok: false, message: "Add at least one section before publishing — a blank page can't go live." };
  const patch: Record<string, unknown> = {
    is_published: true,
    blocks: draftBlocks,
  };
  if (row.draft_design) patch.design = row.draft_design;
  patch.theme = effectivePageTheme(row.theme,
    (row.draft_design ?? row.design) as Record<string, unknown> | null);
  let r = await updatePageRow(supabase, org.orgId, id,
    { ...patch, published_at: new Date().toISOString() }, { excludeDeleted: true });
  if (r.error) {
    // published_at column may be missing pre-migration; theme may
    // need the DB-safe fallback. Retry those, nothing else.
    r = await updatePageRow(supabase, org.orgId, id, patch, { excludeDeleted: true });
    if (r.error && isPageThemeConstraintError(r.error.message))
      r = await updatePageRow(supabase, org.orgId, id,
        { ...patch, theme: dbSafePageTheme(patch.theme) }, { excludeDeleted: true });
    if (r.error) return { ok: false, message: r.error.message };
  }
  if (!r.rows) return { ok: false, message: PAGE_NO_ACCESS_MESSAGE };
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
  // Deleted pages never receive the menu; fall back to the base
  // select only when deleted_at does not exist yet.
  let loaded = await supabase.from("pages")
    .select("id, slug, blocks, draft_blocks, deleted_at")
    .eq("org_id", org.orgId).limit(100);
  if (loaded.error && /deleted_at|column|schema cache|PGRST204/i.test(loaded.error.message))
    loaded = await supabase.from("pages")
      .select("id, slug, blocks, draft_blocks")
      .eq("org_id", org.orgId).limit(100) as typeof loaded;
  const { data: pages, error } = loaded;
  if (error || !pages) return { ok: false, updated: 0, skipped: 0,
    message: error?.message ?? "Could not load this workspace's pages." };
  const rows = (pages as { id: string; slug: string;
    blocks: unknown; draft_blocks: unknown; deleted_at?: string | null }[])
    .filter((r) => !r.deleted_at);
  if (!rows.some((r) => r.id === pageId))
    return { ok: false, updated: 0, skipped: 0, message: "Page not found in this workspace (it may be deleted)." };
  const navLinks = sanitizeNavLinks(rawNav, rows.map((r) => r.slug));
  if (!navLinks.length)
    return { ok: false, updated: 0, skipped: 0,
      message: "Tick at least one page for the menu first." };
  let updated = 0; let skipped = 0; let blocked = 0;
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
    const r = await updatePageRow(supabase, org.orgId, row.id, patch, { excludeDeleted: true });
    if (r.error || !r.rows) { skipped++; blocked++; continue; }
    updated++;
  }
  revalidatePath("/dashboard/pages");
  if (!updated && blocked)
    return { ok: false, updated, skipped,
      message: PAGE_NO_ACCESS_MESSAGE };
  return { ok: true, updated, skipped,
    message: `Menu applied to ${updated} other page${updated === 1 ? "" : "s"}` +
      (skipped ? ` · ${skipped} skipped (no hero/footer section to carry it)` : "") +
      " — published pages show it now." };
}
