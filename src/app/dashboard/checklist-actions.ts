"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { cleanText } from "@/lib/security";

/** Toggle one interactive checklist item (People onboarding/exit). */
export async function toggleChecklistState(formData: FormData) {
  const org = await getOrgContext();
  if (!org) return;
  const scope = cleanText(String(formData.get("scope") ?? ""), 60);
  const itemKey = cleanText(String(formData.get("item_key") ?? ""), 120);
  const done = formData.get("done") === "true";
  if (!scope || !itemKey) return;
  const supabase = await createClient();
  await supabase.from("checklist_state").upsert(
    { org_id: org.orgId, scope, item_key: itemKey, done, done_by: org.userId, updated_at: new Date().toISOString() },
    { onConflict: "org_id,scope,item_key" },
  ).then((r) => r, () => null);
  revalidatePath("/dashboard/people");
}
