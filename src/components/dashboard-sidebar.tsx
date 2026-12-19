"use client";

/**
 * Dashboard sidebar. On the Pages builder route (/dashboard/pages/<id>) it
 * collapses to an icon rail so the canvas gets the full width; hovering or
 * focusing the rail expands it as an overlay (labels shown) over the
 * reserved 72px column, so the canvas never reflows. Every other route
 * keeps the full labelled sidebar. Mobile keeps its own header/nav
 * (rendered by the layout) — this aside is md+ only, as before.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/brand";
import { Icon, type IconName } from "@/components/icons";
import { OrgSwitcher } from "@/components/org-switcher";
import { SignOutButton } from "@/components/signout-button";
import type { UserOrg } from "@/lib/org";

export interface SidebarNavItem { href: string; label: string; icon: IconName }
export interface SidebarNavSection { title: string; items: SidebarNavItem[] }

const BUILDER_ROUTE = /^\/dashboard\/pages\/[^/]+\/?$/;

export function useIsBuilderRoute() {
  return BUILDER_ROUTE.test(usePathname() ?? "");
}

/** Content column: tighter padding in the builder so the canvas is full width. */
export function DashboardContent({ topBar, children }: {
  topBar: React.ReactNode; children: React.ReactNode;
}) {
  const builder = useIsBuilderRoute();
  return (
    <div className="flex min-w-0 flex-1 flex-col md:h-full md:overflow-y-auto">
      {topBar}
      <main id="main-content"
        className={`min-w-0 flex-1 bg-[#faf6ec] ${builder ? "p-3 sm:p-4" : "p-4 sm:p-6 lg:p-8"}`}>
        {children}
      </main>
    </div>
  );
}

