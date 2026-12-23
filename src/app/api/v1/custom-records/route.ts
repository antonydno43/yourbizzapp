import { NextResponse } from "next/server";
import { guardApiRequest } from "@/lib/api-auth";
import {
  createCustomRecordChecked, listCustomRecordsChecked,
  loadModuleBySlug, moduleStatus,
} from "@/lib/custom-apps/service";

/**
 * Public API v1 — custom app records.
 * Auth: Bearer <redacted> key from Settings (workspace credential).
 *   GET  /api/v1/custom-records?module=<slug>&limit=100
 *   POST /api/v1/custom-records  { module, title, values }
 * Live records of published modules only — test/sample records are
 * never exposed or created through the API. Writes go through the
 * same checked path as the UI (validation, lookup/many-to-many
 * integrity, computed fields, approvals, workflow + webhook events).
 */
async function moduleFor(
  svc: Parameters<typeof loadModuleBySlug>[0],
  orgId: string, slug: string,
) {
  if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(slug)) return null;
  const mod = await loadModuleBySlug(svc, orgId, slug);
  return mod && moduleStatus(mod) === "published" ? mod : null;
}

/** API-key writes are owned by the workspace owner (keys are not users). */
async function ownerActor(
  svc: Parameters<typeof loadModuleBySlug>[0], orgId: string,
) {
  const { data } = await svc.from("organization_members")
    .select("profile_id, role").eq("org_id", orgId)
    .order("created_at", { ascending: true }).limit(20)
    .then((r) => r, () => ({ data: null }));
  const rows = (data ?? []) as { profile_id: string; role: string }[];
  const owner = rows.find((r) => r.role === "owner") ?? rows[0];
  return owner
    ? { orgId, userId: owner.profile_id, role: "admin" }
    : null;
}

export async function GET(request: Request) {
  const { auth, response } = await guardApiRequest(request);
  if (!auth) return response;
  const url = new URL(request.url);
  const slug = url.searchParams.get("module") ?? "";
  if (!slug) {
    const { data } = await auth.svc.from("custom_modules")
      .select("slug, name, icon, status, version")
      .eq("org_id", auth.orgId).eq("status", "published")
      .order("name").limit(100)
      .then((r) => r, () => ({ data: null }));
    return NextResponse.json({ modules: data ?? [] });
  }
  const mod = await moduleFor(auth.svc, auth.orgId, slug);
  if (!mod)
    return NextResponse.json(
      { error: "Published module not found" }, { status: 404 });
  const actor = await ownerActor(auth.svc, auth.orgId);
  if (!actor)
    return NextResponse.json({ error: "Workspace has no members" },
      { status: 500 });
  const limit = Math.min(
    Math.max(Number(url.searchParams.get("limit")) || 100, 1), 500);
  const listed = await listCustomRecordsChecked(
    auth.svc, actor, mod, { environment: "live", limit });
  if (!listed.ok)
    return NextResponse.json({ error: listed.error }, { status: 500 });
  return NextResponse.json({
    module: mod.slug,
    records: listed.records.map((r) => ({
      id: r.id, title: r.title, values: r.values,
      created_at: r.created_at, updated_at: r.updated_at,
    })),
  });
}

export async function POST(request: Request) {
  const { auth, response } = await guardApiRequest(request);
  if (!auth) return response;
  const body = (await request.json().catch(() => ({}))) as
    Record<string, unknown>;
  const slug = typeof body.module === "string" ? body.module : "";
  const title = typeof body.title === "string"
    ? body.title.trim().slice(0, 200) : "";
  const values = body.values && typeof body.values === "object" &&
      !Array.isArray(body.values)
    ? body.values as Record<string, unknown> : null;
  if (!slug || !title || !values)
    return NextResponse.json(
      { error: "module, title and values are required" }, { status: 400 });
  const mod = await moduleFor(auth.svc, auth.orgId, slug);
  if (!mod)
    return NextResponse.json(
      { error: "Published module not found" }, { status: 404 });
  const actor = await ownerActor(auth.svc, auth.orgId);
  if (!actor)
    return NextResponse.json({ error: "Workspace has no members" },
      { status: 500 });
  const created = await createCustomRecordChecked(
    auth.svc, auth.svc, actor, mod, { title, values, environment: "live" });
  if (!created.ok)
    return NextResponse.json({ error: created.error }, { status: 422 });
  return NextResponse.json({ id: created.id, module: mod.slug },
    { status: 201 });
}
