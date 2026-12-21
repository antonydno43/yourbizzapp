"use client";

/**
 * What Urbis can do, grouped by app. Every example prompt is phrased the
 * way the Urbis parser is tested to understand (see tests/urbis-*.test.ts);
 * tapping one fills the prompt box so the user can edit before asking —
 * nothing runs from here. Name-less creates open Urbis's clarify flow,
 * so no example ever creates a record with a made-up name.
 */
import { Icon, type IconName } from "@/components/icons";

interface CapabilityGroup {
  app: string;
  icon: IconName;
  blurb: string;
  examples: { label: string; prompt: string }[];
}

const GROUPS: CapabilityGroup[] = [
  {
    app: "CRM",
    icon: "leads",
    blurb: "Leads, deals, contacts and follow-ups — created, moved and answered in plain words.",
    examples: [
      { label: "How many hot leads?", prompt: "How many hot leads?" },
      { label: "Create a lead — Urbis asks the details", prompt: "Create lead" },
      { label: "Create a deal", prompt: "Create deal" },
    ],
  },
  {
    app: "Pages",
    icon: "globe",
    blurb: "Websites and landing pages composed from your brief, opened straight in the canvas.",
    examples: [
      {
        label: "Create a website for my business with services and prices",
        prompt: "Create a website for my business with services and prices",
      },
      { label: "Create a page", prompt: "Create page" },
    ],
  },
  {
    app: "Forms",
    icon: "edit",
    blurb: "Enquiry, booking and feedback forms with the right fields and consent built in.",
    examples: [
      { label: "Create a form for enquiries", prompt: "Create a form for enquiries" },
      { label: "Create a form", prompt: "Create form" },
    ],
  },
  {
    app: "Books",
    icon: "billing",
    blurb: "Invoices and collections — ask what is overdue, draft a bill, mark one paid.",
    examples: [
      { label: "Show overdue invoices", prompt: "Show overdue invoices" },
      { label: "Create an invoice", prompt: "Create invoice" },
    ],
  },
  {
    app: "Desk",
    icon: "cases",
    blurb: "Support tickets and appointments, raised and booked without leaving the chat.",
    examples: [
      { label: "Create a ticket", prompt: "Create ticket" },
      { label: "Book an appointment", prompt: "Create appointment" },
    ],
  },
  {
    app: "More apps",
    icon: "grid",
    blurb: "Inventory, People, Automation and custom modules — one prompt reaches every app.",
    examples: [
      { label: "Show low stock items", prompt: "Show low stock items" },
      { label: "How many employees do we have?", prompt: "How many employees do we have?" },
      { label: "Create a product", prompt: "Create product" },
    ],
  },
];

export function UrbisCapabilities({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <section aria-label="What Urbis can do" className="anim-rise-2">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-[#1b1c19] sm:text-xl">
            One prompt, every app
          </h2>
          <p className="mt-0.5 text-sm text-[#7d7260]">
            Tap an example to drop it into the prompt box — edit it, then ask.
            Urbis always shows a confirm card before changing anything.
          </p>
        </div>
        <span className="hidden items-center gap-1.5 rounded-full border border-[#e7dfd0] bg-[#fffdf7] px-3 py-1 text-xs font-medium text-[#5d5546] sm:inline-flex">
          <Icon name="shield" className="h-3.5 w-3.5 text-[#176b3a]" />
          Confirm-first · undo included
        </span>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {GROUPS.map((g) => (
          <article
            key={g.app}
            className="group rounded-3xl border border-[#e7dfd0] bg-[#fffdf7] p-4 shadow-[0_1px_2px_rgba(27,28,25,0.04)] transition duration-200 hover:-translate-y-0.5 hover:border-[#b9dfc2] hover:shadow-[0_14px_34px_-16px_rgba(11,56,32,0.35)] sm:p-5"
          >
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0b3820] text-[#ffd964] transition group-hover:bg-[#12572f]">
                <Icon name={g.icon} className="h-[18px] w-[18px]" />
              </span>
              <h3 className="font-bold text-[#1b1c19]">{g.app}</h3>
            </div>
            <p className="mt-2.5 text-[13px] leading-relaxed text-[#7d7260]">{g.blurb}</p>
            <div className="mt-3.5 flex flex-col gap-1.5">
              {g.examples.map((ex) => (
                <button
                  key={ex.prompt}
                  type="button"
                  onClick={() => onPick(ex.prompt)}
                  className="flex items-center justify-between gap-2 rounded-xl bg-[#faf6ec] px-3 py-2 text-left text-[13px] font-medium text-[#2e2a22] ring-1 ring-transparent transition hover:bg-[#eef6ee] hover:text-[#0b3820] hover:ring-[#b9dfc2] active:scale-[0.99]"
                >
                  <span className="min-w-0 truncate">“{ex.label}”</span>
                  <Icon name="arrow" className="h-3.5 w-3.5 shrink-0 text-[#a89a7d] transition group-hover:text-[#176b3a]" />
                </button>
              ))}
            </div>
          </article>
        ))}
      </div>
      <p className="mt-3 px-1 text-xs leading-relaxed text-[#a89a7d]">
        Also: update or delete any record (with a warning card and undo), search
        records, generate custom modules and workflows, and voice input from the
        mic. Edit a field on the confirm card and Urbis remembers your correction.
      </p>
    </section>
  );
}
