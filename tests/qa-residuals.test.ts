import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { approvalDecision } from "../src/lib/integration/tools.ts";
import { diffSchema, publishDecision } from "../src/lib/custom-apps/plan.ts";

/**
 * Residual QA pass: the documented leftovers from the parallel QA
 * areas — zero-row writes in Urbis/Studio/custom-module surfaces,
 * undoUrbis replay, proposal double-apply, approval expiry parsing,
 * catch-hook idempotency, cron delayed-run claim/finish, and the
 * cancel-subscription row match. Pure logic is unit-tested; DB
 * flows are pinned by static scans (no live Supabase in tests).
 */

const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const slice = (src: string, from: string, to?: string) => {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `marker not found: ${from}`);
  const b = to ? src.indexOf(to, a) : src.length;
  assert.ok(b > a, `end marker not found: ${to}`);
  return src.slice(a, b);
};

/* ---- 4. approvalDecision: unparseable expiry fails closed ---- */

test("approvalDecision: garbage/empty/missing expires_at never approves", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const run = {
    org_id: "org-1", user_id: "user-1", tool_name: "t",
    payload_hash: "h", status: "proposed",
    expires_at: "2026-12-23T12:05:00Z",
  };
  const base = { run, orgId: "org-1", userId: "user-1", payloadHash: "h", now };
  assert.deepEqual(approvalDecision(base), { ok: true });
  for (const bad of ["not-a-date", "", "2026-13-40T99:99:99Z", "tomorrow"]) {
    const d = approvalDecision({ ...base, run: { ...run, expires_at: bad } });
    assert.equal(d.ok, false, `expires_at=${JSON.stringify(bad)} must fail closed`);
  }
  // Boundary: expiring exactly now is expired.
  assert.equal(approvalDecision({
    ...base, run: { ...run, expires_at: now.toISOString() },
  }).ok, false);
  assert.equal(approvalDecision({
    ...base, run: { ...run, expires_at: "2026-12-23T11:59:59Z" },
  }).ok, false);
});

/* ---- 1. zero-row sites in the previously excluded files ---- */

