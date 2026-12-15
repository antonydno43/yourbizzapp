import { createClient } from "@/lib/supabase/server";
import { Card, Field, inputCls } from "@/components/ui";
import { saveCustomValues } from "@/app/dashboard/growth-actions";
import { SubmitButton } from "@/components/submit-button";

/**
 * Renders the workspace's custom fields for a record and saves their
 * values into the record's custom_values JSON. Renders nothing when
 * no custom fields are defined (Settings → Custom fields).
 */
export async function CustomFieldsCard({
  orgId,
  entity,
  recordId,
  values,
}: {
  orgId: string;
  entity: "lead" | "contact" | "account" | "deal";
  recordId: string;
  values: Record<string, unknown> | null;
}) {
  const supabase = await createClient();
  const { data: fields } = await supabase
    .from("custom_fields")
    .select("key, label, field_type, options")
    .eq("org_id", orgId)
    .eq("entity", entity)
    .order("label");
  if (!fields || fields.length === 0) return null;

  return (
    <Card className="p-5">
      <h2 className="font-semibold text-slate-900">Custom fields</h2>
      <form action={saveCustomValues.bind(null, entity, recordId)} className="mt-4 space-y-3">
        {fields.map((f) => {
          const v = values?.[f.key];
          if (f.field_type === "checkbox") {
            return (
              <label key={f.key} className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" name={`cf_${f.key}`} defaultChecked={v === true} className="h-4 w-4 rounded" />
                {f.label}
              </label>
            );
          }
          if (f.field_type === "select") {
            const options = (f.options as string[] | null) ?? [];
            return (
              <Field key={f.key} label={f.label}>
                <select name={`cf_${f.key}`} defaultValue={typeof v === "string" ? v : ""} className={inputCls}>
                  <option value="">—</option>
                  {options.map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </Field>
            );
          }
          return (
            <Field key={f.key} label={f.label}>
              <input
                name={`cf_${f.key}`}
                type={f.field_type === "number" ? "number" : f.field_type === "date" ? "date" : "text"}
                defaultValue={v === undefined || v === null ? "" : String(v)}
                className={inputCls}
              />
            </Field>
          );
        })}
        <SubmitButton
          pendingText="Saving…"
          className="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Save custom fields
        </SubmitButton>
      </form>
    </Card>
  );
}
