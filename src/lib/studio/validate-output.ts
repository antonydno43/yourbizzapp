/**
 * Structured AI output validation (spec §40). Model output is untrusted:
 * nothing is stored or rendered until it passes this validator. Unknown
 * section types, invalid URLs and unsafe HTML are rejected outright —
 * never executed, never silently mapped to something else.
 *
 * The section allowlist mirrors the block types the existing Pages/Urbis
 * engine already renders (src/lib/urbis/generate.ts), so Studio output and
 * Pages stay one renderer, not two.
 */

export const SUPPORTED_SCHEMA_VERSIONS = ["1.0"] as const;

export const OUTPUT_KINDS = [
  "website_plan",
  "page_sections",
  "form_schema",
  "workflow_plan",
  "app_plan",
  "dashboard_plan",
  "edit_patch",
] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];

/** Allowlisted section/block types (existing Pages renderer registry). */
export const ALLOWED_SECTION_TYPES = [
  "hero",
  "about",
  "services",
  "products",
  "pricing",
  "gallery",
  "testimonials",
  "faq",
  "contact",
  "form",
  "cta",
  "appointment",
  "whatsapp",
  "footer",
] as const;

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const UNSAFE_HTML =
  /<\s*(script|iframe|object|embed|form|link|meta|base)\b|javascript\s*:|data\s*:\s*text\/html|\bon\w+\s*=|<\s*[a-z][^>]*>/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isSafeUrl(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  // Same-site paths, anchors, mailto/tel and https are fine; anything else
  // (javascript:, data:, protocol-relative, plain http) is not.
  if (v.startsWith("/") && !v.startsWith("//")) return true;
  if (v.startsWith("#")) return true;
  if (/^(mailto:|tel:)/i.test(v)) return true;
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
}

const URL_KEYS = new Set([
  "url",
  "href",
  "link",
  "cta_url",
  "image_url",
  "src",
  "action_url",
  "redirect_url",
]);

/** Recursively scan a payload for unsafe HTML and invalid URLs. */
function scanValue(value: unknown, path: string, errors: string[], depth: number): void {
  if (depth > 12) {
    errors.push(`${path}: nesting too deep`);
    return;
  }
  if (typeof value === "string") {
    if (UNSAFE_HTML.test(value)) errors.push(`${path}: unsafe HTML is not allowed`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scanValue(item, `${path}[${i}]`, errors, depth + 1));
    return;
  }
  if (isRecord(value)) {
    for (const [key, v] of Object.entries(value)) {
      if (URL_KEYS.has(key) && typeof v === "string" && v.trim() && !isSafeUrl(v)) {
        errors.push(`${path}.${key}: invalid or unsafe URL`);
      }
      scanValue(v, `${path}.${key}`, errors, depth + 1);
    }
  }
}

function validateSections(sections: unknown, path: string, errors: string[]): void {
  if (!Array.isArray(sections)) {
    errors.push(`${path}: must be an array of sections`);
    return;
  }
  sections.forEach((section, i) => {
    if (!isRecord(section) || typeof section.type !== "string") {
      errors.push(`${path}[${i}]: section must have a string "type"`);
      return;
    }
    if (!(ALLOWED_SECTION_TYPES as readonly string[]).includes(section.type)) {
      errors.push(`${path}[${i}]: unknown section type "${section.type}"`);
    }
  });
}

/**
 * Validate one structured output object. Expected shape:
 * { schema_version: "1.0", kind: <OutputKind>, ...payload }
 * website_plan carries pages[].sections[]; page_sections carries sections[];
 * other kinds are scanned generically (URLs/HTML) in Phase 1.
 */
export function validateStructuredOutput(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ["output must be a JSON object"] };
  }
  if (
    typeof input.schema_version !== "string" ||
    !(SUPPORTED_SCHEMA_VERSIONS as readonly string[]).includes(input.schema_version)
  ) {
    errors.push(
      `schema_version must be one of ${SUPPORTED_SCHEMA_VERSIONS.join(", ")}`
    );
  }
  if (
    typeof input.kind !== "string" ||
    !(OUTPUT_KINDS as readonly string[]).includes(input.kind)
  ) {
    errors.push(`kind must be one of ${OUTPUT_KINDS.join(", ")}`);
  }

  if (input.kind === "website_plan") {
    if (!Array.isArray(input.pages) || input.pages.length === 0) {
      errors.push("website_plan.pages must be a non-empty array");
    } else {
      input.pages.forEach((page, i) => {
        if (!isRecord(page)) {
          errors.push(`pages[${i}]: must be an object`);
          return;
        }
        if (typeof page.slug !== "string" || !/^(\/|\/?[a-z0-9][a-z0-9\-/]*)$/.test(page.slug)) {
          errors.push(`pages[${i}].slug: invalid slug`);
        }
        validateSections(page.sections, `pages[${i}].sections`, errors);
      });
    }
  }
  if (input.kind === "page_sections" || input.kind === "edit_patch") {
    if (input.sections !== undefined) validateSections(input.sections, "sections", errors);
    else if (input.kind === "page_sections")
      errors.push("page_sections.sections is required");
  }

  scanValue(input, "output", errors, 0);
  return { ok: errors.length === 0, errors };
}
