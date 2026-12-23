"use client";

/**
 * Power Apps-style visual editor + live record form for custom apps.
 *
 * CustomAppEditor edits one entity's schema as data: fields
 * (add/rename/retype/reorder/remove, options, required, computed
 * formula, show-only-when rule, default), which fields each screen
 * shows (list columns / detail / form), and the dashboard widgets.
 * It submits ONE JSON payload to the caller's save action, which
 * re-validates with sanitizeEditorPayload (screens.ts) and writes the
 * DRAFT; publishing stays the existing explicit gate action.
 *
 * CustomRecordForm is the form screen: honours form.fields order,
 * visibility rules (hidden = not required, value dropped server-side)
 * and computed fields (read-only, calculated live).
 */
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { FIELD_TYPES, fieldKey } from "@/lib/custom-apps/plan";
import {
  destructiveFieldChanges, fieldComputedFormula, fieldDefault,
  fieldVisibility, hasAdvancedVisibility,
  isComputedField, isFieldVisible, resolveRecordValues,
  sanitizeEditorPayload, screenFieldType,
  type DashboardWidget, type EditorPayload, type ScreenConfig,
  type ScreenField, type VisibilityOp, type VisibilityRule,
} from "@/lib/custom-apps/screens";

const inputCls =
  "w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20";
const smallCls = `${inputCls} px-2.5 py-1.5`;
const labelCls = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500";

const TYPE_LABELS: Record<string, string> = {
  text: "Text", textarea: "Long text", number: "Number",
  currency: "Currency (₹)", date: "Date", datetime: "Date & time",
  select: "Dropdown", "multi-select": "Multi-select",
  checkbox: "Yes / No", email: "Email", phone: "Phone",
  lookup: "Lookup (link record)", computed: "Computed (formula)",
  user: "Team member", file: "File upload",
  "many-to-many": "Many-to-many (link many)",
};
const RULE_OPS: { op: VisibilityOp; label: string }[] = [
  { op: "eq", label: "is" }, { op: "ne", label: "is not" },
  { op: "gt", label: "is greater than" }, { op: "gte", label: "is at least" },
  { op: "lt", label: "is less than" }, { op: "lte", label: "is at most" },
  { op: "contains", label: "contains" },
  { op: "startsWith", label: "starts with" },
  { op: "empty", label: "is blank" }, { op: "not_empty", label: "is filled" },
];

interface EditField {
  uid: number;
  key: string;
  isNew: boolean;
  label: string;
  type: string;
  options: string[];
  required: boolean;
  lookupEntity: string;
  formula: string;
  defaultValue: string;
  rule: VisibilityRule | null;
  /** Advanced visibility expression the simple builder cannot show;
   *  preserved untouched on save. */
  advancedVisibleIf: unknown;
  unique: boolean;
  visibleRoles?: string[];
  validation?: unknown;
  editableRoles?: string[];
  requiredIf?: unknown;
  fileAccept?: string[];
  fileMaxMb?: number;
}

let uidSeq = 1;
const toEditField = (f: ScreenField): EditField => ({
  uid: uidSeq++,
  key: f.key,
  isNew: false,
  label: f.label,
  type: screenFieldType(f),
  options: [...(f.options ?? [])],
  required: !!f.required,
  lookupEntity: f.lookupEntity ?? "",
  formula: fieldComputedFormula(f),
  defaultValue: (() => {
    const d = fieldDefault(f);
    return Array.isArray(d) ? d.join(", ") : d === undefined ? "" : String(d);
  })(),
  rule: fieldVisibility(f),
  advancedVisibleIf: hasAdvancedVisibility(f)
    ? (f.visibleIf ?? f.visible_if ?? f.showIf ?? f.visibility) : null,
  unique: !!f.unique,
  visibleRoles: f.visibleRoles ?? f.visible_roles,
  validation: f.validation,
  editableRoles: f.editableRoles,
  requiredIf: f.requiredIf,
  fileAccept: f.fileAccept,
  fileMaxMb: f.fileMaxMb,
});

const blankField = (type = "text", label?: string): EditField => ({
  uid: uidSeq++,
  label: label ?? (type === "computed" ? "Total" : "New field"),
  key: fieldKey(label ?? (type === "computed" ? "Total" : "New field")),
  isNew: true,
  type, options: type === "select" || type === "multi-select"
    ? ["Option 1", "Option 2"] : [],
  required: false, lookupEntity: "", formula: "",
  defaultValue: "", rule: null, advancedVisibleIf: null, unique: false,
});

