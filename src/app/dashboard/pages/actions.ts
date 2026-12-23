"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { generatePageDraft, generateGuidedPage, PAGE_THEMES, blockId, dbSafePageTheme, effectivePageTheme, isPageThemeConstraintError, pageThemeDesign, pageThemeWriteAttempts, type GuidedAnswers, type WorkspaceContext } from "@/lib/urbis/generate";
import { enrichPageDraftImages } from "@/lib/urbis/images";
import { titleValidationError } from "@/lib/title-validation";
import {
  applyNavLinksToBlocks, buildStoredNav, sanitizeNavLinks,
  storedNavPageRows, type StoredNavEntry,
} from "@/lib/page-links";
import {
  checkDraftConcurrency, draftFingerprint, pageVersionSnapshot,
} from "@/lib/studio/continuation";
import { appendOutcomeSummary, recordPageVersion } from "@/lib/studio/projects";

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
  opts?: { excludeDeleted?: boolean; expectedDraftVersion?: number | null },
): Promise<{ error: DbError | null; rows: number }> {
  const run = (excludeDeleted: boolean, patch: Record<string, unknown> = row,
      withVersion = true) => {
    let q = supabase.from("pages").update(patch).eq("id", id).eq("org_id", orgId);
    if (excludeDeleted) q = q.is("deleted_at", null);
    // Phase 6 optimistic concurrency: only land if the draft has not
    // moved since the editor loaded / last saved it.
    if (withVersion && typeof opts?.expectedDraftVersion === "number")
      q = q.eq("draft_version", opts.expectedDraftVersion);
    return q.select("id")
      .then((r) => r, () => ({ data: null, error: { message: "update failed" } }));
  };
  let { data, error } = await run(!!opts?.excludeDeleted);
  if (error && /draft_version/i.test((error as DbError).message)) {
    // Pre-migration: fingerprint guard already ran; drop the counter.
    const { draft_version: _dv, ...rest } = row;
    ({ data, error } = await run(!!opts?.excludeDeleted, rest, false));
  }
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
  opts?: { expectedDraftVersion?: number | null },
): Promise<{ error: DbError | null; rows: number; slugUsed?: string }> {
  const first = await updatePageRow(supabase, orgId, id, row,
    { excludeDeleted: true, ...opts });
  if (!isSlugCollision(first.error) || typeof row.slug !== "string") return first;
  const slug = `${row.slug.slice(0, 70)}-${id.replace(/-/g, "").slice(0, 4).toLowerCase()}`;
  const retry = await updatePageRow(supabase, orgId, id, { ...row, slug },
    { excludeDeleted: true, ...opts });
  return { ...retry, slugUsed: retry.error ? undefined : slug };
}
export async function createPage(formData: FormData) {
  const { org, supabase } = await ctx();
  const typed = String(formData.get("title") ?? "").trim().slice(0, 120);
  const invalid = titleValidationError(typed, "page title");
  if (invalid) redirect(`/dashboard/pages?error=${encodeURIComponent(invalid)}`);
  // Duplicate name: never silent — the form must carry the user's
  // explicit choice (duplicate_mode) after checkDuplicateName prompts.
  const resolved = await resolveDuplicateTitle(supabase, org.orgId, typed,
    duplicateModeOf(formData.get("duplicate_mode")));
  if ("blocked" in resolved)
    redirect(`/dashboard/pages?error=${encodeURIComponent(resolved.blocked.message)}`);
  const title = resolved.title;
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
  const { org, supabase } = await ctx();
  const typed = String(formData.get("title") ?? "").trim().slice(0, 120);
  if (typed) {
    const invalid = titleValidationError(typed, "page title");
    if (invalid) redirect(`/dashboard/pages?error=${encodeURIComponent(invalid)}`);
  }
  // A typed duplicate name needs the explicit duplicate_mode choice
  // (the New-page menu prompts first); untitled pages stay untitled.
  let title = typed || "Untitled page";
  if (typed) {
    const resolved = await resolveDuplicateTitle(supabase, org.orgId, typed,
      duplicateModeOf(formData.get("duplicate_mode")));
    if ("blocked" in resolved)
      redirect(`/dashboard/pages?error=${encodeURIComponent(resolved.blocked.message)}`);
    title = resolved.title;
  }
  const r = await insertPageDraft(org.orgId, { blocks: [] }, title);
  if ("error" in r) redirect(`/dashboard/pages?error=${encodeURIComponent(
    r.error.includes("pages") ? "Apply migration 20261218180000_urbis_ai_pages.sql in Supabase first." : r.error)}`);
  redirect(`/dashboard/pages/${r.id}?created=1`);
}
export async function savePage(id: string, payload: { title: string; slug: string; theme: string; blocks: unknown[]; seo_title: string; seo_description: string }) {
  const { org, supabase } = await ctx();
  const before = await pageSlugBefore(supabase, org.orgId, id);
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
  const actualSlug = r.slugUsed ?? String(row.slug);
  const redirectNote = await slugChangeNote(supabase, org.orgId, id, before, actualSlug);
  return { ok: true, slug: actualSlug, message: (r.slugUsed
    ? `Saved — that web address was taken, so this page uses /${r.slugUsed}.`
    : "Saved.") + redirectNote };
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
  // "X copy", then "X copy (2)"… — repeated duplicates never share
  // one indistinguishable title.
  const copyBase = `${String(data.title ?? "Untitled page")} copy`.slice(0, 160);
  const copyTitle = (await duplicateMatches(supabase, org.orgId, copyBase)).length
    ? await numberedSuggestion(supabase, org.orgId, copyBase) : copyBase;
  const copyRow: Record<string, unknown> = {
    org_id: org.orgId, title: copyTitle,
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
  const { org, supabase } = await ctx();
  const industry = String(formData.get("industry") ?? "generic");
  const typed = String(formData.get("title") ?? "").trim().slice(0, 120) || org.orgName;
  const invalid = titleValidationError(typed, "page title");
  if (invalid) redirect(`/dashboard/pages?error=${encodeURIComponent(invalid)}`);
  // Templates are named after the workspace, so a second template page
  // is exactly the silent-duplicate trap: require the explicit choice
  // (the gallery prompts with numbered/dated/exact before submitting).
  const resolved = await resolveDuplicateTitle(supabase, org.orgId, typed,
    duplicateModeOf(formData.get("duplicate_mode")));
  if ("blocked" in resolved)
    redirect(`/dashboard/pages?error=${encodeURIComponent(resolved.blocked.message)}`);
  const title = resolved.title;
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

/**
 * Guided creation: prompt + answers -> draft page shaped by both.
 * Duplicate name: the wizard cannot prompt mid-build, so the page is
 * created under a distinguishing name (numbered by default, or the
 * caller's duplicateNameMode) and the structured warning rides back
 * in the result — never a silent second "Charan".
 */
export async function createGuidedPage(
  prompt: string, name: string, answers: GuidedAnswers,
  opts?: { duplicateNameMode?: DuplicateNameMode },
) {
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
  const { org, supabase } = await ctx();
  const wanted = typedName.slice(0, 120) || org.orgName;
  const resolved = await resolveDuplicateTitle(supabase, org.orgId, wanted,
    duplicateModeOf(opts?.duplicateNameMode) ?? "numbered");
  const title = "blocked" in resolved ? wanted : resolved.title;
  const warning = "blocked" in resolved ? resolved.blocked : resolved.warning;
  const context = await workspacePageContext();
  const draft = await enrichPageDraftImages(generateGuidedPage(prompt, title, answers, context));
  const r = await insertPageDraft(org.orgId, draft, title);
  if ("error" in r) return { ok: false, message: r.error };
  return { ok: true, id: r.id, title,
    warning: warning ?? undefined,
    message: warning
      ? `Created as “${title}” — ${warning.message}`
      : `Created “${title}”.` };
}

export interface PageDraftPayload {
  title: string; slug: string; theme: string; blocks: unknown[];
  seo_title: string; seo_description: string;
  design?: Record<string, unknown>;
  social_image_url?: string; noindex?: boolean; connected_form_slug?: string;
  /** Phase 6 concurrency base: draft identity this edit started from. */
  baseDraftVersion?: number | null;
  baseFingerprint?: string | null;
  /** What produced this save, for the version history label. */
  source?: "canvas" | "editor-chat";
  changeSummary?: string;
}
/** Autosave editor working copy — never touches the live page.
 *  Phase 6: concurrency-guarded (base fingerprint/draft_version) and
 *  every distinct save snapshots a builder_version, so canvas edits
 *  have the same undo/rollback history as chat edits. */
export async function savePageDraft(id: string, payload: PageDraftPayload) {
  const { org, supabase } = await ctx();
  // Slug is shared draft/live: renaming a published page's address in
  // the editor moves the public URL immediately, so the old address
  // gets a permanent redirect (recorded after a successful save).
  const before = await pageSlugBefore(supabase, org.orgId, id);
  // Current draft identity for the guard (degrade pre-migration).
  let current: Record<string, unknown> | null = null;
  for (const cols of [
    "title, theme, blocks, draft_blocks, draft_design, design, draft_version",
    "title, theme, blocks, draft_blocks, draft_design, design",
    "title, theme, blocks",
  ]) {
    const r = await supabase.from("pages").select(cols)
      .eq("org_id", org.orgId).eq("id", id).maybeSingle();
    if (!r.error) { current = r.data as Record<string, unknown> | null; break; }
  }
  if (!current) return { ok: false, message: PAGE_NO_ACCESS_MESSAGE };
  const currentVersion = typeof current.draft_version === "number"
    ? current.draft_version : null;
  const verdict = checkDraftConcurrency(
    { baseFingerprint: payload.baseFingerprint ?? null,
      baseDraftVersion: payload.baseDraftVersion ?? null },
    { fingerprint: draftFingerprint(
        current.draft_blocks ?? current.blocks ?? [],
        String(current.title ?? ""),
        effectivePageTheme(current.theme,
          (current.draft_design ?? current.design) as Record<string, unknown> | null)),
      draftVersion: currentVersion });
  if (!verdict.ok)
    return { ok: false, conflict: true, draftVersion: currentVersion,
      message: verdict.message! };
  const full: Record<string, unknown> = {
    title: payload.title.slice(0, 160), slug: slugify(payload.slug), theme: payload.theme,
    draft_blocks: payload.blocks,
    draft_design: pageThemeDesign(payload.theme, payload.design ?? {}),
    seo_title: payload.seo_title.slice(0, 160), seo_description: payload.seo_description.slice(0, 300),
    social_image_url: payload.social_image_url?.slice(0, 500) || null,
    noindex: !!payload.noindex,
    connected_form_slug: payload.connected_form_slug?.slice(0, 120) || null,
    ...(currentVersion !== null ? { draft_version: currentVersion + 1 } : {}),
  };
  const guard = { expectedDraftVersion: currentVersion };
  let r = await updatePageRowSlugRetry(supabase, org.orgId, id, full, guard);
  if (r.error && isPageThemeConstraintError(r.error.message))
    r = await updatePageRowSlugRetry(supabase, org.orgId, id,
      { ...full, theme: dbSafePageTheme(payload.theme) }, guard);
  if (!r.error) {
    if (!r.rows)
      return { ok: false, conflict: true, draftVersion: currentVersion,
        message: "This draft changed at the same moment — nothing was overwritten. Refresh to see the latest draft." };
    revalidatePath("/dashboard/pages");
    const actualSlug = r.slugUsed ?? String(full.slug);
    const redirectNote = await slugChangeNote(supabase, org.orgId, id, before, actualSlug);
    // Version every distinct edit (deduped by fingerprint). A missing
    // builder table is reported honestly, never as saved history.
    const actor = { orgId: org.orgId, userId: org.userId, role: org.role };
    const versioned = await recordPageVersion(supabase, actor, {
      pageId: id, pageTitle: String(full.title),
      snapshot: pageVersionSnapshot({
        pageId: id, title: String(full.title), slug: actualSlug,
        theme: payload.theme, design: full.draft_design as Record<string, unknown>,
        blocks: payload.blocks, source: payload.source ?? "canvas",
      }),
      changeSummary: payload.changeSummary
        ?? (payload.source === "editor-chat" ? "Editor chat edit" : "Canvas edit"),
    }).catch((e: unknown) => ({ ok: false as const,
      error: { message: e instanceof Error ? e.message : "version failed" } }));
    if (versioned.ok && !versioned.data.deduped)
      await appendOutcomeSummary(supabase, actor, versioned.data.projectId,
        `Canvas edit: ${payload.changeSummary ?? "draft updated"} (v${versioned.data.version?.version_number ?? "?"})`);
    return { ok: true, slug: actualSlug,
      draftVersion: currentVersion !== null ? currentVersion + 1 : null,
      fingerprint: draftFingerprint(payload.blocks, String(full.title), payload.theme),
      versionNumber: versioned.ok ? versioned.data.version?.version_number ?? null : null,
      message: (r.slugUsed
        ? `Draft saved — that web address was taken, so this page uses /${r.slugUsed}.`
        : "Draft saved.") + redirectNote
        + (versioned.ok ? "" : " Version history unavailable until the Studio builder migration is applied.") };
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

/* =====================================================================
 * Multi-page sites, redirects, duplicate names.
 *
 * Site model (existing, no site_id column): every non-deleted page in
 * the workspace is a sibling page of the one website; the header/footer
 * menu is the navLinks config stored on hero/footer blocks, and public
 * rendering drops menu rows whose page is not published yet. Adding a
 * page therefore = insert a sibling with its own slug + write it into
 * every sibling's menu (draft and live, like syncSiteNavToSiblings).
 *
 * Redirects live in public.page_redirects (migration
 * 20261222140000_page_redirects.sql): one row per retired address,
 * unique (org_id, from_slug). Until ram applies it, every redirect
 * call degrades to { available:false } with a clear message instead
 * of failing the save that triggered it.
 *
 * Duplicate names: pages.title / builder_projects.name have no unique
 * constraint, so a second "Charan" used to be created silently with a
 * random-suffixed slug. Creators below now return a structured
 * warning and only proceed with an explicit choice: numbered
 * ("Charan (2)"), dated ("Charan — 22 Dec 2026") or exact same name.
 * ===================================================================== */

export type DuplicateNameMode = "numbered" | "dated" | "exact";
export interface DuplicateNameMatch {
  kind: "page" | "project"; id: string; name: string;
  slug?: string; isPublished?: boolean; createdAt?: string;
}
export interface DuplicateNameWarning {
  name: string;
  matches: DuplicateNameMatch[];
  suggestions: { numbered: string; dated: string };
  message: string;
}
export interface SitePageSummary {
  id: string; title: string; slug: string; isPublished: boolean;
  publicPath: string; updatedAt?: string;
}
export interface PageRedirectSummary {
  id: string; fromSlug: string; toSlug: string;
  pageId: string | null; createdAt?: string;
}

const normalizeName = (s: string) =>
  s.trim().replace(/\s+/g, " ").toLowerCase();
const escapeIlike = (s: string) => s.replace(/[%_\\]/g, "\\$&");
const REDIRECTS_MIGRATION = "20261222140000_page_redirects.sql";
const isMissingRedirectsTable = (e: DbError | null | undefined) =>
  !!e && /page_redirects|schema cache|PGRST205|does not exist/i.test(e.message);

/** Exact-name (case/space-insensitive) page + build-project matches. */
async function duplicateMatches(
  supabase: Supabase, orgId: string, name: string,
): Promise<DuplicateNameMatch[]> {
  const wanted = normalizeName(name);
  if (!wanted) return [];
  const loadPages = async (withDeleted: boolean) => supabase.from("pages")
    .select(withDeleted
      ? "id, title, slug, is_published, created_at, deleted_at"
      : "id, title, slug, is_published, created_at")
    .eq("org_id", orgId).ilike("title", escapeIlike(name.trim())).limit(50)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  let pagesRes = await loadPages(true);
  if (pagesRes.error && /deleted_at|column|schema cache|PGRST204/i.test(pagesRes.error.message))
    pagesRes = await loadPages(false);
  const projectsRes = await supabase.from("builder_projects")
    .select("id, name, created_at").eq("org_id", orgId)
    .ilike("name", escapeIlike(name.trim())).limit(50)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  const matches: DuplicateNameMatch[] = [];
  for (const r of (pagesRes.data ?? []) as unknown as Record<string, unknown>[]) {
    if (r.deleted_at || normalizeName(String(r.title ?? "")) !== wanted) continue;
    matches.push({ kind: "page", id: String(r.id), name: String(r.title),
      slug: String(r.slug ?? ""), isPublished: !!r.is_published,
      createdAt: typeof r.created_at === "string" ? r.created_at : undefined });
  }
  // builder_projects may not exist pre-migration: no matches, no error.
  if (!projectsRes.error)
    for (const r of (projectsRes.data ?? []) as Record<string, unknown>[]) {
      if (normalizeName(String(r.name ?? "")) !== wanted) continue;
      matches.push({ kind: "project", id: String(r.id), name: String(r.name),
        createdAt: typeof r.created_at === "string" ? r.created_at : undefined });
    }
  return matches;
}

/** "Charan (2)" — smallest free numbered variant across pages+projects. */
async function numberedSuggestion(
  supabase: Supabase, orgId: string, name: string,
): Promise<string> {
  const [pages, projects] = await Promise.all([
    supabase.from("pages").select("title").eq("org_id", orgId)
      .ilike("title", `${escapeIlike(name.trim())}%`).limit(100)
      .then((r) => r.data ?? [], () => []),
    supabase.from("builder_projects").select("name").eq("org_id", orgId)
      .ilike("name", `${escapeIlike(name.trim())}%`).limit(100)
      .then((r) => r.data ?? [], () => []),
  ]);
  const taken = new Set([
    ...(pages as { title: string }[]).map((r) => normalizeName(r.title)),
    ...(projects as { name: string }[]).map((r) => normalizeName(r.name)),
  ]);
  for (let n = 2; n < 1000; n++) {
    const candidate = `${name.trim()} (${n})`.slice(0, 160);
    if (!taken.has(normalizeName(candidate))) return candidate;
  }
  return `${name.trim()} (${Date.now()})`.slice(0, 160);
}

function datedSuggestion(name: string): string {
  const day = new Intl.DateTimeFormat("en-IN", {
    day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata",
  }).format(new Date());
  return `${name.trim()} — ${day}`.slice(0, 160);
}

async function duplicateWarning(
  supabase: Supabase, orgId: string, name: string,
): Promise<DuplicateNameWarning | null> {
  const matches = await duplicateMatches(supabase, orgId, name);
  if (!matches.length) return null;
  const [numbered, dated] = [await numberedSuggestion(supabase, orgId, name),
    datedSuggestion(name)];
  const kinds = [...new Set(matches.map((m) => m.kind === "page" ? "page" : "build project"))];
  return {
    name: name.trim(), matches, suggestions: { numbered, dated },
    message: `A ${kinds.join(" and ")} named “${name.trim()}” already exists in this workspace. ` +
      `Create this one as “${numbered}”, as “${dated}”, or keep the exact same name — ` +
      `each page still gets its own web address.`,
  };
}

/**
 * Pre-flight duplicate check for create UIs (panel, New-page menu,
 * template gallery): prompt BEFORE creating, never after the fact.
 */
export async function checkDuplicateName(name: string): Promise<{
  duplicate: boolean; warning: DuplicateNameWarning | null; message: string;
}> {
  const { org, supabase } = await ctx();
  const warning = await duplicateWarning(supabase, org.orgId, String(name ?? ""));
  return { duplicate: !!warning, warning,
    message: warning?.message ?? "That name is free in this workspace." };
}

/** Resolve a possibly-duplicate title under an explicit user choice. */
async function resolveDuplicateTitle(
  supabase: Supabase, orgId: string, title: string,
  mode: DuplicateNameMode | undefined,
): Promise<{ title: string; warning: DuplicateNameWarning | null }
  | { blocked: DuplicateNameWarning }> {
  const warning = await duplicateWarning(supabase, orgId, title);
  if (!warning) return { title, warning: null };
  if (!mode) return { blocked: warning };
  const resolved = mode === "exact" ? title
    : mode === "dated" ? warning.suggestions.dated
    : warning.suggestions.numbered;
  return { title: resolved, warning };
}

const duplicateModeOf = (raw: unknown): DuplicateNameMode | undefined =>
  raw === "numbered" || raw === "dated" || raw === "exact" ? raw : undefined;

/** All non-deleted workspace pages, oldest first (site order). */
async function loadSiteRows(supabase: Supabase, orgId: string) {
  type Row = Record<string, unknown> & {
    id: string; title: string; slug: string; is_published: boolean;
  };
  const full = await supabase.from("pages").select("*")
    .eq("org_id", orgId).order("created_at", { ascending: true }).limit(100)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (full.error) return { rows: [] as Row[], error: full.error as DbError };
  const rows = ((full.data ?? []) as Row[]).filter((r) => !r.deleted_at);
  return { rows, error: null as DbError | null };
}

/** The website's pages (siblings), for the editor panel / lists. */
export async function listSitePages(): Promise<{
  ok: boolean; orgSlug: string; pages: SitePageSummary[]; message: string;
}> {
  const { org, supabase } = await ctx();
  const { rows, error } = await loadSiteRows(supabase, org.orgId);
  if (error) return { ok: false, orgSlug: org.orgSlug, pages: [],
    message: `Could not load this website's pages: ${error.message}` };
  return {
    ok: true, orgSlug: org.orgSlug,
    pages: rows.map((r) => ({
      id: r.id, title: r.title, slug: r.slug, isPublished: !!r.is_published,
      publicPath: `/p/${org.orgSlug}/${r.slug}`,
      updatedAt: typeof r.updated_at === "string" ? r.updated_at : undefined,
    })),
    message: rows.length === 1
      ? "This website has 1 page. Add pages like About, Menu or Contact below — they join the site menu automatically."
      : `This website has ${rows.length} pages.`,
  };
}

/**
 * Record old -> new address after a slug change (or reclaim a retired
 * slug a live page now owns). Collapses chains (A->B then B->C leaves
 * A->C), drops any redirect FROM the now-live slug. Best-effort:
 * pre-migration it reports available:false instead of throwing.
 */
async function recordSlugRedirect(
  supabase: Supabase, orgId: string, pageId: string,
  fromSlug: string, toSlug: string,
): Promise<{ ok: boolean; available: boolean; message: string }> {
  if (!fromSlug || !toSlug || fromSlug === toSlug)
    return { ok: true, available: true, message: "" };
  try {
    const reclaim = await supabase.from("page_redirects").delete()
      .eq("org_id", orgId).eq("from_slug", toSlug).select("id");
    if (reclaim.error) throw reclaim.error;
    const collapse = await supabase.from("page_redirects")
      .update({ to_slug: toSlug, page_id: pageId })
      .eq("org_id", orgId).eq("to_slug", fromSlug).select("id");
    if (collapse.error) throw collapse.error;
    const upsert = await supabase.from("page_redirects").upsert(
      { org_id: orgId, page_id: pageId, from_slug: fromSlug, to_slug: toSlug },
      { onConflict: "org_id,from_slug" }).select("id");
    if (upsert.error) throw upsert.error;
    if (!upsert.data?.length)
      return { ok: false, available: true, message: PAGE_NO_ACCESS_MESSAGE };
    return { ok: true, available: true,
      message: `Visitors to the old address /${fromSlug} will be redirected to /${toSlug}.` };
  } catch (e) {
    const err = e as DbError;
    if (isMissingRedirectsTable(err))
      return { ok: false, available: false,
        message: `Old-address redirect not saved yet — apply migration ${REDIRECTS_MIGRATION} in Supabase, then re-save this page's address.` };
    return { ok: false, available: true,
      message: `Old-address redirect could not be saved: ${err.message ?? "unknown error"}` };
  }
}

/** Slug + published state before a save, for redirect recording. */
async function pageSlugBefore(supabase: Supabase, orgId: string, id: string) {
  const { data } = await supabase.from("pages")
    .select("slug, is_published").eq("id", id).eq("org_id", orgId)
    .maybeSingle().then((r) => r, () => ({ data: null }));
  return data as { slug: string; is_published: boolean } | null;
}

/** After a successful save: redirect note when the address changed. */
async function slugChangeNote(
  supabase: Supabase, orgId: string, id: string,
  before: { slug: string; is_published: boolean } | null, actualSlug: string,
): Promise<string> {
  // Only a published page had a public old address worth redirecting.
  if (!before?.is_published || before.slug === actualSlug) return "";
  const r = await recordSlugRedirect(supabase, orgId, id, before.slug, actualSlug);
  return r.message ? ` ${r.message}` : "";
}

export async function listPageRedirects(): Promise<{
  ok: boolean; available: boolean; orgSlug: string;
  redirects: PageRedirectSummary[]; message: string;
}> {
  const { org, supabase } = await ctx();
  const { data, error } = await supabase.from("page_redirects")
    .select("id, from_slug, to_slug, page_id, created_at")
    .eq("org_id", org.orgId).order("created_at", { ascending: false }).limit(100)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
  if (error) {
    const missing = isMissingRedirectsTable(error as DbError);
    return { ok: false, available: !missing, orgSlug: org.orgSlug, redirects: [],
      message: missing
        ? `Redirects need migration ${REDIRECTS_MIGRATION} — apply it in Supabase to enable old-address redirects.`
        : `Could not load redirects: ${(error as DbError).message}` };
  }
  return {
    ok: true, available: true, orgSlug: org.orgSlug,
    redirects: ((data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id), fromSlug: String(r.from_slug), toSlug: String(r.to_slug),
      pageId: typeof r.page_id === "string" ? r.page_id : null,
      createdAt: typeof r.created_at === "string" ? r.created_at : undefined,
    })),
    message: "",
  };
}

/** Manual redirect: a retired/old address -> an existing page. */
export async function createPageRedirect(input: {
  fromSlug: string; toPageId?: string; toSlug?: string;
}): Promise<{ ok: boolean; available: boolean; message: string;
  redirect?: PageRedirectSummary }> {
  const { org, supabase } = await ctx();
  const fromSlug = slugify(String(input.fromSlug ?? ""));
  const { rows, error: loadError } = await loadSiteRows(supabase, org.orgId);
  if (loadError) return { ok: false, available: true,
    message: `Could not load pages: ${loadError.message}` };
  const target = input.toPageId
    ? rows.find((r) => r.id === input.toPageId)
    : rows.find((r) => r.slug === slugify(String(input.toSlug ?? "")));
  if (!target) return { ok: false, available: true,
    message: "Pick an existing page of this website as the redirect target." };
  if (fromSlug === target.slug) return { ok: false, available: true,
    message: "The old address and the page's address are the same — nothing to redirect." };
  const liveOwner = rows.find((r) => r.slug === fromSlug);
  if (liveOwner) return { ok: false, available: true,
    message: `/${fromSlug} is already the address of “${liveOwner.title}” — a live page always wins, so no redirect was created. Rename that page first if you want to retire its address.` };
  const r = await recordSlugRedirect(supabase, org.orgId, target.id, fromSlug, target.slug);
  revalidatePath("/dashboard/pages");
  return { ok: r.ok, available: r.available,
    message: r.ok
      ? `Redirect saved: /p/${org.orgSlug}/${fromSlug} → /p/${org.orgSlug}/${target.slug} (permanent). It works once “${target.title}” is published.`
      : r.message };
}

export async function deletePageRedirect(id: string): Promise<{
  ok: boolean; available: boolean; message: string;
}> {
  const { org, supabase } = await ctx();
  const { data, error } = await supabase.from("page_redirects").delete()
    .eq("id", String(id)).eq("org_id", org.orgId).select("id, from_slug")
    .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
  if (error) {
    const missing = isMissingRedirectsTable(error as DbError);
    return { ok: false, available: !missing,
      message: missing
        ? `Redirects need migration ${REDIRECTS_MIGRATION} first.`
        : `Could not delete the redirect: ${(error as DbError).message}` };
  }
  if (!data?.length) return { ok: false, available: true, message: PAGE_NO_ACCESS_MESSAGE };
  revalidatePath("/dashboard/pages");
  return { ok: true, available: true,
    message: `Redirect from /${(data[0] as { from_slug: string }).from_slug} deleted — that old address will now show “page not found”.` };
}

export type SitePageType = "standard" | "about" | "services" | "contact" | "blank";
export interface AddSitePageInput {
  title: string;
  /** Explicit web address; omit to derive it from the title. */
  slug?: string;
  pageType?: SitePageType;
  /** Page the panel was opened from: inherit its theme/design/menu. */
  fromPageId?: string;
  /** Default true: add the new page to every sibling's site menu. */
  addToNav?: boolean;
  duplicateNameMode?: DuplicateNameMode;
}
export interface AddSitePageResult {
  ok: boolean; message: string;
  id?: string; title?: string; slug?: string; publicPath?: string;
  navUpdated?: number; navSkipped?: number;
  /** Duplicate name found and no choice made yet — prompt, then retry
   *  with duplicateNameMode. Nothing was created. */
  needsDuplicateDecision?: boolean;
  warning?: DuplicateNameWarning;
  /** Explicitly typed address is taken — retry with suggestedSlug or
   *  another address. Nothing was created. */
  slugTaken?: boolean; suggestedSlug?: string;
}

/** Starter sections for a sibling page — editable placeholders, no
 *  invented prices/reviews. Hero+footer carry the site menu. */
function starterBlocks(
  pageType: SitePageType, title: string, orgName: string,
  navLinks: StoredNavEntry[],
): Record<string, unknown>[] {
  if (pageType === "blank") return [];
  const hero = { id: blockId(), type: "hero", heading: title,
    sub: `Part of ${orgName}. Edit this line in the canvas to say what this page offers.`,
    cta: "Enquire now", ctaHref: "#enquire",
    ...(navLinks.length ? { navLinks } : {}) };
  const footer = { id: blockId(), type: "footer",
    ...(navLinks.length ? { navLinks } : {}) };
  const about = { id: blockId(), type: "about", heading: `About ${orgName}`,
    text: "Tell visitors who you are, what you do and why they should choose you. Edit this text in the canvas." };
  const services = { id: blockId(), type: "services", heading: "Our services",
    items: [{ name: "Your first service",
      desc: "Describe it here, then add the rest in the canvas." }] };
  const contact = { id: blockId(), type: "contact", heading: "Contact us",
    showForm: true };
  const faq = { id: blockId(), type: "faq", heading: "Common questions",
    items: [{ q: "How do I get started?",
      a: "Send an enquiry and we will reply with the next steps." }] };
  switch (pageType) {
    case "about": return [hero, about, faq, footer];
    case "services": return [hero, services, contact, footer];
    case "contact": return [hero, contact, footer];
    default: return [hero, about, contact, footer];
  }
}

/**
 * Add a page to the existing website: own title + own address, same
 * theme/design as the source page, and (by default) written into the
 * site menu of every sibling page so visitors can reach it. The menu
 * row only renders publicly once this page is published.
 */
export async function addSitePage(input: AddSitePageInput): Promise<AddSitePageResult> {
  const { org, supabase } = await ctx();
  const typedTitle = String(input.title ?? "").trim().slice(0, 120);
  const invalid = titleValidationError(typedTitle, "page title");
  if (invalid) return { ok: false, message: invalid };
  const pageType: SitePageType =
    (["standard", "about", "services", "contact", "blank"] as const)
      .includes(input.pageType as SitePageType) ? input.pageType! : "standard";
  const addToNav = input.addToNav !== false;

  const resolved = await resolveDuplicateTitle(
    supabase, org.orgId, typedTitle, duplicateModeOf(input.duplicateNameMode));
  if ("blocked" in resolved)
    return { ok: false, needsDuplicateDecision: true, warning: resolved.blocked,
      message: resolved.blocked.message };
  const title = resolved.title;

  const { rows, error: loadError } = await loadSiteRows(supabase, org.orgId);
  if (loadError) return { ok: false, message: `Could not load this website's pages: ${loadError.message}` };
  const takenSlugs = new Map(rows.map((r) => [r.slug, r.title]));
  const freeSlug = (base: string) => {
    if (!takenSlugs.has(base)) return base;
    for (let n = 2; n < 1000; n++) {
      const candidate = `${base.slice(0, 76)}-${n}`;
      if (!takenSlugs.has(candidate)) return candidate;
    }
    return `${base.slice(0, 70)}-${Date.now().toString(36)}`;
  };
  const explicitSlug = String(input.slug ?? "").trim();
  let slug = slugify(explicitSlug || title);
  let slugNote = "";
  if (takenSlugs.has(slug)) {
    if (explicitSlug)
      return { ok: false, slugTaken: true, suggestedSlug: freeSlug(slug),
        message: `The address /p/${org.orgSlug}/${slug} is already used by “${takenSlugs.get(slug)}”. ` +
          `Every page needs its own address — use /${freeSlug(slug)} or type a different one. Nothing was created.` };
    const free = freeSlug(slug);
    slugNote = ` The address /${slug} was taken by “${takenSlugs.get(slug)}”, so this page uses /${free}.`;
    slug = free;
  }

  // Inherit look + menu from the page the user came from (else home,
  // else first published, else first page) so the site stays one site.
  const source = rows.find((r) => r.id === input.fromPageId)
    ?? rows.find((r) => r.slug === "home")
    ?? rows.find((r) => r.is_published) ?? rows[0];
  const theme = source
    ? effectivePageTheme(source.theme,
        (source.draft_design ?? source.design) as Record<string, unknown> | null)
    : "cream";
  const design = pageThemeDesign(theme,
    (source?.draft_design ?? source?.design) as Record<string, unknown> | null);

  // Menu for the new page: home first, then site order, new page last.
  const ordered = [...rows].sort((a, b) =>
    (a.slug === "home" ? 0 : 1) - (b.slug === "home" ? 0 : 1));
  const navRows = addToNav
    ? [...ordered.map((r) => ({ label: r.title.slice(0, 60), slug: r.slug })),
       { label: title.slice(0, 60), slug }].slice(0, 12)
    : [];
  const navLinks: StoredNavEntry[] = navRows.map((r) => ({
    label: r.label, href: `/${r.slug}`, slug: r.slug }));
  const blocks = starterBlocks(pageType, title, org.orgName, navLinks);

  const full: Record<string, unknown> = {
    org_id: org.orgId, title, slug, theme, blocks, draft_blocks: blocks,
    design, draft_design: design,
    seo_title: title.slice(0, 160),
    seo_description: `${title} — ${org.orgName}`.slice(0, 300),
  };
  let created: { id: string } | null = null;
  let insertError: DbError | null = null;
  for (const attempt of pageThemeWriteAttempts(full)) {
    const r = await supabase.from("pages").insert(attempt).select("id").single()
      .then((x) => x, () => ({ data: null, error: { message: "insert failed" } }));
    if (!r.error && r.data) { created = r.data as { id: string }; break; }
    insertError = r.error as DbError;
    if (isSlugCollision(insertError)) break;
    if (!isPageThemeConstraintError(insertError.message) &&
        !/draft_blocks|draft_design|design|column|schema cache|PGRST204/i.test(insertError.message))
      break;
  }
  if (!created && insertError &&
      /draft_blocks|draft_design|design|column|schema cache|PGRST204/i.test(insertError.message) &&
      !isSlugCollision(insertError)) {
    const { draft_blocks: _db, design: _d, draft_design: _dd, ...legacy } = full;
    const r = await supabase.from("pages")
      .insert({ ...legacy, theme: dbSafePageTheme(theme) }).select("id").single()
      .then((x) => x, () => ({ data: null, error: { message: "insert failed" } }));
    created = r.data as { id: string } | null;
    insertError = r.error as DbError | null;
  }
  if (!created) {
    if (isSlugCollision(insertError))
      return { ok: false, slugTaken: true, suggestedSlug: freeSlug(slug),
        message: `The address /p/${org.orgSlug}/${slug} was just taken by another page. Use /${freeSlug(slug)} or type a different address. Nothing was created.` };
    return { ok: false, message: insertError?.message?.includes("pages")
      ? "Apply migration 20261218180000_urbis_ai_pages.sql in Supabase first."
      : insertError?.message ?? "Could not add the page." };
  }

  // A live page reclaims its address from any old redirect row.
  // Zero rows is fine (no redirect existed); a real error (other
  // than the pre-migration missing table) is reported in the result.
  const reclaim = await supabase.from("page_redirects").delete()
    .eq("org_id", org.orgId).eq("from_slug", slug).select("id")
    .then((r) => r, () => ({ data: null, error: { message: "delete failed" } }));
  const reclaimNote = reclaim.error && !isMissingRedirectsTable(reclaim.error as DbError)
    ? ` Note: an old redirect for /${slug} could not be cleared (${(reclaim.error as DbError).message}) — delete it under Redirects.`
    : "";

  // Nav auto-include: write the new page into every sibling's menu,
  // preserving each page's existing rows + section anchors. Pages
  // with no hero/footer cannot carry a menu and are counted skipped.
  let navUpdated = 0; let navSkipped = 0;
  if (addToNav) {
    for (const row of rows) {
      const rawNav = (["draft_blocks", "blocks"] as const)
        .map((k) => (Array.isArray(row[k]) ? row[k] as Record<string, unknown>[] : []))
        .map((bs) => bs.find((b) => b.type === "hero")?.navLinks
          ?? bs.find((b) => b.type === "footer")?.navLinks)
        .find((n) => Array.isArray(n) && n.length);
      const existingRows = storedNavPageRows(rawNav);
      const merged = [...existingRows];
      if (!merged.some((r) => r.slug === row.slug))
        merged.unshift({ label: row.title.slice(0, 60), slug: row.slug });
      if (!merged.some((r) => r.slug === slug))
        merged.push({ label: title.slice(0, 60), slug });
      if (merged.length > 12 || !merged.slice(0, 12).some((r) => r.slug === slug)) {
        navSkipped++; continue;
      }
      const menu = buildStoredNav(rawNav, merged.slice(0, 12));
      const patch: Record<string, unknown> = {};
      for (const key of ["blocks", "draft_blocks"] as const) {
        if (!Array.isArray(row[key])) continue;
        const applied = applyNavLinksToBlocks(
          row[key] as Record<string, unknown>[], menu);
        if (applied.touched) patch[key] = applied.blocks;
      }
      if (!Object.keys(patch).length) { navSkipped++; continue; }
      const r = await updatePageRow(supabase, org.orgId, row.id, patch,
        { excludeDeleted: true });
      if (r.error || !r.rows) navSkipped++; else navUpdated++;
    }
  }

  revalidatePath("/dashboard/pages");
  const duplicateNote = resolved.warning
    ? ` Note: “${resolved.warning.name}” already existed, so this page is named “${title}”.`
    : "";
  return {
    ok: true, id: created.id, title, slug,
    publicPath: `/p/${org.orgSlug}/${slug}`,
    navUpdated, navSkipped,
    warning: resolved.warning ?? undefined,
    message: `Page “${title}” added to your website at /p/${org.orgSlug}/${slug} (draft — publish it to go live).` +
      slugNote + duplicateNote + reclaimNote +
      (addToNav
        ? ` It was added to the site menu on ${navUpdated} other page${navUpdated === 1 ? "" : "s"}` +
          (navSkipped ? ` (${navSkipped} skipped — no hero/footer section to carry a menu, or menu full)` : "") +
          "; the menu link appears publicly once this page is published."
        : " It was not added to the site menu."),
  };
}
