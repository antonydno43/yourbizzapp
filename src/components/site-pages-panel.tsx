"use client";

/**
 * Website pages panel — mount inside the page editor (coordinator
 * wires it; this component is self-contained and props-driven).
 *
 * One website = every page in the workspace. From here the owner can:
 *  - see all pages of the site with their own addresses + Live/Draft,
 *  - add a page (About / Menu / Contact / …) with its own address,
 *    automatically written into the site menu of the other pages,
 *  - resolve duplicate names explicitly (numbered / dated / exact),
 *  - manage old-address redirects (renaming a published page's
 *    address creates one automatically; manual ones can be added).
 *
 * Usage:
 *   <SitePagesPanel pageId={page.id} orgSlug={org.orgSlug}
 *     currentSlug={page.slug} currentTitle={page.title}
 *     canEdit={canManage(org.role)} siblings={siblings}
 *     onPageCreated={(p) => router.push(`/dashboard/pages/${p.id}`)} />
 * siblings/onPageCreated are optional: the panel refetches fresh data
 * from the server actions on mount either way.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  addSitePage, createPageRedirect, deletePageRedirect,
  listPageRedirects, listSitePages,
  type AddSitePageResult, type DuplicateNameMode,
  type PageRedirectSummary, type SitePageSummary, type SitePageType,
} from "@/app/dashboard/pages/actions";

export interface SitePagesPanelProps {
  /** Page currently open in the editor (theme/menu source + target). */
  pageId: string;
  orgSlug?: string;
  currentSlug?: string;
  currentTitle?: string;
  canEdit?: boolean;
  /** Optional initial list (editor already loads siblings). */
  siblings?: { id: string; slug: string; title: string; is_published: boolean }[];
  onPageCreated?: (page: { id: string; slug: string; title: string }) => void;
  className?: string;
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

const inputCls =
  "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-800/20";
const btnPrimary =
  "rounded-xl bg-emerald-900 px-4 py-2 text-sm font-semibold text-yellow-200 disabled:opacity-50";
const btnGhost =
  "rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50";

const PAGE_TYPES: { value: SitePageType; label: string; hint: string }[] = [
  { value: "standard", label: "Standard page", hint: "Hero, about, contact form, footer" },
  { value: "about", label: "About page", hint: "Hero, about, common questions, footer" },
  { value: "services", label: "Services / menu page", hint: "Hero, services list, contact form, footer" },
  { value: "contact", label: "Contact page", hint: "Hero, contact details + form, footer" },
  { value: "blank", label: "Blank page", hint: "Empty canvas — add sections yourself" },
];