function uncheckedWrites(file: string): string[] {
  const src = read(file);
  const bad: string[] = [];
  for (const m of src.matchAll(/\.from\(\s*["']([\w]+)["']\s*\)\s*\.(update|delete|upsert)\s*\(/g)) {
    const end = src.indexOf(";\n", m.index!);
    const stmt = src.slice(m.index!, end >= 0 ? end : m.index! + 500);
    if (!stmt.includes(".select("))
      bad.push(`${file}:${src.slice(0, m.index!).split("\n").length} ${m[1]}.${m[2]}`);
  }
  return bad;
}

test("zero-row: urbis/studio/custom-module writes all return rows", () => {
  for (const file of [
    "src/app/dashboard/urbis-actions.ts",
    "src/app/dashboard/studio/form-actions.ts",
    "src/app/dashboard/studio/app-actions.ts",
    "src/app/dashboard/crm-actions.ts",
    "src/app/dashboard/modules/[slug]/page.tsx",
    "src/app/dashboard/studio/[id]/page.tsx",
  ]) assert.deepEqual(uncheckedWrites(file), [], file);
});

test("zero-row: checked via the shared write-check helper", () => {
  for (const file of [
    "src/app/dashboard/urbis-actions.ts",
    "src/app/dashboard/studio/form-actions.ts",
    "src/app/dashboard/studio/app-actions.ts",
    "src/app/dashboard/crm-actions.ts",
    "src/app/dashboard/modules/[slug]/page.tsx",
    "src/app/dashboard/studio/[id]/page.tsx",
  ]) {
    const src = read(file);
    assert.match(src, /from "@\/lib\/write-check"/, file);
    assert.match(src, /writeFailure\(/, file);
  }
  // Compensation paths are checked too, not fire-and-forget.
  const urbis = read("src/app/dashboard/urbis-actions.ts");
  assert.match(urbis, /writeFailure\(rolledBack, "payment rollback"\)/);
  assert.match(urbis, /writeFailure\(rolledBack, "credit-note rollback"\)/);
  const studioPage = read("src/app/dashboard/studio/[id]/page.tsx");
  assert.match(studioPage, /Publish would use the stale module draft/);
});

test("publishCustomModule: destructive diff gate + version guard", () => {
  const crm = read("src/app/dashboard/crm-actions.ts");
  const body = slice(crm, "export async function publishCustomModule",
    "/* ---------------- Playbook");
  assert.match(body, /diffSchema\(/);
  assert.match(body, /publishDecision\(\s*changes, formData\.get\("approve_destructive"\) === "on"\)/);
  assert.match(body, /row\.status === "published" && row\.draft_fields/);
  assert.match(body, /publishQuery\.eq\("version", row\.version\)/);
  assert.match(body, /writeFailure\(published, "Could not publish the module"\)/);
  // The editor actually sends the ack the gate reads.
  const editor = read("src/components/custom-app-editor.tsx");
  assert.match(editor, /name="approve_destructive" value="on"/);
  // Gate logic: removing a live field is destructive and blocks
  // without approval, passes with it; first publish never blocks.
  const live = [{ slug: "jobs", fields: [
    { key: "title", label: "Title", type: "text" },
    { key: "notes", label: "Notes", type: "textarea" },
  ] as never, config: {} as never }];
  const draft = [{ name: "Jobs", slug: "jobs", icon: "",
    config: { permissions: { view: ["owner"], edit: ["owner"], delete: ["owner"] } } as never,
    fields: [{ key: "title", label: "Title", type: "text" }] as never }];
  const changes = diffSchema(live, draft);
  assert.equal(publishDecision(changes, false).ok, false);
  assert.equal(publishDecision(changes, true).ok, true);
  assert.equal(publishDecision(diffSchema([], draft), false).ok, true);
});

/* ---- 2. undoUrbis: rate limit, role, already-undone, no replay ---- */

test("undoUrbis: gated, claim-first, checked sub-writes", () => {
  const src = read("src/app/dashboard/urbis-actions.ts");
  const body = slice(src, "export async function undoUrbis", "Real-data context");
  assert.match(body, /rateLimitActor\("urbis-undo"/);
  assert.match(body, /org\.role === "viewer"/);
  assert.match(body, /action\.status === "undone"/);
  assert.match(body, /Already undone/);
  assert.match(body, /entityPermissionError\(org,/);
  assert.match(body, /undo\.type === "restore" && !canDelete\(org\.role\)/);
  assert.match(body, /action\.user_id !== org\.userId && !canManage\(org\.role\)/);
  // Claim flips the exact prior status before any side effect.
  const claimAt = body.indexOf('.update({ status: "undone" })');
  assert.ok(claimAt > 0 && claimAt < body.indexOf('undo.type === "delete"'),
    "claim precedes the undo side effects");
  assert.match(body, /\.eq\("status", priorStatus\)/);
  // Failed undo releases the claim; partial sub-write failures are
  // surfaced as notes, never swallowed.
  assert.match(body, /releaseClaim/);
  assert.match(body, /could not be removed/);
  assert.doesNotMatch(body, /\.then\(\(\) => undefined/);
});

/* ---- 3. Studio proposals: atomic claim, no double-apply ---- */

test("applyForm/applyAppProposalAction claim pending atomically", () => {
  const form = slice(read("src/app/dashboard/studio/form-actions.ts"),
    "export async function applyFormProposalAction",
    "export async function discardFormProposalAction");
  const app = slice(read("src/app/dashboard/studio/app-actions.ts"),
    "export async function applyAppProposalAction",
    "export async function discardAppProposalAction");
  for (const [name, body, sideEffect] of [
    ["form", form, '.from("web_forms")'],
    ["app", app, "buildDraftModules"],
  ] as const) {
    assert.match(body, /\.eq\("payload->>state", "pending"\)/, name);
    assert.match(body, /writeFailure\(claim,/, name);
    assert.ok(body.indexOf('"payload->>state", "pending"') <
              body.indexOf(sideEffect),
      `${name}: claim precedes the side effect`);
    // Failure releases the claim back to pending for a retry.
    assert.match(body, /state: "pending" \}/, name);
    assert.match(body, /\.eq\("payload->>state", "applied"\)/, name);
  }
  // The form write itself is rows-checked.
  assert.match(form, /writeFailure\(updated, "Could not apply"\)/);
  // Discards are guarded the same way and honest when not pending.
  for (const file of ["src/app/dashboard/studio/form-actions.ts",
                      "src/app/dashboard/studio/app-actions.ts"]) {
    const src = read(file);
    const discard = src.slice(src.lastIndexOf("export async function discard"));
    assert.match(discard, /\.eq\("payload->>state", "pending"\)/, file);
    assert.match(discard, /no longer pending — nothing was discarded/, file);
    assert.match(discard, /writeFailure\(discarded,/, file);
  }
});

/* ---- 5. catch-hook idempotency ---- */

test("workflow catch hook dedupes retried POST by idempotency key", () => {
  const src = read("src/app/api/hooks/workflow/[id]/route.ts");
  assert.match(src, /request\.headers\.get\("idempotency-key"\)/);
  assert.match(src, /request\.headers\.get\("x-idempotency-key"\)/);
  // Claim row inserted (processing) before actions run.
  const claimAt = src.indexOf('status: "processing"');
  assert.ok(claimAt > 0 && claimAt < src.indexOf("runWorkflowActions("),
    "claim precedes running actions");
  assert.match(src, /event_id: eventId/);
  assert.match(src, /duplicate\|unique/);
  assert.match(src, /duplicate: true/);
  assert.match(src, /idempotency key already used with a different body/);
  assert.match(src, /delivery already in progress/);
  // Guarded finish on the claim stamp; unrecordable claim fails closed.
  assert.match(src, /\.eq\("detail->>claimed_at", claimStamp\)/);
  assert.match(src, /idempotency claim unavailable — retry/);
  // Token auth still precedes everything.
  assert.ok(src.indexOf("timingSafeEqual") < claimAt);
});

/* ---- 6. cron delayed runs: guarded claim/finish like the outbox ---- */

test("cron delayed-run claim/finish are holder-guarded", () => {
  const src = read("src/app/api/cron/daily/route.ts");
  const body = slice(src, "Delayed workflow steps", "/* 1) Cadences");
  assert.match(body, /const claimStamp = new Date\(\)\.toISOString\(\)/);
  assert.match(body, /claimQuery\.is\("claimed_at", null\)/);
  assert.match(body, /\.eq\("status", "processing"\)\.eq\("claimed_at", claimStamp\)/);
  assert.match(body, /if \(!finished\) continue;/);
  // A throwing action set still finishes the run as failed.
  assert.match(body, /catch \(e\) \{/);
  // Run log is written only after the guarded finish succeeds.
  assert.ok(body.indexOf("if (!finished) continue;") <
            body.indexOf('.from("workflow_runs").insert'));
  // The billing downgrade block is untouched by this pass.
  assert.match(src, /downgrade_expired_subscription/);
});

/* ---- 7. cancel matches the current Razorpay subscription ---- */

test("cancelSubscription updates only the cancelled subscription row", () => {
  const src = read("src/app/dashboard/growth-actions.ts");
  const body = slice(src, "export async function cancelSubscription");
  assert.match(body,
    /\.eq\("org_id", org\.orgId\)\s*\n\s*\.eq\("razorpay_subscription_id", sub\.razorpay_subscription_id\)/);
  assert.match(body, /no local subscription row was updated/);
});
