import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext, getUserOrgs } from "@/lib/org";
import { planById, trialDaysLeft } from "@/lib/plans";
import { Logo } from "@/components/brand";
import { Icon, type IconName } from "@/components/icons";
import { SignOutButton } from "@/components/signout-button";
import { OrgSwitcher } from "@/components/org-switcher";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { ErrorReporter } from "@/components/error-reporter";
import { CommandPalette } from "@/components/command-palette";
import { UrbisFloating } from "@/components/urbis";
import { LoginPing } from "@/components/login-ping";
import { QuickAdd } from "@/components/quick-add";
import { cookies } from "next/headers";

const HINDI_LABELS: Record<string, string> = {
  "/dashboard": "अवलोकन",
  "/dashboard/apps": "सभी ऐप्स",
  "/dashboard/leads": "लीड्स",
  "/dashboard/contacts": "संपर्क",
  "/dashboard/accounts": "खाते",
  "/dashboard/deals": "डील्स",
  "/dashboard/activities": "गतिविधियाँ",
  "/dashboard/tasks": "कार्य",
  "/dashboard/calendar": "कैलेंडर",
  "/dashboard/approvals": "अनुमोदन",
  "/dashboard/quotes": "कोटेशन",
  "/dashboard/forms": "फ़ॉर्म",
  "/dashboard/import": "आयात / निर्यात",
  "/dashboard/books": "खाता-बही",
  "/dashboard/inventory": "इन्वेंटरी",
  "/dashboard/products": "उत्पाद",
  "/dashboard/cases": "सहायता डेस्क",
  "/dashboard/whatsapp": "व्हाट्सएप",
  "/dashboard/campaigns": "अभियान",
  "/dashboard/sequences": "ईमेल क्रम",
  "/dashboard/projects": "परियोजनाएँ",
  "/dashboard/people": "कर्मचारी",
  "/dashboard/automation": "स्वचालन",
  "/dashboard/ai": "बुद्धिमत्ता",
  "/dashboard/reports": "विश्लेषण",
  "/dashboard/team": "टीम और निमंत्रण",
  "/dashboard/settings": "सेटिंग्स",
  "/dashboard/billing": "बिलिंग",
};

