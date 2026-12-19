/**
 * Studio provider adapter (spec §4D, §15, detail §22 cost transparency).
 *
 * Two providers behind one interface:
 *  - local: the existing deterministic Urbis engine. No external API call,
 *    so no per-use API charge. This is the default and always available.
 *  - external: env-gated OFF by default. It only reports "configured" when
 *    URBIS_LLM_PROVIDER and URBIS_LLM_API_KEY are both set server-side, and
 *    in Phase 1 it still refuses to generate rather than fake a result —
 *    live calls land with the Phase 2 slice. External providers charge per
 *    use; this module never claims otherwise.
 *
 * Keys are read from server env only and never returned to the client:
 * providerState() exposes names/status, never values.
 */
import { generatePageDraft } from "../urbis/generate.ts";
import { validateStructuredOutput } from "./validate-output.ts";
import type { ContinuationContext } from "./types.ts";

export type ProviderId = "local" | "external";

export interface ProviderState {
  active: ProviderId;
  local: { available: true; label: string; costNote: string };
  external: {
    /** True only when both env vars are set. */
    configured: boolean;
    /** Provider name from URBIS_LLM_PROVIDER (not a secret), if set. */
    providerName: string | null;
    label: string;
    costNote: string;
    setupHint: string | null;
  };
}

export interface GenerateRequest {
  prompt: string;
  businessName: string;
  context?: ContinuationContext | null;
}

export interface GenerateResult {
  provider: ProviderId;
  model: string;
  /** Validated structured output (see validate-output.ts). */
  output: Record<string, unknown>;
}

export interface StudioProvider {
  id: ProviderId;
  model: string;
  generate(req: GenerateRequest): Promise<GenerateResult>;
}

export class ProviderNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderNotConfiguredError";
  }
}

type Env = Record<string, string | undefined>;

export function providerState(env: Env = process.env): ProviderState {
  const providerName = env.URBIS_LLM_PROVIDER?.trim() || null;
  const hasKey = Boolean(env.URBIS_LLM_API_KEY?.trim());
  const configured = Boolean(providerName && hasKey);
  return {
    // External stays off until fully configured; local is the truthful default.
    active: configured ? "external" : "local",
    local: {
      available: true,
      label: "Urbis local engine (built in)",
      costNote: "Runs on your own server — no external AI API charge.",
    },
    external: {
      configured,
      providerName,
      label: configured
        ? `External LLM: ${providerName}`
        : "External LLM: not configured",
      costNote:
        "External AI providers charge per use. YourBizz does not claim this is free.",
      setupHint: configured
        ? null
        : "Set URBIS_LLM_PROVIDER and URBIS_LLM_API_KEY in Vercel env vars to enable an external model. Until then Studio uses the built-in Urbis engine.",
    },
  };
}

/** Deterministic local provider backed by the existing Urbis engine. */
export const localProvider: StudioProvider = {
  id: "local",
  model: "urbis-local",
  async generate(req) {
    const draft = generatePageDraft(req.prompt, req.businessName);
    const output: Record<string, unknown> = {
      schema_version: "1.0",
      kind: "page_sections",
      theme: draft.theme,
      sections: draft.blocks,
    };
    const check = validateStructuredOutput(output);
    if (!check.ok) {
      throw new Error(
        `Local engine output failed validation: ${check.errors.join("; ")}`
      );
    }
    return { provider: "local", model: "urbis-local", output };
  },
};

/**
 * External provider stub. Truthful by construction: unconfigured → clear
 * setup error; configured → still no fake generation in Phase 1.
 */
export function externalProvider(env: Env = process.env): StudioProvider {
  const state = providerState(env);
  return {
    id: "external",
    model: state.external.providerName ?? "unconfigured",
    async generate() {
      if (!state.external.configured) {
        throw new ProviderNotConfiguredError(
          state.external.setupHint ??
            "External AI provider is not configured."
        );
      }
      throw new ProviderNotConfiguredError(
        `External provider "${state.external.providerName}" is configured, but live external generation is not enabled in Studio Phase 1. Use the built-in Urbis engine for now — nothing was generated or charged.`
      );
    },
  };
}

export function getProvider(env: Env = process.env): StudioProvider {
  return providerState(env).active === "external"
    ? externalProvider(env)
    : localProvider;
}
