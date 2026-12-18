/** Urbis generation templates: prompt -> page/form/module/workflow drafts. */
export interface PageBlock { id: string; type: string; [k: string]: unknown }
let seq = 0;
export const blockId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
export const BLOCK_TYPES = ["hero","about","services","pricing","gallery","testimonials","faq","contact","form","products","cta","whatsapp","footer"] as const;
export const PAGE_THEMES = {
  cream: { label:"Cream & green", bg:"#FAF6EC", surface:"#FFFDF7", text:"#1B1C19", muted:"#6B675C", primary:"#14532D", accent:"#FFD964" },
  dark: { label:"Dark premium", bg:"#101613", surface:"#1A211D", text:"#F4F1E8", muted:"#A8B0A6", primary:"#FFD964", accent:"#14532D" },
  minimal: { label:"Minimal white", bg:"#FFFFFF", surface:"#F7F7F5", text:"#161616", muted:"#666666", primary:"#161616", accent:"#E8E4D8" },
  sunshine: { label:"Sunshine", bg:"#FFF7D6", surface:"#FFFFFF", text:"#26220F", muted:"#7A6F45", primary:"#14532D", accent:"#FFC93C" },
} as const;
export type PageTheme = keyof typeof PAGE_THEMES;

const INDUSTRIES: Record<string,{match:RegExp;tagline:string;services:[string,number][];faq:[string,string][]}> = {
  salon:{match:/salon|spa|beauty|hair/i,tagline:"Look good, feel great — walk in or book ahead.",
    services:[["Haircut & styling",399],["Beard trim",199],["Facial",999],["Hair colour",1499]],
    faq:[["Do I need an appointment?","Walk-ins welcome; booking guarantees your slot."],["What payment methods?","UPI, cards and cash."]]},
  clinic:{match:/clinic|doctor|dental|hospital|physio/i,tagline:"Trusted care, clear pricing, easy appointments.",
    services:[["Consultation",500],["Health checkup",1499],["Follow-up visit",300]],
    faq:[["How do I book?","Use the form below or WhatsApp us."],["Do you accept insurance?","Ask our front desk for empanelled insurers."]]},
  agency:{match:/agency|marketing|design|software|consult/i,tagline:"We help small businesses grow with work that shows results.",
    services:[["Starter package",14999],["Growth package",29999],["Scale package",49999]],
    faq:[["How fast do we start?","Kickoff within 3 working days."],["Is there a lock-in?","No — monthly plans, cancel anytime."]]},
  trader:{match:/trader|wholesale|shop|store|retail|textile|grocery/i,tagline:"Quality stock, honest prices, GST billing.",
    services:[["Bulk orders",0],["Home delivery",0],["GST invoice",0]],
    faq:[["Do you deliver?","Yes, within the city on orders above ₹500."],["GST billing?","Yes, share your GSTIN at checkout."]]},
  restaurant:{match:/restaurant|cafe|hotel|food|bakery|tiffin/i,tagline:"Fresh, hot and made to order.",
    services:[["Breakfast combo",149],["Lunch thali",199],["Family pack",599]],
    faq:[["Home delivery?","Yes — order on WhatsApp."],["Bulk/party orders?","Book 1 day ahead."]]},
  gym:{match:/gym|fitness|yoga|workout|trainer/i,tagline:"Stronger every day — plans for every level, trainers who push you kindly.",
    services:[["Monthly membership",1499],["Personal training",7999],["Yoga batch",999]],
    faq:[["Is there a trial?","Yes — first session free, book below."],["Timings?","5 AM–10 PM, all days."]]},
  coaching:{match:/coaching|tuition|academy|classes|school|institute|course/i,tagline:"Small batches, personal attention, results parents can see.",
    services:[["Foundation batch",4999],["Exam crash course",9999],["1-to-1 mentoring",14999]],
    faq:[["Batch size?","Maximum 20 students per batch."],["Demo class?","First class free — enquire below."]]},
  realestate:{match:/real ?estate|property|properties|builder|plots?|flats?|homes?/i,tagline:"Verified properties, clear titles, guided site visits.",
    services:[["Site visit",0],["Home loan assistance",0],["Registration support",0]],
    faq:[["Are titles verified?","Yes — legal verification before listing."],["Site visits?","Free guided visits, book below."]]},
  wedding:{match:/wedding|marriage|event|banquet|photograph|decor/i,tagline:"Your day, beautifully planned — you enjoy, we handle the rest.",
    services:[["Silver package",49999],["Gold package",99999],["Platinum package",199999]],
    faq:[["How early to book?","3–6 months ahead for peak dates."],["Advance payment?","30% to block your date."]]},
  repair:{match:/repair|service cent|mechanic|plumb|electric|appliance|garage/i,tagline:"Fast, honest repairs with upfront pricing and warranty.",
    services:[["Inspection visit",299],["General service",999],["Repair with warranty",1999]],
    faq:[["Warranty?","90 days on parts and labour."],["Same-day service?","Book before noon for same-day visit."]]},
  generic:{match:/./,tagline:"Quality service you can trust, at honest prices.",
    services:[["Basic service",999],["Standard service",1999],["Premium service",3999]],
    faq:[["How do I get started?","Send the form below and we will call you back."],["Where are you located?","See contact details below."]]},
};
export function generatePageDraft(prompt: string, businessName: string) {
  const ind = Object.values(INDUSTRIES).find((i)=>i.match.test(prompt)) ?? INDUSTRIES.generic;
  // Prices mentioned in prompt override first service prices.
  const prices = [...prompt.matchAll(/(?:₹|rs\.?)\s*([\d,]+)/gi)].map(m=>+m[1].replace(/,/g,""));
  const services = ind.services.map(([name,price],i)=>({name, price: prices[i] ?? price, desc:""}));
  const blocks: PageBlock[] = [
    {id:blockId(),type:"hero",heading:businessName,sub:ind.tagline,cta:"Book / Enquire"},
    {id:blockId(),type:"about",heading:"About us",text:`${businessName} serves customers with honest pricing and dependable service. ${ind.tagline}`},
    {id:blockId(),type:"services",heading:"Services",items:services},
    {id:blockId(),type:"pricing",heading:"Pricing",items:services.filter(s=>s.price>0).map(s=>({name:s.name,price:s.price,features:["Transparent pricing","GST invoice available"]}))},
    {id:blockId(),type:"testimonials",heading:"What customers say"},
    {id:blockId(),type:"faq",heading:"FAQs",items:ind.faq.map(([q,a])=>({q,a}))},
    {id:blockId(),type:"form",heading:"Send an enquiry",formSlug:""},
    {id:blockId(),type:"contact",heading:"Contact",phone:"",email:"",address:""},
    {id:blockId(),type:"whatsapp",heading:"Chat on WhatsApp",phone:""},
    {id:blockId(),type:"footer",text:`© ${businessName}`},
  ];
  return { title: businessName, blocks };
}
export function inferFormFields(prompt: string) {
  const base = [
    {key:"name",label:"Your name",type:"text",required:true},
    {key:"phone",label:"Phone / WhatsApp",type:"phone",required:true},
    {key:"email",label:"Email",type:"email",required:false},
  ];
  const extra: typeof base = [];
  if (/appointment|booking|date/i.test(prompt)) extra.push({key:"date",label:"Preferred date",type:"date",required:false});
  if (/service|treatment|package/i.test(prompt)) extra.push({key:"service",label:"Service needed",type:"text",required:false});
  if (/address|delivery|city/i.test(prompt)) extra.push({key:"city",label:"City",type:"text",required:false});
  if (/budget|price|amount/i.test(prompt)) extra.push({key:"budget",label:"Budget",type:"number",required:false});
  extra.push({key:"message",label:"Message",type:"textarea",required:false});
  return [...base, ...extra];
}
export function inferModuleFields(prompt: string) {
  const fields = [{key:"name",label:"Name",type:"text",required:true},
    {key:"phone",label:"Phone",type:"text",required:false},
    {key:"status",label:"Status",type:"select",options:["New","In progress","Done"],required:false}];
  if (/vehicle|service|repair/i.test(prompt)) fields.push(
    {key:"vehicle_number",label:"Vehicle number",type:"text",required:false},
    {key:"service_date",label:"Service date",type:"date",required:false},
    {key:"amount",label:"Amount",type:"number",required:false} as never);
  if (/property|rent|tenant/i.test(prompt)) fields.push(
    {key:"rent",label:"Rent",type:"number",required:false},
    {key:"due_date",label:"Due date",type:"date",required:false} as never);
  if (/student|course|class/i.test(prompt)) fields.push(
    {key:"course",label:"Course",type:"text",required:false},
    {key:"fees",label:"Fees",type:"number",required:false} as never);
  fields.push({key:"notes",label:"Notes",type:"textarea",required:false} as never);
  return fields;
}
export function inferWorkflow(prompt: string) {
  const t = prompt.toLowerCase();
  const trigger = /deal.*won|won/.test(t) ? "deal.won"
    : /deal/.test(t) ? "deal.created"
    : /ticket|case|complaint/.test(t) ? "case.created"
    : /invoice.*paid|payment/.test(t) ? "invoice.paid"
    : /form/.test(t) ? "form.submitted" : "lead.created";
  const actions: Record<string,unknown>[] = [];
  if (/whatsapp/.test(t)) actions.push({type:"send_whatsapp",message:"Hello! Thanks for reaching out. We will contact you shortly."});
  if (/email|mail/.test(t)) actions.push({type:"send_email",subject:"Thanks for your enquiry",body:"Hello, thanks for reaching out. Our team will contact you shortly."});
  if (/task|follow.?up|remind/.test(t)) actions.push({type:"create_task",title:"Follow up",due_days:1,priority:"high"});
  if (/notify|alert|team/.test(t)) actions.push({type:"notify_team",message:"New activity needs attention"});
  if (!actions.length) actions.push({type:"create_task",title:"Follow up",due_days:1,priority:"high"});
  return { trigger, actions };
}

