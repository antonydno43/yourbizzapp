/**
 * Automation recipes — installed as PAUSED drafts for review, never
 * active. The user opens the draft, fills the blanks the flow
 * checker flags (owner, amounts, coupon), dry-runs it, then enables.
 */
import type { FlowConditions, WorkflowStep } from "./flow";

export interface Recipe {
  key: string;
  title: string;
  sub: string;
  /** Honest note about what the recipe can/can't do today. */
  note: string;
  name: string;
  trigger: string;
  conditions: FlowConditions;
  steps: WorkflowStep[];
}

export const RECIPES: Recipe[] = [
  {
    key: "enquiry_lead_whatsapp_owner",
    title: "Enquiry → lead + owner alert",
    sub: "Form enquiry lands as a lead, owner is assigned & alerted, enquirer gets a WhatsApp acknowledgement.",
    note: "Pick the owner in the draft — the checker blocks enabling until you do. WhatsApp goes to the enquirer (opt-in checked); the owner is alerted in-app, since the engine can't WhatsApp a teammate yet.",
    name: "Enquiry → lead + owner alert",
    trigger: "form.submitted",
    conditions: { match: "all", rules: [] },
    steps: [
      { type: "log_activity", subject: "Enquiry received from {{name}}", body: "Via {{form_name}} — {{email}} / {{phone}}" },
      { type: "assign_owner", owner_id: "", table: "leads" },
      { type: "notify_team", title: "New enquiry: {{name}}", body: "{{name}} enquired via {{form_name}} ({{phone}}). Please follow up." },
      { type: "create_task", title: "Call {{name}} about their enquiry", due_days: 0, priority: "high" },
      { type: "send_whatsapp", body: "Hi {{name}}, thanks for your enquiry! We've received it and will get back to you shortly.", recipient: "record", consent_basis: "enquiry_reply" },
    ],
  },
  {
    key: "order_invoice_email",
    title: "Order → invoice draft + email",
    sub: "Settled POS order drafts an invoice in Books and emails the customer.",
    note: "The invoice is a draft for review; with no amount set it uses the order total. Email needs the customer's email on the order.",
    name: "Order → invoice draft + email",
    trigger: "pos.order_settled",
    conditions: { match: "all", rules: [] },
    steps: [
      { type: "create_invoice_draft", title: "Invoice for order {{number}}", amount: "", due_days: 7 },
      { type: "send_email", subject: "Thanks for your order, {{customer_name}}", body: "Hi {{customer_name}}, thanks for your order of ₹{{total}}. Your invoice is being prepared and will follow shortly.", recipient: "record", consent_basis: "transactional" },
      { type: "log_activity", subject: "Order settled — invoice drafted", body: "Order {{number}} · ₹{{total}}" },
    ],
  },
  {
    key: "booking_calendar_reminder",
    title: "Booking → prep task + reminder",
    sub: "New booking creates a prep task, confirms by email, then reminds the customer a day later.",
    note: "There's no calendar-write action yet, so step 1 is a prep task to add it to your calendar. Adjust the wait so the reminder lands before the booking, not after.",
    name: "Booking → prep task + reminder",
    trigger: "booking.created",
    conditions: { match: "all", rules: [] },
    steps: [
      { type: "create_task", title: "Add booking to calendar: {{name}} — {{service_name}}", due_days: 0, priority: "medium", description: "Booking for {{booking_date}} · {{phone}}" },
      { type: "send_email", subject: "Booking confirmed — {{service_name}}", body: "Hi {{name}}, your booking for {{service_name}} on {{booking_date}} is confirmed. See you then!", recipient: "record", consent_basis: "transactional" },
      { type: "delay", hours: 24 },
      { type: "send_email", subject: "Reminder: {{service_name}} coming up", body: "Hi {{name}}, a friendly reminder about your {{service_name}} booking on {{booking_date}}.", recipient: "record", consent_basis: "transactional" },
    ],
  },
  {
    key: "newsletter_welcome_coupon",
    title: "Newsletter → welcome + coupon",
    sub: "New subscriber gets a welcome email with a coupon code.",
    note: "Edit the coupon code in the draft and make sure that code actually exists in Campaigns/Books before enabling — the email only sends the text.",
    name: "Newsletter → welcome + coupon",
    trigger: "subscriber.subscribed",
    conditions: { match: "all", rules: [] },
    steps: [
      { type: "send_email", subject: "Welcome aboard, {{name}} — here's 10% off", body: "Hi {{name}}, thanks for subscribing! Use code WELCOME10 for 10% off your first order.", recipient: "record", consent_basis: "opted_in" },
      { type: "log_activity", subject: "Welcome email sent with coupon", body: "Subscriber {{email}} · code WELCOME10" },
    ],
  },
  {
    key: "support_ticket_autoreply",
    title: "Support enquiry → ticket + auto-reply",
    sub: "Support form submissions open a Desk ticket and auto-reply to the customer.",
    note: "Only fires when the form name contains “support” — edit that condition to match your support form's name.",
    name: "Support enquiry → ticket + auto-reply",
    trigger: "form.submitted",
    conditions: { match: "all", rules: [{ field: "form_name", operator: "contains", value: "support" }] },
    steps: [
      { type: "create_case", subject: "Support: {{name}} via {{form_name}}", priority: "high", description: "From {{name}} ({{email}} / {{phone}})" },
      { type: "send_email", subject: "We've received your support request", body: "Hi {{name}}, thanks for writing in — we've opened a ticket and will reply as soon as we can.", recipient: "record", consent_basis: "enquiry_reply" },
      { type: "create_task", title: "Respond to support ticket from {{name}}", due_days: 0, priority: "high" },
    ],
  },
];

export const recipeByKey = (key: string) => RECIPES.find((r) => r.key === key);
