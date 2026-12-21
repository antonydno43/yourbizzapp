"use client";

/**
 * Build-project creator (the merged Studio list lives on /dashboard/ai).
 * Same server action and fields as before — brief + type — with a pending
 * state so a tap always shows visible feedback and cannot double-submit.
 */
import { useState } from "react";
import { useFormStatus } from "react-dom";
import { AutoGrowTextarea } from "@/components/auto-grow-textarea";
import { Icon } from "@/components/icons";
import { PROJECT_TYPES } from "@/lib/studio/types";

const TYPE_LABELS: Record<string, string> = {
  website: "Website",
  form: "Form",
  custom_app: "Custom app",
  workflow: "Workflow",
  dashboard: "Dashboard",
  mixed: "Mixed",
};

function CreateButton() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="inline-flex items-center gap-2 rounded-full bg-[#0b3820] px-5 py-2.5 text-sm font-bold text-[#ffd964] shadow-[0_12px_28px_-12px_rgba(11,56,32,0.8)] transition hover:bg-[#12572f] active:scale-[0.98] disabled:cursor-wait disabled:opacity-70"
    >
      {pending ? (
        <>
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#ffd964]/40 border-t-[#ffd964]" aria-hidden />
          Creating project…
        </>
      ) : (
        <>
          <Icon name="plus" className="h-4 w-4" /> Create project
        </>
      )}
    </button>
  );
}

export function ProjectCreateForm({
  action,
}: {
  action: (formData: FormData) => Promise<void>;
}) {
  const [type, setType] = useState("");
  return (
    <form
      action={action}
      className="rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 shadow-[0_16px_40px_-28px_rgba(11,56,32,0.5)] sm:p-5"
    >
      <label htmlFor="project-brief" className="text-sm font-bold text-[#1b1c19]">
        Build project — saved with history &amp; versions
      </label>
      <p className="mt-1 text-[13px] leading-relaxed text-[#7d7260]">
        Describe a website, form or app. Unlike Quick ask above, this keeps the
        brief, chat and every version so you can plan, build, review and
        publish step by step.
      </p>
      <div className="mt-3 flex items-start rounded-2xl border border-[#e7dfd0] bg-white px-3 py-1 transition focus-within:border-[#176b3a] focus-within:ring-4 focus-within:ring-[#ffd964]/50">
        <AutoGrowTextarea
          name="brief"
          required
          ariaLabel="Build project brief"
          placeholder="e.g. Website for my salon with services, prices and online booking"
          className="px-1 py-2.5 text-[15px] leading-relaxed text-[#1b1c19] outline-none placeholder:text-[#a89a7d]"
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Project type">
        {["", ...PROJECT_TYPES].map((t) => (
          <label
            key={t || "auto"}
            className={`cursor-pointer rounded-full px-3 py-1.5 text-[13px] font-medium transition focus-within:ring-2 focus-within:ring-[#176b3a] focus-within:ring-offset-1 active:scale-[0.98] ${
              type === t
                ? "bg-[#0b3820] text-[#ffd964]"
                : "border border-[#e7dfd0] bg-[#faf6ec] text-[#5d5546] hover:border-[#176b3a] hover:text-[#0b3820]"
            }`}
          >
            <input
              type="radio"
              name="type"
              value={t}
              checked={type === t}
              onChange={() => setType(t)}
              className="sr-only"
            />
            {t === "" ? "Auto-detect type" : TYPE_LABELS[t] ?? t.replace("_", " ")}
          </label>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <CreateButton />
        <span className="text-xs leading-relaxed text-[#a89a7d]">
          Creates the project and opens it — then generate a plan, review it,
          build the draft and publish. Enter creates · Shift+Enter new line.
        </span>
      </div>
    </form>
  );
}