/** Detect industry key from a prompt (any business type; generic fallback). */
export function detectIndustry(prompt: string): string {
  for (const [key, ind] of Object.entries(INDUSTRIES)) {
    if (key !== "generic" && ind.match.test(prompt)) return key;
  }
  return "generic";
}
export const INDUSTRY_KEYS = Object.keys(INDUSTRIES);

/** Guided creation — "A little direction first" (3 quick questions). */
export interface GuidedQuestion { id: string; question: string; options: { value: string; label: string; recommended?: boolean }[] }
const VARIANTS: Record<string, [string, string][]> = {
  salon: [["hair", "Hair salon"], ["beauty", "Beauty salon — multiple services"], ["spa", "Spa & wellness"], ["nails", "Nail studio"]],
  clinic: [["general", "General clinic"], ["dental", "Dental clinic"], ["physio", "Physiotherapy"], ["ayurveda", "Ayurveda / wellness"]],
  restaurant: [["dinein", "Dine-in restaurant"], ["cafe", "Café"], ["bakery", "Bakery"], ["cloud", "Cloud kitchen / delivery"]],
  agency: [["marketing", "Marketing agency"], ["design", "Design studio"], ["software", "Software / IT services"], ["consulting", "Consulting"]],
  trader: [["retail", "Retail shop"], ["wholesale", "Wholesale / distribution"], ["textile", "Textiles / garments"], ["grocery", "Grocery / provisions"]],
  gym: [["gym", "Gym"], ["yoga", "Yoga studio"], ["crossfit", "CrossFit / functional"], ["dance", "Dance / Zumba"]],
  coaching: [["school", "School subjects (6–12)"], ["competitive", "Competitive exams"], ["spoken", "Spoken English / skills"], ["coding", "Coding for kids/adults"]],
  realestate: [["plots", "Plots & land"], ["flats", "Flats & apartments"], ["rentals", "Rentals"], ["commercial", "Commercial spaces"]],
  wedding: [["planning", "Wedding planning"], ["photo", "Photography / films"], ["decor", "Décor & flowers"], ["venue", "Venue / banquet hall"]],
  repair: [["appliance", "Appliance repair"], ["vehicle", "Vehicle service"], ["home", "Plumbing / electrical"], ["electronics", "Mobile / electronics"]],
  generic: [["services", "Services business"], ["products", "Products / shop"], ["professional", "Professional practice"], ["local", "Local business"]],
};
export function guidedQuestions(prompt: string): GuidedQuestion[] {
  const ind = detectIndustry(prompt);
  const label = ind === "generic" ? "business" : ind === "realestate" ? "property business" : ind;
  return [
    { id: "variant", question: `What kind of ${label} is this website for?`,
      options: VARIANTS[ind].map(([value, l], i) => ({ value, label: l, recommended: i === 0 })) },
    { id: "goal", question: "What should visitors primarily do?",
      options: [
        { value: "appointment", label: "Request an appointment / booking", recommended: true },
        { value: "call", label: "Call or WhatsApp us" },
        { value: "pricing", label: "View services and pricing" },
        { value: "visit", label: "Visit us in person" },
      ] },
    { id: "style", question: "What look should the page have?",
      options: [
        { value: "cream", label: "Warm cream & green (YourBizz)", recommended: true },
        { value: "dark", label: "Dark & premium" },
        { value: "minimal", label: "Clean minimal white" },
        { value: "sunshine", label: "Bright sunshine" },
      ] },
  ];
}
export interface GuidedAnswers { variant?: string; goal?: string; style?: string }
const GOAL_CTA: Record<string, string> = {
  appointment: "Request an appointment", call: "Call / WhatsApp us",
  pricing: "See services & prices", visit: "Plan your visit",
};

