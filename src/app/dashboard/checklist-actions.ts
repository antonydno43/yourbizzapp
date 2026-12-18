"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { cleanText } from "@/lib/security";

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
  const { error } = await supabase.from("checklist_state").upsert(
    { org_id: org.orgId, scope, item_key: itemKey, done, done_by: org.userId, updated_at: new Date().toISOString() },
    { onConflict: "org_id,scope,item_key" },
  );
  if (error) redirect("/dashboard/people?error=" + encodeURIComponent(
    `Checklist not saved: ${error.message}`));
  revalidatePath("/dashboard/people");
}