function buildPayload(
  fields: EditField[], listColumns: string[], detailFields: string[],
  formFields: string[], widgets: DashboardWidget[],
): EditorPayload {
  return {
    fields: fields.map((f) => ({
      key: f.key, label: f.label, type: f.type,
      ...(f.options.length ? { options: f.options } : {}),
      ...(f.required ? { required: true } : {}),
      ...(f.lookupEntity ? { lookupEntity: f.lookupEntity } : {}),
      ...(f.type === "computed" && f.formula ? { formula: f.formula } : {}),
      ...(f.rule ? { visibleIf: f.rule }
        : f.advancedVisibleIf ? { visibleIf: f.advancedVisibleIf } : {}),
      ...(f.defaultValue !== "" ? { defaultValue: f.defaultValue } : {}),
      ...(f.unique ? { unique: true } : {}),
      ...(f.visibleRoles?.length ? { visibleRoles: f.visibleRoles } : {}),
      ...(f.validation ? { validation: f.validation } : {}),
      ...(f.editableRoles ? { editableRoles: f.editableRoles } : {}),
      ...(f.requiredIf ? { requiredIf: f.requiredIf } : {}),
      ...(f.type === "file" && f.fileAccept?.length
        ? { fileAccept: f.fileAccept } : {}),
      ...(f.type === "file" && f.fileMaxMb ? { fileMaxMb: f.fileMaxMb } : {}),
    })) as ScreenField[],
    views: { listColumns, detailFields },
    form: { fields: formFields },
    dashboard: { widgets },
  };
}

export interface CustomAppEditorProps {
  moduleName: string;
  initialFields: ScreenField[];
  initialConfig?: ScreenConfig | null;
  /** Live schema, for the destructive-change publish warning. */
  liveFields?: ScreenField[];
  lookupEntities: { slug: string; name: string }[];
  saveAction: (formData: FormData) => Promise<void>;
  saveLabel?: string;
  /** Existing publish gate action (promotes the saved draft). */
  publishAction?: (formData: FormData) => Promise<void>;
  moduleId?: string;
  entitySlug?: string;
  hasUnpublishedDraft?: boolean;
  note?: string;
}

