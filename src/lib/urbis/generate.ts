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
