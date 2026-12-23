import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  assertWrite, changedRows, writeFailure,
} from "../src/lib/write-check.ts";

/**
 * QA B+3: zero-row writes must never report success.
 * PostgREST returns { error: null, data: null } for an update/delete
 * that matched nothing (missing row / other workspace / RLS block)
 * unless .select() is chained. Unit tests cover the shared helper;
 * static tests scan every dashboard server action so a new unchecked
 * update/delete fails CI instead of silently faking success.
 */

const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/* ---------------- helper unit tests ---------------- */

test("writeFailure: DB error is a failure with the cause", () => {
  assert.match(
    writeFailure({ error: { message: "boom" }, data: null }, "Could not save")!,
    /Could not save: boom/);
});

test("writeFailure: zero rows is a failure, never success", () => {
  const f = writeFailure({ error: null, data: [] }, "Could not update lead");
  assert.match(f!, /nothing was changed/);
  assert.match(f!, /not found, or your role cannot change it/);
});

test("writeFailure: missing select() proof is a failure", () => {
  // The exact PostgREST shape of an unchecked zero-row write.
  assert.match(
    writeFailure({ error: null, data: null }, "Could not delete")!,
    /could not be confirmed/);
  assert.match(
    writeFailure({ error: null }, "Could not delete")!,
    /could not be confirmed/);
});

test("writeFailure: one changed row succeeds", () => {
  assert.equal(writeFailure({ error: null, data: [{ id: "1" }] }, "x"), null);
  assert.equal(writeFailure({ error: null, data: null, count: 2 }, "x"), null);
});

test("writeFailure: bulk partial is a failure naming both counts", () => {
  const f = writeFailure(
    { error: null, data: [{ id: "1" }, { id: "2" }] },
    "Bulk action failed", { expected: 5, noun: "leads" });
  assert.match(f!, /only 2 of 5 leads were changed/);
  assert.equal(writeFailure(
    { error: null, data: [1, 2, 3] }, "x", { expected: 3 }), null);
  assert.match(writeFailure(
    { error: null, data: [] }, "x", { expected: 3, noun: "tasks" })!,
    /nothing was changed/);
});

test("changedRows / assertWrite", () => {
  assert.equal(changedRows({ error: null, data: [1, 2] }), 2);
  assert.equal(changedRows({ error: null, count: 0 }), 0);
  assert.equal(changedRows({ error: null, data: null }), null);
  assert.throws(
    () => assertWrite({ error: null, data: [] }, "Could not delete"),
    /nothing was changed/);
  assert.doesNotThrow(
    () => assertWrite({ error: null, data: [{ id: "1" }] }, "x"));
});

/* ---------------- static scan of server actions ---------------- */

