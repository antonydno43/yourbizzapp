import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Phase 4 core CRUD edit/delete + wiring (docs/ERROR_HUNT.md P1:
 * missing edit/delete for contacts/accounts/deal/quote/invoice/
 * product/project/employee/appointment/wiki/sequence/templates,
 * no delete confirmation). Source contracts: every new action is
 * org-scoped, role-gated, a checked write (0 rows = error, never
 * false success) and redirects with a done/error banner; every
 * touched page wires the form and a two-step delete confirmation
 * (server components cannot take onSubmit handlers, so the confirm
 * step is a <details> reveal — same "are you sure" gate, no JS).
 */

const read = (p: string) =>
  readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const actions = read("src/app/dashboard/actions.ts");
const suite = read("src/app/dashboard/suite-actions.ts");
const crm = read("src/app/dashboard/crm-actions.ts");
const growth = read("src/app/dashboard/growth-actions.ts");

/** Body of one exported action, up to the next export. */
function body(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const rest = src.slice(start + 10);
  const next = rest.indexOf("\nexport async function ");
  return next >= 0 ? rest.slice(0, next) : rest;
}

function assertChecked(src: string, name: string, opts: {
  orgScoped?: boolean; banner?: boolean;
} = {}) {
  const b = body(src, name);
  assert.match(b, /\.select\("id/, `${name}: checked write returns rows`);
  assert.match(b, /writeError\(|result\.error/, `${name}: failure is checked`);
  assert.match(b, /was NOT|Nothing was/, `${name}: failure says NOT changed`);
  if (opts.orgScoped !== false)
    assert.match(b, /eq\("org_id", org\.orgId\)/, `${name}: org-scoped`);
  if (opts.banner !== false)
    assert.match(b, /back\(|redirect\(/, `${name}: banner redirect`);
  return b;
}

test("core updates exist, checked + org-scoped + role-gated", () => {
  for (const name of ["updateContact", "updateAccount", "updateDeal"])
    assert.match(assertChecked(actions, name), /viewerBlocked/,
      `${name}: viewers blocked`);
  assert.match(assertChecked(actions, "updateProduct"), /canManage/,
    "product is a managed table");
  assert.match(body(actions, "updateProduct"), /name,|sku:|price_paise:/,
    "product edits name/price/sku");
  assert.match(assertChecked(suite, "updateProject"), /viewer/,
    "project: viewers blocked");
  assert.match(assertChecked(growth, "updateSequence"), /canManage/);
  assert.match(assertChecked(actions, "updateAppointment"), /canManage/);
  assert.match(assertChecked(actions, "updateWikiPage"), /canManage/);
});

test("deletes/void/cancel/deactivate are checked and gated", () => {
  for (const [src, name] of [
    [actions, "deleteQuote"], [actions, "deleteCampaign"],
    [actions, "deleteWikiPage"], [suite, "deleteExpense"],
    [growth, "deleteWhatsAppTemplate"],
  ] as const)
    assert.match(assertChecked(src, name), /canDelete/, `${name}: delete role`);
  assert.match(assertChecked(actions, "cancelAppointment"), /canManage/);
  assert.match(body(actions, "cancelAppointment"), /status: "cancelled"/);
  assert.match(assertChecked(suite, "deactivateEmployee"), /canManage/);
  assert.match(body(suite, "deactivateEmployee"), /status: "exited"/,
    "deactivate uses the status check value, history stays");
  assert.match(assertChecked(suite, "reactivateEmployee"), /status: "active"/);
});

test("invoice void is cancelled status, never paid/already-void", () => {
  const b = assertChecked(suite, "voidInvoice");
  assert.match(b, /canManage/);
  assert.match(b, /status: "cancelled"/);
  assert.match(b, /is paid and cannot be voided/);
  assert.match(b, /already void/);
  assert.match(b, /neq\("status", "paid"\)/, "race-safe conditional write");
  // Marking a void invoice paid is refused too.
  assert.match(body(suite, "markInvoicePaid"), /void \(cancelled\)/);
});

test("campaign duplicate copies content, not members or sent stats", () => {
  const b = body(actions, "duplicateCampaign");
  assert.match(b, /canManage/);
  assert.match(b, /status: "planned"/);
  assert.match(b, /\(copy\)/);
  assert.doesNotMatch(b, /campaign_members|sent_count|sent_at/,
    "no members/stats copied");
  assert.match(b, /subject_b/, "A/B subject copied when present");
});

test("sequence toggle is a checked write with a banner", () => {
  const b = assertChecked(growth, "toggleSequence");
  assert.match(b, /canManage/);
  assert.match(b, /Sequence paused/);
  // Step edits are scoped to the verified sequence.
  const edit = body(growth, "updateSequence");
  assert.match(edit, /eq\("sequence_id", id\)/);
  assert.match(edit, /step_id/);
});

test("lead convert dedupes customer by email, then phone", () => {
  const b = body(actions, "convertLead");
  assert.match(b, /ilike\("email", pattern\)/, "email match first");
  assert.match(b, /ilike\("phone", `%\$\{suffix\}%`\)/, "phone suffix match");
  assert.match(b, /reusedContact/, "existing contact reused");
  assert.match(b, /no duplicate contact created/, "banner says so");
  assert.match(b, /if \(!reusedContact\) await emitSafe/,
    "no contact.created event for a reused contact");
  // Reused rows are not pushed to the rollback list.
  const reuse = b.slice(b.indexOf("if (existingContact)"), b.indexOf("} else {"));
  assert.doesNotMatch(reuse, /created\.push/);
  // Account of the same name is reused too.
  assert.match(b, /from\("accounts"\)[\s\S]*ilike\("name", pattern\)/);
});

test("custom-apps wiring: parser, checked delete, permissions editor", () => {
  assert.match(crm, /parseManualModuleFields\(/,
    "createCustomModule uses the shared parser");
  assert.match(body(crm, "createCustomModule"), /parsed\.errors/,
    "parse errors shown, not dropped");
  const page = read("src/app/dashboard/modules/[slug]/page.tsx");
  assert.match(page, /deleteCustomRecordFromModule\.bind\(null, slug\)/,
    "list/detail delete uses the checked module action");
  assert.doesNotMatch(page, /deleteCustomRecord\.bind/,
    "legacy unchecked delete no longer wired");
  assert.match(page, /saveModulePermissionsAction\.bind\(null, slug\)/,
    "permissions editor posts to the permissions action");
  assert.match(page, /name=\{`\$\{action\}_roles`\}/,
    "view/edit/delete role checkbox groups");
  for (const field of ["permissions_editor", "record_scope",
    "field_visibility_editor", "field_keys", "approve_widening"])
    assert.ok(page.includes(field), `permissions form field ${field}`);
  assert.match(page, /field_visible__\$\{f\.key\}/, "per-field visibility");
});

test("every touched page wires its edit form + banner", () => {
  const wiring: [string, string][] = [
    ["src/app/dashboard/contacts/[id]/page.tsx", "updateContact.bind"],
    ["src/app/dashboard/accounts/[id]/page.tsx", "updateAccount.bind"],
    ["src/app/dashboard/deals/[id]/page.tsx", "updateDeal.bind"],
    ["src/app/dashboard/inventory/page.tsx", "updateProduct.bind"],
    ["src/app/dashboard/projects/[id]/page.tsx", "updateProject.bind"],
    ["src/app/dashboard/people/page.tsx", "deactivateEmployee.bind"],
    ["src/app/dashboard/calendar/page.tsx", "updateAppointment.bind"],
    ["src/app/dashboard/help-internal/page.tsx", "updateWikiPage.bind"],
    ["src/app/dashboard/sequences/page.tsx", "updateSequence.bind"],
    ["src/app/dashboard/whatsapp/page.tsx", "deleteWhatsAppTemplate.bind"],
    ["src/app/dashboard/campaigns/page.tsx", "duplicateCampaign.bind"],
    ["src/app/dashboard/quotes/[id]/page.tsx", "deleteQuote.bind"],
    ["src/app/dashboard/books/page.tsx", "voidInvoice.bind"],
    ["src/app/dashboard/books/page.tsx", "deleteExpense.bind"],
  ];
  for (const [path, needle] of wiring)
    assert.ok(read(path).includes(needle), `${path} wires ${needle}`);
  for (const path of [
    "src/app/dashboard/contacts/[id]/page.tsx",
    "src/app/dashboard/accounts/[id]/page.tsx",
    "src/app/dashboard/projects/[id]/page.tsx",
    "src/app/dashboard/quotes/[id]/page.tsx",
    "src/app/dashboard/campaigns/page.tsx",
    "src/app/dashboard/help-internal/page.tsx",
  ]) assert.ok(read(path).includes("DoneErrorBanner"), `${path} shows banners`);
});

test("delete confirmation is a two-step are-you-sure on touched pages", () => {
  for (const path of [
    "src/app/dashboard/contacts/[id]/page.tsx",
    "src/app/dashboard/accounts/[id]/page.tsx",
    "src/app/dashboard/deals/[id]/page.tsx",
    "src/app/dashboard/quotes/[id]/page.tsx",
    "src/app/dashboard/campaigns/page.tsx",
    "src/app/dashboard/whatsapp/page.tsx",
    "src/app/dashboard/books/page.tsx",
    "src/app/dashboard/help-internal/page.tsx",
    "src/app/dashboard/modules/[slug]/page.tsx",
  ]) {
    const src = read(path);
    assert.match(src, /Are you sure\?/, `${path}: confirm step`);
    assert.match(src, /<details/, `${path}: details reveal (RSC-safe)`);
    assert.doesNotMatch(src, /onSubmit=\{\(\) => confirm/,
      `${path}: no RSC-crashing onSubmit handler`);
  }
});
