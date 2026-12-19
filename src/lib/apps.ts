import type { IconName } from "@/components/icons";

/**
 * The YourBizz suite — our own business apps under one login and one
 * workspace, modelled on the jobs small companies buy Zoho One for:
 * sell, bill, support, market, and run the team. One shared customer
 * record flows through every app.
 */

export interface SuiteApp {
  id: string;
  name: string;
  tagline: string;
  href: string;
  icon: IconName;
  group: "Sales" | "Finance" | "Service" | "Marketing" | "Operations" | "Team";
  tone: string;
}

export const SUITE_APPS: SuiteApp[] = [
  { id: "crm", name: "CRM", tagline: "Multiple pipelines, stage gating, cadences & forecast", href: "/dashboard/leads", icon: "leads", group: "Sales", tone: "bg-indigo-600" },
  { id: "quotes", name: "Quotes", tagline: "Proposals with line items, ready to accept", href: "/dashboard/quotes", icon: "quotes", group: "Sales", tone: "bg-violet-600" },
  { id: "forms", name: "Forms", tagline: "40 field types, conditional logic, draft/publish & CRM mapping", href: "/dashboard/forms", icon: "edit", group: "Sales", tone: "bg-cyan-600" },
  { id: "books", name: "Books", tagline: "GST invoices, vendor bills, TDS & GSTR-3B summary", href: "/dashboard/books", icon: "billing", group: "Finance", tone: "bg-emerald-600" },
  { id: "inventory", name: "Inventory", tagline: "Multi-warehouse stock, purchase receives & barcode labels", href: "/dashboard/inventory", icon: "products", group: "Finance", tone: "bg-teal-600" },
  { id: "desk", name: "Desk", tagline: "SLA policies, macros, agent workspace & help center", href: "/dashboard/cases", icon: "cases", group: "Service", tone: "bg-rose-600" },
  { id: "whatsapp", name: "WhatsApp", tagline: "Shared team inbox, broadcasts & keyword auto-replies", href: "/dashboard/whatsapp", icon: "whatsapp", group: "Service", tone: "bg-green-600" },
  { id: "campaigns", name: "Campaigns", tagline: "Block builder, segments & real A/B split sends", href: "/dashboard/campaigns", icon: "campaigns", group: "Marketing", tone: "bg-amber-600" },
  { id: "automation", name: "Automation", tagline: "Multi-step flows with filters, delays & webhook triggers", href: "/dashboard/automation", icon: "automation", group: "Operations", tone: "bg-fuchsia-600" },
  { id: "projects", name: "Projects", tagline: "Templates, dependency gates, Gantt & timesheet approvals", href: "/dashboard/projects", icon: "kanban", group: "Operations", tone: "bg-blue-600" },
  { id: "analytics", name: "Analytics", tagline: "Saved KPI dashboards, targets, funnel & pivot tables", href: "/dashboard/reports", icon: "reports", group: "Operations", tone: "bg-sky-600" },
  { id: "people", name: "People", tagline: "India payroll PF/ESI/PT/TDS, payslips & shift roster", href: "/dashboard/people", icon: "team", group: "Team", tone: "bg-orange-600" },
  { id: "pos", name: "POS", tagline: "Tables, KOT, split bill, khata & day-end Z report", href: "/dashboard/pos", icon: "billing", group: "Finance", tone: "bg-lime-600" },
  { id: "verticals", name: "Verticals", tagline: "Education, real estate, manufacturing, logistics", href: "/dashboard/verticals", icon: "products", group: "Operations", tone: "bg-purple-600" },
  { id: "wiki", name: "Team Wiki", tagline: "SOPs and internal playbooks", href: "/dashboard/help-internal", icon: "edit", group: "Team", tone: "bg-slate-600" },
  { id: "urbis", name: "Urbis AI", tagline: "Plain-English commands with confirm cards & undo — no API cost", href: "/dashboard/ai", icon: "ai", group: "Operations", tone: "bg-indigo-600" },
  { id: "pages", name: "Pages", tagline: "Build & publish business pages wired into Forms, CRM & Inventory", href: "/dashboard/pages", icon: "edit", group: "Marketing", tone: "bg-cyan-600" },
];

export const APP_GROUPS = ["Sales", "Finance", "Service", "Marketing", "Operations", "Team"] as const;
