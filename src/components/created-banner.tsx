"use client";

/**
 * "Draft created" confirmation on the canvas/builder the user lands in
 * straight after creating a page/form (?created=1). The create -> canvas
 * redirect used to land silently, so users could not tell whether
 * anything was created or that it is still an unpublished draft. When
 * the create came from Urbis, the undo action id rides along
 * (?undo=<actionId>) so Undo stays reachable after the navigation.
 */
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { undoUrbis } from "@/app/dashboard/urbis-actions";

export function CreatedBanner({
  kind,
  undoActionId,
  listHref,
}: {
  kind: "page" | "form";
  undoActionId?: string;
  listHref: string;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "undoing" | "undone" | "error">("idle");
  const [message, setMessage] = useState("");

  if (state === "undone") {
    return (
      <div role="status" className="rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm font-medium text-slate-800">
        Undone — the draft {kind} was removed.{" "}
        <Link href={listHref} className="font-semibold text-emerald-800 underline">
          Back to all {kind}s →
        </Link>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
    >
      <span className="font-semibold">
        ✓ Draft created — this {kind} is not public yet. Review it here, then
        Publish when ready.
      </span>
      {undoActionId && (
        <button
          type="button"
          disabled={state === "undoing"}
          onClick={async () => {
            setState("undoing");
            const r = await undoUrbis(undoActionId);
            if (r.ok) {
              setState("undone");
              router.refresh();
            } else {
              setState("error");
              setMessage(r.message);
            }
          }}
          className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-900 disabled:opacity-50"
        >
          {state === "undoing" ? "Undoing…" : "Undo"}
        </button>
      )}
      {state === "error" && (
        <span role="alert" className="font-medium text-red-700">
          {message}
        </span>
      )}
    </div>
  );
}
