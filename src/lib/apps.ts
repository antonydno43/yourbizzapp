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
  { id: "crm", name: "CRM", tagline: "Leads, contacts, accounts & deals pipeline", href: "/dashboard/leads", icon: "leads", group: "Sales", tone: "bg-indigo-600" },
  { id: "quotes", name: "Quotes", tagline: "Proposals with line items, ready to accept", href: "/dashboard/quotes", icon: "quotes", group: "Sales", tone: "bg-violet-600" },
  { id: "forms", name: "Forms", tagline: "Web-to-lead forms with honeypot anti-spam", href: "/dashboard/forms", icon: "edit", group: "Sales", tone: "bg-cyan-600" },
  { id: "books", name: "Books", tagline: "GST invoices, payments & expenses", href: "/dashboard/books", icon: "billing", group: "Finance", tone: "bg-emerald-600" },
  { id: "inventory", name: "Inventory", tagline: "Products, stock levels & low-stock alerts", href: "/dashboard/inventory", icon: "products", group: "Finance", tone: "bg-teal-600" },
  { id: "desk", name: "Desk", tagline: "Support tickets with priority & status", href: "/dashboard/cases", icon: "cases", group: "Service", tone: "bg-rose-600" },
  { id: "whatsapp", name: "WhatsApp", tagline: "Message customers from the record timeline", href: "/dashboard/whatsapp", icon: "whatsapp", group: "Service", tone: "bg-green-600" },
  { id: "campaigns", name: "Campaigns", tagline: "Email campaigns sent through Resend", href: "/dashboard/campaigns", icon: "campaigns", group: "Marketing", tone: "bg-amber-600" },
  { id: "automation", name: "Automation", tagline: "Trigger → action workflows with run logs", href: "/dashboard/automation", icon: "automation", group: "Operations", tone: "bg-fuchsia-600" },
  { id: "projects", name: "Projects", tagline: "Projects, milestones & team tasks", href: "/dashboard/projects", icon: "kanban", group: "Operations", tone: "bg-blue-600" },
  { id: "analytics", name: "Analytics", tagline: "Reports, forecast & YourBizz Intelligence", href: "/dashboard/reports", icon: "reports", group: "Operations", tone: "bg-sky-600" },
  { id: "people", name: "People", tagline: "Employees, departments & leave requests", href: "/dashboard/people", icon: "team", group: "Team", tone: "bg-orange-600" },
  { id: "pos", name: "POS", tagline: "Counter billing, khata & day-end tally", href: "/dashboard/pos", icon: "billing", group: "Finance", tone: "bg-lime-600" },
  { id: "verticals", name: "Verticals", tagline: "Education, real estate, manufacturing, logistics", href: "/dashboard/verticals", icon: "products", group: "Operations", tone: "bg-purple-600" },
  { id: "wiki", name: "Team Wiki", tagline: "SOPs and internal playbooks", href: "/dashboard/help-internal", icon: "edit", group: "Team", tone: "bg-slate-600" },
];

export const APP_GROUPS = ["Sales", "Finance", "Service", "Marketing", "Operations", "Team"] as const;
