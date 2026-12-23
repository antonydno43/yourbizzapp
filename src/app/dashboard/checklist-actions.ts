"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { writeFailure } from "@/lib/write-check";

/** Toggle one interactive checklist item (People onboarding/exit). */
export async function toggleChecklistState(formData: FormData) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const scope = cleanText(String(formData.get("scope") ?? ""), 60);
  const itemKey = cleanText(String(formData.get("item_key") ?? ""), 120);
  const done = formData.get("done") === "true";
  if (!scope || !itemKey) {
    redirect("/dashboard/people?error=" + encodeURIComponent("Checklist item not identified — nothing was saved."));
  }
  const supabase = await createClient();
  if (org.role === "viewer")
    redirect("/dashboard/people?error=" + encodeURIComponent("Viewers cannot change checklists. Nothing was saved."));
  const result = await supabase.from("checklist_state").upsert(
    { org_id: org.orgId, scope, item_key: itemKey, done, done_by: org.userId, updated_at: new Date().toISOString() },
    { onConflict: "org_id,scope,item_key" },
  ).select("id");
  const failure = writeFailure(result, "Checklist not saved");
  if (failure) redirect("/dashboard/people?error=" + encodeURIComponent(
    `${failure} Nothing was saved.`));
  revalidatePath("/dashboard/people");
}
