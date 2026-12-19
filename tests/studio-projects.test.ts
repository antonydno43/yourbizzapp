import { test } from "node:test";
import assert from "node:assert/strict";
import { validateStructuredOutput } from "../src/lib/studio/validate-output.ts";
import {
  classifyStudioError,
  detectContinuationIntent,
  inferProjectType,
  projectNameFromBrief,
  rollSummary,
} from "../src/lib/studio/types.ts";
import {
  externalProvider,
  getProvider,
  localProvider,
  providerState,
  ProviderNotConfiguredError,
} from "../src/lib/studio/provider.ts";

test("structured output: valid website_plan and page_sections pass", () => {
  const plan = validateStructuredOutput({
    schema_version: "1.0",
    kind: "website_plan",
    project: { name: "Salon site" },
    pages: [
      {
        slug: "/",
        title: "Home",
        sections: [
          { type: "hero", heading: "Glow Studio", cta_url: "/book" },
          { type: "services", items: [{ name: "Haircut" }] },
          { type: "form", form_ref: "draft_1" },
          { type: "footer" },
        ],
      },
    ],
  });
  assert.equal(plan.ok, true, plan.errors.join("; "));

  const sections = validateStructuredOutput({
    schema_version: "1.0",
    kind: "page_sections",
    sections: [{ type: "hero", image_url: "https://example.com/hero.jpg" }],
  });
  assert.equal(sections.ok, true, sections.errors.join("; "));
});

test("structured output: unknown section, bad version/kind rejected", () => {
  const unknown = validateStructuredOutput({
    schema_version: "1.0",
    kind: "page_sections",
    sections: [{ type: "hero" }, { type: "crypto_widget" }],
  });
  assert.equal(unknown.ok, false);
  assert.match(unknown.errors.join(" "), /unknown section type "crypto_widget"/);

  assert.equal(
    validateStructuredOutput({ schema_version: "9.9", kind: "page_sections", sections: [] }).ok,
    false
  );
  assert.equal(
    validateStructuredOutput({ schema_version: "1.0", kind: "raw_jsx", sections: [] }).ok,
    false
  );
  assert.equal(validateStructuredOutput("not an object").ok, false);
  assert.equal(
    validateStructuredOutput({ schema_version: "1.0", kind: "website_plan", pages: [] }).ok,
    false
  );
});

test("structured output: unsafe HTML and invalid URLs rejected anywhere", () => {
  const xss = validateStructuredOutput({
    schema_version: "1.0",
    kind: "page_sections",
    sections: [{ type: "hero", heading: "<script>alert(1)</script>" }],
  });
  assert.equal(xss.ok, false);
  assert.match(xss.errors.join(" "), /unsafe HTML/);

  const handler = validateStructuredOutput({
    schema_version: "1.0",
    kind: "page_sections",
    sections: [{ type: "cta", label: 'x" onclick="steal()' }],
  });
  assert.equal(handler.ok, false);

  for (const bad of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "http://example.com", "//evil.example.com/x"]) {
    const r = validateStructuredOutput({
      schema_version: "1.0",
      kind: "page_sections",
      sections: [{ type: "cta", cta_url: bad }],
    });
    assert.equal(r.ok, false, `should reject ${bad}`);
  }
  for (const good of ["/book", "#pricing", "https://example.com/book", "mailto:hi@example.com", "tel:+919876543210"]) {
    const r = validateStructuredOutput({
      schema_version: "1.0",
      kind: "page_sections",
      sections: [{ type: "cta", cta_url: good }],
    });
    assert.equal(r.ok, true, `should accept ${good}: ${r.errors.join("; ")}`);
  }
});

