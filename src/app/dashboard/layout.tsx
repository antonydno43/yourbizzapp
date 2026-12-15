import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, getUserOrgs } from "@/lib/org";
import { planById, trialDaysLeft } from "@/lib/plans";
import { Logo } from "@/components/brand";
import { Icon, type IconName } from "@/components/icons";
import { SignOutButton } from "@/components/signout-button";
import { OrgSwitcher } from "@/components/org-switcher";

interface NavItem {
  href: string;
  label: string;
  icon: IconName;
}

const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: "Home",
    items: [
      { href: "/dashboard", label: "Overview", icon: "dashboard" },
      { href: "/dashboard/apps", label: "All apps", icon: "grid" },
    ],
  },
  {
    title: "CRM",
    items: [
      { href: "/dashboard/leads", label: "Leads", icon: "leads" },
      { href: "/dashboard/contacts", label: "Contacts", icon: "contacts" },
      { href: "/dashboard/accounts", label: "Accounts", icon: "accounts" },
      { href: "/dashboard/deals", label: "Deals", icon: "deals" },
      { href: "/dashboard/activities", label: "Activities", icon: "activities" },
      { href: "/dashboard/tasks", label: "Tasks", icon: "tasks" },
      { href: "/dashboard/quotes", label: "Quotes", icon: "quotes" },
      { href: "/dashboard/forms", label: "Forms", icon: "edit" },
    ],
  },
  {
    title: "Finance",
    items: [
      { href: "/dashboard/books", label: "Books", icon: "billing" },
      { href: "/dashboard/inventory", label: "Inventory", icon: "products" },
      { href: "/dashboard/products", label: "Products", icon: "products" },
    ],
  },
  {
    title: "Service & marketing",
    items: [
      { href: "/dashboard/cases", label: "Desk", icon: "cases" },
      { href: "/dashboard/whatsapp", label: "WhatsApp", icon: "whatsapp" },
      { href: "/dashboard/campaigns", label: "Campaigns", icon: "campaigns" },
    ],
  },
  {
    title: "Operations",
    items: [
      { href: "/dashboard/projects", label: "Projects", icon: "kanban" },
      { href: "/dashboard/people", label: "People", icon: "team" },
      { href: "/dashboard/automation", label: "Automation", icon: "automation" },
      { href: "/dashboard/ai", label: "Intelligence", icon: "ai" },
      { href: "/dashboard/reports", label: "Analytics", icon: "reports" },
    ],
  },
  {
    title: "Workspace",
    items: [
      { href: "/dashboard/team", label: "Team & invites", icon: "users" },
      { href: "/dashboard/settings", label: "Settings", icon: "settings" },
      { href: "/dashboard/billing", label: "Billing", icon: "billing" },
    ],
  },
];

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const org = await getOrgContext();
  if (!org) redirect("/onboarding");
  const orgs = await getUserOrgs();

  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .maybeSingle();

  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      if (item.href === "/dashboard/billing" && !["owner", "admin"].includes(org.role)) return false;
      if (item.href === "/dashboard/team" && org.role === "viewer") return false;
      return true;
    }),
  })).filter((section) => section.items.length > 0);
  const flatNav = visibleSections.flatMap((s) => s.items);

  const plan = planById(org.effectivePlan);
  const trialLeft = org.plan === "free" ? trialDaysLeft(org.trialEndsAt) : 0;

  return (
    <div className="flex min-h-full">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-5">
          <Logo />
        </div>
        <OrgSwitcher orgs={orgs} activeId={org.orgId} />
        <nav className="flex-1 overflow-y-auto p-3" aria-label="YourBizz apps">
          {visibleSections.map((section) => (
            <div key={section.title} className="mb-4">
              <p className="px-3 pb-1.5 text-[11px] font-bold uppercase tracking-widest text-slate-400">
                {section.title}
              </p>
              <div className="space-y-0.5">
                {section.items.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                  >
                    <Icon name={item.icon} className="h-5 w-5 shrink-0" />
                    {item.label}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-3">
          <Link
            href="/dashboard/billing"
            className="mb-2 flex items-center justify-between rounded-xl bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            <span>{plan.name} plan{trialLeft > 0 ? ` · trial ${trialLeft}d` : ""}</span>
            <span aria-hidden="true">→</span>
          </Link>
          <div className="mb-2 px-3 py-1">
            <p className="truncate text-sm font-semibold text-slate-900">
              {profile?.full_name ?? "Teammate"}
            </p>
            <p className="truncate text-xs text-slate-500">{user.email}</p>
          </div>
          <SignOutButton />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 md:hidden">
          <Logo />
          <Link
            href="/dashboard/apps"
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
          >
            All apps
          </Link>
        </header>
        <nav className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 md:hidden" aria-label="YourBizz apps">
          {flatNav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        {trialLeft > 0 && (
          <div className="border-b border-emerald-100 bg-emerald-50 px-4 py-2.5 text-center text-xs font-medium text-emerald-800 sm:text-sm">
            You are on the free Growth trial — {trialLeft} day{trialLeft === 1 ? "" : "s"} left.{" "}
            <Link href="/dashboard/billing" className="font-bold underline">
              Choose a plan
            </Link>{" "}
            to keep every app unlocked.
          </div>
        )}
        <main className="min-w-0 flex-1 bg-slate-50 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
