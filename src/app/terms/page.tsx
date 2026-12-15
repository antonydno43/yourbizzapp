import type { Metadata } from "next";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = { title: "Terms of Service" };

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      updated="15 December 2026"
      sections={[
        {
          heading: "The service",
          body: "YourBizz provides a suite of business applications (CRM, Books, Desk, Projects, People, Forms, Campaigns, Automation and related tools) on a subscription basis. Plans, limits and prices are shown on the pricing page and inside Billing; prices exclude GST unless stated otherwise.",
        },
        {
          heading: "Accounts and workspaces",
          body: "You are responsible for your account credentials and for activity in your workspace. Workspace owners control membership and roles. Invite links are personal — do not share them publicly. You must provide accurate information and keep it up to date.",
        },
        {
          heading: "Acceptable use",
          body: "Do not use YourBizz to send spam, store unlawful content, attempt to access another workspace's data, probe or bypass security controls (including honeypot and rate-limit systems), or resell the service without permission. We may suspend workspaces that abuse the service or endanger other customers.",
        },
        {
          heading: "Billing",
          body: "Paid plans are charged through Razorpay and activate for 30 days per payment. The free plan and 14-day Growth trial require no card. If a payment fails or a plan expires, the workspace returns to free-plan limits; your data is retained and remains accessible within those limits.",
        },
        {
          heading: "Your data",
          body: "Your business data belongs to you. We process it only to operate the service as described in the Privacy Policy. You are responsible for having the right to store and contact the people whose details you enter, including for WhatsApp and email campaigns.",
        },
        {
          heading: "Availability and liability",
          body: "We work to keep YourBizz available and secure, but the service is provided \"as is\" without warranties of uninterrupted operation. To the maximum extent permitted by law, our liability is limited to the fees you paid in the three months before the claim.",
        },
        {
          heading: "Changes",
          body: "We may update these terms and plan features. Material changes will be announced in the app or by email before they take effect. Continued use after the effective date means you accept the updated terms.",
        },
      ]}
    />
  );
}
