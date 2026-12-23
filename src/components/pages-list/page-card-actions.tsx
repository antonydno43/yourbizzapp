"use client";

/**
 * Page-card actions with hierarchy: Edit is primary; Preview / View
 * live / Publish are secondary; Duplicate and Delete live in an
 * overflow (more-actions) menu. Delete asks for confirmation naming the page
 * (soft-delete, restorable from Recently deleted). Every action shows
 * a pending state while its server action runs.
 */
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { togglePublish, duplicatePage, deletePage } from "@/app/dashboard/pages/actions";
import { Icon } from "@/components/icons";

const btn = "inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 transition hover:border-emerald-700 hover:text-emerald-900 disabled:opacity-50";
const menuItem = "flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium transition hover:bg-emerald-50 disabled:opacity-50";

export function PageCardActions({ id, title, isPublished, publicPath, canEdit = true }: {
  id: string; title: string; isPublished: boolean; publicPath: string;
  /** Non-managers (rep/viewer) get view/preview only — no edit actions. */
  canEdit?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, startTransition] = useTransition();
  const [busyAction, setBusyAction] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) { setMenu(false); setConfirmDelete(false); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setMenu(false); setConfirmDelete(false); }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const run = (label: string, action: (fd: FormData) => Promise<void>, fields: Record<string, string> = {}) => {
    setBusyAction(label);
    const fd = new FormData();
    fd.set("id", id);
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    startTransition(async () => { await action(fd); });
  };

  return (
    <div className="relative mt-4 flex flex-wrap items-center gap-2 text-sm">
      <Link href={`/dashboard/pages/${id}`}
        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-900 px-4 py-1.5 font-semibold text-yellow-200">
        <Icon name={canEdit ? "edit" : "eye"} className="h-4 w-4" />{canEdit ? "Edit" : "Open"}</Link>
      <a href={`/dashboard/pages/${id}/preview`} target="_blank" rel="noreferrer" className={btn}
        title="Private preview — only your workspace can see it, works before publishing">
        <Icon name="eye" className="h-4 w-4" />Preview</a>
      {isPublished && (
        <a href={publicPath} target="_blank" rel="noreferrer" className={btn}>
          <Icon name="external" className="h-4 w-4" />View live</a>
      )}
      {canEdit && (<>
      <button type="button" disabled={pending} className={btn}
        onClick={() => run("publish", togglePublish, { publish: isPublished ? "0" : "1" })}>
        <Icon name="globe" className="h-4 w-4" />
        {pending && busyAction === "publish"
          ? (isPublished ? "Unpublishing…" : "Publishing…")
          : (isPublished ? "Unpublish" : "Publish")}
      </button>
      <div ref={rootRef} className="relative ml-auto">
        <button type="button" aria-haspopup="menu" aria-expanded={menu}
          aria-label={`More actions for ${title}`} disabled={pending}
          onClick={() => { setMenu(!menu); setConfirmDelete(false); }}
          className={`${btn} px-2.5`}><Icon name="more" className="h-5 w-5" strokeWidth={2.4} /></button>
        {menu && (
          <div role="menu" aria-label={`Actions for ${title}`}
            className="absolute bottom-full right-0 z-40 mb-2 w-64 max-w-[calc(100vw-3rem)] rounded-2xl border border-[#e7dfd0] bg-[#fffdf7] p-1.5 shadow-2xl">
            {!confirmDelete ? (
              <>
                <button type="button" role="menuitem" disabled={pending} className={menuItem}
                  onClick={() => run("duplicate", duplicatePage)}>
                  <Icon name="copy" className="h-4 w-4" />
                  {pending && busyAction === "duplicate" ? "Duplicating…" : "Duplicate page"}
                </button>
                <button type="button" role="menuitem" disabled={pending}
                  className={`${menuItem} text-red-700 hover:bg-red-50`}
                  onClick={() => setConfirmDelete(true)}>
                  <Icon name="trash" className="h-4 w-4" />Delete page…
                </button>
              </>
            ) : (
              <div className="p-2.5">
                <p className="text-sm break-words text-slate-800">
                  Delete <b>“{title}”</b>? {isPublished && "It will come off the live site. "}
                  You can restore it from Recently deleted.
                </p>
                <div className="mt-3 flex gap-2">
                  <button type="button" disabled={pending}
                    className="rounded-lg bg-red-700 px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                    onClick={() => run("delete", deletePage)}>
                    {pending && busyAction === "delete" ? "Deleting…" : "Delete"}
                  </button>
                  <button type="button" disabled={pending} className={btn}
                    onClick={() => setConfirmDelete(false)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      </>)}
    </div>
  );
}
