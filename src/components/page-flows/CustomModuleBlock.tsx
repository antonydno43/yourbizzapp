"use client";

/**
 * Live custom-module block: records read server-side from the bound
 * custom module (permission-safe fields only — see
 * lib/page-flows/custom-module.ts) rendered as in-page screens:
 * List → Detail (tap a record) and, when the owner allowed it, an
 * Add screen whose submit creates a real record in the module
 * (held pending approval). Search filters the loaded records.
 *
 * The submit action is injected by the renderer (public page passes
 * the verified /p server action; editor/preview pass none, so no
 * fake form is shown where it cannot work).
 */
import { useMemo, useState } from "react";
import type {
  ModuleField, PublicModuleData, PublicModuleRecord,
} from "@/lib/page-flows/custom-module";
import { ScreenTabs } from "./AppScreens";
import { FlowForm, FlowSection, type FlowAction } from "./FlowForm";
import { ConsentField, inputCls } from "./fields";
import type { FlowBlockContext } from "./types";

const formatValue = (field: ModuleField, value: unknown): string => {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  if (field.type === "currency" && typeof value === "number")
    return `₹${value.toLocaleString("en-IN")}`;
  return String(value);
};

function ModuleFieldControl({ field }: { field: ModuleField }) {
  const name = `cm_${field.key}`;
  const required = field.required === true;
  const label = (
    <>{field.label}{required && <span aria-hidden> *</span>}</>
  );
  if (field.type === "textarea")
    return (
      <label className="block min-w-0 text-left text-sm font-medium sm:col-span-2">
        {label}
        <span className="mt-1 block">
          <textarea name={name} required={required} rows={3} className={inputCls} />
        </span>
      </label>
    );
  if (field.type === "select" && field.options?.length)
    return (
      <label className="block min-w-0 text-left text-sm font-medium">
        {label}
        <span className="mt-1 block">
          <select name={name} required={required} className={inputCls} defaultValue="">
            <option value="" disabled>Choose…</option>
            {field.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </span>
      </label>
    );
  if (field.type === "multi-select" && field.options?.length)
    return (
      <fieldset className="min-w-0 text-left text-sm font-medium">
        <legend>{label}</legend>
        <span className="mt-1 flex flex-wrap gap-3">
          {field.options.map((o) => (
            <label key={o} className="flex items-center gap-1.5 font-normal">
              <input type="checkbox" name={name} value={o} /> {o}
            </label>
          ))}
        </span>
      </fieldset>
    );
  if (field.type === "checkbox")
    return (
      <label className="flex items-start gap-2 text-left text-sm">
        <input type="checkbox" name={name} className="mt-0.5 h-4 w-4" />
        <span>{field.label}</span>
      </label>
    );
  const inputType =
    field.type === "email" ? "email" : field.type === "phone" ? "tel"
    : field.type === "date" ? "date"
    : field.type === "datetime" ? "datetime-local"
    : field.type === "number" || field.type === "currency" ? "number"
    : "text";
  return (
    <label className="block min-w-0 text-left text-sm font-medium">
      {label}
      <span className="mt-1 block">
        <input name={name} type={inputType} required={required}
          inputMode={field.type === "phone" ? "tel" : undefined}
          step={inputType === "number" ? "any" : undefined}
          className={inputCls} />
      </span>
    </label>
  );
}

export function CustomModuleBlock({
  ctx, heading, sub, data, action, submitLabel,
}: {
  ctx: FlowBlockContext;
  heading: string;
  sub?: string;
  data: PublicModuleData;
  /** Verified public submit action; omit in editor/preview. */
  action?: FlowAction;
  submitLabel?: string;
}) {
  const [screen, setScreen] = useState<"list" | "detail" | "add">("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const records = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return data.records;
    return data.records.filter((r) =>
      `${r.title} ${Object.values(r.values).flat().join(" ")}`
        .toLowerCase().includes(q));
  }, [data.records, query]);
  const selected: PublicModuleRecord | null =
    data.records.find((r) => r.id === selectedId) ?? null;
  const canAdd = !!action && data.formFields.length > 0;
  const tabs = [
    { id: "list", label: data.module?.name ?? "Browse" },
    ...(selected ? [{ id: "detail", label: "Details" }] : []),
    ...(canAdd ? [{ id: "add", label: submitLabel ?? "Add entry" }] : []),
  ];
  const active = tabs.some((t) => t.id === screen) ? screen : "list";

  const summaryFields = data.fields.slice(0, 3);
  const recordCard = (r: PublicModuleRecord) => (
    <button key={r.id} type="button"
      onClick={() => { setSelectedId(r.id); setScreen("detail"); }}
      className="block h-full w-full rounded-2xl border border-black/10 p-4 text-left transition hover:border-black/30 focus-visible:outline-2 focus-visible:outline-offset-2"
      style={{ background: ctx.theme.bg }}>
      <span className="block font-semibold break-words">{r.title}</span>
      {summaryFields.map((f) => {
        const v = formatValue(f, r.values[f.key]);
        return v ? (
          <span key={f.key} className="mt-1 block text-sm break-words"
            style={{ color: ctx.theme.muted }}>
            {f.label}: {v}
          </span>
        ) : null;
      })}
      <span className="mt-2 block text-sm font-semibold"
        style={{ color: ctx.theme.primary }}>View details →</span>
    </button>
  );

  return (
    <FlowSection ctx={ctx} heading={heading} sub={sub}>
      <div className="mt-5">
        <ScreenTabs ctx={ctx} label={`${heading} screens`} tabs={tabs}
          active={active}
          onChange={(id) => setScreen(id as typeof screen)}>
          {active === "list" && (
            <div>
              {data.records.length > 6 && (
                <input type="search" value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={`Search ${data.module?.name ?? "entries"}…`}
                  aria-label={`Search ${data.module?.name ?? "entries"}`}
                  className={`${inputCls} mb-4`} />
              )}
              {records.length ? (
                <div className="grid grid-cols-1 gap-4 [&>*]:min-w-0 sm:grid-cols-2">
                  {records.map(recordCard)}
                </div>
              ) : (
                <p className="rounded-2xl border border-dashed border-black/20 p-5 text-sm"
                  style={{ color: ctx.theme.muted }}>
                  {query
                    ? `Nothing matches “${query}” yet.`
                    : `No ${data.module?.name ?? "entries"} to show yet — check back soon.`}
                  {canAdd && " You can add the first entry with the button above."}
                </p>
              )}
            </div>
          )}
          {active === "detail" && selected && (
            <div>
              <button type="button" onClick={() => setScreen("list")}
                className="text-sm font-semibold underline underline-offset-4"
                style={{ color: ctx.theme.primary }}>
                ← Back to {data.module?.name ?? "list"}
              </button>
              <h3 className="mt-3 text-xl font-bold break-words"
                style={{ fontFamily: ctx.theme.headingFont }}>
                {selected.title}</h3>
              <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {data.fields.map((f) => {
                  const v = formatValue(f, selected.values[f.key]);
                  if (!v) return null;
                  return (
                    <div key={f.key} className="min-w-0 rounded-2xl border border-black/10 p-3">
                      <dt className="text-xs font-bold tracking-wide uppercase"
                        style={{ color: ctx.theme.muted }}>{f.label}</dt>
                      <dd className="mt-1 whitespace-pre-line break-words">{v}</dd>
                    </div>
                  );
                })}
              </dl>
              {canAdd && (
                <button type="button" onClick={() => setScreen("add")}
                  className="mt-5 max-w-full px-5 py-2.5 font-semibold break-words focus-visible:outline-2 focus-visible:outline-offset-2"
                  style={{ background: ctx.theme.button,
                    color: ctx.theme.buttonText, borderRadius: ctx.theme.radius }}>
                  {submitLabel ?? "Add entry"}
                </button>
              )}
            </div>
          )}
          {active === "add" && canAdd && (
            <FlowForm ctx={ctx} flow="custom-record"
              submitLabel={submitLabel ?? "Submit"}
              action={action!}
              validate={(fd) => {
                for (const f of data.formFields) {
                  if (!f.required || f.type === "checkbox") continue;
                  if (!String(fd.get(`cm_${f.key}`) ?? "").trim())
                    return `${f.label} is required.`;
                }
                return fd.get("consent") !== "on"
                  ? "Please tick the consent box so we can review your entry."
                  : null;
              }}
              onSuccess={() => setScreen("list")}>
              {data.formFields.map((f) => (
                <ModuleFieldControl key={f.key} field={f} />
              ))}
              <ConsentField muted={ctx.theme.muted}>
                I agree this entry can be reviewed and, once approved,
                shown on this website.
              </ConsentField>
              <p className="text-xs sm:col-span-2" style={{ color: ctx.theme.muted }}>
                Entries are held for approval before they appear publicly.
              </p>
            </FlowForm>
          )}
        </ScreenTabs>
      </div>
    </FlowSection>
  );
}
