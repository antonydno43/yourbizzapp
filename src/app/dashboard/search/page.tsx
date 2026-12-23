import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/lib/org";
import { PageHeader, Card, Badge, EmptyState, inputCls } from "@/components/ui";
import { cleanText } from "@/lib/security";
import {
  groupSearchResults, sanitizeSearchQuery, searchWorkspace,
} from "@/lib/search-service";

/**
 * Global search across every YourBizz app in the workspace.
 * Thin surface over the shared search service
 * (src/lib/search-service.ts): same entities and — since the
 * Phase 8 dedupe — the same custom-role permission filtering as
 * the command palette. This page used to query with RLS only, so
 * a custom role with an app set to "none" still saw its records
 * here; that leak is closed by construction now.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const params = await searchParams;
  const q = sanitizeSearchQuery(cleanText(params.q ?? "", 80));
  const supabase = await createClient();
  const groups = q.length >= 2
    ? groupSearchResults(await searchWorkspace(supabase, org, q, {
        perEntityLimit: 8,
        customLimit: 10,
      }))
    : [];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Search" sub="One search across CRM, Books, Desk, Projects and People." />
      <form action="/dashboard/search" method="get" className="flex gap-2">
        <input
          name="q"
          defaultValue={q}
          autoFocus
          placeholder="Search a customer, invoice, ticket, project…"
          className={`${inputCls} flex-1`}
        />
        <button className="shrink-0 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
          Search
        </button>
      </form>

      {q.length < 2 ? (
        <EmptyState icon="search" title="Type at least 2 characters" sub="Results from every app in this workspace appear here." />
      ) : groups.length === 0 ? (
        <EmptyState icon="search" title={`Nothing found for “${q}”`} sub="Try a name, company, invoice number or ticket subject." />
      ) : (
        groups.map((g) => (
          <Card key={g.entity} className="p-5">
            <h2 className="mb-3 flex items-center gap-2 font-semibold text-slate-900">
              {g.title} <Badge tone="slate">{g.items.length}</Badge>
            </h2>
            <ul className="divide-y divide-slate-100">
              {g.items.map((item) => (
                <li key={item.entity + item.id + item.href}>
                  <Link href={item.href} className="flex items-center justify-between gap-4 py-2.5 text-sm hover:text-indigo-700">
                    <span className="font-medium text-slate-800">{item.label}</span>
                    {item.sub && <span className="shrink-0 text-xs text-slate-400">{item.sub}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
    </div>
  );
}
