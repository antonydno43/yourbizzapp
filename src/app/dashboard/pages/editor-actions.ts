"use server";
/**
 * Page-editor Urbis chat persistence.
 *
 * Reuses the Studio builder tables (migration 20261219140000) instead of
 * inventing a parallel store: builder_projects.page_id already links a
 * project to its Pages row, so the editor chat for a page is the first
 * builder_thread of the project whose page_id = this page, and turns are
 * builder_messages rows. No new schema. If that migration has not been
 * applied yet every call returns { ok:false } and the client falls back
 * to localStorage keyed by page id (history still survives reload on
 * that device; it syncs up on the first successful append afterwards
 * only for new turns).
 */
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";

export interface PageChatTurn {
  clientId: string;
  role: "user" | "assistant";
  content: string;
  summary?: string[];
  createdAt: string;
}

async function ctx(pageId: string) {
  const org = await getOrgContext();
  if (!org) return null;
  const supabase = await createClient();
  const { data: page } = await supabase.from("pages")
    .select("*").eq("id", pageId).eq("org_id", org.orgId).maybeSingle();
  if (!page || (page as Record<string, unknown>).deleted_at) return null;
  return { org, supabase, page: page as {
    id: string; title: string; views?: number | null; is_published?: boolean;
  } };
}

type Ctx = NonNullable<Awaited<ReturnType<typeof ctx>>>;

/** Project linked to this page, creating it on first chat use if asked. */
async function projectFor(c: Ctx, create: boolean): Promise<string | null> {
  const found = await c.supabase.from("builder_projects").select("id")
    .eq("org_id", c.org.orgId).eq("page_id", c.page.id)
    .order("created_at", { ascending: true }).limit(1).maybeSingle();
  if (found.error) return null; // table missing -> localStorage fallback
  if (found.data) return found.data.id as string;
  if (!create) return "";
  const { data, error } = await c.supabase.from("builder_projects").insert({
    org_id: c.org.orgId, name: c.page.title.slice(0, 160) || "Page",
    type: "website", status: "building", page_id: c.page.id,
    summary: "Created from the Pages canvas editor chat.",
  }).select("id").single();
  return error || !data ? null : (data.id as string);
}

async function threadFor(c: Ctx, projectId: string, create: boolean): Promise<string | null> {
  const found = await c.supabase.from("builder_threads").select("id")
    .eq("org_id", c.org.orgId).eq("project_id", projectId)
    .order("created_at", { ascending: true }).limit(1).maybeSingle();
  if (found.error) return null;
  if (found.data) return found.data.id as string;
  if (!create) return "";
  const { data, error } = await c.supabase.from("builder_threads").insert({
    org_id: c.org.orgId, project_id: projectId, title: "Page editor chat",
  }).select("id").single();
  return error || !data ? null : (data.id as string);
}

export async function loadPageChat(pageId: string):
  Promise<{ ok: boolean; turns: PageChatTurn[] }> {
  const c = await ctx(pageId);
  if (!c) return { ok: false, turns: [] };
  const projectId = await projectFor(c, false);
  if (projectId === null) return { ok: false, turns: [] };
  if (!projectId) return { ok: true, turns: [] };
  const threadId = await threadFor(c, projectId, false);
  if (threadId === null) return { ok: false, turns: [] };
  if (!threadId) return { ok: true, turns: [] };
  const { data, error } = await c.supabase.from("builder_messages")
    .select("role, content, payload, created_at")
    .eq("org_id", c.org.orgId).eq("thread_id", threadId)
    .in("role", ["user", "assistant"])
    .order("sequence", { ascending: true }).limit(200);
  if (error) return { ok: false, turns: [] };
  const turns = ((data ?? []) as Record<string, unknown>[]).map((r) => {
    const payload = (r.payload ?? {}) as Record<string, unknown>;
    return {
      clientId: String(payload.clientId ?? ""),
      role: r.role === "user" ? "user" as const : "assistant" as const,
      content: String(r.content ?? ""),
      summary: Array.isArray(payload.summary)
        ? payload.summary.filter((s): s is string => typeof s === "string") : undefined,
      createdAt: String(r.created_at ?? ""),
    };
  }).filter((t) => t.content);
  return { ok: true, turns };
}