export function SitePagesPanel({
  pageId, orgSlug: orgSlugProp, currentSlug, canEdit = true,
  siblings, onPageCreated, className,
}: SitePagesPanelProps) {
  const [orgSlug, setOrgSlug] = useState(orgSlugProp ?? "");
  const [pages, setPages] = useState<SitePageSummary[]>(() =>
    (siblings ?? []).map((s) => ({
      id: s.id, title: s.title, slug: s.slug, isPublished: s.is_published,
      publicPath: orgSlugProp ? `/p/${orgSlugProp}/${s.slug}` : `/${s.slug}`,
    })));
  const [redirects, setRedirects] = useState<PageRedirectSummary[]>([]);
  const [redirectsAvailable, setRedirectsAvailable] = useState(true);
  const [redirectsNote, setRedirectsNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  // Add-page form
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [pageType, setPageType] = useState<SitePageType>("standard");
  const [addToNav, setAddToNav] = useState(true);
  const [pending, setPending] = useState<AddSitePageResult | null>(null);

  // Manual redirect form
  const [fromSlug, setFromSlug] = useState("");
  const [toPageId, setToPageId] = useState(pageId);

  const refresh = useCallback(async () => {
    try {
      const [site, redirs] = await Promise.all([listSitePages(), listPageRedirects()]);
      if (site.ok) { setPages(site.pages); setOrgSlug(site.orgSlug); }
      setRedirects(redirs.redirects);
      setRedirectsAvailable(redirs.available);
      setRedirectsNote(redirs.available ? "" : redirs.message);
      if (redirs.orgSlug) setOrgSlug(redirs.orgSlug);
    } catch {
      setError("Could not load this website's pages — check your connection and reopen this panel.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const effectiveSlug = slugEdited ? slugify(slug) : slugify(title);
  const slugOwner = effectiveSlug
    ? pages.find((p) => p.slug === effectiveSlug) : undefined;

  async function submitAdd(extra?: {
    duplicateNameMode?: DuplicateNameMode; slugOverride?: string;
  }) {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await addSitePage({
        title: title.trim(),
        slug: extra?.slugOverride ?? (slugEdited ? effectiveSlug : undefined),
        pageType, fromPageId: pageId, addToNav,
        duplicateNameMode: extra?.duplicateNameMode,
      });
      if (r.ok && r.id) {
        setPending(null); setTitle(""); setSlug(""); setSlugEdited(false);
        setMessage(r.message);
        await refresh();
        onPageCreated?.({ id: r.id, slug: r.slug ?? "", title: r.title ?? title.trim() });
      } else if (r.needsDuplicateDecision || r.slugTaken) {
        setPending(r);
      } else {
        setPending(null); setError(r.message);
      }
    } catch (e) {
      setError(`Could not add the page: ${e instanceof Error ? e.message : "network error"}`);
    } finally { setBusy(false); }
  }

  async function submitRedirect() {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await createPageRedirect({ fromSlug: slugify(fromSlug), toPageId });
      if (r.ok) { setFromSlug(""); setMessage(r.message); await refresh(); }
      else { setError(r.message); if (!r.available) setRedirectsAvailable(false); }
    } catch (e) {
      setError(`Could not save the redirect: ${e instanceof Error ? e.message : "network error"}`);
    } finally { setBusy(false); }
  }

  async function removeRedirect(id: string) {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const r = await deletePageRedirect(id);
      if (r.ok) { setMessage(r.message); await refresh(); }
      else setError(r.message);
    } catch (e) {
      setError(`Could not delete the redirect: ${e instanceof Error ? e.message : "network error"}`);
    } finally { setBusy(false); }
  }

  return (
    <section className={className} aria-label="Website pages and redirects">
      <div className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 shadow-sm">
        <h3 className="text-base font-bold text-slate-900">Website pages</h3>
        <p className="mt-1 text-sm text-slate-600">
          Your website can have many pages — Home, About, Menu, Contact…
          Each page has its own address
          {orgSlug ? <> like <span className="font-mono text-[13px]">/p/{orgSlug}/about</span></> : null},
          and new pages join the site menu automatically.
        </p>

        {message && (
          <p role="status" className="mt-3 rounded-2xl bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-900 ring-1 ring-emerald-200">
            {message}</p>)}
        {error && (
          <p role="alert" className="mt-3 rounded-2xl bg-red-50 px-3.5 py-2.5 text-sm text-red-800 ring-1 ring-red-200">
            {error}</p>)}

        {/* ---- site page list ---- */}
        <ul className="mt-4 space-y-2">
          {pages.map((p) => (
            <li key={p.id}
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-3.5 py-2.5 ring-1 ${
                p.id === pageId ? "bg-emerald-50 ring-emerald-300" : "bg-white ring-slate-200"}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-slate-900">
                  {p.title}
                  {p.id === pageId && <span className="ml-2 text-xs font-medium text-emerald-800">· this page</span>}
                </span>
                <span className="block truncate font-mono text-xs text-slate-500">
                  {p.publicPath}{p.isPublished ? "" : " · not public until published"}</span>
              </span>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                p.isPublished ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>
                {p.isPublished ? "Live" : "Draft"}</span>
              {p.id !== pageId && (
                <Link href={`/dashboard/pages/${p.id}`}
                  className="text-sm font-semibold text-emerald-800 hover:underline">Edit</Link>)}
              {p.isPublished && (
                <a href={p.publicPath} target="_blank" rel="noreferrer"
                  className="text-sm font-semibold text-emerald-800 hover:underline">View live ↗</a>)}
            </li>
          ))}
          {!pages.length && (
            <li className="rounded-2xl bg-white px-3.5 py-2.5 text-sm text-slate-500 ring-1 ring-slate-200">
              {loading ? "Loading your website's pages…" : "No pages found in this workspace yet."}
            </li>)}
        </ul>

        {/* ---- add a page ---- */}
        {canEdit ? (
          <div className="mt-5 border-t border-[#e7dfd0] pt-4">
            <h4 className="text-sm font-bold text-slate-900">Add a page to this website</h4>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Page name</span>
                <input value={title} onChange={(e) => { setTitle(e.target.value); setPending(null); }}
                  placeholder="e.g. About us, Our menu, Contact" className={inputCls} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">
                  Web address (unique to this page)</span>
                <span className="flex items-center gap-1">
                  <span className="shrink-0 font-mono text-xs text-slate-400">
                    /p/{orgSlug || "…"}/</span>
                  <input value={slugEdited ? slug : effectiveSlug}
                    onChange={(e) => { setSlug(e.target.value); setSlugEdited(true); setPending(null); }}
                    placeholder="about" className={`${inputCls} font-mono`} />
                </span>
              </label>
            </div>
            {effectiveSlug && slugOwner && (
              <p role="alert" className="mt-2 text-sm text-amber-800">
                That address already belongs to “{slugOwner.title}” — every page needs
                its own address. Change it, or leave it and we will suggest a free one.
              </p>)}
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Start with</span>
                <select value={pageType}
                  onChange={(e) => setPageType(e.target.value as SitePageType)}
                  className={inputCls}>
                  {PAGE_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>{t.label} — {t.hint}</option>))}
                </select>
              </label>
              <label className="flex items-end gap-2 pb-2 text-sm text-slate-700">
                <input type="checkbox" checked={addToNav}
                  onChange={(e) => setAddToNav(e.target.checked)}
                  className="h-4 w-4 shrink-0" />
                Add to the site menu on all pages
              </label>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              The new page copies this page&apos;s theme, starts as a draft, and its
              menu link appears on your live site once you publish it.
              {currentSlug ? <> Renaming this page&apos;s address
                (<span className="font-mono">/{currentSlug}</span>) later automatically
                redirects the old address to the new one.</> : null}
            </p>

            {pending?.needsDuplicateDecision && pending.warning && (
              <div role="alert" className="mt-3 rounded-2xl bg-amber-50 px-3.5 py-3 ring-1 ring-amber-300">
                <p className="text-sm font-semibold text-amber-900">
                  “{pending.warning.name}” already exists</p>
                <p className="mt-1 text-sm text-amber-900">{pending.warning.message}</p>
                <ul className="mt-2 space-y-1 text-sm text-amber-900">
                  {pending.warning.matches.map((m) => (
                    <li key={`${m.kind}-${m.id}`}>
                      • {m.kind === "page" ? "Page" : "Build project"} “{m.name}”
                      {m.slug ? <> at <span className="font-mono text-[13px]">/p/{orgSlug}/{m.slug}</span>
                        {m.isPublished ? " (live)" : " (draft)"}</> : null}
                    </li>))}
                </ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" disabled={busy} className={btnPrimary}
                    onClick={() => void submitAdd({ duplicateNameMode: "numbered" })}>
                    Create as “{pending.warning.suggestions.numbered}”</button>
                  <button type="button" disabled={busy} className={btnGhost}
                    onClick={() => void submitAdd({ duplicateNameMode: "dated" })}>
                    Create as “{pending.warning.suggestions.dated}”</button>
                  <button type="button" disabled={busy} className={btnGhost}
                    onClick={() => void submitAdd({ duplicateNameMode: "exact" })}>
                    Keep exact same name</button>
                  <button type="button" disabled={busy} className={btnGhost}
                    onClick={() => setPending(null)}>Cancel</button>
                </div>
              </div>
            )}
            {pending?.slugTaken && (
              <div role="alert" className="mt-3 rounded-2xl bg-amber-50 px-3.5 py-3 ring-1 ring-amber-300">
                <p className="text-sm text-amber-900">{pending.message}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {pending.suggestedSlug && (
                    <button type="button" disabled={busy} className={btnPrimary}
                      onClick={() => void submitAdd({ slugOverride: pending.suggestedSlug })}>
                      Use /{pending.suggestedSlug}</button>)}
                  <button type="button" disabled={busy} className={btnGhost}
                    onClick={() => setPending(null)}>Type a different address</button>
                </div>
              </div>
            )}

            <button type="button" disabled={busy || !title.trim()}
              onClick={() => void submitAdd()} className={`${btnPrimary} mt-4`}>
              {busy ? "Adding…" : "+ Add page"}</button>
          </div>
        ) : (
          <p className="mt-4 text-sm text-slate-500">
            You have view-only access — ask an owner, admin or manager to add pages.</p>
        )}

        {/* ---- redirects ---- */}
        <div className="mt-5 border-t border-[#e7dfd0] pt-4">
          <h4 className="text-sm font-bold text-slate-900">Old-address redirects</h4>
          <p className="mt-1 text-sm text-slate-600">
            When a published page&apos;s address changes, the old address
            permanently redirects to the new one — shared links and Google
            results keep working. You can also add one by hand for an old
            address people still use.
          </p>
          {!redirectsAvailable && redirectsNote && (
            <p role="alert" className="mt-2 rounded-2xl bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 ring-1 ring-amber-300">
              {redirectsNote}</p>)}
          <ul className="mt-3 space-y-2">
            {redirects.map((r) => (
              <li key={r.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-white px-3.5 py-2.5 ring-1 ring-slate-200">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-slate-700">
                  /p/{orgSlug}/{r.fromSlug} → /p/{orgSlug}/{r.toSlug}</span>
                {canEdit && (
                  <button type="button" disabled={busy}
                    onClick={() => void removeRedirect(r.id)}
                    className="text-sm font-semibold text-red-700 hover:underline">
                    Delete</button>)}
              </li>
            ))}
            {!redirects.length && redirectsAvailable && (
              <li className="text-sm text-slate-500">No redirects yet.</li>)}
          </ul>
          {canEdit && redirectsAvailable && (
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Old address</span>
                <span className="flex items-center gap-1">
                  <span className="shrink-0 font-mono text-xs text-slate-400">/p/{orgSlug || "…"}/</span>
                  <input value={fromSlug} onChange={(e) => setFromSlug(e.target.value)}
                    placeholder="old-menu" className={`${inputCls} font-mono`} />
                </span>
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-slate-600">Redirects to</span>
                <select value={toPageId} onChange={(e) => setToPageId(e.target.value)}
                  className={inputCls}>
                  {pages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} (/{p.slug}){p.isPublished ? "" : " — draft"}</option>))}
                </select>
              </label>
              <button type="button" disabled={busy || !slugify(fromSlug) || !pages.length}
                onClick={() => void submitRedirect()}
                className={`${btnGhost} self-end`}>Add redirect</button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
