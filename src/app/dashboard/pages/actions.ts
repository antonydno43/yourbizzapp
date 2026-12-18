"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { generatePageDraft, blockId } from "@/lib/urbis/generate";

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "page";
async function ctx() {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  return { org, supabase: await createClient() };
}
export async function createPage(formData: FormData) {
  const { org, supabase } = await ctx();
  const title = String(formData.get("title") ?? "").trim().slice(0, 120) || org.orgName;
  const draft = generatePageDraft(title, title);
  const { data, error } = await supabase.from("pages").insert({
    org_id: org.orgId, title, slug: `${slugify(title)}-${Math.random().toString(36).slice(2, 5)}`,
    blocks: draft.blocks, seo_title: title,
  }).select("id").single();
  if (error) redirect(`/dashboard/pages?error=${encodeURIComponent(error.message.includes("pages") ? "Apply migration 20261218180000_urbis_ai_pages.sql in Supabase first." : error.message)}`);
  redirect(`/dashboard/pages/${data.id}`);
}
export async function savePage(id: string, payload: { title: string; slug: string; theme: string; blocks: unknown[]; seo_title: string; seo_description: string }) {
  const { org, supabase } = await ctx();
  const { error } = await supabase.from("pages").update({
    title: payload.title.slice(0, 160), slug: slugify(payload.slug), theme: payload.theme,
    blocks: payload.blocks, seo_title: payload.seo_title.slice(0, 160), seo_description: payload.seo_description.slice(0, 300),
  }).eq("id", id).eq("org_id", org.orgId);
  revalidatePath("/dashboard/pages");
  return error ? { ok: false, message: error.message } : { ok: true, message: "Saved." };
}
export async function togglePublish(formData: FormData) {
  const { org, supabase } = await ctx();
  const id = String(formData.get("id")); const publish = formData.get("publish") === "1";
  const { error } = await supabase.from("pages").update({ is_published: publish }).eq("id", id).eq("org_id", org.orgId);
  redirect(`/dashboard/pages?${error ? `error=${encodeURIComponent(error.message)}` : `done=${publish ? "Page published" : "Page unpublished"}`}`);
}
export async function duplicatePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const { data } = await supabase.from("pages").select("*").eq("id", String(formData.get("id"))).eq("org_id", org.orgId).maybeSingle();
  if (data) await supabase.from("pages").insert({
    org_id: org.orgId, title: `${data.title} copy`, slug: `${data.slug}-copy-${Math.random().toString(36).slice(2, 5)}`,
    theme: data.theme, blocks: (data.blocks as Record<string, unknown>[]).map((b) => ({ ...b, id: blockId() })),
    seo_title: data.seo_title, seo_description: data.seo_description,
  });
  redirect("/dashboard/pages?done=Page duplicated");
}
export async function deletePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const id = String(formData.get("id"));
  // Soft delete (undo-able) when the Pages-pro migration is applied;
  // hard delete as pre-migration fallback.
  const soft = await supabase.from("pages")
    .update({ deleted_at: new Date().toISOString(), is_published: false })
    .eq("id", id).eq("org_id", org.orgId);
  if (soft.error) {
    const { error } = await supabase.from("pages").delete().eq("id", id).eq("org_id", org.orgId);
    redirect(`/dashboard/pages?${error ? `error=${encodeURIComponent(error.message)}` : "done=Page deleted"}`);
  }
  redirect("/dashboard/pages?done=Page deleted — restore it from Recently deleted below if needed");
}
export async function restorePage(formData: FormData) {
  const { org, supabase } = await ctx();
  const { error } = await supabase.from("pages").update({ deleted_at: null })
    .eq("id", String(formData.get("id"))).eq("org_id", org.orgId);
  redirect(`/dashboard/pages?${error ? `error=${encodeURIComponent(error.message)}` : "done=Page restored (as draft)"}`);
}
export async function createFromTemplate(formData: FormData) {
  const { org, supabase } = await ctx();
  const industry = String(formData.get("industry") ?? "generic");
  const title = String(formData.get("title") ?? "").trim().slice(0, 120) || org.orgName;
  const draft = generatePageDraft(`${industry} page for ${title}`, title);
  const { data, error } = await supabase.from("pages").insert({
    org_id: org.orgId, title, slug: `${slugify(title)}-${Math.random().toString(36).slice(2, 5)}`,
    blocks: draft.blocks, seo_title: title,
    seo_description: `${title} — services, pricing and enquiries.`,
  }).select("id").single();
  if (error) redirect(`/dashboard/pages?error=${encodeURIComponent(error.message)}`);
  redirect(`/dashboard/pages/${data.id}`);
}
