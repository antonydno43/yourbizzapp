import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, canManage } from "@/lib/org";
import { PageHeader, Card, Badge, Field, inputCls, DoneErrorBanner, EmptyState } from "@/components/ui";
import { ListToolbar, NoResults } from "@/components/list-toolbar";
import { sortBy } from "@/lib/list-enhance";
import { SubmitButton } from "@/components/submit-button";
import { RecordFiles } from "@/components/record-files";
import { addWikiPage } from "../batch5-actions";
import { updateWikiPage, deleteWikiPage } from "../actions";
import { restoreWikiVersion } from "../service-work-actions";
import {
  parseWikiBlocks, parseWikiInline, wikiMatches,
} from "@/lib/service-work";
import { fmtDateTime } from "@/lib/utils";

type WikiRow = {
  id: string; title: string; body: string | null; created_at: string;
  parent_id?: string | null; tags?: string | null;
  author_name?: string | null; updated_at?: string | null;
};

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseWikiInline(text).map((seg, i) => {
        if (seg.type === "bold") return <b key={i}>{seg.text}</b>;
        if (seg.type === "code")
          return <code key={i} className="rounded bg-slate-100 px-1 py-0.5 text-[13px]">{seg.text}</code>;
        if (seg.type === "link")
          return (
            <a key={i} href={seg.href} target="_blank" rel="noreferrer"
              className="font-medium text-indigo-700 hover:underline">{seg.text}</a>
          );
        return <span key={i}>{seg.text}</span>;
      })}
    </>
  );
}