test("continuation intent: continue / change header / add a form stay on project", () => {
  assert.deepEqual(detectContinuationIntent("continue"), {
    kind: "continue",
    isContinuation: true,
    artifact: null,
  });
  assert.equal(detectContinuationIntent("Continue where we left off").kind, "continue");

  const header = detectContinuationIntent("change the header to dark green");
  assert.equal(header.kind, "edit");
  assert.equal(header.isContinuation, true);

  const form = detectContinuationIntent("add a form for enquiries");
  assert.equal(form.kind, "add_artifact");
  assert.equal(form.artifact, "form");
  assert.equal(form.isContinuation, true);

  const connect = detectContinuationIntent("connect CRM so enquiries become leads");
  assert.equal(connect.kind, "connect");
  assert.equal(connect.artifact, "crm");

  const fresh = detectContinuationIntent("start over from scratch with a new website");
  assert.equal(fresh.kind, "new_project");
  assert.equal(fresh.isContinuation, false);

  assert.equal(detectContinuationIntent("what are your prices?").isContinuation, false);
});

test("provider state is truthful: external off by default, never fake-free", () => {
  const off = providerState({});
  assert.equal(off.active, "local");
  assert.equal(off.external.configured, false);
  assert.match(off.external.setupHint ?? "", /URBIS_LLM_PROVIDER/);
  assert.match(off.external.costNote, /charge per use/);
  assert.equal(getProvider({}).id, "local");

  // Provider name without a key is still not configured.
  const half = providerState({ URBIS_LLM_PROVIDER: "some-llm" });
  assert.equal(half.external.configured, false);
  assert.equal(half.active, "local");

  const on = providerState({
    URBIS_LLM_PROVIDER: "some-llm",
    URBIS_LLM_API_KEY: "secret-value",
  });
  assert.equal(on.external.configured, true);
  assert.equal(on.active, "external");
  assert.equal(on.external.providerName, "some-llm");
  // The key value must never leak into the state shown to users.
  assert.equal(JSON.stringify(on).includes("secret-value"), false);
});

test("external provider refuses instead of faking generation", async () => {
  await assert.rejects(
    () => externalProvider({}).generate({ prompt: "site", businessName: "Co" }),
    ProviderNotConfiguredError
  );
  await assert.rejects(
    () =>
      externalProvider({
        URBIS_LLM_PROVIDER: "some-llm",
        URBIS_LLM_API_KEY: "k",
      }).generate({ prompt: "site", businessName: "Co" }),
    /not enabled in Studio Phase 1/
  );
});

test("local provider generates validated structured output via existing engine", async () => {
  const result = await localProvider.generate({
    prompt: "website for my salon with services and prices",
    businessName: "Glow Studio",
  });
  assert.equal(result.provider, "local");
  assert.equal(result.output.kind, "page_sections");
  assert.equal(validateStructuredOutput(result.output).ok, true);
  assert.ok(Array.isArray(result.output.sections));
  assert.ok((result.output.sections as unknown[]).length > 0);
});

test("brief helpers: type inference, naming, rolling summary cap", () => {
  assert.equal(inferProjectType("website for my salon"), "website");
  assert.equal(inferProjectType("a form for event registration"), "form");
  assert.equal(inferProjectType("automation workflow for follow-ups"), "workflow");
  assert.equal(projectNameFromBrief("Create a website for my salon", "Co"), "Website for my salon");
  assert.equal(projectNameFromBrief("", "Charan Coco"), "Charan Coco");

  let summary: string | null = null;
  for (let i = 1; i <= 20; i++) summary = rollSummary(summary, `turn ${i}`);
  const lines = (summary ?? "").split("\n");
  assert.equal(lines.length, 12);
  assert.equal(lines[0], "turn 9");
  assert.equal(lines[11], "turn 20");
});

test("error classification drives the pre-migration banner", () => {
  assert.equal(
    classifyStudioError({ code: "PGRST205", message: "Could not find the table 'public.builder_projects' in the schema cache" }),
    "migration_missing"
  );
  assert.equal(
    classifyStudioError({ code: "42P01", message: 'relation "builder_projects" does not exist' }),
    "migration_missing"
  );
  assert.equal(
    classifyStudioError({ code: "42501", message: "permission denied for table builder_projects" }),
    "permission"
  );
  assert.equal(classifyStudioError({ message: "network blip" }), "other");
  assert.equal(classifyStudioError(null), "other");
});
