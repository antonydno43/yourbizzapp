import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  gstinStateCode, stateCodeFromText, resolvePlaceOfSupply, splitGst,
} from "../src/lib/gst.ts";

/**
 * P0-A regression pins (MASTER_AUDIT §2.1–2.6): portal ticket privacy,
 * partially_paid constraint, IGST place-of-supply, Tally/e-invoice/hsn
 * exports, payroll finalize lock, self-approval block. GST maths is
 * executed; DB/action behaviour is source-pinned (no Postgres in CI).
 */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
function body(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const rest = src.slice(start + 10);
  const next = rest.indexOf("\nexport async function ");
  return next >= 0 ? rest.slice(0, next) : rest;
}

/* 1 — portal privacy */
test("portal: ticket list is scoped to the portal customer's email", () => {
  const src = read("src/app/portal/[token]/page.tsx");
  const casesQuery = src.slice(src.indexOf('svc.from("cases")\n          .select'));
  assert.match(casesQuery.slice(0, 400),
    /\.eq\("org_id", row\.org_id\)\s*\.ilike\("customer_email", emailPattern\(row\.email\)\)/);
  // Wildcards in an email must not widen the match to other customers.
  assert.match(src, /function emailPattern/);
  assert.match(src, /replace\(\/\[\\\\%_\]\/g/);
  // Every portal customer_email filter uses the escaped pattern.
  assert.doesNotMatch(src, /\.ilike\("customer_email", (row|ctx\.row)\.email\)/);
});

/* 2 — partially_paid */
test("migration widens invoices status to partially_paid, additively", () => {
  const mig = read("supabase/migrations/20261223210000_p0_finance_portal.sql");
  assert.match(mig, /add constraint invoices_status_check/);
  for (const v of ["draft", "sent", "partially_paid", "paid", "overdue", "cancelled"])
    assert.ok(mig.includes(`'${v}'`), `keeps/allows ${v}`);
  assert.match(mig, /notify pgrst, 'reload schema'/);
  // No existing migration was edited to add it: core still lacks it.
  const core = read("supabase/migrations/20261215000000_yourbizz_core.sql");
  assert.doesNotMatch(core, /partially_paid/);
  // Code handling: part-payment writes it and names the migration on failure.
  const b = body(read("src/app/dashboard/phase2-actions.ts"), "recordInvoicePayment");
  assert.match(b, /"partially_paid"/);
  assert.match(b, /20261223210000_p0_finance_portal\.sql/);
});

/* 3 — IGST place of supply (executed maths) */
test("gst: inter-state is IGST, intra-state is CGST+SGST, unknown never guesses IGST", () => {
  // Seller Tamil Nadu (33), buyer Karnataka GSTIN (29) -> inter-state.
  const inter = resolvePlaceOfSupply({
    sellerGstin: "33ABCDE1234F1Z5", buyerGstin: "29ABCDE1234F1Z5",
  });
  assert.deepEqual(inter, { sellerStateCode: "33", placeOfSupplyCode: "29", interState: true });
  assert.deepEqual(splitGst(18000, inter.interState),
    { cgstPaise: 0, sgstPaise: 0, igstPaise: 18000 });
  // Buyer state name only, same state -> intra.
  const intra = resolvePlaceOfSupply({
    sellerGstin: "33ABCDE1234F1Z5", buyerState: "Tamil Nadu",
  });
  assert.equal(intra.interState, false);
  assert.deepEqual(splitGst(18001, intra.interState),
    { cgstPaise: 9001, sgstPaise: 9000, igstPaise: 0 }); // sums exactly
  // Buyer state name, different state -> inter even without buyer GSTIN.
  assert.equal(resolvePlaceOfSupply({
    sellerGstin: "33ABCDE1234F1Z5", buyerState: "kerala",
  }).interState, true);
  // Missing seller GSTIN / buyer state -> unknown, CGST/SGST fallback.
  const unknown = resolvePlaceOfSupply({ buyerState: "Kerala" });
  assert.equal(unknown.interState, null);
  assert.deepEqual(splitGst(1000, unknown.interState),
    { cgstPaise: 500, sgstPaise: 500, igstPaise: 0 });
  // Buyer GSTIN beats a contradictory free-text state.
  assert.equal(resolvePlaceOfSupply({
    sellerGstin: "33ABCDE1234F1Z5",
    buyerGstin: "33ABCDE1234F1Z5", buyerState: "Kerala",
  }).interState, false);
  assert.equal(gstinStateCode("33ABCDE1234F1Z5"), "33");
  assert.equal(gstinStateCode("99ABCDE1234F1Z5"), null);
  assert.equal(gstinStateCode("not-a-gstin"), null);
  assert.equal(stateCodeFromText("33"), "33");
  assert.equal(stateCodeFromText("Orissa"), "21");
  assert.equal(stateCodeFromText("Atlantis"), null);
});

test("gst: invoice page and e-invoice JSON use the place-of-supply split", () => {
  const page = read("src/app/dashboard/books/[id]/page.tsx");
  assert.match(page, /resolvePlaceOfSupply\(/);
  assert.match(page, /splitGst\(invoice\.tax_paise, pos\.interState\)/);
  assert.match(page, /IGST \(\{invoice\.tax_percent\}%\)/);
  assert.doesNotMatch(page, /const cgst = Math\.round\(invoice\.tax_paise \/ 2\)/);
  const exp = read("src/app/api/export/route.ts");
  assert.match(exp, /IgstVal: gst\.igstPaise \/ 100/);
  assert.match(exp, /Pos: pos\.placeOfSupplyCode/);
  assert.doesNotMatch(exp, /CgstVal: inv\.tax_paise \/ 200/);
});

/* 4 — exports reachable + hsn columns */
test("export: tally/einvoice are in EXPORTS and hsn queries real columns via invoices join", () => {
  const exp = read("src/app/api/export/route.ts");
  const map = exp.slice(exp.indexOf("const EXPORTS"), exp.indexOf("/** CSV export"));
  for (const entity of ["tally", "einvoice", "hsn"])
    assert.match(map, new RegExp(`^  ${entity}: \\{`, "m"), `${entity} in EXPORTS`);
  // Reachability: spec check precedes the dedicated branches, so being
  // in the map is what makes the Books buttons stop 400ing.
  assert.ok(exp.indexOf("if (!spec)") < exp.indexOf('entity === "tally"'));
  // hsn: invoice_items has no org_id/created_at — never query them there.
  assert.doesNotMatch(map, /hsn: \{[^}]*created_at/);
  assert.match(exp, /invoices!inner\(number, org_id\)/);
  assert.match(exp, /\.eq\("invoices\.org_id", org\.orgId\)/);
  assert.ok(exp.indexOf('entity === "hsn"') < exp.indexOf("let query = supabase"),
    "hsn branch runs before the generic org_id query");
  // Tally carries the IGST head for inter-state vouchers.
  assert.match(exp, /<IGSTAMOUNT>/);
});

/* 5 — payroll finalize lock */
test("payroll: finalized month cannot be re-run or re-finalized", () => {
  const src = read("src/app/dashboard/depth3-actions.ts");
  const run = body(src, "runPayroll");
  assert.match(run, /existingRun\?\.status === "finalized"/);
  assert.match(run, /finalized and locked/);
  // The unconditional upsert that reset finalized -> draft is gone.
  assert.doesNotMatch(run, /payroll_runs"\)\.upsert/);
  // Draft claim is conditional, so a racing finalize wins.
  assert.match(run, /\.eq\("status", "draft"\)/);
  assert.ok(run.indexOf("finalized") < run.indexOf('from("payslips")'),
    "lock checked before any payslip write");
  const fin = body(src, "finalizePayroll");
  assert.match(fin, /\.eq\("status", "draft"\)/);
  assert.match(fin, /already finalized and locked/);
});

/* 6 — self-approval */
test("approvals: requester cannot approve own request (reject/withdraw allowed)", () => {
  const b = body(read("src/app/dashboard/phase2-actions.ts"), "decideApproval");
  assert.match(b, /decision === "approved" && approval!\.requested_by === org\.userId/);
  assert.match(b, /cannot approve your own request/);
  assert.ok(b.indexOf("cannot approve your own") < b.indexOf('update({ status: decision'),
    "blocked before the claim write");
});

test("expense claims: submitter recorded, self-approve/pay blocked, legacy email fallback", () => {
  const src = read("src/app/dashboard/batch3-actions.ts");
  const submit = body(src, "submitExpenseClaim");
  assert.match(submit, /requested_by: org\.userId/);
  const decide = body(src, "decideExpenseClaim");
  assert.match(decide, /status !== "rejected"/);
  assert.match(decide, /claim!\.requested_by === org\.userId/);
  assert.match(decide, /cannot approve or pay your own expense claim/);
  assert.ok(decide.indexOf("cannot approve or pay") <
    decide.indexOf('.update({ status })'), "blocked before the update");
  const mig = read("supabase/migrations/20261223210000_p0_finance_portal.sql");
  assert.match(mig, /alter table public\.expense_claims\s+add column if not exists requested_by/);
});

test("no duplicate GST split logic: only lib/gst halves tax", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name) && p !== "src/lib/gst.ts") {
        if (/tax_paise\s*\/\s*2|tax_paise\s*\/\s*200/.test(read(p))) offenders.push(p);
      }
    }
  };
  walk("src");
  assert.deepEqual(offenders, []);
});