/** Workspace data used to prefill a page instead of generic filler. */
export interface WorkspaceContext {
  orgName: string;
  products?: { name: string; price: number }[];
  phone?: string; email?: string; address?: string;
  hasTestimonials?: boolean;
}
/**
 * Page draft shaped by guided answers + workspace data. Services come
 * from Inventory products when they exist; contact block from workspace
 * contact info; CTA/theme from answers.
 */
export function generateGuidedPage(prompt: string, businessName: string,
  answers: GuidedAnswers = {}, ctx?: WorkspaceContext) {
  const draft = generatePageDraft(prompt, businessName);
  const cta = GOAL_CTA[answers.goal ?? "appointment"] ?? "Book / Enquire";
  const variantLabel = VARIANTS[detectIndustry(prompt)]
    .find(([v]) => v === answers.variant)?.[1];
  for (const b of draft.blocks) {
    if (b.type === "hero") {
      b.cta = cta;
      if (variantLabel) b.sub = `${variantLabel} — ${String(b.sub ?? "")}`.trim();
    }
    if (b.type === "cta") b.cta = cta;
    if ((b.type === "services" || b.type === "pricing") && ctx?.products?.length) {
      b.items = ctx.products.slice(0, 8).map((p) => ({ name: p.name, price: p.price, desc: "", features: ["Transparent pricing"] }));
      if (b.type === "services") b.heading = "What we offer";
    }
    if (b.type === "contact" && ctx) {
      if (ctx.phone) b.phone = ctx.phone;
      if (ctx.email) b.email = ctx.email;
      if (ctx.address) b.address = ctx.address;
    }
    if (b.type === "whatsapp" && ctx?.phone) b.phone = ctx.phone;
    if (b.type === "form") b.heading = answers.goal === "appointment" ? "Request an appointment" : "Send an enquiry";
  }
  // Goal = pricing: move pricing right after hero. Goal = call: WhatsApp early.
  const order = (type: string) => draft.blocks.findIndex((b) => b.type === type);
  if (answers.goal === "pricing" && order("pricing") > 1) {
    const [pricing] = draft.blocks.splice(order("pricing"), 1);
    draft.blocks.splice(1, 0, pricing);
  }
  const theme = (["cream", "dark", "minimal", "sunshine"].includes(answers.style ?? "")
    ? answers.style : "cream") as PageTheme;
  return { ...draft, theme };
}