// Residual QA pass closed the previously excluded files (urbis-actions,
// studio form/app actions, custom-module pages) and publishCustomModule:
// every dashboard write is now scanned. Only redeemTrialCoupon remains
// excluded — billing-owned, its trial-extension write is still unchecked.
const EXCLUDED_FILES = new Set<string>([]);
// Individual functions in otherwise-covered files that belong to the
// excluded areas.
const EXCLUDED_FUNCTIONS = new Set([
  "redeemTrialCoupon", // billing
]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

interface Site { file: string; line: number; fn: string; table: string; op: string; stmt: string }

function writeSites(file: string, src: string): Site[] {
  const funcs = [...src.matchAll(/(?:export\s+)?async function (\w+)/g)]
    .map((m) => ({ at: m.index!, name: m[1] }));
  const sites: Site[] = [];
  for (const m of src.matchAll(/\.from\(\s*["']([\w]+)["']\s*\)\s*\.(update|delete|upsert)\s*\(/g)) {
    const end = src.indexOf(";\n", m.index!);
    const stmt = src.slice(m.index!, end >= 0 ? end : m.index! + 500);
    const fn = [...funcs].reverse().find((f) => f.at < m.index!)?.name ?? "?";
    sites.push({
      file, fn, table: m[1], op: m[2], stmt,
      line: src.slice(0, m.index!).split("\n").length,
    });
  }
  return sites;
}

const dashboardFiles = walk(new URL("../src/app/dashboard", import.meta.url).pathname)
  .map((p) => p.slice(p.indexOf("src/app/dashboard")))
  .filter((p) => !EXCLUDED_FILES.has(p));

test("every dashboard update/delete/upsert returns affected rows (.select)", () => {
  const bad: string[] = [];
  let checked = 0;
  for (const file of dashboardFiles) {
    for (const site of writeSites(file, read(file))) {
      if (EXCLUDED_FUNCTIONS.has(site.fn)) continue;
      // pages/actions updatePageRow builds the query then q.select("id").
      if (site.fn === "updatePageRow" || site.fn === "rollbackPageVersion") continue; // builds query then q.select("id") + zero-row check
      checked++;
      if (!site.stmt.includes(".select("))
        bad.push(`${file}:${site.line} ${site.fn} ${site.table}.${site.op}`);
    }
  }
  assert.ok(checked > 150, `scan actually covered writes (saw ${checked})`);
  assert.deepEqual(bad, [],
    `unchecked zero-row writes remain:\n${bad.join("\n")}`);
});

test("lib cores behind actions also return affected rows", () => {
  for (const file of [
    "src/lib/desk-ticket.ts",
    "src/lib/forms/publish.ts",
    "src/lib/studio/projects.ts",
  ]) {
    const bad = writeSites(file, read(file))
      .filter((s) => s.fn !== "appendFollowUp") // summary is best-effort; message save is the result
      .filter((s) => !s.stmt.includes(".select("))
      .map((s) => `${file}:${s.line} ${s.fn} ${s.table}.${s.op}`);
    assert.deepEqual(bad, [], bad.join("\n"));
  }
});

test("one shared write-check helper, no local copies", () => {
  for (const file of dashboardFiles) {
    const src = read(file);
    assert.doesNotMatch(src, /function writeError\(/,
      `${file} redefines writeError instead of importing write-check`);
    if (/writeFailure\(|writeError\(/.test(src))
      assert.match(src, /from "@\/lib\/write-check"/,
        `${file} uses the helper without importing it`);
  }
});

test("updateLead: checked write, honest banner, validation", () => {
  const src = read("src/app/dashboard/actions.ts");
  const body = src.slice(src.indexOf("export async function updateLead"),
    src.indexOf("export async function deleteLead"));
  assert.match(body, /\.select\("id"\)/);
  assert.match(body, /writeError\(result, "Could not update lead"\)/);
  assert.match(body, /lead was NOT updated/);
  assert.match(body, /viewerBlocked/);
  assert.match(body, /First and last name are required/);
  assert.match(body, /isValidEmail/);
  assert.doesNotMatch(body, /if \(error\) throw new Error\(error\.message\)/);
});

test("bulk actions report partial counts, dedupe ids, block viewers", () => {
  for (const [file, noun] of [
    ["src/app/dashboard/batch-actions.ts", "contacts"],
    ["src/app/dashboard/batch-actions.ts", "tasks"],
    ["src/app/dashboard/phase-actions.ts", "leads"],
  ] as const) {
    const src = read(file);
    assert.match(src, new RegExp(`expected: ids\\.length, noun: "${noun}"`),
      `${file} ${noun} bulk must expect every selected row`);
  }
  for (const file of ["src/app/dashboard/batch-actions.ts",
                      "src/app/dashboard/phase-actions.ts"]) {
    const src = read(file);
    assert.match(src, /new Set\(formData\.getAll/, `${file} dedupes ids`);
    assert.match(src, /org\.role === "viewer"/, `${file} blocks viewers`);
  }
});

test("high-risk deletes are checked (workspace, pipeline, stage, territory)", () => {
  const suite = read("src/app/dashboard/suite-actions.ts");
  const del = suite.slice(suite.indexOf("export async function deleteWorkspace"));
  assert.match(del, /\.select\("id"\)/);
  assert.match(del, /workspace was NOT deleted/);
  const crm = read("src/app/dashboard/crm-actions.ts");
  for (const what of ["pipeline", "stage", "territory"])
    assert.match(crm, new RegExp(`Could not delete the ${what}`));
});

test("claim-first flows cannot double-apply on retry", () => {
  const batch2 = read("src/app/dashboard/batch2-actions.ts");
  const inv = batch2.slice(batch2.indexOf("export async function invoiceSalesOrder"),
    batch2.indexOf("export async function emailSupplierPO"));
  assert.ok(inv.indexOf('update({ status: "invoiced" })') <
            inv.indexOf('from("invoices").insert'),
    "sales order is claimed before the invoice insert");
  assert.match(inv, /neq\("status", "invoiced"\)/);
  const phase = read("src/app/dashboard/phase-actions.ts");
  const recv = phase.slice(phase.indexOf("export async function receivePurchaseOrder"));
  assert.ok(recv.indexOf('eq("status", "ordered")') <
            recv.indexOf("failedItems"),
    "purchase order is claimed before stock is added");
});
