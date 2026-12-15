"use client";

import { useMemo, useState } from "react";
import {
  FIELD_GROUPS, FIELD_TYPES, FORM_TEMPLATES, fieldDef, newField,
  type FormField,
} from "@/lib/form-fields";
import { DynamicFormFields } from "@/components/dynamic-form-fields";

/**
 * Drag-style form builder: palette (40 field types), canvas with
 * reorder/duplicate/delete, per-field settings incl. conditional
 * logic + calculation + quiz scoring, live preview, templates.
 */
export function FormBuilder({
  formId, initialFields, initialMode, saveAction,
}: {
  formId: string;
  initialFields: FormField[];
  initialMode: string;
  saveAction: (formData: FormData) => Promise<void>;
}) {
  const [fields, setFields] = useState<FormField[]>(initialFields);
  const [mode, setMode] = useState(initialMode || "classic");
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<"build" | "preview">("build");
  const [dragId, setDragId] = useState<string | null>(null);

  const selectedField = useMemo(
    () => fields.find((f) => f.id === selected) ?? null, [fields, selected]);

  function update(id: string, patch: Partial<FormField>) {
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }
  function add(type: string) {
    const field = newField(type);
    setFields((prev) => [...prev, field]);
    setSelected(field.id);
  }
  function move(id: string, dir: -1 | 1) {
    setFields((prev) => {
      const i = prev.findIndex((f) => f.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }
  function dropOn(targetId: string) {
    if (!dragId || dragId === targetId) return;
    setFields((prev) => {
      const from = prev.findIndex((f) => f.id === dragId);
      const to = prev.findIndex((f) => f.id === targetId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
    setDragId(null);
  }

  const input = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500";
  const labelCls = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          {(["build", "preview"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`rounded-xl px-4 py-2 text-sm font-semibold capitalize ${
                tab === t ? "bg-indigo-600 text-white" : "border border-slate-300 bg-white text-slate-700"}`}>
              {t}
            </button>
          ))}
          <select value={mode} onChange={(e) => setMode(e.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium"
            aria-label="Display mode">
            <option value="classic">Classic (all questions)</option>
            <option value="card">Card (one at a time)</option>
          </select>
        </div>
        <form action={saveAction}>
          <input type="hidden" name="form_id" value={formId} />
          <input type="hidden" name="fields_json" value={JSON.stringify(fields)} />
          <input type="hidden" name="display_mode" value={mode} />
          <button className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700">
            Save form ({fields.length} fields)
          </button>
        </form>
      </div>

      {tab === "preview" ? (
        <div className="mx-auto max-w-2xl rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          {fields.length === 0 ? (
            <p className="text-center text-sm text-slate-500">
              No fields yet — add some in Build, or pick a template.
            </p>
          ) : (
            <DynamicFormFields fields={fields} mode={mode} preview />
          )}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[240px_1fr_300px]">
          {/* Palette */}
          <div className="max-h-[75vh] space-y-4 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4">
            <div>
              <p className={labelCls}>Templates</p>
              <div className="space-y-1.5">
                {FORM_TEMPLATES.map((t) => (
                  <button key={t.name} type="button"
                    onClick={() => { setFields(t.fields()); setSelected(null); }}
                    className="w-full rounded-lg bg-indigo-50 px-3 py-2 text-left text-sm font-medium text-indigo-800 hover:bg-indigo-100">
                    {t.name}
                  </button>
                ))}
              </div>
            </div>
            {FIELD_GROUPS.map((group) => (
              <div key={group}>
                <p className={labelCls}>{group}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {FIELD_TYPES.filter((f) => f.group === group).map((f) => (
                    <button key={f.type} type="button" onClick={() => add(f.type)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-2 text-left text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50">
                      <span className="mr-1">{f.icon}</span>{f.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Canvas */}
          <div className="max-h-[75vh] space-y-2 overflow-y-auto rounded-2xl border border-slate-200 bg-slate-50 p-4">
            {fields.length === 0 && (
              <p className="py-16 text-center text-sm text-slate-500">
                Click a field type on the left to add it, or start from a template.
              </p>
            )}
            {fields.map((field, i) => (
              <div key={field.id}
                draggable
                onDragStart={() => setDragId(field.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => dropOn(field.id)}
                onClick={() => setSelected(field.id)}
                className={`cursor-pointer rounded-xl border bg-white px-4 py-3 shadow-sm transition ${
                  selected === field.id ? "border-indigo-500 ring-2 ring-indigo-100" : "border-slate-200 hover:border-slate-300"}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-semibold text-slate-800">
                    <span className="mr-2 text-slate-300">⠿</span>
                    {field.label}{field.required ? " *" : ""}
                    <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
                      {fieldDef(field.type).label}
                    </span>
                    {field.whenField && (
                      <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">logic</span>
                    )}
                  </p>
                  <span className="flex shrink-0 gap-1" onClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-label="Move up" onClick={() => move(field.id, -1)}
                      className="rounded-md border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50">↑</button>
                    <button type="button" aria-label="Move down" onClick={() => move(field.id, 1)}
                      className="rounded-md border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50">↓</button>
                    <button type="button" aria-label="Duplicate"
                      onClick={() => {
                        const copy = { ...field, id: `f_${Math.random().toString(36).slice(2, 9)}`, label: `${field.label} (copy)` };
                        setFields((prev) => [...prev.slice(0, i + 1), copy, ...prev.slice(i + 1)]);
                      }}
                      className="rounded-md border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50">⧉</button>
                    <button type="button" aria-label="Delete"
                      onClick={() => setFields((prev) => prev.filter((f) => f.id !== field.id))}
                      className="rounded-md border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50">✕</button>
                  </span>
                </div>
                {field.help && <p className="mt-0.5 truncate text-xs text-slate-400">{field.help}</p>}
              </div>
            ))}
          </div>

          {/* Settings */}
          <div className="max-h-[75vh] space-y-3 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4">
            {!selectedField ? (
              <p className="text-sm text-slate-500">Select a field to edit its settings, logic and scoring.</p>
            ) : (
              <>
                <p className="font-bold text-slate-900">{fieldDef(selectedField.type).label} settings</p>
                <div>
                  <label className={labelCls}>Label</label>
                  <input className={input} value={selectedField.label}
                    onChange={(e) => update(selectedField.id, { label: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Placeholder</label>
                  <input className={input} value={selectedField.placeholder ?? ""}
                    onChange={(e) => update(selectedField.id, { placeholder: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Help text</label>
                  <input className={input} value={selectedField.help ?? ""}
                    onChange={(e) => update(selectedField.id, { help: e.target.value })} />
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={!!selectedField.required}
                    onChange={(e) => update(selectedField.id, { required: e.target.checked })}
                    className="h-4 w-4 rounded" /> Required
                </label>
                <div>
                  <label className={labelCls}>Width</label>
                  <select className={input} value={selectedField.width ?? "full"}
                    onChange={(e) => update(selectedField.id, { width: e.target.value as "full" | "half" })}>
                    <option value="full">Full width</option>
                    <option value="half">Half width</option>
                  </select>
                </div>
                {fieldDef(selectedField.type).hasOptions && (
                  <div>
                    <label className={labelCls}>Options (one per line)</label>
                    <textarea className={input} rows={4}
                      value={(selectedField.options ?? []).join("\n")}
                      onChange={(e) => update(selectedField.id, {
                        options: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean),
                      })} />
                  </div>
                )}
                {selectedField.type === "matrix" && (
                  <div>
                    <label className={labelCls}>Rows (one per line)</label>
                    <textarea className={input} rows={3}
                      value={(selectedField.rows ?? []).join("\n")}
                      onChange={(e) => update(selectedField.id, {
                        rows: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean),
                      })} />
                  </div>
                )}
                {fieldDef(selectedField.type).hasRange && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className={labelCls}>Min</label>
                      <input type="number" className={input} value={selectedField.min ?? 0}
                        onChange={(e) => update(selectedField.id, { min: Number(e.target.value) })} />
                    </div>
                    <div>
                      <label className={labelCls}>Max</label>
                      <input type="number" className={input} value={selectedField.max ?? 10}
                        onChange={(e) => update(selectedField.id, { max: Number(e.target.value) })} />
                    </div>
                  </div>
                )}
                <div className="border-t border-slate-100 pt-3">
                  <p className={labelCls}>Conditional logic — show only when</p>
                  <select className={input} value={selectedField.whenField ?? ""}
                    onChange={(e) => update(selectedField.id, { whenField: e.target.value || undefined })}>
                    <option value="">Always show</option>
                    {fields.filter((f) => f.id !== selectedField.id && !fieldDef(f.type).displayOnly)
                      .map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                  </select>
                  {selectedField.whenField && (
                    <input className={`${input} mt-2`} placeholder="…equals (blank = any answer)"
                      value={selectedField.whenEquals ?? ""}
                      onChange={(e) => update(selectedField.id, { whenEquals: e.target.value })} />
                  )}
                </div>
                {selectedField.type === "calculation" && (
                  <div className="border-t border-slate-100 pt-3">
                    <p className={labelCls}>Sum these numeric fields</p>
                    <div className="space-y-1">
                      {fields.filter((f) => ["number", "decimal", "currency", "payment"].includes(f.type))
                        .map((f) => (
                          <label key={f.id} className="flex items-center gap-2 text-sm text-slate-700">
                            <input type="checkbox"
                              checked={(selectedField.calcFields ?? []).includes(f.id)}
                              onChange={(e) => {
                                const cur = new Set(selectedField.calcFields ?? []);
                                if (e.target.checked) cur.add(f.id); else cur.delete(f.id);
                                update(selectedField.id, { calcFields: [...cur] });
                              }} className="h-4 w-4 rounded" />
                            {f.label}
                          </label>
                        ))}
                    </div>
                    <label className={`${labelCls} mt-2`}>× factor (e.g. 1.18 for GST)</label>
                    <input type="number" step="0.01" className={input}
                      value={selectedField.calcFactor ?? 1}
                      onChange={(e) => update(selectedField.id, { calcFactor: Number(e.target.value) || 1 })} />
                  </div>
                )}
                <div className="border-t border-slate-100 pt-3">
                  <p className={labelCls}>Quiz scoring (optional)</p>
                  <input className={input} placeholder="Correct answer"
                    value={selectedField.correctOption ?? ""}
                    onChange={(e) => update(selectedField.id, { correctOption: e.target.value || undefined })} />
                  <input type="number" className={`${input} mt-2`} placeholder="Points"
                    value={selectedField.points ?? ""}
                    onChange={(e) => update(selectedField.id, { points: Number(e.target.value) || undefined })} />
                </div>
                <div className="border-t border-slate-100 pt-3">
                  <p className={labelCls}>Save onto lead as</p>
                  <select className={input} value={selectedField.mapTo ?? ""}
                    onChange={(e) => update(selectedField.id, { mapTo: e.target.value as FormField["mapTo"] })}>
                    <option value="">— just store answer —</option>
                    <option value="name">Lead name</option>
                    <option value="email">Lead email</option>
                    <option value="phone">Lead phone</option>
                    <option value="company">Lead company</option>
                    <option value="message">Lead message/note</option>
                  </select>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