/** Per-page design overrides (Design tab), stored as jsonb. */
export interface PageDesign {
  headingFont?: string; bodyFont?: string;
  bg?: string; text?: string; brand?: string; button?: string; buttonText?: string;
  radius?: number; brandName?: string;
}
export const FONT_CHOICES = [
  { key: "instrument", label: "Instrument Sans (modern)", stack: "'Instrument Sans',system-ui,sans-serif" },
  { key: "serif", label: "Elegant serif", stack: "Georgia,'Times New Roman',serif" },
  { key: "rounded", label: "Friendly rounded", stack: "'Trebuchet MS','Segoe UI',system-ui,sans-serif" },
  { key: "classic", label: "Classic sans", stack: "Arial,Helvetica,sans-serif" },
] as const;
export function resolveDesign(themeKey: string, design?: PageDesign | null) {
  const theme = PAGE_THEMES[(themeKey in PAGE_THEMES ? themeKey : "cream") as PageTheme];
  const font = (k?: string) => FONT_CHOICES.find((f) => f.key === k)?.stack ?? FONT_CHOICES[0].stack;
  return {
    bg: design?.bg || theme.bg, surface: theme.surface,
    text: design?.text || theme.text, muted: theme.muted,
    primary: design?.brand || theme.primary,
    accent: theme.accent,
    button: design?.button || theme.primary,
    buttonText: design?.buttonText || theme.accent,
    radius: typeof design?.radius === "number" ? Math.min(40, Math.max(0, design.radius)) : 999,
    headingFont: font(design?.headingFont), bodyFont: font(design?.bodyFont),
    brandName: design?.brandName || "",
  };
}