export async function appendPageChat(pageId: string, turns: PageChatTurn[]):
  Promise<{ ok: boolean }> {
  const clean = (Array.isArray(turns) ? turns : []).slice(0, 4)
    .filter((t) => t && (t.role === "user" || t.role === "assistant")
      && typeof t.content === "string" && t.content.trim())
    .map((t) => ({
      clientId: String(t.clientId ?? "").slice(0, 80),
      role: t.role, content: t.content.slice(0, 4000),
      summary: Array.isArray(t.summary)
        ? t.summary.filter((s) => typeof s === "string").slice(0, 12) : undefined,
    }));
  if (!clean.length) return { ok: false };
  const c = await ctx(pageId);
  if (!c) return { ok: false };
  const projectId = await projectFor(c, true);
  if (!projectId) return { ok: false };
  const threadId = await threadFor(c, projectId, true);
  if (!threadId) return { ok: false };
  // sequence is unique per thread; retry around a concurrent append.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: last } = await c.supabase.from("builder_messages")
      .select("sequence").eq("thread_id", threadId)
      .order("sequence", { ascending: false }).limit(1).maybeSingle();
    const base = Number((last as { sequence?: number } | null)?.sequence ?? 0);
    const rows = clean.map((t, i) => ({
      org_id: c.org.orgId, project_id: projectId, thread_id: threadId,
      role: t.role, content: t.content, sequence: base + 1 + i,
      payload: { source: "page-editor", clientId: t.clientId, summary: t.summary ?? [] },
    }));
    const { error } = await c.supabase.from("builder_messages").insert(rows);
    if (!error) return { ok: true };
    if (!/duplicate|unique/i.test(error.message)) return { ok: false };
  }
  return { ok: false };
}

/**
 * Fresh Analytics-tab counts for one page, re-read on tab open so the
 * editor never shows the stale page-load snapshot.
 * - views: pages.views (incremented only by the PUBLIC page route;
 *   draft preview/editor never touch it). viewsAvailable=false when
 *   the Pages-pro migration column is absent, so the UI can say so
 *   instead of showing a misleading 0.
 * - enquiries: CRM leads attributed via leads.page_id, falling back
 *   to completed enquiry flow submissions when that column/store is
 *   the only one present; the larger of the two wins because repeat
 *   enquiries from one person update a single lead row.
 * - orders: completed/partial order flow submissions for this page
 *   (page_flow_submissions, migration 20261219200000). QA-panel test
 *   orders also land there and are included — labelled in the UI
 *   copy as order submissions from this page.
 * Org-scoped via ctx() (page must belong to the caller's workspace);
 * RLS member-read policies apply on top.
 */
export async function loadPageAnalytics(pageId: string): Promise<{
  ok: boolean; views: number; enquiries: number; orders: number;
  published: boolean; viewsAvailable: boolean; ordersAvailable: boolean;
}> {
  const empty = { ok: false, views: 0, enquiries: 0, orders: 0,
    published: false, viewsAvailable: true, ordersAvailable: true };
  const c = await ctx(pageId);
  if (!c) return empty;
  const count = async (run: () => PromiseLike<{ count: number | null; error: unknown }>) => {
    try {
      const r = await run();
      return r.error ? null : (r.count ?? 0);
    } catch { return null; }
  };
  const [leadCount, enquirySubs, orderSubs] = await Promise.all([
    count(() => c.supabase.from("leads")
      .select("id", { count: "exact", head: true })
      .eq("org_id", c.org.orgId).eq("page_id", c.page.id)),
    count(() => c.supabase.from("page_flow_submissions")
      .select("id", { count: "exact", head: true })
      .eq("org_id", c.org.orgId).eq("page_id", c.page.id)
      .eq("flow", "enquiry").in("status", ["completed", "partial"])),
    count(() => c.supabase.from("page_flow_submissions")
      .select("id", { count: "exact", head: true })
      .eq("org_id", c.org.orgId).eq("page_id", c.page.id)
      .eq("flow", "order").in("status", ["completed", "partial"])),
  ]);
  return {
    ok: true,
    views: Number(c.page.views ?? 0),
    enquiries: Math.max(leadCount ?? 0, enquirySubs ?? 0),
    orders: orderSubs ?? 0,
    published: !!c.page.is_published,
    viewsAvailable: "views" in (c.page as Record<string, unknown>),
    ordersAvailable: orderSubs !== null,
  };
}
