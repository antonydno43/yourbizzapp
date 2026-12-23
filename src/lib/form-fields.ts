/** Form builder field library — Zoho Forms / Jotform / Typeform depth. */

export interface FormField {
  id: string;
  type: string;
  label: string;
  placeholder?: string;
  help?: string;
  required?: boolean;
  options?: string[];
  rows?: string[];        // matrix rows
  min?: number;
  max?: number;
  /** Conditional logic: show this field only when field `whenField`
   *  answer equals `whenEquals` (or is non-empty if whenEquals="*"). */
  whenField?: string;
  whenEquals?: string;
  /** Calculation: sum of numeric answers of these field ids × factor. */
  calcFields?: string[];
  calcFactor?: number;
  /** Quiz scoring: correct option + points. */
  correctOption?: string;
  points?: number;
  /** Map answer onto the created lead. */
  mapTo?: "name" | "email" | "phone" | "company" | "message" | "";
  width?: "full" | "half";
}

export interface FieldTypeDef {
  type: string;
  label: string;
  group: string;
  icon: string;
  hasOptions?: boolean;
  hasRange?: boolean;
  displayOnly?: boolean;
}

export const FIELD_TYPES: FieldTypeDef[] = [
  // Basic info
  { type: "name", label: "Name", group: "Basic info", icon: "👤" },
  { type: "email", label: "Email", group: "Basic info", icon: "✉️" },
  { type: "phone", label: "Phone", group: "Basic info", icon: "📱" },
  { type: "address", label: "Address", group: "Basic info", icon: "🏠" },
  { type: "website", label: "Website", group: "Basic info", icon: "🌐" },
  // Text
  { type: "text", label: "Single line", group: "Text", icon: "—" },
  { type: "textarea", label: "Multi line", group: "Text", icon: "☰" },
  { type: "number", label: "Number", group: "Text", icon: "#" },
  { type: "decimal", label: "Decimal", group: "Text", icon: "#.#" },
  { type: "currency", label: "Currency ₹", group: "Text", icon: "₹" },
  // Choices
  { type: "dropdown", label: "Dropdown", group: "Choices", icon: "▾", hasOptions: true },
  { type: "radio", label: "Single choice", group: "Choices", icon: "◉", hasOptions: true },
  { type: "checkboxes", label: "Multi choice", group: "Choices", icon: "☑", hasOptions: true },
  { type: "multiselect", label: "Multi-select list", group: "Choices", icon: "≣", hasOptions: true },
  { type: "image_choice", label: "Image choice", group: "Choices", icon: "🖼", hasOptions: true },
  { type: "yes_no", label: "Yes / No", group: "Choices", icon: "✓✗" },
  { type: "ranking", label: "Ranking", group: "Choices", icon: "↕", hasOptions: true },
  { type: "matrix", label: "Matrix / Likert", group: "Choices", icon: "▦", hasOptions: true },
  // Date & time
  { type: "date", label: "Date", group: "Date & time", icon: "📅" },
  { type: "time", label: "Time", group: "Date & time", icon: "🕐" },
  { type: "datetime", label: "Date & time", group: "Date & time", icon: "📆" },
  { type: "appointment", label: "Appointment slot", group: "Date & time", icon: "🗓", hasOptions: true },
  // Rating scales
  { type: "rating", label: "Star rating", group: "Rating", icon: "★", hasRange: true },
  { type: "scale", label: "Opinion scale", group: "Rating", icon: "1–10", hasRange: true },
  { type: "nps", label: "NPS (0–10)", group: "Rating", icon: "◎" },
  { type: "slider", label: "Slider", group: "Rating", icon: "—●—", hasRange: true },
  // Uploads & legal
  { type: "file", label: "File upload", group: "Uploads & legal", icon: "📎" },
  { type: "signature", label: "Signature", group: "Uploads & legal", icon: "✍️" },
  { type: "terms", label: "Terms & conditions", group: "Uploads & legal", icon: "📜" },
  { type: "consent", label: "Consent checkbox", group: "Uploads & legal", icon: "✔" },
  // Advanced
  { type: "calculation", label: "Calculation", group: "Advanced", icon: "∑" },
  { type: "payment", label: "Amount to pay ₹ (recorded, not collected)", group: "Advanced", icon: "💳" },
  { type: "subform", label: "Repeatable rows", group: "Advanced", icon: "⧉" },
  { type: "hidden", label: "Hidden field", group: "Advanced", icon: "👁" },
  { type: "unique_id", label: "Unique ID", group: "Advanced", icon: "🆔", displayOnly: true },
  { type: "geolocation", label: "Location", group: "Advanced", icon: "📍" },
  // Page elements
  { type: "heading", label: "Section heading", group: "Page elements", icon: "H", displayOnly: true },
  { type: "description", label: "Description text", group: "Page elements", icon: "¶", displayOnly: true },
  { type: "divider", label: "Divider", group: "Page elements", icon: "―", displayOnly: true },
  { type: "page_break", label: "Page break", group: "Page elements", icon: "⤵", displayOnly: true },
];

