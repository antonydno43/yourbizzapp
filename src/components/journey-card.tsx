"use client";

/**
 * Full cross-app journey on the lead page (Phase 4, §18.12):
 * Lead → Deal + Task → Quote draft → (customer accepts) → Books
 * invoice draft. Every step is preview → confirm → execute → verify
 * through the approval-bound tool registry; external/destructive
 * steps (sending the quote, sending/charging the invoice) are never
 * done here — drafts only, the human sends.
 */
import { useState } from "react";
import Link from "next/link";
import { Card, inputCls } from "@/components/ui";
import {
  executeToolAction, planToolAction, type ToolActionResult,
} from "@/app/dashboard/integration-actions";

interface StepState {
  phase: "idle" | "busy" | "preview" | "done" | "error";
  summary?: string[];
  runId?: string;
  message?: string;
  links?: { label: string; href: string }[];
  error?: string;
}
const idle: StepState = { phase: "idle" };

function idFromLinks(
  links: { href: string }[] | undefined, segment: string
): string | null {
  const hit = links?.find((l) => l.href.startsWith(`/dashboard/${segment}/`));
  return hit ? hit.href.split("/").pop() ?? null : null;
}

export function JourneyCard({
  leadId, leadName,
}: {
  leadId: string;
  leadName: string;
}) {
  const [amount, setAmount] = useState("");
  const [quoteDesc, setQuoteDesc] = useState("");
  const [quoteAmount, setQuoteAmount] = useState("");
  const [steps, setSteps] = useState<Record<string, StepState>>({});
  const [dealId, setDealId] = useState<string | null>(null);
  const [quoteId, setQuoteId] = useState<string | null>(null);

  const set = (key: string, state: StepState) =>
    setSteps((prev) => ({ ...prev, [key]: state }));

  async function preview(
    key: string, tool: string, args: Record<string, unknown>
  ) {
    set(key, { phase: "busy" });
    const res: ToolActionResult = await planToolAction(
      tool, args, `journey:${leadId}:${key}`
    );
    if (!res.ok || !res.runId)
      set(key, { phase: "error", error: res.error ?? "Could not prepare this step." });
    else
      set(key, { phase: "preview", summary: res.summary, runId: res.runId });
  }

  async function confirm(key: string) {
    const runId = steps[key]?.runId;
    if (!runId) return;
    set(key, { ...steps[key], phase: "busy" });
    const res = await executeToolAction(runId);
    if (!res.ok) {
      set(key, { phase: "error", error: res.error ?? "Execution failed." });
      return;
    }
    set(key, { phase: "done", message: res.message, links: res.links });
    if (key === "qualify") setDealId(idFromLinks(res.links, "deals"));
    if (key === "quote") setQuoteId(idFromLinks(res.links, "quotes"));
  }

  const rupees = (v: string) => Math.round((Number(v) || 0) * 100);

  function Step({
    stepKey, title, hint, enabled, onPreview, previewLabel,
  }: {
    stepKey: string; title: string; hint: string; enabled: boolean;
    onPreview: () => void; previewLabel: string;
  }) {
    const state = steps[stepKey] ?? idle;
    return (
      <li className="rounded-xl border border-slate-200 p-3">
        <p className="text-sm font-semibold text-slate-900">{title}</p>
        <p className="mt-0.5 text-xs text-slate-500">{hint}</p>
        {state.phase === "idle" && (
          <button
            type="button" disabled={!enabled} onClick={onPreview}
            className="mt-2 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {previewLabel}
          </button>
        )}
        {state.phase === "busy" && (
          <p className="mt-2 text-xs text-slate-500">Working…</p>
        )}
        {state.phase === "preview" && (
          <div className="mt-2 rounded-lg bg-amber-50 p-3 text-sm text-slate-700">
            <ul className="list-disc space-y-1 pl-5">
              {(state.summary ?? []).map((line) => <li key={line}>{line}</li>)}
            </ul>
            <div className="mt-2 flex gap-2">
              <button
                type="button" onClick={() => confirm(stepKey)}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Confirm — do exactly this
              </button>
              <button
                type="button" onClick={() => set(stepKey, idle)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {state.phase === "done" && (
          <div className="mt-2 text-sm text-emerald-700">
            <p>{state.message}</p>
            <p className="mt-1 flex flex-wrap gap-3">
              {(state.links ?? []).map((l) => (
                <Link key={l.href + l.label} href={l.href}
                  className="font-semibold text-indigo-700 hover:underline">
                  {l.label} →
                </Link>
              ))}
            </p>
          </div>
        )}
        {state.phase === "error" && (
          <div className="mt-2 text-sm text-rose-700">
            <p>{state.error}</p>
            <button
              type="button" onClick={() => set(stepKey, idle)}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              Try again
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">
        Cross-app journey — {leadName}
      </h2>
      <p className="mt-1 text-sm text-slate-500">
        Lead → Deal + Task → Quote draft → Books invoice draft. Each step
        previews exactly what will happen and needs your confirm. Quotes
        and invoices stay drafts — sending is always yours.
      </p>
      <ol className="mt-4 space-y-3">
        <li className="grid gap-2 sm:grid-cols-2">
          <input
            value={amount} onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal" placeholder="Expected deal value ₹ (optional)"
            className={inputCls} aria-label="Expected deal value in rupees"
          />
        </li>
        <Step
          stepKey="qualify" enabled
          title="1. Qualify — create Deal + follow-up Task"
          hint="Marks the lead qualified. Re-running reuses the same deal."
          previewLabel="Preview qualification"
          onPreview={() => preview("qualify", "crm.qualify_lead", {
            lead_id: leadId,
            ...(rupees(amount) > 0 ? { amount_paise: rupees(amount) } : {}),
          })}
        />
        <li className="grid gap-2 sm:grid-cols-2">
          <input
            value={quoteDesc} onChange={(e) => setQuoteDesc(e.target.value)}
            placeholder="Quote line, e.g. Website design"
            className={inputCls} aria-label="Quote line description"
          />
          <input
            value={quoteAmount} onChange={(e) => setQuoteAmount(e.target.value)}
            inputMode="decimal" placeholder="Quote amount ₹"
            className={inputCls} aria-label="Quote amount in rupees"
          />
        </li>
        <Step
          stepKey="quote" enabled={!!dealId && !!quoteDesc.trim()}
          title="2. Create Quote draft from the Deal"
          hint={dealId ? "Draft only — you review and send it." : "Finish step 1 first."}
          previewLabel="Preview quote draft"
          onPreview={() => dealId && preview("quote", "quotes.create_draft", {
            deal_id: dealId,
            items: [{
              description: quoteDesc.trim(), qty: 1,
              unit_price_paise: rupees(quoteAmount),
            }],
          })}
        />
        <Step
          stepKey="accept" enabled={!!quoteId}
          title="3. Customer accepted the quote"
          hint={quoteId
            ? "Only confirm when the customer actually said yes."
            : "Finish step 2 first."}
          previewLabel="Preview acceptance"
          onPreview={() => quoteId && preview("accept", "quotes.mark_accepted", {
            quote_id: quoteId,
          })}
        />
        <Step
          stepKey="invoice" enabled={steps.accept?.phase === "done" && !!quoteId}
          title="4. Create Books invoice draft"
          hint="Existing discount + 18% GST logic. Draft only — not sent, not charged."
          previewLabel="Preview invoice draft"
          onPreview={() => quoteId && preview(
            "invoice", "books.invoice_draft_from_quote", { quote_id: quoteId }
          )}
        />
      </ol>
    </Card>
  );
}
