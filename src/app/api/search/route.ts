import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { cleanText } from "@/lib/security";
import { appAccess, canAccess } from "@/lib/integration/permissions";
import { canModuleAccess, isLiveRecord, recordMatchesQuery } from "@/lib/custom-apps/plan";
import { modulePermissions, moduleStatus, type ModuleRow } from "@/lib/custom-apps/service";

/**
 * Command-palette / global search: records across apps, RLS scoped
 * and app-permission filtered (Phase 4: quotes, tickets, tasks,
 * products and forms join leads/contacts/accounts/deals/invoices;
 * a custom role with an app set to "none" never sees its records).
 */
export async function GET(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ results: [] }, { status: 401 });
  const q = cleanText(new URL(request.url).searchParams.get("q"), 80)
    .replace(/[%_,()]/g, " ")
    .trim();
  if (q.length < 2) return NextResponse.json({ results: [] });
  const supabase = await createClient();
  const like = `%${q}%`;
  const empty = Promise.resolve({ data: [] as Record<string, unknown>[] });
  const can = (app: string) => canAccess(org, app, "view");

  const [leads, contacts, accounts, deals, invoices, quotes, cases, tasks, products, forms] =
    await Promise.all([
      can("crm")
        ? supabase.from("leads").select("id, first_name, last_name, company")
            .eq("org_id", org.orgId)
            .or(`first_name.ilike.${like},last_name.ilike.${like},company.ilike.${like},email.ilike.${like},phone.ilike.${like}`)
            .limit(5)
        : empty,
      can("crm")
        ? supabase.from("contacts").select("id, first_name, last_name, email")
            .eq("org_id", org.orgId)
            .or(`first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like},phone.ilike.${like}`)
            .limit(5)
        : empty,
      can("crm")
        ? supabase.from("accounts").select("id, name")
            .eq("org_id", org.orgId).ilike("name", like).limit(5)
        : empty,
      can("crm")
        ? supabase.from("deals").select("id, title, stage")
            .eq("org_id", org.orgId).ilike("title", like).limit(5)
        : empty,
      can("books")
        ? supabase.from("invoices").select("id, number, customer_name")
            .eq("org_id", org.orgId)
            .or(`number.ilike.${like},customer_name.ilike.${like},customer_email.ilike.${like}`)
            .limit(5)
        : empty,
      can("quotes")
        ? supabase.from("quotes").select("id, status, notes")
            .eq("org_id", org.orgId).ilike("notes", like).limit(5)
            .then((r) => r, () => ({ data: [] }))
        : empty,
      can("desk")
        ? supabase.from("cases").select("id, subject, status")
            .eq("org_id", org.orgId).ilike("subject", like).limit(5)
        : empty,
      can("crm")
        ? supabase.from("tasks").select("id, title, status")
            .eq("org_id", org.orgId).ilike("title", like).limit(5)
        : empty,
      can("inventory")
        ? supabase.from("products").select("id, name, sku")
            .eq("org_id", org.orgId)
            .or(`name.ilike.${like},sku.ilike.${like}`)
            .limit(5)
        : empty,
      can("forms")
        ? supabase.from("web_forms").select("id, name")
            .eq("org_id", org.orgId).ilike("name", like).limit(5)
        : empty,
    ]);

  const rows = (r: { data: unknown }) =>
    (r.data ?? []) as Record<string, unknown>[];
  const results = [
    ...rows(leads).map((l) => ({
      label: `${l.first_name} ${l.last_name}${l.company ? ` · ${l.company}` : ""}`,
      kind: "Lead", href: `/dashboard/leads/${l.id}`,
    })),
    ...rows(contacts).map((c) => ({
      label: `${c.first_name} ${c.last_name}${c.email ? ` · ${c.email}` : ""}`,
      kind: "Contact", href: `/dashboard/contacts/${c.id}`,
    })),
    ...rows(accounts).map((a) => ({
      label: String(a.name), kind: "Account", href: `/dashboard/accounts/${a.id}`,
    })),
    ...rows(deals).map((d) => ({
      label: `${d.title} · ${d.stage}`, kind: "Deal", href: `/dashboard/deals/${d.id}`,
    })),
    ...rows(invoices).map((i) => ({
      label: `${i.number} · ${i.customer_name}`, kind: "Invoice", href: `/dashboard/books/${i.id}`,
    })),
    ...rows(quotes).map((qt) => ({
      label: `Quote · ${qt.status}`, kind: "Quote", href: `/dashboard/quotes/${qt.id}`,
    })),
    ...rows(cases).map((c) => ({
      label: `${c.subject} · ${c.status}`, kind: "Ticket", href: `/dashboard/cases/${c.id}`,
    })),
    ...rows(tasks).map((t) => ({
      label: `${t.title} · ${t.status}`, kind: "Task", href: "/dashboard/tasks",
    })),
    ...rows(products).map((p) => ({
      label: `${p.name}${p.sku ? ` · ${p.sku}` : ""}`, kind: "Product", href: "/dashboard/inventory",
    })),
    ...rows(forms).map((f) => ({
      label: String(f.name), kind: "Form", href: `/dashboard/forms/${f.id}/builder`,
    })),
  ];
  // Phase 5: published custom-module records (live only — drafts and
  // test/sample records never appear), per-entity permission filtered.
  if (can("crm")) {
    const { data: modules } = await supabase.from("custom_modules").select("*")
      .eq("org_id", org.orgId).then((r) => r, () => ({ data: null }));
    const visible = ((modules ?? []) as ModuleRow[]).filter((m) =>
      moduleStatus(m) === "published" &&
      canModuleAccess({
        permissions: modulePermissions(m), role: org.role, action: "view",
        crmAccess: appAccess(org, "crm"),
      }));
    if (visible.length) {
      const { data: records } = await supabase.from("custom_records")
        .select("id, module_id, title, values, environment, is_sample")
        .eq("org_id", org.orgId)
        .in("module_id", visible.map((m) => m.id))
        .order("created_at", { ascending: false }).limit(300)
        .then((r) => r, () => ({ data: null }));
      const byId = new Map(visible.map((m) => [m.id, m]));
      for (const r of (records ?? []) as Record<string, unknown>[]) {
        if (!isLiveRecord(r as never) || !recordMatchesQuery(r as never, q)) continue;
        const mod = byId.get(String(r.module_id))!;
        results.push({
          label: `${r.title} · ${mod.name}`,
          kind: mod.name, href: `/dashboard/modules/${mod.slug}`,
        });
        if (results.length >= 35) break;
      }
    }
  }
  return NextResponse.json({ results: results.slice(0, 30) });
}