export const FIELD_GROUPS = [...new Set(FIELD_TYPES.map((f) => f.group))];

export function fieldDef(type: string): FieldTypeDef {
  return FIELD_TYPES.find((f) => f.type === type) ?? FIELD_TYPES[5];
}

export function newField(type: string): FormField {
  const def = fieldDef(type);
  const base: FormField = {
    id: `f_${Math.random().toString(36).slice(2, 9)}`,
    type,
    label: def.label,
    required: false,
    width: "full",
  };
  if (def.hasOptions) base.options = ["Option 1", "Option 2", "Option 3"];
  if (type === "matrix") {
    base.rows = ["Quality", "Speed", "Support"];
    base.options = ["Poor", "Average", "Good", "Excellent"];
  }
  if (type === "appointment") base.options = ["10:00 AM", "12:00 PM", "3:00 PM", "5:00 PM"];
  if (def.hasRange) { base.min = type === "rating" ? 1 : 0; base.max = type === "rating" ? 5 : 10; }
  if (type === "email") base.mapTo = "email";
  if (type === "phone") base.mapTo = "phone";
  if (type === "name") base.mapTo = "name";
  if (type === "terms") base.help = "I agree to the terms and conditions.";
  return base;
}

/** Form templates — one click to a working form. */
export const FORM_TEMPLATES: { name: string; fields: () => FormField[] }[] = [
  {
    name: "Contact / enquiry",
    fields: () => [
      { ...newField("name"), label: "Your name", required: true },
      { ...newField("email"), label: "Email", required: true, width: "half" },
      { ...newField("phone"), label: "Phone / WhatsApp", width: "half" },
      { ...newField("dropdown"), label: "I am interested in", options: ["Sales", "Support", "Pricing", "Partnership"] },
      { ...newField("textarea"), label: "How can we help?", mapTo: "message" },
    ],
  },
  {
    name: "Event registration",
    fields: () => [
      { ...newField("name"), label: "Full name", required: true },
      { ...newField("email"), label: "Email", required: true, width: "half" },
      { ...newField("phone"), label: "Phone", width: "half" },
      { ...newField("dropdown"), label: "Ticket type", options: ["General", "VIP", "Student"] },
      { ...newField("number"), label: "Number of seats" },
      { ...newField("terms"), label: "Terms", help: "I agree to the event terms." },
    ],
  },
  {
    name: "Order form",
    fields: () => [
      { ...newField("name"), label: "Your name", required: true },
      { ...newField("phone"), label: "Phone", required: true },
      { ...newField("address"), label: "Delivery address" },
      { ...newField("subform"), label: "Items (one per line: item × qty)" },
      { ...newField("payment"), label: "Amount to pay (₹) — pay later, not collected here" },
    ],
  },
  {
    name: "Customer feedback",
    fields: () => [
      { ...newField("name"), label: "Your name" },
      { ...newField("rating"), label: "Overall experience" },
      { ...newField("nps"), label: "How likely are you to recommend us?" },
      { ...newField("matrix"), label: "Rate us" },
      { ...newField("textarea"), label: "What can we improve?" },
    ],
  },
  {
    name: "Job application",
    fields: () => [
      { ...newField("name"), label: "Full name", required: true },
      { ...newField("email"), label: "Email", required: true, width: "half" },
      { ...newField("phone"), label: "Phone", width: "half" },
      { ...newField("dropdown"), label: "Position", options: ["Sales", "Support", "Engineering", "Operations"] },
      { ...newField("number"), label: "Years of experience" },
      { ...newField("file"), label: "Resume (PDF/document, up to 4 MB)" },
      { ...newField("signature"), label: "Signature" },
    ],
  },
  {
    name: "Appointment booking",
    fields: () => [
      { ...newField("name"), label: "Your name", required: true },
      { ...newField("phone"), label: "Phone", required: true },
      { ...newField("dropdown"), label: "Service", options: ["Consultation", "Haircut", "Checkup", "Demo"] },
      { ...newField("date"), label: "Preferred date" },
      { ...newField("appointment"), label: "Preferred time" },
    ],
  },
];