export function DashboardSidebar({ sections, orgs, activeId, activeOrgName, unreadCount,
  planName, trialLeft, role, userName, userEmail }: {
  sections: SidebarNavSection[];
  orgs: UserOrg[];
  activeId: string;
  activeOrgName: string;
  unreadCount: number;
  planName: string;
  trialLeft: number;
  role: string;
  userName: string;
  userEmail: string;
}) {
  const pathname = usePathname() ?? "";
  const rail = BUILDER_ROUTE.test(pathname);
  // Builder rail expands on hover/focus as an overlay; `compact` is the
  // only state that hides labels. Reset when navigating away/back.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [pathname]);
  // Hover intent: only expand after the pointer rests on the rail for
  // ~150ms, so sweeping past it to the canvas does not flash the full
  // sidebar open. Leaving cancels a pending expand; Esc collapses.
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHover = () => {
    if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
  };
  useEffect(() => cancelHover, []);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  const compact = rail && !expanded;
  const isActive = (href: string) =>
    // One AI: build-project detail pages live under /dashboard/studio/<id>
    // but belong to Urbis AI in the nav.
    href === "/dashboard/ai"
      ? pathname === href || pathname.startsWith(`${href}/`) ||
        pathname === "/dashboard/studio" || pathname.startsWith("/dashboard/studio/")
      : href === "/dashboard"
        ? pathname === href
        : pathname === href || pathname.startsWith(`${href}/`);
  const planLabel = `${planName} plan${trialLeft > 0 ? ` · trial ${trialLeft}d` : ""}`;

  return (
    <div className={`relative hidden shrink-0 md:block ${rail ? "w-[72px]" : "w-64"}`}>
    <aside aria-label="YourBizz sidebar"
      onMouseEnter={() => {
        if (!rail || expanded) return;
        cancelHover();
        hoverTimer.current = setTimeout(() => setExpanded(true), 150);
      }}
      onMouseLeave={() => { cancelHover(); setExpanded(false); }}
      onFocus={() => { if (rail) setExpanded(true); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false); }}
      className={`flex h-full flex-col border-r border-[#e7dfd0] bg-[#fffdf7] transition-[width] duration-200 ${
        rail
          ? `absolute inset-y-0 left-0 z-40 ${expanded ? "w-64 shadow-2xl" : "w-[72px]"}`
          : "w-64"}`}>
      <div className={`flex h-16 items-center border-b border-slate-200 ${compact ? "justify-center px-2" : "px-5"}`}>
        {compact ? (
          <div className="w-9 overflow-hidden [&_a>span:first-child]:shrink-0" title="YourBizz"><Logo /></div>
        ) : <Logo />}
      </div>

      {compact ? (
        <div className="flex justify-center border-b border-slate-100 py-3">
          <span title={`Workspace: ${activeOrgName}`}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-900 text-sm font-bold text-yellow-200">
            {(activeOrgName.trim()[0] ?? "W").toUpperCase()}
          </span>
        </div>
      ) : (
        <OrgSwitcher orgs={orgs} activeId={activeId} />
      )}

      <div className={`flex items-center gap-2 pt-3 ${compact ? "flex-col px-2" : "px-3"}`}>
        {compact ? (
          <Link href="/dashboard/search" title="Search everything" aria-label="Search everything"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
            <Icon name="search" className="h-5 w-5" />
          </Link>
        ) : (
          <form action="/dashboard/search" method="get" className="relative flex-1">
            <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input name="q" placeholder="Search everything…" aria-label="Search everything"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20" />
          </form>
        )}
        <Link href="/dashboard/notifications" title="Notifications"
          aria-label={`Notifications${unreadCount ? ` (${unreadCount} unread)` : ""}`}
          className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
          <Icon name="bell" className="h-5 w-5" />
          {!!unreadCount && (
            <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Link>
      </div>

      <nav className={`flex-1 overflow-y-auto ${compact ? "p-2" : "p-3"}`} aria-label="YourBizz apps">
        {sections.map((section) => (
          <div key={section.title} className={compact ? "mb-2 border-b border-slate-100 pb-2 last:border-0" : "mb-4"}>
            {!compact && (
              <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-widest text-slate-400">
                {section.title}
              </p>
            )}
            <div className="space-y-0.5">
              {section.items.map((item) => (
                <Link key={item.href} href={item.href}
                  title={compact ? item.label : undefined}
                  aria-label={compact ? item.label : undefined}
                  aria-current={isActive(item.href) ? "page" : undefined}
                  className={`flex items-center rounded-lg text-sm font-medium transition ${
                    compact ? "justify-center px-0 py-2.5" : "gap-3 px-3 py-2"
                  } ${isActive(item.href)
                    ? "bg-emerald-900 text-yellow-200"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`}>
                  <Icon name={item.icon} className="h-5 w-5 shrink-0" />
                  {!compact && item.label}
                </Link>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className={`border-t border-slate-200 ${compact ? "p-2" : "p-3"}`}>
        {compact ? (
          <div className="flex flex-col items-center gap-2">
            {["owner", "admin"].includes(role) ? (
              <Link href="/dashboard/billing" title={planLabel} aria-label={planLabel}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100">
                <Icon name="billing" className="h-5 w-5" />
              </Link>
            ) : (
              <span title={planLabel}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700">
                <Icon name="billing" className="h-5 w-5" />
              </span>
            )}
            <span title={`${userName} · ${userEmail}`}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-200 text-xs font-bold text-slate-700">
              {(userName.trim()[0] ?? "T").toUpperCase()}
            </span>
            <div title="Sign out"
              className="w-full [&_button]:justify-center [&_button]:px-0 [&_button]:text-[0px] [&_button]:after:text-base [&_button]:after:content-['⏻']">
              <SignOutButton />
            </div>
          </div>
        ) : (
          <>
            {["owner", "admin"].includes(role) ? (
              <Link href="/dashboard/billing"
                className="mb-2 flex items-center justify-between rounded-xl bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                <span>{planLabel}</span>
                <span aria-hidden="true">→</span>
              </Link>
            ) : (
              <div className="mb-2 flex items-center justify-between rounded-xl bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-700">
                <span>{planLabel}</span>
              </div>
            )}
            <div className="mb-2 px-3 py-1">
              <p className="truncate text-sm font-semibold text-slate-900">{userName}</p>
              <p className="truncate text-xs text-slate-500">{userEmail}</p>
            </div>
            <SignOutButton />
          </>
        )}
      </div>
    </aside>
    </div>
  );
}