function WikiBody({ body }: { body: string | null }) {
  const blocks = parseWikiBlocks(body);
  if (!blocks.length) return null;
  return (
    <div className="mt-2 space-y-2 text-sm text-slate-600">
      {blocks.map((block, i) => {
        switch (block.type) {
          case "heading":
            return block.level === 1
              ? <h4 key={i} className="pt-2 text-base font-bold text-slate-900"><Inline text={block.text} /></h4>
              : block.level === 2
                ? <h5 key={i} className="pt-1.5 font-bold text-slate-800"><Inline text={block.text} /></h5>
                : <h6 key={i} className="font-semibold text-slate-800"><Inline text={block.text} /></h6>;
          case "list":
            return (
              <ul key={i} className="space-y-1">
                {block.items.map((item, j) => (
                  <li key={j} className="flex items-start gap-2">
                    {item.checked === null
                      ? <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                      : <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 text-[11px] font-bold ${item.checked ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 bg-white text-transparent"}`}>✓</span>}
                    <span className={item.checked ? "text-slate-400 line-through" : ""}>
                      <Inline text={item.text} />
                    </span>
                  </li>
                ))}
              </ul>
            );
          case "quote":
            return (
              <blockquote key={i} className="border-l-4 border-indigo-200 bg-indigo-50/50 px-3 py-2 italic">
                <Inline text={block.text} />
              </blockquote>
            );
          case "code":
            return (
              <pre key={i} className="overflow-x-auto rounded-xl bg-slate-900 px-4 py-3 text-xs text-slate-100">
                {block.text}
              </pre>
            );
          case "divider":
            return <hr key={i} className="border-slate-200" />;
          default:
            return <p key={i}><Inline text={block.text} /></p>;
        }
      })}
    </div>
  );
}

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; error?: string; q?: string; sort?: string; page?: string }>;
}) {
  const params = await searchParams;
  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const supabase = await createClient();
  const { data: pages } = await supabase.from("wiki_pages")
    .select("*").eq("org_id", org.orgId)
    .order("created_at", { ascending: false }).limit(200)
    .then((r) => r, () => ({ data: null }));

  const allPages = (pages ?? []) as WikiRow[];
  const byId = new Map(allPages.map((p) => [p.id, p]));
  const filteredPages = sortBy(
    allPages.filter((p) => wikiMatches(p, params.q ?? "")),
    (p) => (params.sort === "title" ? p.title : p.updated_at ?? p.created_at),
    params.sort === "title" ? "asc" : "desc",
  );
  const manager = canManage(org.role);
  const selected = params.page ? byId.get(params.page) : undefined;
  const { data: versions } = selected
    ? await supabase.from("wiki_page_versions")
        .select("id, title, created_at")
        .eq("org_id", org.orgId).eq("page_id", selected.id)
        .order("created_at", { ascending: false }).limit(20)
        .then((r) => r, () => ({ data: null }))
    : { data: null };

  // Hierarchy tree (parent_id), cycle-safe: unknown/cyclic parents
  // render as roots so no page ever disappears.
  const childrenOf = new Map<string, WikiRow[]>();
  const roots: WikiRow[] = [];
  for (const p of allPages) {
    if (p.parent_id && byId.has(p.parent_id) && p.parent_id !== p.id)
      childrenOf.set(p.parent_id, [...(childrenOf.get(p.parent_id) ?? []), p]);
    else roots.push(p);
  }
  const renderTree = (page: WikiRow, depth: number, seen: Set<string>): ReactNode => {
    if (seen.has(page.id)) return null;
    const nextSeen = new Set(seen).add(page.id);
    return (
      <li key={page.id}>
        <Link
          href={`/dashboard/help-internal?page=${page.id}`}
          className={`block truncate rounded-lg px-2 py-1 text-sm hover:bg-slate-100 ${selected?.id === page.id ? "bg-indigo-50 font-semibold text-indigo-800" : "text-slate-700"}`}
          style={{ marginLeft: depth * 16 }}
        >
          {depth > 0 ? "└─ " : ""}{page.title}
        </Link>
        {(childrenOf.get(page.id) ?? []).length > 0 && (
          <ul>{(childrenOf.get(page.id) ?? []).map(
            (c) => renderTree(c, depth + 1, nextSeen))}</ul>
        )}
      </li>
    );
  };
  const parentOptions = (excludeId?: string) => (
    <>
      <option value="">Top level (no parent)</option>
      {allPages.filter((p) => p.id !== excludeId).map((p) => (
        <option key={p.id} value={p.id}>{p.title}</option>
      ))}
    </>
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Team wiki"
        sub="SOPs, playbooks and internal knowledge — headings, lists, checklists, links and code supported." />
      <DoneErrorBanner done={params.done} error={params.error} />
      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <Card className="h-fit p-4">
          <h2 className="text-xs font-bold uppercase tracking-widest text-slate-400">
            Pages ({allPages.length})
          </h2>
          {allPages.length === 0
            ? <p className="mt-2 text-sm text-slate-500">No pages yet.</p>
            : <ul className="mt-2">{roots.map((r) => renderTree(r, 0, new Set()))}</ul>}
        </Card>
        <div className="min-w-0 space-y-6">
          <Card className="p-5">
            <h2 className="font-semibold text-slate-900">New page</h2>
            <form action={addWikiPage} className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="Title"><input name="title" required placeholder="How we handle refunds" className={inputCls} /></Field>
              <Field label="Parent page">
                <select name="parent_id" className={inputCls} defaultValue="">{parentOptions()}</select>
              </Field>
              <Field label="Tags (comma-separated)"><input name="tags" placeholder="sop, billing" className={inputCls} /></Field>
              <div className="sm:col-span-2">
                <Field label="Content (markdown-lite: # heading, - list, - [ ] checklist, **bold**, [link](https://…))">
                  <textarea name="body" rows={5} className={inputCls}
                    placeholder={"# Refund SOP\n- [ ] Verify order\n- [ ] Approve in **Approvals**"} />
                </Field>
              </div>
              <div>
                <SubmitButton pendingText="Saving…"
                  className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Publish to wiki
                </SubmitButton>
              </div>
            </form>
          </Card>
          {allPages.length > 0 && (
            <ListToolbar action="/dashboard/help-internal" q={params.q} placeholder="Search titles, content and tags (all words must match)…"
              sort={{ value: params.sort, options: [{ value: "", label: "recently updated" }, { value: "title", label: "title A–Z" }] }}
              resultCount={filteredPages.length} totalCount={allPages.length} noun="wiki pages" />
          )}
          {allPages.length === 0 ? (
            <Card><EmptyState icon="edit" title="No wiki pages yet"
              sub="Write your first SOP or playbook above — refund policy, onboarding checklist, how you handle a complaint." /></Card>
          ) : filteredPages.length === 0 ? (
            <NoResults noun="wiki pages" clearHref="/dashboard/help-internal" />
          ) : (
            <div className="space-y-4">
              {filteredPages.map((p) => (
                <Card key={p.id} className={`p-5 ${selected?.id === p.id ? "ring-2 ring-indigo-500" : ""}`}>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="font-bold text-slate-900">{p.title}</h3>
                    {p.parent_id && byId.get(p.parent_id) && (
                      <span className="text-xs text-slate-400">
                        in {byId.get(p.parent_id)!.title}
                      </span>
                    )}
                    {(p.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean)
                      .map((t) => <Badge key={t} tone="indigo">{t}</Badge>)}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {p.author_name ? `by ${p.author_name} · ` : ""}
                    updated {fmtDateTime(p.updated_at ?? p.created_at)}
                  </p>
                  <WikiBody body={p.body} />
                  <div className="mt-3 flex flex-wrap gap-3">
                    <Link href={`/dashboard/help-internal?page=${p.id}`}
                      className="text-xs font-semibold text-indigo-700 hover:underline">
                      Attachments &amp; history
                    </Link>
                  </div>
                  {manager && (
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs font-semibold text-indigo-700">Edit page</summary>
                      <form action={updateWikiPage.bind(null, p.id)} className="mt-3 grid gap-3 sm:grid-cols-2">
                        <Field label="Title"><input name="title" required defaultValue={p.title} className={inputCls} /></Field>
                        <Field label="Parent page">
                          <select name="parent_id" className={inputCls} defaultValue={p.parent_id ?? ""}>
                            {parentOptions(p.id)}
                          </select>
                        </Field>
                        <Field label="Tags"><input name="tags" defaultValue={p.tags ?? ""} className={inputCls} /></Field>
                        <div className="sm:col-span-2">
                          <Field label="Content"><textarea name="body" rows={6} defaultValue={p.body ?? ""} className={inputCls} /></Field>
                        </div>
                        <div><button className="rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">Save page (keeps history)</button></div>
                      </form>
                      <details className="mt-3">
                        <summary className="cursor-pointer text-xs font-semibold text-red-600">Delete page</summary>
                        <form action={deleteWikiPage.bind(null, p.id)} className="mt-2">
                          <p className="text-sm text-slate-600">Are you sure? This permanently deletes “{p.title}” and its history. Child pages become top-level.</p>
                          <button className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700">Yes, delete page</button>
                        </form>
                      </details>
                    </details>
                  )}
                </Card>
              ))}
            </div>
          )}
          {selected && (
            <>
              <RecordFiles orgId={org.orgId} relatedType="wiki_page"
                relatedId={selected.id}
                back={`/dashboard/help-internal?page=${selected.id}`} />
              <Card className="p-5">
                <h2 className="font-semibold text-slate-900">
                  Version history — {selected.title}
                </h2>
                {(versions ?? []).length === 0 ? (
                  <p className="mt-2 text-sm text-slate-500">
                    No earlier versions yet{versions === null
                      ? " (history needs migration 20261223243000)" : ""}.
                    Every edit snapshots the previous version here.
                  </p>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 text-sm">
                    {(versions ?? []).map((v) => (
                      <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                        <span>
                          <b className="text-slate-800">{v.title}</b>
                          <span className="text-slate-500"> · {fmtDateTime(v.created_at)}</span>
                        </span>
                        {manager && (
                          <form action={restoreWikiVersion.bind(null, v.id)}>
                            <button className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                              Restore this version
                            </button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
