/**
 * Shared public-form field rendering: the block-defined field control
 * (used by the server-rendered enquiry form and the client flow
 * forms alike — one implementation, no duplicates) plus small
 * labelled-input helpers for the functional flow blocks.
 * Plain JSX with no hooks, so server and client components can both
 * import it.
 */

// text-base (16px) stops iOS Safari auto-zooming on focus, which
// shoves the form sideways; min-w-0/max-w-full keep date/time/file
// inputs (wide intrinsic size) inside a 390px column.
export const inputCls =
  "w-full min-w-0 max-w-full rounded-xl border border-black/10 bg-white px-4 py-3 text-base text-slate-900";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strArr = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];

/** One block-defined form field (block.fields) as a real, labelled input. */
export function FieldControl({ field }: { field: Record<string, unknown> }) {
  const key = str(field.key) || str(field.id);
  const type = str(field.type) || "text";
  const label = str(field.label) || key;
  if (!key || type === "hidden") return null;
  const required = field.required === true;
  const options = strArr(field.options);
  const wrap = (control: React.ReactNode) => (
    <label className="block min-w-0 text-left text-sm font-medium">
      {label}{required && <span aria-hidden> *</span>}
      <span className="mt-1 block">{control}</span>
    </label>
  );
  if (type === "textarea" || type === "message")
    return wrap(<textarea name={key} required={required} rows={3}
      placeholder={str(field.placeholder)} className={inputCls} />);
  if ((type === "dropdown" || type === "select") && options.length)
    return wrap(
      <select name={key} required={required} className={inputCls} defaultValue="">
        <option value="" disabled>Choose…</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>);
  if ((type === "radio" || type === "yes_no") && (options.length || type === "yes_no"))
    return (
      <fieldset className="min-w-0 text-left text-sm font-medium">
        <legend>{label}{required && <span aria-hidden> *</span>}</legend>
        <span className="mt-1 flex flex-wrap gap-4">
          {(options.length ? options : ["Yes", "No"]).map((o) => (
            <label key={o} className="flex items-center gap-1.5 font-normal">
              <input type="radio" name={key} value={o} required={required} /> {o}
            </label>
          ))}
        </span>
      </fieldset>);
  if (type === "checkbox" || type === "consent" || type === "terms")
    return (
      <label className="flex items-start gap-2 text-left text-sm">
        <input type="checkbox" name={key} required={required} className="mt-0.5 h-4 w-4" />
        <span>{label}{required && <span aria-hidden> *</span>}</span>
      </label>);
  const inputType =
    type === "email" ? "email" : type === "phone" ? "tel"
    : type === "date" ? "date" : type === "number" || type === "currency" ? "number"
    : type === "time" ? "time" : "text";
  return wrap(<input name={key} type={inputType} required={required}
    placeholder={str(field.placeholder)}
    autoComplete={key === "name" ? "name" : key === "email" ? "email" : key === "phone" ? "tel" : undefined}
    className={inputCls} />);
}

/** Labelled text-like input for flow forms. */
export function TextField({
  name, label, type = "text", required = false, placeholder, autoComplete,
  inputMode, defaultValue, min, step, className = "",
}: {
  name: string; label: string; type?: string; required?: boolean;
  placeholder?: string; autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  defaultValue?: string; min?: string; step?: string; className?: string;
}) {
  return (
    <label className={`block min-w-0 text-left text-sm font-medium ${className}`}>
      {label}{required && <span aria-hidden> *</span>}
      <span className="mt-1 block">
        <input name={name} type={type} required={required}
          placeholder={placeholder} autoComplete={autoComplete}
          inputMode={inputMode} defaultValue={defaultValue}
          min={min} step={step} className={inputCls} />
      </span>
    </label>
  );
}

export function TextAreaField({
  name, label, required = false, placeholder, rows = 3, className = "",
}: {
  name: string; label: string; required?: boolean;
  placeholder?: string; rows?: number; className?: string;
}) {
  return (
    <label className={`block min-w-0 text-left text-sm font-medium ${className}`}>
      {label}{required && <span aria-hidden> *</span>}
      <span className="mt-1 block">
        <textarea name={name} required={required} rows={rows}
          placeholder={placeholder} className={inputCls} />
      </span>
    </label>
  );
}

export function SelectField({
  name, label, options, required = false, className = "", value, onChange,
}: {
  name: string; label: string; options: { value: string; label: string }[];
  required?: boolean; className?: string;
  value?: string; onChange?: (v: string) => void;
}) {
  return (
    <label className={`block min-w-0 text-left text-sm font-medium ${className}`}>
      {label}{required && <span aria-hidden> *</span>}
      <span className="mt-1 block">
        <select name={name} required={required} className={inputCls}
          {...(value !== undefined
            ? { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange?.(e.target.value) }
            : { defaultValue: "" })}>
          <option value="" disabled>Choose…</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </span>
    </label>
  );
}

export function ConsentField({
  name = "consent", required = true, children, muted,
  className = "sm:col-span-2",
}: {
  name?: string; required?: boolean; children: React.ReactNode; muted?: string;
  /** Full-row span; editor-canvas previews pass a device span instead
   *  of the viewport breakpoint (sm: would add a phantom column). */
  className?: string;
}) {
  return (
    <label className={`flex min-w-0 items-start gap-2 text-left text-sm ${className}`}
      style={muted ? { color: muted } : undefined}>
      <input type="checkbox" name={name} required={required} className="mt-0.5 h-4 w-4" />
      <span>{children}{required && <span aria-hidden> *</span>}</span>
    </label>
  );
}

/** Dietary badges on menu items (dietary?: string[]). */
const DIETARY: Record<string, { label: string; cls: string }> = {
  vegan: { label: "Vegan", cls: "bg-emerald-700 text-white" },
  vegetarian: { label: "Vegetarian", cls: "border border-emerald-700 text-emerald-800" },
  "gluten-free": { label: "Gluten-free", cls: "bg-amber-200 text-amber-900" },
  jain: { label: "Jain", cls: "border border-amber-700 text-amber-800" },
  eggless: { label: "Eggless", cls: "bg-yellow-100 text-yellow-900" },
  "dairy-free": { label: "Dairy-free", cls: "bg-sky-100 text-sky-900" },
  "nut-free": { label: "Nut-free", cls: "bg-orange-100 text-orange-900" },
  spicy: { label: "Spicy", cls: "bg-red-100 text-red-800" },
  bestseller: { label: "Bestseller", cls: "bg-amber-400 text-amber-950" },
  "chef-special": { label: "Chef's special", cls: "bg-purple-100 text-purple-900" },
};
export function DietaryBadges({ dietary }: { dietary: string[] }) {
  const tags = dietary
    .map((d) => d.toLowerCase().replace(/[\s_]+/g, "-"))
    .filter((d, i, a) => DIETARY[d] && a.indexOf(d) === i);
  if (!tags.length) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5">
      {tags.map((d) => (
        <span key={d} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${DIETARY[d].cls}`}>
          {DIETARY[d].label}
        </span>
      ))}
    </span>
  );
}
