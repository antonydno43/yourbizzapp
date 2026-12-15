import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { cleanText } from "@/lib/security";

/** Command-palette search: records across apps, RLS scoped. */
export async function GET(request: Request) {
  const org = await getOrgContext();
  if (!org) return NextResponse.json({ results: [] }, { status: 401 });
  const q = cleanText(new URL(request.url).searchParams.get("q"), 80)
    .replace(/[%_,()]/g, " ")
    .trim();
  if (q.length < 2) return NextResponse.json({ results: [] });
  const supabase = await createClient();
  const like = `%${q}%`;
  const [leads, contacts, accounts, deals, invoices] = await Promise.all([
    supabase.from("leads").select("id, first_name, last_name, company")
      .eq("org_id", org.orgId)
      .or(`first_name.ilike.${like},last_name.ilike.${like},company.ilike.${like},email.ilike.${like}`)
      .limit(5),
    supabase.from("contacts").select("id, first_name, last_name, email")
      .eq("org_id", org.orgId)
      .or(`first_name.ilike.${like},last_name.ilike.${like},email.ilike.${like}`)
      .limit(5),
    supabase.from("accounts").select("id, name")
      .eq("org_id", org.orgId).ilike("name", like).limit(5),
    supabase.from("deals").select("id, title, stage")
      .eq("org_id", org.orgId).ilike("title", like).limit(5),
    supabase.from("invoices").select("id, number, customer_name")
      .eq("org_id", org.orgId)
      .or(`number.ilike.${like},customer_name.ilike.${like}`)
      .limit(5),
  ]);
  const results = [
    ...(leads.data ?? []).map((l) => ({
      label: `${l.first_name} ${l.last_name}${l.company ? ` · ${l.company}` : ""}`,
      kind: "Lead", href: `/dashboard/leads/${l.id}`,
    })),
    ...(contacts.data ?? []).map((c) => ({
      label: `${c.first_name} ${c.last_name}${c.email ? ` · ${c.email}` : ""}`,
      kind: "Contact", href: `/dashboard/contacts/${c.id}`,
    })),
    ...(accounts.data ?? []).map((a) => ({
      label: a.name, kind: "Account", href: `/dashboard/accounts/${a.id}`,
    })),
    ...(deals.data ?? []).map((d) => ({
      label: `${d.title} · ${d.stage}`, kind: "Deal", href: `/dashboard/deals/${d.id}`,
    })),
    ...(invoices.data ?? []).map((i) => ({
      label: `${i.number} · ${i.customer_name}`, kind: "Invoice", href: `/dashboard/books/${i.id}`,
    })),
  ];
  return NextResponse.json({ results });
}
