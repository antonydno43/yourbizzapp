import type { Metadata } from "next";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = { title: "Refund & Cancellation Policy" };

export default function RefundPage() {
  return (
    <LegalPage
      title="Refund & Cancellation Policy"
      updated="15 December 2026"
      sections={[
        {
          heading: "Free plan and trial",
          body: "The free plan and the 14-day Growth trial are free and require no payment method, so there is nothing to cancel or refund. When a trial ends, the workspace simply returns to free-plan limits.",
        },
        {
          heading: "Paid plans",
          body: "Each Razorpay payment activates your chosen plan for 30 days. Because the full service is available immediately, payments are generally non-refundable once the plan period has started.",
        },
        {
          heading: "When we do refund",
          body: "We will refund duplicate payments, payments taken in error, and payments for a plan that could not be activated due to a fault on our side. Approved refunds are returned to the original payment method through Razorpay, typically within 5–10 business days depending on your bank.",
        },
        {
          heading: "Cancelling",
          body: "There is no lock-in: simply do not renew. Your workspace keeps its paid limits until the end of the paid period, then returns to the free plan with your data intact. Workspace owners can also request account and data deletion through support.",
        },
        {
          heading: "How to request",
          body: "Contact support from the workspace owner's email address with the Razorpay payment ID shown in Billing → Payment history. We respond within 2 business days.",
        },
      ]}
    />
  );
}
