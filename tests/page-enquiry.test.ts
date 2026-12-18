import test from "node:test";
import assert from "node:assert/strict";
import {
  ENQUIRY_RATE_LIMIT,
  classifyLeadInsertError,
  enquiryErrorMessage,
  enquiryRateKey,
  enquiryRedirectPath,
  validateEnquiry,
} from "../src/lib/page-enquiry.ts";

// Public page enquiry (/p/[orgSlug]/[pageSlug]) regression tests.
// Root bug: rateLimitRequest returns true when ALLOWED, but submitEnquiry
// treated true as "limited", so every valid submit got ?error=rate and the
// banner blamed missing name/phone for every error code.

test("enquiry error messages are specific per code, unknown codes show none", () => {
  assert.match(enquiryErrorMessage("rate") ?? "", /wait/i);
  assert.doesNotMatch(enquiryErrorMessage("rate") ?? "", /add your name/i);
  assert.match(enquiryErrorMessage("fields") ?? "", /name and a phone or valid email/i);
  assert.match(enquiryErrorMessage("unavailable") ?? "", /try again/i);
  assert.equal(enquiryErrorMessage("nonsense"), null);
  assert.equal(enquiryErrorMessage(undefined), null);
  assert.equal(enquiryErrorMessage(null), null);
});

test("validateEnquiry requires name plus phone or valid email", () => {
  assert.equal(validateEnquiry({ name: "Priya", phone: "9876543210", email: "" }), null);
  assert.equal(validateEnquiry({ name: "Priya", phone: "", email: "priya@acme.com" }), null);
  assert.equal(validateEnquiry({ name: "", phone: "9876543210", email: "priya@acme.com" }), "fields");
  assert.equal(validateEnquiry({ name: "  ", phone: "9876543210", email: "" }), "fields");
  assert.equal(validateEnquiry({ name: "Priya", phone: "", email: "" }), "fields");
  assert.equal(validateEnquiry({ name: "Priya", phone: "", email: "not-an-email" }), "fields");
});

test("rate key is scoped per page and limit is generous for humans", () => {
  assert.equal(enquiryRateKey("page-1"), "page-enquiry:page-1");
  assert.notEqual(enquiryRateKey("page-1"), enquiryRateKey("page-2"));
  assert.ok(ENQUIRY_RATE_LIMIT >= 20);
});

test("redirects land back on the page anchored at the enquiry form", () => {
  assert.equal(enquiryRedirectPath("/p/acme/salon", "sent"), "/p/acme/salon?sent=1#enquire");
  assert.equal(enquiryRedirectPath("/p/acme/salon", "rate"), "/p/acme/salon?error=rate#enquire");
  assert.equal(enquiryRedirectPath("/p/acme/salon", "fields"), "/p/acme/salon?error=fields#enquire");
  assert.equal(
    enquiryRedirectPath("/p/acme/salon", "unavailable"),
    "/p/acme/salon?error=unavailable#enquire"
  );
});

test("lead insert errors: duplicate email and missing page_id are recoverable", () => {
  assert.equal(classifyLeadInsertError(null), null);
  assert.equal(classifyLeadInsertError(undefined), null);
  // Unique (org_id, lower(email)) index.
  assert.equal(
    classifyLeadInsertError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "leads_org_email_uidx"',
    }),
    "duplicate"
  );
  // leads.page_id not migrated yet: PostgREST schema-cache miss / undefined column.
  assert.equal(
    classifyLeadInsertError({
      code: "PGRST204",
      message: "Could not find the 'page_id' column of 'leads' in the schema cache",
    }),
    "missing-page-id"
  );
  assert.equal(
    classifyLeadInsertError({ code: "42703", message: 'column "page_id" does not exist' }),
    "missing-page-id"
  );
  // Anything else is a real failure.
  assert.equal(
    classifyLeadInsertError({ code: "42501", message: "permission denied for table leads" }),
    "other"
  );
});
