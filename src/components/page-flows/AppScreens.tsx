"use client";

/**
 * In-page screens (Power Apps style): tabs that switch views inside
 * one section without leaving the page. This is deliberately NOT
 * site navigation — screens link to same-page section anchors or
 * swap the panel below the tab bar; the site nav owns moving
 * between pages.
 *
 * Used by:
 *   - AppScreenBlock (palette "App screens" block): screens from
 *     block.screens, each with heading/body + optional anchor jump.
 *   - CustomModuleBlock: List / Detail / Add screens over live
 *     custom-module records.
 *
 * Keyboard: arrow keys move between tabs (roving tabindex), Home/End
 * jump to first/last, per the ARIA tabs pattern.
 */
import { useId, useRef, useState } from "react";
import {
  resolveAppScreens, type AppScreen,
} from "@/lib/page-flows/app-blocks";
import type { FlowBlockContext } from "./types";

export interface ScreenTab {
  id: string;
  label: string;
}

export function ScreenTabs({
  ctx, tabs, active, onChange, label, children,
}: {
  ctx: FlowBlockContext;
  tabs: ScreenTab[];
  active: string;
  onChange: (id: string) => void;
  label: string;
  children: React.ReactNode;
}) {
  const baseId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === active));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const last = tabs.length - 1;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = activeIndex === last ? 0 : activeIndex + 1;
    else if (e.key === "ArrowLeft") next = activeIndex === 0 ? last : activeIndex - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    if (next == null) return;
    e.preventDefault();
    onChange(tabs[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div>
      <div role="tablist" aria-label={label}
        className="flex flex-wrap gap-2" onKeyDown={onKeyDown}>
        {tabs.map((tab, i) => {
          const selected = tab.id === active;
          return (
            <button key={tab.id} type="button" role="tab"
              id={`${baseId}-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              ref={(el) => { tabRefs.current[i] = el; }}
              onClick={() => onChange(tab.id)}
              className="max-w-full px-4 py-2 text-sm font-semibold break-words transition focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{
                background: selected ? ctx.theme.button : "transparent",
                color: selected ? ctx.theme.buttonText : ctx.theme.text,
                border: `1.5px solid ${selected ? ctx.theme.button : ctx.theme.muted}`,
                borderRadius: 999,
              }}>
              {tab.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`${baseId}-panel-${active}`}
        aria-labelledby={`${baseId}-tab-${active}`} className="mt-5">
        {children}
      </div>
    </div>
  );
}

/** Palette "app-screen" block: screens defined on the block itself. */
export function AppScreenBlock({
  ctx, block,
}: {
  ctx: FlowBlockContext;
  block: Record<string, unknown>;
}) {
  const screens: AppScreen[] = resolveAppScreens(block);
  const [active, setActive] = useState(screens[0]?.id ?? "");
  if (!screens.length) return null;
  const current = screens.find((s) => s.id === active) ?? screens[0];
  const heading = typeof block.heading === "string" && block.heading.trim()
    ? block.heading.trim() : "Explore";
  return (
    <section className="scroll-mt-24 rounded-3xl p-5 shadow-sm sm:p-8"
      style={{ background: ctx.theme.surface }}>
      <h2 className="text-2xl font-bold sm:text-3xl"
        style={{ fontFamily: ctx.theme.headingFont }}>{heading}</h2>
      <div className="mt-5">
        <ScreenTabs ctx={ctx} label={`${heading} screens`}
          tabs={screens.map((s) => ({ id: s.id, label: s.label }))}
          active={current.id} onChange={setActive}>
          <h3 className="text-lg font-bold"
            style={{ fontFamily: ctx.theme.headingFont }}>
            {current.heading}</h3>
          {current.body && (
            <p className="mt-2 max-w-2xl leading-relaxed"
              style={{ color: ctx.theme.muted }}>{current.body}</p>
          )}
          {current.target && (
            <a href={current.target}
              className="mt-4 inline-block max-w-full px-5 py-2.5 font-semibold break-words focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{ background: ctx.theme.button,
                color: ctx.theme.buttonText, borderRadius: ctx.theme.radius }}>
              {current.cta || `Go to ${current.label}`} ↓
            </a>
          )}
        </ScreenTabs>
      </div>
    </section>
  );
}