export function CustomAppEditor(props: CustomAppEditorProps) {
  const [fields, setFields] = useState<EditField[]>(() =>
    props.initialFields.map(toEditField));
  const keysOf = (list?: string[], fallback?: (f: ScreenField) => boolean) =>
    list?.length ? [...list]
      : props.initialFields.filter((f) => fallback?.(f) ?? true).map((f) => f.key);
  const [listColumns, setListColumns] = useState<string[]>(() =>
    keysOf(props.initialConfig?.views?.listColumns,
      (f) => !["textarea", "multi-select"].includes(screenFieldType(f))));
  const [detailFields, setDetailFields] = useState<string[]>(() =>
    keysOf(props.initialConfig?.views?.detailFields));
  const [formFields, setFormFields] = useState<string[]>(() =>
    keysOf(props.initialConfig?.form?.fields, (f) => !isComputedField(f)));
  const [widgets, setWidgets] = useState<DashboardWidget[]>(() =>
    (props.initialConfig?.dashboard?.widgets ?? []).map((w) => ({ ...w })));
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [ackDestructive, setAckDestructive] = useState(false);
  const [preview, setPreview] = useState<Record<string, string | boolean>>({});

  const payload = useMemo(
    () => buildPayload(fields, listColumns, detailFields, formFields, widgets),
    [fields, listColumns, detailFields, formFields, widgets]);
  const payloadJson = JSON.stringify(payload);
  const initialJson = useRef(payloadJson);
  const dirty = payloadJson !== initialJson.current;
  const checked = useMemo(() => sanitizeEditorPayload(payload), [payload]);
  const errors = checked.ok ? [] : checked.errors;
  const destructive = useMemo(() => props.liveFields && checked.ok
    ? destructiveFieldChanges(props.liveFields, checked.payload.fields) : [],
  [props.liveFields, checked]);
  const previewFields = checked.ok ? checked.payload.fields : payload.fields;
  const previewValues = resolveRecordValues(previewFields, preview,
    { applyDefaults: true });

  const patch = (uid: number, part: Partial<EditField>) =>
    setFields((fs) => fs.map((f) => f.uid === uid ? { ...f, ...part } : f));
  const move = (uid: number, dir: -1 | 1) => setFields((fs) => {
    const i = fs.findIndex((f) => f.uid === uid);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= fs.length) return fs;
    const next = [...fs];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const remove = (f: EditField) => {
    setFields((fs) => fs.filter((x) => x.uid !== f.uid));
    for (const set of [setListColumns, setDetailFields, setFormFields])
      set((ks) => ks.filter((k) => k !== f.key));
  };
  const add = (type: string) => {
    const base = type === "computed" ? "Total" : "New field";
    let label = base;
    for (let n = 2; fields.some((x) => x.label === label); n++)
      label = `${base} ${n}`;
    const f = blankField(type, label);
    setFields((fs) => [...fs, f]);
    // New fields join detail + form screens by default (not list).
    setDetailFields((ks) => [...ks, f.key]);
    if (type !== "computed") setFormFields((ks) => [...ks, f.key]);
  };
  const toggleKey = (
    set: React.Dispatch<React.SetStateAction<string[]>>, key: string,
  ) => set((ks) => ks.includes(key) ? ks.filter((k) => k !== key) : [...ks, key]);

  const numericKeys = fields
    .filter((f) => ["number", "currency", "computed"].includes(f.type) && f.key)
    .map((f) => f.key);

  return (
    <div className="space-y-6">
      {props.note && (
        <p className="rounded-xl bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
          {props.note}
        </p>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="mr-1 font-semibold text-slate-900">
              Fields of {props.moduleName}
            </h3>
            {["text", "number", "currency", "select", "date", "computed", "lookup", "file", "many-to-many"]
              .map((t) => (
                <button key={t} type="button" onClick={() => add(t)}
                  className="rounded-full border border-indigo-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50">
                  + {TYPE_LABELS[t]}
                </button>
              ))}
          </div>

          {fields.map((f, i) => (
            <section key={f.uid} aria-label={`Field ${f.label}`}
              className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-44 flex-1">
                  <label className={labelCls} htmlFor={`label-${f.uid}`}>Label</label>
                  <input id={`label-${f.uid}`} className={smallCls} value={f.label}
                    onChange={(e) => {
                      const label = e.target.value;
                      if (!f.isNew) { patch(f.uid, { label }); return; }
                      // New field: key follows the label until first save;
                      // keep screen tick-lists pointing at the new key.
                      const key = fieldKey(label) || f.key;
                      patch(f.uid, { label, key });
                      for (const set of [setListColumns, setDetailFields, setFormFields])
                        set((ks) => ks.map((k) => k === f.key ? key : k));
                    }} />
                </div>
                <div className="w-44">
                  <label className={labelCls} htmlFor={`type-${f.uid}`}>Type</label>
                  <select id={`type-${f.uid}`} className={smallCls} value={f.type}
                    onChange={(e) => patch(f.uid, {
                      type: e.target.value,
                      options: ["select", "multi-select"].includes(e.target.value) &&
                        !f.options.length ? ["Option 1", "Option 2"] : f.options,
                    })}>
                    {FIELD_TYPES.map((t) => (
                      <option key={t} value={t}>{TYPE_LABELS[t] ?? t}</option>
                    ))}
                  </select>
                </div>
                <span className="flex gap-1 pb-0.5">
                  <button type="button" aria-label={`Move ${f.label} up`}
                    disabled={i === 0} onClick={() => move(f.uid, -1)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm disabled:opacity-30">↑</button>
                  <button type="button" aria-label={`Move ${f.label} down`}
                    disabled={i === fields.length - 1} onClick={() => move(f.uid, 1)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm disabled:opacity-30">↓</button>
                  <button type="button" onClick={() => remove(f)}
                    className="rounded-lg border border-red-200 px-2.5 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50">
                    Remove
                  </button>
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                {f.isNew
                  ? <>New field — key <code className="rounded bg-slate-100 px-1">{f.key}</code> follows the label until you save.</>
                  : <>Key <code className="rounded bg-slate-100 px-1">{f.key}</code> stays
                    fixed when you rename, so saved record values are kept.</>}
                {f.unique && " · Unique values"}
              </p>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <input type="checkbox" className="h-4 w-4" checked={f.required}
                    disabled={f.type === "computed"}
                    onChange={(e) => patch(f.uid, { required: e.target.checked })} />
                  Required{f.type === "computed" ? " (computed fields are read-only)" : ""}
                </label>
                {f.type !== "computed" && (
                  <div>
                    <label className={labelCls} htmlFor={`def-${f.uid}`}>
                      Default value
                    </label>
                    {f.type === "select" ? (
                      <select id={`def-${f.uid}`} className={smallCls}
                        value={f.defaultValue}
                        onChange={(e) => patch(f.uid, { defaultValue: e.target.value })}>
                        <option value="">No default</option>
                        {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : f.type === "checkbox" ? (
                      <select id={`def-${f.uid}`} className={smallCls}
                        value={f.defaultValue}
                        onChange={(e) => patch(f.uid, { defaultValue: e.target.value })}>
                        <option value="">No default</option>
                        <option value="true">Yes</option>
                        <option value="false">No</option>
                      </select>
                    ) : (
                      <input id={`def-${f.uid}`} className={smallCls}
                        value={f.defaultValue}
                        placeholder={f.type === "multi-select"
                          ? "Comma-separated options" : "Used when left blank"}
                        onChange={(e) => patch(f.uid, { defaultValue: e.target.value })} />
                    )}
                  </div>
                )}
                {["select", "multi-select"].includes(f.type) && (
                  <div className="sm:col-span-2">
                    <label className={labelCls} htmlFor={`opt-${f.uid}`}>
                      Options — one per line
                    </label>
                    <textarea id={`opt-${f.uid}`} rows={Math.min(6, Math.max(2, f.options.length))}
                      className={`${smallCls} font-mono`}
                      value={f.options.join("\n")}
                      onChange={(e) => patch(f.uid, {
                        options: e.target.value.split("\n"),
                      })}
                      onBlur={(e) => patch(f.uid, {
                        options: [...new Set(e.target.value.split("\n")
                          .map((s) => s.trim()).filter(Boolean))],
                      })} />
                  </div>
                )}
                {["lookup", "many-to-many"].includes(f.type) && (
                  <div>
                    <label className={labelCls} htmlFor={`lk-${f.uid}`}>
                      {f.type === "many-to-many" ? "Links many" : "Points at"}
                    </label>
                    <select id={`lk-${f.uid}`} className={smallCls}
                      value={f.lookupEntity}
                      onChange={(e) => patch(f.uid, { lookupEntity: e.target.value })}>
                      <option value="">Choose entity…</option>
                      {props.lookupEntities.map((e) => (
                        <option key={e.slug} value={e.slug}>{e.name}</option>
                      ))}
                      {f.lookupEntity &&
                        !props.lookupEntities.some((e) => e.slug === f.lookupEntity) && (
                        <option value={f.lookupEntity}>{f.lookupEntity}</option>
                      )}
                    </select>
                  </div>
                )}
                {f.type === "file" && (
                  <div className="grid gap-3 sm:col-span-2 sm:grid-cols-2">
                    <div>
                      <label className={labelCls} htmlFor={`fa-${f.uid}`}>
                        Allowed types (comma list, blank = common types)
                      </label>
                      <input id={`fa-${f.uid}`} className={smallCls}
                        value={(f.fileAccept ?? []).join(", ")}
                        placeholder="pdf, png, jpg"
                        onChange={(e) => patch(f.uid, {
                          fileAccept: e.target.value.split(",")
                            .map((x) => x.trim().toLowerCase()).filter(Boolean),
                        })} />
                    </div>
                    <div>
                      <label className={labelCls} htmlFor={`fm-${f.uid}`}>
                        Max size (MB, up to 25)
                      </label>
                      <input id={`fm-${f.uid}`} type="number" min={1} max={25}
                        className={smallCls} value={f.fileMaxMb ?? 10}
                        onChange={(e) => patch(f.uid, {
                          fileMaxMb: Number(e.target.value) || 10,
                        })} />
                    </div>
                    <p className="text-xs text-slate-400 sm:col-span-2">
                      Files are stored in your private workspace storage and
                      opened through short-lived signed links.
                    </p>
                  </div>
                )}
                {f.type === "computed" && (
                  <div className="sm:col-span-2">
                    <label className={labelCls} htmlFor={`fx-${f.uid}`}>
                      Formula — IF, DAYS_BETWEEN, CONCAT, LOOKUP, SUM_RELATED…
                    </label>
                    <input id={`fx-${f.uid}`} className={`${smallCls} font-mono`}
                      value={f.formula} placeholder="quantity * unit_price"
                      onChange={(e) => patch(f.uid, { formula: e.target.value })} />
                    <p className="mt-1.5 flex flex-wrap gap-1 text-xs text-slate-400">
                      Insert:
                      {numericKeys.filter((k) => k !== f.key).map((k) => (
                        <button key={k} type="button"
                          onClick={() => patch(f.uid, {
                            formula: `${f.formula}${f.formula && !/[\s(+\-*/]$/.test(f.formula) ? " * " : ""}${k}`,
                          })}
                          className="rounded-full bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-600 hover:bg-indigo-100">
                          {k}
                        </button>
                      ))}
                      {!numericKeys.length && " add a number/currency field first"}
                    </p>
                  </div>
                )}
              </div>

              {/* Show-only-when builder */}
              <div className="mt-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                {f.advancedVisibleIf ? (
                  <p className="text-sm text-slate-600">
                    👁 Advanced show/hide rule is set on this field (from the
                    plan/chat). It is kept exactly as-is when you save.{" "}
                    <button type="button" className="font-semibold text-red-600 hover:underline"
                      onClick={() => patch(f.uid, { advancedVisibleIf: null })}>
                      Clear rule
                    </button>
                  </p>
                ) : f.rule ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <span className="pb-2 text-sm font-semibold text-slate-700">
                      👁 Show only when
                    </span>
                    <select aria-label="Rule field" className={`${smallCls} w-auto`}
                      value={f.rule.field}
                      onChange={(e) => patch(f.uid, {
                        rule: { ...f.rule!, field: e.target.value, value: "" },
                      })}>
                      {fields.filter((x) => x.uid !== f.uid && x.key).map((x) => (
                        <option key={x.uid} value={x.key}>{x.label}</option>
                      ))}
                    </select>
                    <select aria-label="Rule operator" className={`${smallCls} w-auto`}
                      value={f.rule.op}
                      onChange={(e) => patch(f.uid, {
                        rule: { ...f.rule!, op: e.target.value as VisibilityOp },
                      })}>
                      {RULE_OPS.map((o) => (
                        <option key={o.op} value={o.op}>{o.label}</option>
                      ))}
                    </select>
                    {!["empty", "not_empty"].includes(f.rule.op) && (() => {
                      const target = fields.find((x) => x.key === f.rule!.field);
                      return target && ["select", "multi-select"].includes(target.type) ? (
                        <select aria-label="Rule value" className={`${smallCls} w-auto`}
                          value={f.rule.value}
                          onChange={(e) => patch(f.uid, {
                            rule: { ...f.rule!, value: e.target.value },
                          })}>
                          <option value="">Choose…</option>
                          {target.options.map((o) => (
                            <option key={o} value={o}>{o}</option>
                          ))}
                        </select>
                      ) : (
                        <input aria-label="Rule value" className={`${smallCls} w-36`}
                          value={f.rule.value} placeholder="Value"
                          onChange={(e) => patch(f.uid, {
                            rule: { ...f.rule!, value: e.target.value },
                          })} />
                      );
                    })()}
                    <button type="button"
                      className="pb-2 text-sm font-semibold text-red-600 hover:underline"
                      onClick={() => patch(f.uid, { rule: null })}>
                      Always show
                    </button>
                  </div>
                ) : (
                  <button type="button"
                    disabled={!fields.some((x) => x.uid !== f.uid && x.key)}
                    className="text-sm font-semibold text-indigo-700 hover:underline disabled:text-slate-400"
                    onClick={() => {
                      const other = fields.find((x) => x.uid !== f.uid && x.key);
                      if (other) patch(f.uid, {
                        rule: { field: other.key, op: "eq", value: "" },
                      });
                    }}>
                    👁 Show only when… (add a rule)
                  </button>
                )}
              </div>
            </section>
          ))}
          {fields.length === 0 && (
            <p className="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">
              No fields yet — add one above. Records still get a title.
            </p>
          )}
        </div>

        {/* Live form preview */}
        <aside className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm xl:sticky xl:top-4">
          <h3 className="font-semibold text-slate-900">Form preview</h3>
          <p className="mt-0.5 text-xs text-slate-400">
            Try it — show/hide rules and computed fields react live.
            Nothing here is saved.
          </p>
          <div className="mt-3 space-y-3">
            {previewFields.map((f) => {
              if (!isFieldVisible(f, previewValues)) return null;
              const computed = isComputedField(f);
              return (
                <div key={f.key}>
                  <label className={labelCls}>
                    {f.label}{f.required ? " *" : ""}
                    {computed ? " · computed" : ""}
                  </label>
                  {computed ? (
                    <p className="rounded-xl bg-indigo-50 px-3 py-2 font-mono text-sm font-semibold text-indigo-900">
                      {previewValues[f.key] !== undefined
                        ? String(previewValues[f.key]) : "—"}
                      <span className="ml-2 text-xs font-normal text-indigo-400">
                        = {fieldComputedFormula(f)}
                      </span>
                    </p>
                  ) : screenFieldType(f) === "select" ? (
                    <select className={smallCls}
                      value={String(preview[f.key] ?? fieldDefault(f) ?? "")}
                      onChange={(e) => setPreview((p) => ({ ...p, [f.key]: e.target.value }))}>
                      <option value="">Select…</option>
                      {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                    </select>
                  ) : screenFieldType(f) === "checkbox" ? (
                    <input type="checkbox" className="h-5 w-5"
                      checked={preview[f.key] === true}
                      onChange={(e) => setPreview((p) => ({ ...p, [f.key]: e.target.checked }))} />
                  ) : (
                    <input className={smallCls}
                      type={["number", "currency"].includes(screenFieldType(f)) ? "number" : "text"}
                      value={String(preview[f.key] ?? "")}
                      placeholder={fieldDefault(f) !== undefined
                        ? `Default: ${String(fieldDefault(f))}` : f.label}
                      onChange={(e) => setPreview((p) => ({ ...p, [f.key]: e.target.value }))} />
                  )}
                </div>
              );
            })}
            {previewFields.length === 0 &&
              <p className="text-sm text-slate-400">Title only.</p>}
          </div>
        </aside>
      </div>

      {/* Which fields each screen shows */}
      <section id="screens" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <h3 className="font-semibold text-slate-900">Screens — fields shown</h3>
        <p className="mt-0.5 text-xs text-slate-400">
          Tick what each screen shows. Order follows the field order above.
          Computed fields can show on list/detail and read-only on the form.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                <th className="py-1 pr-3 font-semibold">Field</th>
                <th className="px-3 py-1 font-semibold">List columns</th>
                <th className="px-3 py-1 font-semibold">Detail</th>
                <th className="px-3 py-1 font-semibold">Form</th>
              </tr>
            </thead>
            <tbody>
              {fields.filter((f) => f.key).map((f) => (
                <tr key={f.uid} className="border-t border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-800">
                    {f.label} <span className="text-xs text-slate-400">({TYPE_LABELS[f.type] ?? f.type})</span>
                  </td>
                  {([
                    [listColumns, setListColumns],
                    [detailFields, setDetailFields],
                    [formFields, setFormFields],
                  ] as const).map(([list, set], col) => (
                    <td key={col} className="px-3 py-2">
                      <input type="checkbox" className="h-4 w-4"
                        aria-label={`${f.label} on ${["list", "detail", "form"][col]} screen`}
                        checked={list.includes(f.key)}
                        onChange={() => toggleKey(set, f.key)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {fields.some((f) => f.isNew) && (
            <p className="mt-2 text-xs text-slate-400">
              New fields start ticked for detail/form — adjust any screen here
              before saving.
            </p>
          )}
        </div>
      </section>

      {/* Dashboard widgets */}
      <section id="widgets" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-900">Dashboard widgets</h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Count, group-by and sum cards on the dashboard screen.
              {widgets.length === 0 &&
                " None chosen — sensible defaults are shown until you add some."}
            </p>
          </div>
          <button type="button" disabled={widgets.length >= 8}
            onClick={() => setWidgets((ws) => [...ws,
              { kind: "count", label: `Total ${props.moduleName}` }])}
            className="rounded-full border border-indigo-200 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-40">
            + Widget
          </button>
        </div>
        <div className="mt-3 space-y-2">
          {widgets.map((w, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2">
              <select aria-label="Widget kind" className={`${smallCls} w-auto`}
                value={w.kind}
                onChange={(e) => setWidgets((ws) => ws.map((x, j) => j === i
                  ? { ...x, kind: e.target.value as DashboardWidget["kind"],
                      field: e.target.value === "count" ? undefined
                        : x.field ?? fields.find((f) => f.key)?.key }
                  : x))}>
                <option value="count">Count records</option>
                <option value="group_by">Group by field</option>
                <option value="sum">Sum field</option>
              </select>
              {w.kind !== "count" && (
                <select aria-label="Widget field" className={`${smallCls} w-auto`}
                  value={w.field ?? ""}
                  onChange={(e) => setWidgets((ws) => ws.map((x, j) =>
                    j === i ? { ...x, field: e.target.value } : x))}>
                  {fields.filter((f) => f.key &&
                    (w.kind === "group_by"
                      ? ["select", "multi-select", "checkbox", "text"].includes(f.type)
                      : ["number", "currency", "computed"].includes(f.type)))
                    .map((f) => <option key={f.uid} value={f.key}>{f.label}</option>)}
                </select>
              )}
              <input aria-label="Widget label" className={`${smallCls} min-w-44 flex-1`}
                value={w.label}
                onChange={(e) => setWidgets((ws) => ws.map((x, j) =>
                  j === i ? { ...x, label: e.target.value } : x))} />
              <button type="button" aria-label="Remove widget"
                onClick={() => setWidgets((ws) => ws.filter((_, j) => j !== i))}
                className="rounded-lg border border-red-200 px-2.5 py-1.5 text-sm font-semibold text-red-600 hover:bg-red-50">
                Remove
              </button>
            </div>
          ))}
        </div>
      </section>

      {errors.length > 0 && (
        <div role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          <p className="font-semibold">Fix these before saving:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <form action={props.saveAction} onSubmit={() => setSaving(true)}>
          <input type="hidden" name="payload" value={payloadJson} />
          {props.moduleId && <input type="hidden" name="module_id" value={props.moduleId} />}
          {props.entitySlug && <input type="hidden" name="entity_slug" value={props.entitySlug} />}
          <button type="submit" disabled={saving || errors.length > 0 || !dirty}
            className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40">
            {saving ? "Saving draft…" : props.saveLabel ?? "Save draft"}
          </button>
        </form>
        <span className="text-sm text-slate-500" aria-live="polite">
          {dirty ? "● Unsaved changes — saving writes the draft only, live records keep the published schema."
            : props.hasUnpublishedDraft
              ? "Draft saved and not yet published — test it in test mode, then publish."
              : "No unsaved changes."}
        </span>
      </div>

      {props.publishAction && props.moduleId && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <h3 className="font-semibold text-amber-900">Publish</h3>
          {destructive.length > 0 ? (
            <>
              <p className="mt-1 text-sm font-medium text-red-700">
                ⚠ Destructive changes vs the live schema:
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-red-700">
                {destructive.map((d) => <li key={d}>{d}</li>)}
              </ul>
              <label className="mt-2 flex items-center gap-2 text-sm font-semibold text-red-800">
                <input type="checkbox" className="h-4 w-4" checked={ackDestructive}
                  onChange={(e) => setAckDestructive(e.target.checked)} />
                I approve these {destructive.length} destructive change(s)
              </label>
            </>
          ) : (
            <p className="mt-1 text-sm text-amber-800">
              Publishing makes the saved draft the live schema. No destructive
              changes detected vs live.
            </p>
          )}
          <form action={props.publishAction} className="mt-3"
            onSubmit={() => setPublishing(true)}>
            <input type="hidden" name="module_id" value={props.moduleId} />
            {ackDestructive && (
              <input type="hidden" name="approve_destructive" value="on" />
            )}
            <button type="submit"
              disabled={publishing || dirty || errors.length > 0 ||
                (destructive.length > 0 && !ackDestructive)}
              className="rounded-xl bg-yellow-300 px-5 py-2.5 text-sm font-bold text-emerald-950 disabled:cursor-not-allowed disabled:opacity-40">
              {publishing ? "Publishing…" : "Publish saved draft"}
            </button>
            {dirty && (
              <span className="ml-3 text-sm text-amber-800">
                Save the draft first — publish only promotes what is saved.
              </span>
            )}
          </form>
        </section>
      )}
    </div>
  );
}

/* ---------------- record form screen (new / edit) ---------------- */

export interface CustomRecordFormProps {
  fields: ScreenField[];
  action: (formData: FormData) => Promise<void>;
  submitLabel: string;
  cancelHref: string;
  initialTitle?: string;
  initialValues?: Record<string, unknown>;
  recordId?: string;
  testMode?: boolean;
  lookupOptions?: Record<string, { id: string; title: string }[]>;
  contacts?: { id: string; label: string }[];
  accounts?: { id: string; label: string }[];
  initialContactId?: string;
  initialAccountId?: string;
  userRole?: string;
}

type FormValue = string | boolean | string[];

export function CustomRecordForm(props: CustomRecordFormProps) {
  const [values, setValues] = useState<Record<string, FormValue>>(() => {
    const init: Record<string, FormValue> = {};
    const stored = props.initialValues ?? {};
    for (const f of props.fields) {
      const raw = stored[f.key] ?? (props.recordId ? undefined : fieldDefault(f));
      if (screenFieldType(f) === "checkbox") init[f.key] = raw === true;
      else if (["multi-select", "many-to-many"].includes(screenFieldType(f)))
        init[f.key] = Array.isArray(raw) ? raw.map(String)
          : typeof raw === "string" && raw ? raw.split(",").map((s) => s.trim()) : [];
      else init[f.key] = raw == null ? "" : String(raw);
    }
    return init;
  });
  const [saving, setSaving] = useState(false);
  const resolved = resolveRecordValues(props.fields, values);
  const set = (key: string, v: FormValue) =>
    setValues((vs) => ({ ...vs, [key]: v }));
  const hiddenCount = props.fields.filter((f) =>
    !isFieldVisible(f, resolved, { role: props.userRole })).length;

  return (
    <form action={props.action} className="mt-4 space-y-3"
      onSubmit={() => setSaving(true)}>
      {props.testMode && <input type="hidden" name="environment" value="test" />}
      {props.recordId && <input type="hidden" name="record_id" value={props.recordId} />}
      <div>
        <label className={labelCls} htmlFor="record-title">Title *</label>
        <input id="record-title" name="title" required className={inputCls}
          placeholder="Give this record a name"
          defaultValue={props.initialTitle ?? ""} />
      </div>
      {props.fields.map((f) => {
        if (!isFieldVisible(f, resolved, { role: props.userRole })) return null;
        const type = screenFieldType(f);
        const value = values[f.key];
        return (
          <div key={f.key}>
            <label className={labelCls} htmlFor={`f-${f.key}`}>
              {f.label}{f.required && type !== "computed" ? " *" : ""}
              {type === "computed" ? " · calculated" : ""}
            </label>
            {type === "computed" ? (
              <>
                <p id={`f-${f.key}`}
                  className="rounded-xl bg-indigo-50 px-3 py-2.5 font-mono text-sm font-semibold text-indigo-900">
                  {resolved[f.key] !== undefined ? String(resolved[f.key]) : "—"}
                  <span className="ml-2 text-xs font-normal text-indigo-400">
                    = {fieldComputedFormula(f)} (read-only)
                  </span>
                </p>
                {/* Server recomputes and ignores submitted computed values. */}
              </>
            ) : type === "select" ? (
              <select id={`f-${f.key}`} name={`f_${f.key}`} className={inputCls}
                value={String(value ?? "")}
                onChange={(e) => set(f.key, e.target.value)}>
                <option value="">Select…</option>
                {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : type === "multi-select" ? (
              <>
                <input type="hidden" name={`f_${f.key}`}
                  value={(value as string[]).join(",")} />
                <div className="flex flex-wrap gap-2">
                  {(f.options ?? []).map((o) => {
                    const on = (value as string[]).includes(o);
                    return (
                      <button key={o} type="button" aria-pressed={on}
                        onClick={() => set(f.key, on
                          ? (value as string[]).filter((x) => x !== o)
                          : [...(value as string[]), o])}
                        className={`rounded-full px-3 py-1.5 text-sm font-semibold ${on
                          ? "bg-indigo-600 text-white"
                          : "border border-slate-300 bg-white text-slate-700 hover:border-indigo-300"}`}>
                        {on ? "✓ " : ""}{o}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : type === "file" ? (
              <div>
                <input id={`f-${f.key}`} name={`f_${f.key}`} type="file"
                  className={inputCls}
                  accept={(f.fileAccept ?? []).map((x) => `.${x}`).join(",") || undefined} />
                {typeof value === "string" && value && (
                  <>
                    <input type="hidden" name={`f_${f.key}_existing`} value={value} />
                    <p className="mt-1 text-xs text-slate-500">
                      Current file: {value.split("/").pop()?.replace(/^[0-9a-f-]{36}-/i, "")}
                      {" "}— choose a new file to replace it, or leave blank to keep it.
                    </p>
                  </>
                )}
                <p className="mt-1 text-xs text-slate-400">
                  Private workspace storage · max {f.fileMaxMb ?? 10} MB
                  {f.fileAccept?.length ? ` · ${f.fileAccept.join(", ")}` : ""}
                </p>
              </div>
            ) : type === "many-to-many" ? (
              <div className="flex flex-wrap gap-2">
                {(props.lookupOptions?.[f.key] ?? []).map((o) => {
                  const selected = (value as string[]).includes(o.id);
                  return (
                    <label key={o.id}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold ${selected
                        ? "bg-indigo-600 text-white"
                        : "border border-slate-300 bg-white text-slate-700"}`}>
                      <input type="checkbox" name={`f_${f.key}`} value={o.id}
                        className="sr-only" checked={selected}
                        onChange={(e) => set(f.key, e.target.checked
                          ? [...(value as string[]), o.id]
                          : (value as string[]).filter((x) => x !== o.id))} />
                      {selected ? "✓ " : ""}{o.title}
                    </label>
                  );
                })}
                {!(props.lookupOptions?.[f.key] ?? []).length && (
                  <p className="text-sm text-slate-400">
                    No {f.lookupEntity ?? "linked"} records yet to link.
                  </p>
                )}
              </div>
            ) : type === "lookup" ? (
              <select id={`f-${f.key}`} name={`f_${f.key}`} className={inputCls}
                value={String(value ?? "")}
                onChange={(e) => set(f.key, e.target.value)}>
                <option value="">None</option>
                {(props.lookupOptions?.[f.key] ?? []).map((o) => (
                  <option key={o.id} value={o.id}>{o.title}</option>
                ))}
              </select>
            ) : type === "textarea" ? (
              <textarea id={`f-${f.key}`} name={`f_${f.key}`} rows={3}
                className={inputCls} value={String(value ?? "")}
                onChange={(e) => set(f.key, e.target.value)} />
            ) : type === "checkbox" ? (
              <input id={`f-${f.key}`} type="checkbox" name={`f_${f.key}`}
                className="h-5 w-5 rounded" checked={value === true}
                onChange={(e) => set(f.key, e.target.checked)} />
            ) : (
              <input id={`f-${f.key}`} name={`f_${f.key}`} className={inputCls}
                type={type === "number" || type === "currency" ? "number"
                  : type === "date" ? "date"
                  : type === "datetime" ? "datetime-local"
                  : type === "email" ? "email"
                  : type === "phone" ? "tel" : "text"}
                step={type === "currency" ? "0.01" : undefined}
                value={type === "datetime"
                  ? String(value ?? "").slice(0, 16) : String(value ?? "")}
                placeholder={type === "user" ? "Team member name or email"
                  : fieldDefault(f) !== undefined
                    ? `Default: ${String(fieldDefault(f))}` : undefined}
                onChange={(e) => set(f.key, e.target.value)} />
            )}
          </div>
        );
      })}
      {hiddenCount > 0 && (
        <p className="text-xs text-slate-400">
          {hiddenCount} field(s) hidden by show/hide rules — they appear when
          the rule matches, and hidden values are not saved.
        </p>
      )}
      {props.contacts && (
        <div>
          <label className={labelCls} htmlFor="record-contact">Link contact (optional)</label>
          <select id="record-contact" name="contact_id" className={inputCls}
            defaultValue={props.initialContactId ?? ""}>
            <option value="">None</option>
            {props.contacts.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
      )}
      {props.accounts && (
        <div>
          <label className={labelCls} htmlFor="record-account">Link account (optional)</label>
          <select id="record-account" name="account_id" className={inputCls}
            defaultValue={props.initialAccountId ?? ""}>
            <option value="">None</option>
            {props.accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
      )}
      <div className="flex gap-2 pt-1">
        <button type="submit" disabled={saving}
          className="flex-1 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
          {saving ? "Saving…" : props.submitLabel}
        </button>
        <Link href={props.cancelHref}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700">
          Cancel
        </Link>
      </div>
    </form>
  );
}
