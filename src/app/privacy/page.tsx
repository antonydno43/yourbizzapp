import type { Metadata } from "next";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      updated="15 December 2026"
      sections={[
        {
          heading: "What we collect",
          body: "Account details (name, email), workspace data you enter (leads, contacts, deals, invoices, projects, employees and similar business records), and technical data needed to run the service securely (session cookies, audit logs, anti-bot signals). Payment card details are handled by Razorpay and never touch our servers.",
        },
        {
          heading: "How we use it",
          body: "To provide the YourBizz suite, authenticate users, send transactional email through Resend (sign-in links, invites, notifications), process subscription payments through Razorpay, prevent abuse, and improve reliability. We do not sell personal data, and your customer data is never sent to external AI services.",
        },
        {
          heading: "Where it is stored",
          body: "In a Postgres database with row-level security so each workspace can only access its own data, plus private per-workspace file storage. Access is restricted by role and recorded in an append-only audit trail.",
        },
        {
          heading: "Your rights",
          body: "Under India's Digital Personal Data Protection Act, 2023, you may request access, correction or erasure of your personal data, and withdraw consent where processing is based on consent. Workspace owners can export or delete workspace data by contacting support; account holders can request deletion of their account at any time.",
        },
        {
          heading: "Cookies",
          body: "We use only essential cookies: your sign-in session and your active workspace selection. We do not use advertising or cross-site tracking cookies.",
        },
        {
          heading: "Contact",
          body: "For privacy questions or data requests, contact the workspace owner first for workspace data, or reach YourBizz support through the email address published on our website.",
        },
      ]}
    />
  );
}