const TAMIL_LABELS: Record<string, string> = {
  "/dashboard": "மேலோட்டம்", "/dashboard/apps": "அனைத்து செயலிகள்",
  "/dashboard/leads": "லீட்கள்", "/dashboard/contacts": "தொடர்புகள்",
  "/dashboard/accounts": "கணக்குகள்", "/dashboard/deals": "ஒப்பந்தங்கள்",
  "/dashboard/tasks": "பணிகள்", "/dashboard/calendar": "நாட்காட்டி",
  "/dashboard/books": "கணக்கு புத்தகம்", "/dashboard/inventory": "சரக்கு",
  "/dashboard/cases": "உதவி மையம்", "/dashboard/projects": "திட்டங்கள்",
  "/dashboard/people": "பணியாளர்கள்", "/dashboard/settings": "அமைப்புகள்",
  "/dashboard/billing": "கட்டணம்", "/dashboard/team": "குழு",
};
const TELUGU_LABELS: Record<string, string> = {
  "/dashboard": "అవలోకనం", "/dashboard/apps": "అన్ని యాప్‌లు",
  "/dashboard/leads": "లీడ్స్", "/dashboard/contacts": "సంప్రదింపులు",
  "/dashboard/accounts": "ఖాతాలు", "/dashboard/deals": "డీల్స్",
  "/dashboard/tasks": "పనులు", "/dashboard/calendar": "క్యాలెండర్",
  "/dashboard/books": "ఖాతా పుస్తకం", "/dashboard/inventory": "ఇన్వెంటరీ",
  "/dashboard/cases": "సహాయ కేంద్రం", "/dashboard/projects": "ప్రాజెక్టులు",
  "/dashboard/people": "ఉద్యోగులు", "/dashboard/settings": "సెట్టింగ్‌లు",
  "/dashboard/billing": "బిల్లింగ్", "/dashboard/team": "బృందం",
};
const MARATHI_LABELS: Record<string, string> = {
  "/dashboard": "आढावा", "/dashboard/apps": "सर्व अॅप्स",
  "/dashboard/leads": "लीड्स", "/dashboard/contacts": "संपर्क",
  "/dashboard/accounts": "खाती", "/dashboard/deals": "डील्स",
  "/dashboard/tasks": "कामे", "/dashboard/calendar": "दिनदर्शिका",
  "/dashboard/books": "खातेवही", "/dashboard/inventory": "साठा",
  "/dashboard/cases": "मदत केंद्र", "/dashboard/projects": "प्रकल्प",
  "/dashboard/people": "कर्मचारी", "/dashboard/settings": "सेटिंग्ज",
  "/dashboard/billing": "बिलिंग", "/dashboard/team": "संघ",
};
const LOCALE_LABELS: Record<string, Record<string, string>> = {
  hi: HINDI_LABELS, ta: TAMIL_LABELS, te: TELUGU_LABELS, mr: MARATHI_LABELS,
};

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
      { href: "/dashboard/deals/pipelines", label: "Pipelines & rules", icon: "kanban" },
      { href: "/dashboard/modules", label: "Custom modules", icon: "grid" },
      { href: "/dashboard/activities", label: "Activities", icon: "activities" },
      { href: "/dashboard/tasks", label: "Tasks", icon: "tasks" },
      { href: "/dashboard/calendar", label: "Calendar", icon: "activities" },
      { href: "/dashboard/approvals", label: "Approvals", icon: "tasks" },
      { href: "/dashboard/templates", label: "Templates", icon: "edit" },
      { href: "/dashboard/setup", label: "Go-live setup", icon: "check" },
      { href: "/dashboard/quotes", label: "Quotes", icon: "quotes" },
      { href: "/dashboard/forms", label: "Forms", icon: "edit" },
      { href: "/dashboard/import", label: "Import / Export", icon: "upload" },
    ],
  },
  {
    title: "Finance",
    items: [
      { href: "/dashboard/books", label: "Books", icon: "billing" },
      { href: "/dashboard/inventory", label: "Inventory", icon: "products" },
      { href: "/dashboard/pos", label: "POS", icon: "billing" },
    ],
  },
  {
    title: "Service & marketing",
    items: [
      { href: "/dashboard/cases", label: "Desk", icon: "cases" },
      { href: "/dashboard/cases/settings", label: "Desk settings", icon: "check" },
      { href: "/dashboard/whatsapp", label: "WhatsApp", icon: "whatsapp" },
      { href: "/dashboard/campaigns", label: "Campaigns", icon: "campaigns" },
      { href: "/dashboard/sequences", label: "Cadences", icon: "email" },
    ],
  },
  {
    title: "Operations",
    items: [
      { href: "/dashboard/projects", label: "Projects", icon: "kanban" },
      { href: "/dashboard/people", label: "People", icon: "team" },
      { href: "/dashboard/automation", label: "Automation", icon: "automation" },
      { href: "/dashboard/ai", label: "Urbis AI", icon: "ai" },
      { href: "/dashboard/pages", label: "Pages", icon: "edit" },
      { href: "/dashboard/reports", label: "Analytics", icon: "reports" },
      { href: "/dashboard/verticals", label: "Verticals", icon: "grid" },
      { href: "/dashboard/help-internal", label: "Team Wiki", icon: "edit" },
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
  const [orgs, { count: unreadCount }, { data: profile }] = await Promise.all([
    getUserOrgs(),
    supabase.from("notifications").select("id", { count: "exact", head: true })
      .eq("org_id", org.orgId).eq("profile_id", user.id).eq("is_read", false),
    supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
  ]);

  const locale = (await cookies()).get("yourbizz_locale")?.value;
  // Custom-role module access: hide nav for apps set to "none".
  // Owners/admins always keep full access (no lockout).
  const APP_BY_HREF: Record<string, string> = {
    "/dashboard/leads": "crm", "/dashboard/contacts": "crm", "/dashboard/accounts": "crm",
    "/dashboard/deals": "crm", "/dashboard/deals/pipelines": "crm", "/dashboard/modules": "crm",
    "/dashboard/activities": "crm", "/dashboard/tasks": "crm", "/dashboard/calendar": "crm",
    "/dashboard/quotes": "crm", "/dashboard/forms": "marketing", "/dashboard/import": "crm",
    "/dashboard/books": "books", "/dashboard/inventory": "inventory",
    "/dashboard/cases": "desk", "/dashboard/cases/settings": "desk",
    "/dashboard/whatsapp": "marketing", "/dashboard/campaigns": "marketing",
    "/dashboard/sequences": "marketing", "/dashboard/projects": "projects",
    "/dashboard/people": "people", "/dashboard/reports": "analytics", "/dashboard/ai": "analytics", "/dashboard/pages": "marketing",
  };
  const customPerms = ["owner", "admin"].includes(org.role) ? null : org.customPermissions;
  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items
      .map((item) => {
        const dict = locale ? LOCALE_LABELS[locale] : undefined;
        return dict && dict[item.href] ? { ...item, label: dict[item.href] } : item;
      })
      .filter((item) => {
      if (item.href === "/dashboard/billing" && !["owner", "admin"].includes(org.role)) return false;
      if (item.href === "/dashboard/team" && org.role === "viewer") return false;
      const app = APP_BY_HREF[item.href];
      if (customPerms && app && customPerms[app] === "none") return false;
        return true;
      }),
  })).filter((section) => section.items.length > 0);
  const flatNav = visibleSections.flatMap((s) => s.items);

  const plan = planById(org.effectivePlan);
  const trialLeft = org.plan === "free" ? trialDaysLeft(org.trialEndsAt) : 0;

  return (
    <div className="flex min-h-dvh md:h-dvh md:overflow-hidden">
      <a href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-indigo-600 focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white">
        Skip to content
      </a>
      <KeyboardShortcuts />
      <CommandPalette />
      <UrbisFloating />
      <LoginPing />
      <QuickAdd />
      <ErrorReporter />
      <aside className="hidden h-full w-64 shrink-0 flex-col border-r border-[#e7dfd0] bg-[#fffdf7] md:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-5">
          <Logo />
        </div>
        <OrgSwitcher orgs={orgs} activeId={org.orgId} />
        <div className="flex items-center gap-2 px-3 pt-3">
          <form action="/dashboard/search" method="get" className="relative flex-1">
            <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              name="q"
              placeholder="Search everything…"
              aria-label="Search everything"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
            />
          </form>
          <Link
            href="/dashboard/notifications"
            aria-label={`Notifications${unreadCount ? ` (${unreadCount} unread)` : ""}`}
            className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
          >
            <Icon name="bell" className="h-5 w-5" />
            {!!unreadCount && (
              <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
          </Link>
        </div>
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
          {["owner", "admin"].includes(org.role) ? (
            <Link
              href="/dashboard/billing"
              className="mb-2 flex items-center justify-between rounded-xl bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <span>{plan.name} plan{trialLeft > 0 ? ` · trial ${trialLeft}d` : ""}</span>
              <span aria-hidden="true">→</span>
            </Link>
          ) : (
            <div className="mb-2 flex items-center justify-between rounded-xl bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-700">
              <span>{plan.name} plan{trialLeft > 0 ? ` · trial ${trialLeft}d` : ""}</span>
            </div>
          )}
          <div className="mb-2 px-3 py-1">
            <p className="truncate text-sm font-semibold text-slate-900">
              {profile?.full_name ?? "Teammate"}
            </p>
            <p className="truncate text-xs text-slate-500">{user.email}</p>
          </div>
          <SignOutButton />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col md:h-full md:overflow-y-auto">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 md:hidden">
          <Logo />
          <div className="flex items-center gap-2">
            <Link href="/dashboard/search" aria-label="Search" className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600">
              <Icon name="search" className="h-5 w-5" />
            </Link>
            <Link href="/dashboard/notifications" aria-label="Notifications" className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600">
              <Icon name="bell" className="h-5 w-5" />
              {!!unreadCount && (
                <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </Link>
            <Link
              href="/dashboard/apps"
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
            >
              All apps
            </Link>
          </div>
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
            {["owner", "admin"].includes(org.role) ? (
              <><Link href="/dashboard/billing" className="font-bold underline">
                Choose a plan
              </Link>{" "}to keep every app unlocked.</>
            ) : (
              <>Ask your workspace owner to choose a plan to keep every app unlocked.</>
            )}
          </div>
        )}
        <main id="main-content" className="min-w-0 flex-1 bg-[#faf6ec] p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
