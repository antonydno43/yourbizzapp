/**
 * Urbis provider status — OWN ENGINE ONLY (ram's ruling, P0 §2.10).
 *
 * There is no external LLM provider in YourBizz and none can be
 * switched on by environment variables. The previous stub flipped
 * the AI-page label to "External LLM: <name>" when URBIS_LLM_PROVIDER
 * + URBIS_LLM_API_KEY were set, while generate() threw and the local
 * engine did all the work — a trust trap. That stub is removed:
 * providerState() ignores the environment entirely and always
 * reports the built-in deterministic Urbis engine, honestly labelled
 * as not an LLM. externalProvider() remains only as a hard refusal
 * for any stale caller; it can never generate.
 */
import { generatePageDraft } from "../urbis/generate.ts";
import { validateStructuredOutput } from "./validate-output.ts";
import type { ContinuationContext } from "./types.ts";

export type ProviderId = "local";

export interface ProviderState {
  active: ProviderId;
  local: { available: true; label: string; costNote: string };
  external: {
    /** Always false: no external provider exists to configure. */
    configured: false;
    providerName: null;
    label: string;
    costNote: string;
    setupHint: string;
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
  id: ProviderId | "external";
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

/**
 * Own-engine status. The env argument is accepted for call-site
 * compatibility and deliberately IGNORED: setting URBIS_LLM_* vars
 * changes nothing and must never change the label.
 */
export function providerState(_env: Env = process.env): ProviderState {
  void _env;
  return {
    active: "local",
    local: {
      available: true,
      label: "Urbis own engine (built in, not an LLM)",
      costNote:
        "Runs on your own server — no external AI API, no per-use AI charge, and no customer data leaves YourBizz.",
    },
    external: {
      configured: false,
      providerName: null,
      label: "External LLM: not used — own engine only",
      costNote:
        "YourBizz does not call any external AI provider. There is no external model to enable.",
      setupHint:
        "Urbis is YourBizz's own deterministic engine. It is not an LLM and no environment variable switches it to one.",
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
 * Hard refusal kept for stale callers: there is no external provider,
 * configured or otherwise, and this must never fake a generation.
 */
export function externalProvider(_env: Env = process.env): StudioProvider {
  void _env;
  return {
    id: "external",
    model: "none",
    async generate() {
      throw new ProviderNotConfiguredError(
        "YourBizz uses its own Urbis engine only — no external LLM provider exists or can be enabled. Nothing was generated or charged."
      );
    },
  };
}

export function getProvider(_env: Env = process.env): StudioProvider {
  void _env;
  return localProvider;
}
