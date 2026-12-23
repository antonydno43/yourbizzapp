"use client";

import { useMemo, useRef, useState } from "react";
import type { FormField } from "@/lib/form-fields";
import { isFieldVisible, recall } from "@/lib/forms/schema";
import { inputCls as uiInputCls } from "@/components/ui";

// Public-form inputs: 16px stops iOS focus auto-zoom; min-w-0 keeps
// wide intrinsic controls (date/time/select) inside a phone column.
const inputCls = `${uiInputCls} min-w-0 max-w-full text-base`;

/**
 * Renders builder-defined fields on the public form: conditional
 * logic, calculations, signature pad, rating/NPS/slider, matrix,
 * ranking, subform rows, card mode (one question at a time), URL
 * prefill, hidden fields and answer recall ({{field}} in copy).
 * Answers post as ans_<fieldId>; signature as data URL in hidden input.
 * With startSlug set, first interaction beacons a form "start" for
 * views/starts/completions analytics (never in preview).
 */
export function DynamicFormFields({
  fields, mode, preview = false, submitLabel, initialAnswers, startSlug,
}: {
  fields: FormField[];
  mode: string;
  preview?: boolean;
  submitLabel?: string | null;
  initialAnswers?: Record<string, string>;
  startSlug?: string;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = { ...(initialAnswers ?? {}) };
    for (const f of fields)
      if (f.type === "hidden" && init[f.id] == null && f.help) init[f.id] = f.help;
    return init;
  });
  const [step, setStep] = useState(0);
  const started = useRef(false);

  function beaconStart() {
    if (preview || !startSlug || started.current) return;
    started.current = true;
    try {
      const payload = JSON.stringify({ slug: startSlug });
      if (navigator.sendBeacon)
        navigator.sendBeacon("/api/form-start", new Blob([payload], { type: "application/json" }));
      else
        void fetch("/api/form-start", { method: "POST", body: payload, keepalive: true });
    } catch { /* analytics is best-effort */ }
  }

  const visible = useMemo(
    () => fields.filter((f) => isFieldVisible(f, answers)),
    [fields, answers]
  );

  const pages = useMemo(() => {
    if (mode === "card") {
      return visible
        .filter((f) => f.type !== "page_break")
        .map((f) => [f]);
    }
    const out: FormField[][] = [[]];
    for (const f of visible) {
      if (f.type === "page_break") out.push([]);
      else out[out.length - 1].push(f);
    }
    return out.filter((p) => p.length > 0);
  }, [visible, mode]);

  const page = Math.min(step, Math.max(0, pages.length - 1));
  const isLast = page >= pages.length - 1;
  const pageFieldIds = new Set((pages[page] ?? []).map((f) => f.id));

  function set(id: string, value: string) {
    beaconStart();
    setAnswers((prev) => ({ ...prev, [id]: value }));
  }

  function calcValue(field: FormField): number {
    const sum = (field.calcFields ?? []).reduce(
      (s, id) => s + (Number(answers[id]) || 0), 0);
    return Math.round(sum * (field.calcFactor ?? 1) * 100) / 100;
  }

  function renderField(field: FormField) {
    const name = `ans_${field.id}`;
    // All visible fields stay mounted (off-page ones hidden) so a
    // chosen file survives page/card navigation; browser-required
    // only applies on the page the respondent can actually see —
    // the server re-checks every visible required field anyway.
    const req = !!field.required && pageFieldIds.has(field.id);
    const value = answers[field.id] ?? "";
    const label = (
      <label className="mb-1.5 block text-sm font-medium text-slate-700">
        {field.label}{field.required ? " *" : ""}
        {field.help && field.type !== "terms" && field.type !== "consent" && (
          <span className="block text-xs font-normal text-slate-400">{recall(field.help, answers, fields)}</span>
        )}
      </label>
    );
    switch (field.type) {
      case "heading":
        return <h3 className="pt-2 text-lg font-bold text-slate-900">{recall(field.label, answers, fields)}</h3>;
      case "description":
        return <p className="text-sm text-slate-500">{recall(field.help || field.label, answers, fields)}</p>;
      case "divider":
        return <hr className="border-slate-200" />;
      case "unique_id":
        return <p className="text-xs text-slate-400">{field.label}: auto-generated on submit</p>;
      case "hidden":
        return <input type="hidden" name={name} value={value || field.help || ""} />;
      case "textarea":
      case "address":
      case "subform":
        return (<div>{label}
          <textarea name={name} required={req} rows={field.type === "subform" ? 4 : 3}
            placeholder={field.placeholder} className={inputCls}
            value={value} onChange={(e) => set(field.id, e.target.value)} />
        </div>);
      case "dropdown":
      case "appointment":
        return (<div>{label}
          <select name={name} required={req} className={inputCls}
            value={value} onChange={(e) => set(field.id, e.target.value)}>
            <option value="">Select…</option>
            {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>);
      case "multiselect":
        return (<div>{label}
          <select name={name} multiple className={inputCls} size={4}
            onChange={(e) => set(field.id,
              [...e.target.selectedOptions].map((o) => o.value).join(", "))}>
            {(field.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>);
      case "radio":
      case "image_choice":
        return (<div>{label}
          <div className="flex flex-wrap gap-2">
            {(field.options ?? []).map((o) => (
              <label key={o} className={`cursor-pointer rounded-xl border px-4 py-2.5 text-sm font-medium transition ${
                value === o ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
                <input type="radio" name={name} value={o} required={req}
                  checked={value === o} onChange={() => set(field.id, o)} className="sr-only" />
                {field.type === "image_choice" ? `🖼 ${o}` : o}
              </label>
            ))}
          </div>
        </div>);
      case "checkboxes": {
        const chosen = new Set(value.split(", ").filter(Boolean));
        return (<div>{label}
          <div className="flex flex-wrap gap-2">
            {(field.options ?? []).map((o) => (
              <label key={o} className={`cursor-pointer rounded-xl border px-4 py-2.5 text-sm font-medium transition ${
                chosen.has(o) ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
                <input type="checkbox" className="sr-only" checked={chosen.has(o)}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(o); else next.delete(o);
                    set(field.id, [...next].join(", "));
                  }} />
                {o}
              </label>
            ))}
          </div>
          <input type="hidden" name={name} value={value} />
        </div>);
      }
      case "yes_no":
        return (<div>{label}
          <div className="flex gap-2">
            {["Yes", "No"].map((o) => (
              <label key={o} className={`flex-1 cursor-pointer rounded-xl border px-4 py-3 text-center text-sm font-semibold transition ${
                value === o ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
                <input type="radio" name={name} value={o} required={req}
                  checked={value === o} onChange={() => set(field.id, o)} className="sr-only" />
                {o}
              </label>
            ))}
          </div>
        </div>);
      case "ranking": {
        const order = value ? value.split(" > ") : (field.options ?? []);
        return (<div>{label}
          <ol className="space-y-1.5">
            {order.map((o, i) => (
              <li key={o} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm">
                <span><b className="mr-2 text-indigo-600">{i + 1}.</b>{o}</span>
                <span className="flex gap-1">
                  <button type="button" aria-label={`Move ${o} up`}
                    onClick={() => {
                      if (i === 0) return;
                      const next = [...order];
                      [next[i - 1], next[i]] = [next[i], next[i - 1]];
                      set(field.id, next.join(" > "));
                    }}
                    className="rounded-md border border-slate-200 px-2 py-0.5 text-xs">↑</button>
                  <button type="button" aria-label={`Move ${o} down`}
                    onClick={() => {
                      if (i >= order.length - 1) return;
                      const next = [...order];
                      [next[i + 1], next[i]] = [next[i], next[i + 1]];
                      set(field.id, next.join(" > "));
                    }}
                    className="rounded-md border border-slate-200 px-2 py-0.5 text-xs">↓</button>
                </span>
              </li>
            ))}
          </ol>
          <input type="hidden" name={name} value={order.join(" > ")} />
        </div>);
      }
      case "matrix": {
        const parsed: Record<string, string> = {};
        for (const part of value.split("; ").filter(Boolean)) {
          const [r, c] = part.split("=");
          if (r) parsed[r] = c ?? "";
        }
        return (<div>{label}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="py-2 text-left font-medium text-slate-500" />
                  {(field.options ?? []).map((o) => (
                    <th key={o} className="px-2 py-2 text-center font-medium text-slate-500">{o}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(field.rows ?? []).map((row) => (
                  <tr key={row} className="border-t border-slate-100">
                    <td className="py-2.5 font-medium text-slate-700">{row}</td>
                    {(field.options ?? []).map((o) => (
                      <td key={o} className="px-2 py-2.5 text-center">
                        <input type="radio" aria-label={`${row}: ${o}`}
                          checked={parsed[row] === o}
                          onChange={() => {
                            const next = { ...parsed, [row]: o };
                            set(field.id, Object.entries(next)
                              .map(([r, c]) => `${r}=${c}`).join("; "));
                          }}
                          className="h-4 w-4 accent-indigo-600" />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <input type="hidden" name={name} value={value} />
        </div>);
      }
      case "rating": {
        const max = field.max ?? 5;
        const current = Number(value) || 0;
        return (<div>{label}
          <div className="flex gap-1" role="radiogroup" aria-label={field.label}>
            {Array.from({ length: max }, (_, i) => i + 1).map((n) => (
              <button key={n} type="button" aria-label={`${n} stars`}
                onClick={() => set(field.id, String(n))}
                className={`text-3xl leading-none transition ${n <= current ? "text-amber-400" : "text-slate-300 hover:text-amber-300"}`}>
                ★
              </button>
            ))}
          </div>
          <input type="hidden" name={name} value={value} />
        </div>);
      }
      case "scale":
      case "nps": {
        const min = field.type === "nps" ? 0 : (field.min ?? 1);
        const max = field.type === "nps" ? 10 : (field.max ?? 10);
        return (<div>{label}
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: max - min + 1 }, (_, i) => min + i).map((n) => (
              <button key={n} type="button" onClick={() => set(field.id, String(n))}
                className={`h-10 w-10 rounded-full border text-sm font-bold transition ${
                  value === String(n)
                    ? "border-indigo-600 bg-indigo-600 text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:border-indigo-400"}`}>
                {n}
              </button>
            ))}
          </div>
          <input type="hidden" name={name} value={value} />
        </div>);
      }
      case "slider": {
        const min = field.min ?? 0;
        const max = field.max ?? 100;
        const current = value === "" ? Math.round((min + max) / 2) : Number(value);
        return (<div>{label}
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-400">{min}</span>
            <input type="range" min={min} max={max} value={current}
              onChange={(e) => set(field.id, e.target.value)}
              className="flex-1 accent-indigo-600" aria-label={field.label} />
            <span className="w-10 text-right text-sm font-bold text-slate-800">{current}</span>
          </div>
          <input type="hidden" name={name} value={String(current)} />
        </div>);
      }
      case "signature":
        return (<div>{label}
          <SignaturePad onChange={(dataUrl) => set(field.id, dataUrl)} />
          <input type="hidden" name={name} value={value} />
        </div>);
      case "terms":
      case "consent":
        return (
          <label className="flex items-start gap-2.5 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700">
            <input type="checkbox" name={name} value="agreed" required={req}
              checked={value === "agreed"}
              onChange={(e) => set(field.id, e.target.checked ? "agreed" : "")}
              className="mt-0.5 h-4 w-4 rounded" />
            <span>{field.help || field.label}</span>
          </label>
        );
      case "calculation": {
        const total = calcValue(field);
        return (<div>{label}
          <p className="rounded-xl bg-indigo-50 px-4 py-3 text-lg font-extrabold text-indigo-900">
            {total.toLocaleString("en-IN")}
          </p>
          <input type="hidden" name={name} value={String(total)} />
        </div>);
      }
      case "geolocation":
        return (<div>{label}
          <button type="button"
            onClick={() => {
              if (!navigator.geolocation) { set(field.id, "unavailable"); return; }
              navigator.geolocation.getCurrentPosition(
                (pos) => set(field.id,
                  `${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`),
                () => set(field.id, "denied"));
            }}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            📍 Share my location
          </button>
          {value && <span className="ml-2 text-sm text-slate-500">{value}</span>}
          <input type="hidden" name={name} value={value} />
        </div>);
      case "file":
        // Real upload: the file itself posts as file_<fieldId> and
        // the server stores it in the private org-files bucket
        // (type allowlist + 4 MB cap enforced server-side). The
        // filename in state is only for conditional logic/labels.
        return (<div>{label}
          <input type="file" name={`file_${field.id}`} required={req}
            aria-label={field.label}
            accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.mp3,.mp4,.wav"
            onChange={(e) => set(field.id, e.target.files?.[0]?.name ?? "")}
            className="w-full rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-3 text-sm" />
          <p className="mt-1 text-xs text-slate-400">
            PDF, image or document, up to 4 MB — uploaded with your submission.
            {value ? ` Selected: ${value}` : ""}
          </p>
        </div>);
      default: {
        const inputType =
          field.type === "email" ? "email" :
          field.type === "phone" ? "tel" :
          field.type === "website" ? "url" :
          field.type === "date" ? "date" :
          field.type === "time" ? "time" :
          field.type === "datetime" ? "datetime-local" :
          ["number", "decimal", "currency", "payment"].includes(field.type) ? "number" : "text";
        return (<div>{label}
          <input name={name} type={inputType} required={req}
            step={field.type === "decimal" || field.type === "currency" || field.type === "payment" ? "0.01" : undefined}
            placeholder={field.placeholder} className={inputCls}
            value={value} onChange={(e) => set(field.id, e.target.value)} />
          {field.type === "payment" && (
            <p className="mt-1 text-xs text-slate-400">
              This records the amount only — no payment is taken on this
              form. The business will share payment details separately.
            </p>
          )}
        </div>);
      }
    }
  }

  return (
    <div className="space-y-5">
      {pages.length > 1 && (
        <div className="flex items-center gap-2" aria-label={`Step ${page + 1} of ${pages.length}`}>
          {pages.map((_, i) => (
            <span key={i} className={`h-1.5 flex-1 rounded-full ${i <= page ? "bg-indigo-600" : "bg-slate-200"}`} />
          ))}
          <span className="text-xs font-medium text-slate-500">{page + 1}/{pages.length}</span>
        </div>
      )}
      <div className="grid grid-cols-1 gap-5 [&>*]:min-w-0 sm:grid-cols-2">
        {visible.filter((f) => f.type !== "page_break").map((field) => (
          <div key={field.id}
            className={`${field.width === "half" && mode !== "card" ? "" : "sm:col-span-2"}${pageFieldIds.has(field.id) ? "" : " hidden"}`}>
            {renderField(field)}
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        {page > 0 && (
          <button type="button" onClick={() => setStep(page - 1)}
            className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            ← Back
          </button>
        )}
        {!isLast ? (
          <button type="button" onClick={() => setStep(page + 1)}
            className="flex-1 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
            Continue →
          </button>
        ) : (
          <button type={preview ? "button" : "submit"}
            className="flex-1 rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 transition hover:bg-indigo-700">
            {submitLabel || "Submit"}
          </button>
        )}
      </div>
    </div>
  );
}

function SignaturePad({ onChange }: { onChange: (dataUrl: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);

  function pos(e: React.PointerEvent) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height),
    };
  }
  return (
    <div>
      <canvas ref={canvasRef} width={600} height={180}
        className="w-full touch-none rounded-xl border border-slate-300 bg-white"
        aria-label="Signature pad — draw with mouse or finger"
        onPointerDown={(e) => {
          drawing.current = true;
          const ctx = canvasRef.current!.getContext("2d")!;
          const p = pos(e);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const ctx = canvasRef.current!.getContext("2d")!;
          ctx.lineWidth = 2.5;
          ctx.lineCap = "round";
          ctx.strokeStyle = "#1e293b";
          const p = pos(e);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }}
        onPointerUp={() => {
          drawing.current = false;
          onChange(canvasRef.current!.toDataURL("image/png"));
        }}
      />
      <button type="button"
        onClick={() => {
          const canvas = canvasRef.current!;
          canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
          onChange("");
        }}
        className="mt-1.5 text-xs font-semibold text-slate-500 hover:text-red-600">
        Clear signature
      </button>
    </div>
  );
}
