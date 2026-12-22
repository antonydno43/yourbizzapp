"use client";

/**
 * Unified workflow builder — the SAME component creates a workflow
 * (Automation page) and edits one (detail page): name + trigger,
 * AND/OR conditions with operators, one action catalog, merge-tag
 * picker, live flow checker, and a dry-run simulator. Server actions
 * re-run the checker before saving/enabling; this UI never claims a
 * save happened — the redirect banner does.
 */
import { useMemo, useRef, useState, useTransition } from "react";
import { dryRunWorkflowPreview } from "@/app/dashboard/depth3-actions";
import {
  ACTION_CATALOG, OPERATORS, RECORD_FIELDS, actionDef, blankStep,
  checkFlow, flowErrors, flowWarnings, mergeFieldsFor, normalizeStep,
  parseConditions, serializeConditions, simulateFlow,
  type ConditionRule, type FlowConditions, type WorkflowStep,
} from "@/app/dashboard/automation/flow";

export type { WorkflowStep };

export interface BuilderMember { id: string; label: string }

const inputCls =
  "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20";

export function WorkflowBuilder({
  mode,
  events,
  members = [],
  initial,
  saveAction,
}: {
  mode: "create" | "edit";
  events: string[];
  members?: BuilderMember[];
  initial?: {
    name: string;
    trigger: string;
    conditions: unknown;
    steps: WorkflowStep[];
    isActive: boolean;
  };
  saveAction: (formData: FormData) => Promise<void>;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [trigger, setTrigger] = useState(initial?.trigger ?? events[0] ?? "lead.created");
  const [conditions, setConditions] = useState<FlowConditions>(() => parseConditions(initial?.conditions));
  const [steps, setSteps] = useState<WorkflowStep[]>(initial?.steps ?? [blankStep("create_task")]);
  const [ack, setAck] = useState(false);
  const [submitNote, setSubmitNote] = useState<string | null>(null);
  const [sample, setSample] = useState<Record<string, string>>({
    name: "Asha Kumar", email: "asha@example.in", phone: "919876543210",
    company: "Asha Traders", status: "new", stage: "New", source: "website",
    amount: "25000", total: "4999", subject: "Need help", form_name: "support",
    customer_name: "Asha Kumar", customer_email: "asha@example.in",
    customer_phone: "919876543210", number: "INV-1042",
    booking_date: "2026-12-25 10:00", service_name: "Consultation",
    product_name: "Widget", priority: "high", city: "Chennai",
  });
  const [dryRun, setDryRun] = useState<{
    conditionLines: string[]; pass: boolean; source: string;
    steps: { n: number; label: string; status: string; detail: string;
             rendered?: Record<string, string>; missingTags?: string[] }[];
  } | null>(null);
  const [dryPending, startDryTransition] = useTransition();
  const fieldEls = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  const focusedField = useRef<{ step: number; key: string } | null>(null);

  const issues = useMemo(
    () => checkFlow({ name, trigger, conditions, steps, knownTriggers: events }),
    [name, trigger, conditions, steps, events],
  );
  const errors = flowErrors(issues);
  const warnings = flowWarnings(issues);
  const mergeFields = mergeFieldsFor(trigger);
  const memberLabel = (id: string) => members.find((m) => m.id === id)?.label ?? id;

  function updateStep(index: number, key: string, value: string) {
    setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, [key]: value } : s)));
    setDryRun(null);
  }
  function move(index: number, dir: -1 | 1) {
    setSteps((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  function updateRule(index: number, patch: Partial<ConditionRule>) {
    setConditions((prev) => ({
      ...prev,
      rules: prev.rules.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    }));
    setDryRun(null);
  }

  function insertMergeTag(field: string) {
    const target = focusedField.current;
    if (!target) {
      setSubmitNote("Click into a text field first (subject, message, title…), then pick a merge tag to insert it there.");
      return;
    }
    const el = fieldEls.current.get(`${target.step}:${target.key}`);
    const current = String(steps[target.step]?.[target.key] ?? "");
    const tag = `{{${field}}}`;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    updateStep(target.step, target.key, current.slice(0, start) + tag + current.slice(end));
    setSubmitNote(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + tag.length, start + tag.length);
    });
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    const intent = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ?? "save";
    if (errors.length) {
      e.preventDefault();
      setSubmitNote(`Not saved — fix ${errors.length} error(s) in the flow checker below first.`);
      return;
    }
    if ((intent === "enable" || initial?.isActive) && warnings.length && !ack) {
      e.preventDefault();
      setSubmitNote("Not saved — tick “I understand the warnings” in the flow checker, or fix the warnings first.");
      return;
    }
    setSubmitNote(intent === "enable" ? "Saving and enabling…" : "Saving…");
  }

  function runDryRun() {
    // Engine simulator via server action (exact live-fire semantics,
    // zero writes); local simulation only as an offline fallback.
    startDryTransition(async () => {
      try {
        const result = await dryRunWorkflowPreview({
          trigger,
          conditions: serializeConditions(conditions),
          steps: steps.map(normalizeStep),
          record: sample,
        });
        setDryRun({
          conditionLines: result.conditionLines, pass: result.conditionPass,
          source: "Engine dry-run — simulated with the real workflow engine; nothing was sent or created.",
          steps: result.steps.map((step) => ({
            ...step,
            label: actionDef(step.label)?.label ?? step.label,
          })),
        });
      } catch {
        const result = simulateFlow({ conditions, steps, record: sample, memberLabel });
        setDryRun({
          conditionLines: result.conditionLines, pass: result.conditionPass,
          source: "Local simulation (engine preview unreachable) — nothing was sent or created.",
          steps: result.steps,
        });
      }
    });
  }

  const groups = [...new Set(ACTION_CATALOG.map((a) => a.group))];

  return (
    <form action={saveAction} onSubmit={onSubmit} className="space-y-5">
      <input type="hidden" name="actions_json" value={JSON.stringify(steps.map(normalizeStep))} />
      <input type="hidden" name="conditions_json" value={JSON.stringify(serializeConditions(conditions))} />
      <input type="hidden" name="ack_warnings" value={ack ? "on" : ""} />

      {submitNote && (
        <p role="status" className="rounded-xl bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-800">{submitNote}</p>
      )}

      {/* Name + trigger */}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">Workflow name</span>
          <input name="name" value={name} onChange={(e) => setName(e.target.value)}
            required placeholder="Welcome new leads" className={inputCls} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">When this happens (trigger)</span>
          <select name="trigger_event" value={trigger} onChange={(e) => setTrigger(e.target.value)} className={inputCls}>
            {events.map((e) => <option key={e} value={e}>{e}</option>)}
            {!events.includes(trigger) && <option value={trigger}>{trigger} (not a live event)</option>}
          </select>
        </label>
      </div>

      {/* Conditions */}
      <fieldset className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
        <legend className="px-1 text-xs font-bold uppercase tracking-wide text-amber-700">
          Only run when… (optional filter)
        </legend>
        {conditions.rules.length === 0 ? (
          <p className="text-sm text-slate-500">No filter — runs for every {trigger} record.</p>
        ) : (
          <>
            <div className="mb-3 flex items-center gap-2 text-sm">
              <span className="font-medium text-slate-600">Match</span>
              {(["all", "any"] as const).map((m) => (
                <button key={m} type="button"
                  onClick={() => setConditions((p) => ({ ...p, match: m }))}
                  className={`rounded-full px-3 py-1 text-xs font-bold ${conditions.match === m
                    ? "bg-amber-600 text-white" : "bg-white text-amber-700 ring-1 ring-amber-300"}`}>
                  {m === "all" ? "ALL conditions (AND)" : "ANY condition (OR)"}
                </button>
              ))}
            </div>
            <div className="space-y-2">
              {conditions.rules.map((rule, i) => {
                const op = OPERATORS.find((o) => o.value === rule.operator);
                return (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    {i > 0 && <span className="w-10 text-center text-xs font-extrabold text-amber-700">
                      {conditions.match === "all" ? "AND" : "OR"}</span>}
                    <input value={rule.field} list="workflow-record-fields" placeholder="field (source, status…)"
                      onChange={(e) => updateRule(i, { field: e.target.value })}
                      className={`${inputCls} w-44`} aria-label="Condition field" />
                    <select value={rule.operator} aria-label="Condition operator"
                      onChange={(e) => updateRule(i, { operator: e.target.value as ConditionRule["operator"] })}
                      className={`${inputCls} w-48`}>
                      {OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    {op?.needsValue && (
                      <input value={rule.value} placeholder="value"
                        onChange={(e) => updateRule(i, { value: e.target.value })}
                        className={`${inputCls} w-44`} aria-label="Condition value" />
                    )}
                    <button type="button" aria-label="Remove condition"
                      onClick={() => setConditions((p) => ({ ...p, rules: p.rules.filter((_, j) => j !== i) }))}
                      className="rounded-lg border border-red-200 bg-white px-2.5 py-2 text-sm text-red-600 hover:bg-red-50">✕</button>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <datalist id="workflow-record-fields">
          {RECORD_FIELDS.map((f) => <option key={f} value={f} />)}
        </datalist>
        <button type="button"
          onClick={() => setConditions((p) => ({ ...p, rules: [...p.rules, { field: "", operator: "eq", value: "" }] }))}
          className="mt-3 rounded-xl border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-bold text-amber-700 hover:bg-amber-100">
          + Add condition
        </button>
      </fieldset>

      {/* Merge-tag picker */}
      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
        <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
          Merge tags — click a text field, then a tag to insert it
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {mergeFields.map((f) => (
            <button key={f} type="button" onClick={() => insertMergeTag(f)}
              className="rounded-full border border-indigo-200 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-indigo-700 hover:border-indigo-400">
              {`{{${f}}}`}
            </button>
          ))}
        </div>
      </div>

      {/* Steps */}
      <div>
        {steps.map((step, index) => {
          const def = actionDef(step.type);
          return (
            <div key={index}>
              {index > 0 && <div aria-hidden className="ml-8 h-5 w-0.5 bg-indigo-200" />}
              <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-slate-900">
                    <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-indigo-600 text-xs font-extrabold text-white">
                      {index + 1}
                    </span>
                    {def?.icon ?? "•"} {def?.label ?? step.type}
                    {def?.engine === "pending" && (
                      <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                        engine landing
                      </span>
                    )}
                    {!def && (
                      <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700">
                        unknown action
                      </span>
                    )}
                  </p>
                  <span className="flex gap-2 text-xs font-bold text-slate-400">
                    <button type="button" onClick={() => move(index, -1)} aria-label="Move step up">↑</button>
                    <button type="button" onClick={() => move(index, 1)} aria-label="Move step down">↓</button>
                    <button type="button" aria-label="Duplicate step"
                      onClick={() => setSteps((p) => [...p.slice(0, index + 1), { ...p[index] }, ...p.slice(index + 1)])}>
                      ⧉
                    </button>
                    <button type="button" aria-label="Delete step"
                      onClick={() => setSteps((p) => p.filter((_, i) => i !== index))}
                      className="text-red-500">✕</button>
                  </span>
                </div>
                {def?.blurb && <p className="mt-1 text-xs text-slate-400">{def.blurb}</p>}
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {(def?.fields ?? []).map((f) => (
                    <label key={f.key} className={`block ${f.kind === "textarea" ? "sm:col-span-2" : ""}`}>
                      <span className="mb-1 block text-xs font-semibold text-slate-500">
                        {f.label}{f.required ? " *" : ""}
                      </span>
                      {f.kind === "select" ? (
                        <select value={String(step[f.key] ?? f.options?.[0]?.value ?? "")}
                          onChange={(e) => updateStep(index, f.key, e.target.value)} className={inputCls}>
                          {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      ) : f.kind === "member" ? (
                        <select value={String(step[f.key] ?? "")}
                          onChange={(e) => updateStep(index, f.key, e.target.value)} className={inputCls}>
                          <option value="">— choose a teammate —</option>
                          {members.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                          {Boolean(step[f.key]) && !members.some((m) => m.id === step[f.key]) && (
                            <option value={String(step[f.key])}>{String(step[f.key])} (not in team list)</option>
                          )}
                        </select>
                      ) : f.kind === "textarea" ? (
                        <textarea value={String(step[f.key] ?? "")} rows={3}
                          ref={(el) => { if (el) fieldEls.current.set(`${index}:${f.key}`, el); }}
                          onFocus={() => { focusedField.current = { step: index, key: f.key }; }}
                          onChange={(e) => updateStep(index, f.key, e.target.value)}
                          placeholder={f.placeholder} className={inputCls} />
                      ) : (
                        <input value={String(step[f.key] ?? "")}
                          type={f.kind === "number" ? "number" : "text"}
                          min={f.kind === "number" ? 0 : undefined}
                          ref={(el) => { if (el) fieldEls.current.set(`${index}:${f.key}`, el); }}
                          onFocus={() => { focusedField.current = { step: index, key: f.key }; }}
                          onChange={(e) => updateStep(index, f.key, e.target.value)}
                          placeholder={f.placeholder} className={inputCls} />
                      )}
                      {f.hint && <span className="mt-1 block text-[11px] text-slate-400">{f.hint}</span>}
                    </label>
                  ))}
                  {!def && (
                    <p className="text-sm text-slate-500 sm:col-span-2">
                      Stored step: <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{JSON.stringify(step)}</code>
                    </p>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {steps.length === 0 && (
          <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-400">
            No steps yet — add your first action below.
          </p>
        )}
      </div>

      {/* Add-step catalog */}
      <div className="space-y-2">
        {groups.map((group) => (
          <div key={group} className="flex flex-wrap items-center gap-2">
            <span className="w-32 text-xs font-bold uppercase tracking-wide text-slate-400">{group}</span>
            {ACTION_CATALOG.filter((a) => a.group === group).map((a) => (
              <button key={a.type} type="button"
                onClick={() => { setSteps((p) => [...p, blankStep(a.type)]); setDryRun(null); }}
                className="rounded-full border border-indigo-200 bg-indigo-50 px-3.5 py-1.5 text-xs font-bold text-indigo-700 hover:border-indigo-400">
                + {a.icon} {a.label}{a.engine === "pending" ? " ⏳" : ""}
              </button>
            ))}
          </div>
        ))}
      </div>

      {/* Flow checker */}
      <div className={`rounded-2xl border p-4 ${errors.length
        ? "border-red-200 bg-red-50" : warnings.length
          ? "border-amber-200 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}>
        <h3 className="text-sm font-bold text-slate-900">
          Flow checker — {errors.length ? `${errors.length} error(s) to fix`
            : warnings.length ? `${warnings.length} warning(s)` : "ready ✓"}
        </h3>
        {issues.length === 0 ? (
          <p className="mt-1 text-sm text-emerald-800">No problems found. Dry-run it below, then save.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {issues.map((issue, i) => (
              <li key={i} className={issue.level === "error" ? "font-medium text-red-700" : "text-amber-800"}>
                {issue.level === "error" ? "⛔" : "⚠️"} {issue.message}
              </li>
            ))}
          </ul>
        )}
        {warnings.length > 0 && !errors.length && (
          <label className="mt-3 flex items-start gap-2 text-sm font-medium text-slate-700">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5" />
            I understand the warnings above (required to enable{initial?.isActive ? " / keep enabled" : ""}).
          </label>
        )}
      </div>

      {/* Dry run */}
      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <h3 className="text-sm font-bold text-slate-900">Dry-run (simulated — nothing is sent or created)</h3>
        <p className="mt-1 text-xs text-slate-500">
          Edit the sample record, then simulate. Merge tags are substituted in the preview.
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-4">
          {["name", "email", "phone", "status", "stage", "source", "amount", "total", "form_name", "booking_date"].map((f) => (
            <label key={f} className="block">
              <span className="mb-0.5 block font-mono text-[11px] text-slate-400">{`{{${f}}}`}</span>
              <input value={sample[f] ?? ""}
                onChange={(e) => { setSample((p) => ({ ...p, [f]: e.target.value })); setDryRun(null); }}
                className={`${inputCls} px-2.5 py-1.5 text-xs`} />
            </label>
          ))}
        </div>
        <button type="button" onClick={runDryRun} disabled={dryPending}
          className="mt-3 rounded-xl border border-emerald-300 bg-white px-4 py-2 text-sm font-bold text-emerald-700 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50">
          {dryPending ? "Simulating…" : "▶ Dry-run with sample record"}
        </button>
        {dryRun && (
          <div className="mt-3 space-y-2" role="status">
            {dryRun.conditionLines.length > 0 && (
              <div className="rounded-xl bg-white px-4 py-3 text-sm">
                <p className="font-bold text-slate-800">
                  Conditions ({conditions.match === "all" ? "ALL" : "ANY"}): {dryRun.pass ? "pass ✓" : "do not pass — flow would be skipped"}
                </p>
                <ul className="mt-1 space-y-0.5 text-slate-600">
                  {dryRun.conditionLines.map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </div>
            )}
            {dryRun.steps.map((s) => (
              <div key={s.n} className="flex gap-3 rounded-xl bg-white px-4 py-3 text-sm">
                <span aria-hidden>{s.status === "would_run" ? "✅"
                  : s.status === "would_pause" || s.status === "paused" || s.status === "waiting_approval" || s.status === "would_delay" || s.status === "delayed" ? "⏸️"
                  : s.status === "blocked" || s.status === "unknown" ? "⛔" : "⏭️"}</span>
                <div className="text-slate-700">
                  <p>
                    <span className="font-bold text-slate-900">Step {s.n} · {s.label}:</span> {s.detail}
                  </p>
                  {s.rendered && Object.entries(s.rendered).filter(([, v]) => v).map(([k, v]) => (
                    <p key={k} className="mt-0.5 text-xs text-slate-500">
                      <span className="font-mono">{k}:</span> “{v}”
                    </p>
                  ))}
                  {s.missingTags && s.missingTags.length > 0 && (
                    <p className="mt-0.5 text-xs font-medium text-amber-700">
                      Merge tag(s) with no sample value: {s.missingTags.map((t) => `{{${t}}}`).join(", ")} — render empty live.
                    </p>
                  )}
                </div>
              </div>
            ))}
            <p className="text-xs text-slate-400">
              {dryRun.source} Consent, opt-in and record existence are checked for real at run time.
            </p>
          </div>
        )}
      </div>

      {/* Save */}
      <div className="flex flex-wrap gap-2">
        <button name="intent" value="save" disabled={errors.length > 0}
          className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40">
          {mode === "create" ? "Save as paused draft" : "Save changes"}
        </button>
        {(!initial?.isActive) && (
          <button name="intent" value="enable" disabled={errors.length > 0}
            className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40">
            {mode === "create" ? "Create & enable" : "Save & enable"}
          </button>
        )}
        {errors.length > 0 && (
          <span className="self-center text-xs font-medium text-red-600">
            Fix the checker errors above to save.
          </span>
        )}
      </div>
    </form>
  );
}
