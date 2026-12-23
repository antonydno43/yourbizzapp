/**
 * Urbis knowledge base — the deterministic "brain" behind generation.
 * No external AI calls: industry catalogues, copy banks, image sets and
 * form-purpose definitions that generate.ts composes per prompt.
 * Copy templates may use {name}, {location}, {audience}, {variant}.
 */
export type GoalKey = "booking" | "sales" | "leads" | "calls" | "visit";
export type ToneKey = "premium" | "budget" | "friendly" | "modern" | "traditional" | "bold" | "neutral";

/** Dietary badge values the public renderer knows how to draw. */
export type DietaryTag = "vegan" | "gluten-free" | "vegetarian";
export interface ServiceItem {
  name: string; price: number; desc: string; features?: string[];
  /** Menu dietary badges, e.g. ["vegan", "gluten-free"]. */
  dietary?: DietaryTag[];
}

/**
 * Deterministic dietary badges for a food/drink item, from its name
 * and description. Conservative: a badge is only claimed when the
 * item plainly earns it — baked goods are never guessed gluten-free,
 * anything with milk/butter/egg/cheese/honey is never vegan, and
 * meat/seafood/egg items carry no vegetarian badge (Indian "veg"
 * excludes egg). Explicit `dietary` in the catalogue always wins;
 * this fills prompt-named and starter items.
 */
export function inferDietary(name: string, desc = ""): DietaryTag[] {
  // "Eggless" is the absence of egg, not its presence.
  const t = `${name} ${desc}`.toLowerCase().replace(/eggless|egg[-\s]?free/g, "");
  if (/\b(chicken|mutton|lamb|beef|pork|fish|prawn|shrimp|crab|seafood|meat|bacon|ham|sausage|pepperoni|keema)\b/.test(t))
    return [];
  const tags: DietaryTag[] = [];
  const explicitVegan = /\bvegan\b/.test(t);
  const explicitGf = /gluten[-\s]?free|\bgf\b/.test(t);
  const hasDairyOrEgg = /\b(milk|butter|cream|cheese|paneer|curd|yoghurt|yogurt|ghee|egg|eggs|honey|mayo|mayonnaise|custard|ice cream)\b/.test(t);
  const hasGluten = /\b(wheat|flour|bread|sourdough|croissant|pastry|pastries|cake|muffin|bun|toast|pasta|noodle|pizza|burger|sandwich|biscuit|cookie|tart|pie|roti|paratha|naan|puri|semolina|rava|barley|malt)\b/.test(t);
  // Drinks brewed from beans/leaves/fruit: coffee, tea, juices.
  const isDrink = /\b(coffee|espresso|cappuccino|latte|mocha|chai|tea|matcha|brew|juice|smoothie|lemonade|tonic|shake|milkshake|filter coffee)\b/.test(t);
  const milkyDrink = /\b(cappuccino|latte|mocha|chai|milkshake|shake)\b/.test(t) ||
    (isDrink && /\b(milk|cream)\b/.test(t));
  if (explicitVegan || (!hasDairyOrEgg && !/\begg/.test(t) &&
      (isDrink && !milkyDrink ||
       /\b(salad|fruit|vegetable|veggie|dal|rice|idli|dosa|poha|upma|quinoa|oats?|nuts?|seeds?)\b/.test(t) && !hasDairyOrEgg))) {
    tags.push("vegan");
  } else if (!/\begg/.test(t)) {
    // Everything left is meat-free and egg-free: vegetarian.
    tags.push("vegetarian");
  }
  if (explicitGf || (isDrink && !hasGluten) ||
      (!hasGluten && /\b(salad|fruit|rice|idli|dosa|dal|quinoa)\b/.test(t))) {
    tags.push("gluten-free");
  }
  return tags;
}
export interface MenuCategory { name: string; items: ServiceItem[] }
export interface VariantDef { value: string; label: string; match?: RegExp }
export interface IndustryKB {
  key: string; label: string; match: RegExp;
  variants: VariantDef[];
  services: ServiceItem[];
  faqs: [string, string][];
  headlines: string[]; subs: string[]; abouts: string[];
  /** CTA text per goal (falls back to generic goal CTAs). */
  ctas: Partial<Record<GoalKey, string[]>>;
  /** Guided-question goal wording, in this industry's language. */
  goalLabels: Partial<Record<GoalKey, string>>;
  /** Unsplash photo ids (images.unsplash.com/photo-<id>). */
  images: string[];
  testimonials: { name: string; quote: string; role: string }[];
  themes: string[]; fonts: string[]; layouts: string[];
  defaultGoal: GoalKey;
  /** Show a products section (shop-like industries). */
  products?: boolean;
  /** Categorised menu (café/restaurant briefs ask for menu sections). */
  menuCategories?: MenuCategory[];
}
const img = (id: string) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1600&q=80`;
export const unsplash = img;

export const INDUSTRIES: IndustryKB[] = [
{ key:"salon", label:"salon", match:/\b(?:hair salon|beauty salon|beauty parlou?r|bridal makeup|makeup studio|makeup artist|nails? studio|salon|spa|hair ?cut|barber)\b/i,
  variants:[{value:"hair",label:"Hair salon",match:/\b(?:hair|barber)\b/i},{value:"beauty",label:"Beauty salon — multiple services",match:/\b(?:beauty|parlou?r|bridal makeup)\b/i},
    {value:"spa",label:"Spa & wellness",match:/\b(?:spa|massage|wellness)\b/i},{value:"nails",label:"Nail studio",match:/\b(?:nails?|manicure|pedicure)\b/i}],
  services:[
    {name:"Haircut & styling",price:399,desc:"Consultation, precision cut, wash and finish by a senior stylist."},
    {name:"Beard trim & shape",price:199,desc:"Hot-towel shave and beard shaping with premium oils."},
    {name:"Signature facial",price:999,desc:"Deep-cleanse facial matched to your skin type, 60 minutes."},
    {name:"Global hair colour",price:2499,desc:"Ammonia-free colour with gloss treatment and aftercare advice."},
    {name:"Keratin / smoothening",price:3999,desc:"Frizz-free, manageable hair that lasts 3–5 months."},
    {name:"Bridal makeup",price:9999,desc:"HD/airbrush bridal look with trial session and draping."},
    {name:"Manicure & pedicure",price:799,desc:"Soak, scrub, massage and polish for hands and feet."}],
  faqs:[["Do I need an appointment?","Walk-ins are welcome, but booking guarantees your stylist and slot — especially on weekends."],
    ["Which products do you use?","We use professional, dermat-tested ranges and will tell you exactly what goes on your hair and skin."],
    ["Do you offer packages?","Yes — monthly grooming and bridal packages save 20–30% over single services."],
    ["What payment methods do you accept?","UPI, cards and cash. GST invoice available on request."]],
  headlines:["Great hair days, every day at {name}","Walk in tired. Walk out glowing.","{name} — look your best{location}","Your chair is waiting at {name}","Look sharp, feel unstoppable"],
  subs:["Senior stylists, honest prices and zero waiting when you book ahead{location}.","From everyday grooming to bridal looks — done properly, priced clearly.","Clean tools, trained hands and styles that suit your face, not just trends.","Book in 30 seconds. Pay by UPI, card or cash after your service."],
  abouts:["{name} started with one belief: good grooming should not need guesswork. Every service begins with a short consultation, uses single-use or sterilised tools, and ends with styling tips you can repeat at home.",
    "We are a neighbourhood salon{location} built on repeat customers. Transparent price cards, no forced product sales, and stylists who remember how you like it.",
    "At {name}, {audience} get unhurried appointments, premium products and honest advice — if a treatment will not suit you, we will say so."],
  ctas:{booking:["Book my chair","Reserve a slot","Book an appointment"],calls:["Call the salon","WhatsApp to book"],visit:["Visit the salon","Walk in today"],sales:["See packages & offers"],leads:["Get a free consultation"]},
  goalLabels:{booking:"Book a chair / appointment",sales:"See services, packages & offers",calls:"Call or WhatsApp the salon",visit:"Walk in — timings & directions",leads:"Enquire about bridal / packages"},
  images:["1560066984-138dadb4c035","1522337660859-02fbefca4702","1605497788044-5a32c7078486","1595476108010-b4d1f102b1b1"],
  testimonials:[{name:"Priya Nair",quote:"Booked for a facial before my sister's wedding — skin was glowing for days. No upselling at all.",role:"Regular since 2023"},
    {name:"Arun Kumar",quote:"Same stylist every time, remembers my cut. In and out in 25 minutes on a weekday.",role:"Haircut + beard"},
    {name:"Divya S.",quote:"Bridal makeup stayed perfect through tears and dancing. Worth every rupee.",role:"Bridal client"}],
  themes:["rose","cream","dark"], fonts:["display","serif","rounded"], layouts:["split","banner","left"], defaultGoal:"booking" },
{ key:"clinic", label:"clinic", match:/\b(?:dental clinic|eye clinic|skin clinic|clinic|doctor|dental|dentist|hospital|physio(?:therapy)?|ayurveda|homeopath\w*|diagnostics?|dermatolog\w*|paediatric\w*|pediatric\w*|gynecolog\w*|orthoped\w*)\b/i,
  variants:[{value:"general",label:"General clinic",match:/\b(?:general|family doctor|physician)\b/i},{value:"dental",label:"Dental clinic",match:/\b(?:dental|dentist|teeth|orthodont\w*)\b/i},
    {value:"physio",label:"Physiotherapy",match:/\bphysio(?:therapy)?\b/i},{value:"ayurveda",label:"Ayurveda / wellness",match:/\b(?:ayurveda|homeopath\w*|naturopath\w*)\b/i}],
  services:[
    {name:"Doctor consultation",price:500,desc:"Unhurried consultation with clear explanation and prescription."},
    {name:"Full health checkup",price:1499,desc:"Blood panel, ECG, BP, sugar and doctor review in one visit."},
    {name:"Dental cleaning & polish",price:999,desc:"Scaling, polishing and a complete oral-health check."},
    {name:"Physiotherapy session",price:799,desc:"Assessment-led therapy for pain, posture and recovery."},
    {name:"Follow-up visit",price:300,desc:"Review of reports and treatment progress within 15 days."},
    {name:"Vaccination",price:650,desc:"Child and adult vaccines with cold-chain assured stock."}],
  faqs:[["How do I book an appointment?","Use the form below or WhatsApp us — we confirm your slot within working hours."],
    ["Do you accept insurance / cashless?","We work with major insurers and TPAs; share your policy details at the front desk."],
    ["Are reports available online?","Yes, reports are shared on WhatsApp/email the same day they are ready."],
    ["What should I bring for my first visit?","Previous reports and prescriptions, if any, and a list of medicines you take."]],
  headlines:["Care you can trust at {name}","{name} — clear diagnosis, honest treatment","Feel better, sooner{location}","Doctors who listen first, prescribe second","Your family's health, looked after properly"],
  subs:["Experienced doctors, transparent fees and appointments that start on time{location}.","No unnecessary tests. Every report explained in plain language.","Same-day slots for fever, pain and dental emergencies.","Digital reports on WhatsApp, follow-ups that actually happen."],
  abouts:["{name} was set up so {audience} never have to choose between good care and clear pricing. Consultation fees are displayed upfront, and treatment plans are explained before they begin.",
    "Our doctors combine modern protocols with old-fashioned listening. We track your history across visits, so you never repeat your story.",
    "From preventive checkups to ongoing care, {name} keeps one promise: we recommend only what we would choose for our own family."],
  ctas:{booking:["Book an appointment","Reserve my slot"],calls:["Call the clinic"],leads:["Ask a doctor","Request a callback"],visit:["Visit the clinic"],sales:["See checkup packages"]},
  goalLabels:{booking:"Book a doctor appointment",leads:"Request a callback / ask a question",calls:"Call the clinic",visit:"Visit us — timings & location",sales:"View health-check packages"},
  images:["1576091160399-112ba8d25d1d","1622253692010-333f2da6031d","1588776814546-1ffcf47267a5","1579684385127-1ef15d508118"],
  testimonials:[{name:"Ramesh Iyer",quote:"Doctor explained my sugar reports line by line. First time I actually understood my treatment.",role:"Diabetes care"},
    {name:"Kavitha M.",quote:"Got a same-day dental slot for severe pain. Painless root canal, clear pricing.",role:"Dental patient"},
    {name:"Mohammed Faiz",quote:"Physio after my knee injury got me back to football in six weeks.",role:"Physiotherapy"}],
  themes:["ocean","minimal","cream"], fonts:["humanist","instrument","classic"], layouts:["left","split","minimal"], defaultGoal:"booking" },
{ key:"cafe", label:"café / bakery", match:/\b(?:coffee shop|coffee house|cake shop|caf[eé]|bakery|patisserie|bakehouse|confection\w*|coffee)\b/i,
  variants:[{value:"cafe",label:"Café",match:/\b(?:caf[eé]|coffee)\b/i},{value:"bakery",label:"Bakery",match:/\b(?:bakery|bakehouse)\b/i},
    {value:"cakes",label:"Cake studio",match:/\b(?:cakes?|patisserie|confection\w*)\b/i},{value:"roastery",label:"Coffee roastery",match:/\broaster\w*\b/i}],
  services:[
    {name:"Filter coffee / espresso",price:99,desc:"Freshly brewed, single-origin beans roasted in small batches.",dietary:["vegan","gluten-free"]},
    {name:"Cappuccino",price:179,desc:"Velvety steamed milk, house blend, latte art on request.",dietary:["vegetarian","gluten-free"]},
    {name:"Café latte",price:199,desc:"Double shot under silky milk — hot or iced.",dietary:["vegetarian","gluten-free"]},
    {name:"Masala chai",price:99,desc:"Slow-brewed with ginger, cardamom and lemongrass.",dietary:["vegetarian","gluten-free"]},
    {name:"Fresh croissant",price:129,desc:"Baked every morning — flaky, buttery, gone by noon.",dietary:["vegetarian"]},
    {name:"Sourdough loaf",price:249,desc:"Slow-fermented 24 hours, crusty outside, soft inside.",dietary:["vegan"]},
    {name:"Custom celebration cake",price:899,desc:"Designed to your theme, eggless options, 24-hour notice.",dietary:["vegetarian"]},
    {name:"All-day breakfast plate",price:299,desc:"Eggs, toast, grilled veggies and coffee — served till close."}],
  menuCategories:[
    {name:"Coffee",items:[
      {name:"Espresso",price:99,desc:"Double shot of the house blend, rich crema.",dietary:["vegan","gluten-free"]},
      {name:"Filter coffee",price:99,desc:"South-Indian style, frothed and served in a davara.",dietary:["vegan","gluten-free"]},
      {name:"Cappuccino",price:179,desc:"Velvety steamed milk, cocoa dusting, latte art on request.",dietary:["vegetarian","gluten-free"]},
      {name:"Café latte",price:199,desc:"Double shot under silky milk — hot or iced.",dietary:["vegetarian","gluten-free"]},
      {name:"Cold brew",price:229,desc:"18-hour steep, served over ice with orange peel.",dietary:["vegan","gluten-free"]}]},
    {name:"Tea",items:[
      {name:"Masala chai",price:99,desc:"Slow-brewed with ginger, cardamom and lemongrass.",dietary:["vegetarian","gluten-free"]},
      {name:"Green tea",price:129,desc:"Light, grassy whole-leaf green tea.",dietary:["vegan","gluten-free"]},
      {name:"Hibiscus iced tea",price:149,desc:"Tart, ruby-red and lightly sweetened.",dietary:["vegan","gluten-free"]},
      {name:"Matcha latte",price:249,desc:"Ceremonial-grade matcha whisked with steamed milk.",dietary:["vegetarian","gluten-free"]}]},
    {name:"Pastries",items:[
      {name:"Butter croissant",price:129,desc:"Baked every morning — flaky, buttery, gone by noon.",dietary:["vegetarian"]},
      {name:"Almond croissant",price:179,desc:"Twice-baked with almond frangipane.",dietary:["vegetarian"]},
      {name:"Banana bread slice",price:119,desc:"Toasted, with salted butter.",dietary:["vegetarian"]},
      {name:"Blueberry muffin",price:149,desc:"Bursting berries, crumble top.",dietary:["vegetarian"]},
      {name:"Sourdough loaf",price:249,desc:"Slow-fermented 24 hours, crusty outside, soft inside.",dietary:["vegan"]}]},
    {name:"Seasonal",items:[
      {name:"Seasonal special brew",price:249,desc:"Single-origin beans from this season's harvest.",dietary:["vegan","gluten-free"]},
      {name:"Mango cold brew tonic",price:279,desc:"Cold brew, tonic and Alphonso mango — summer only.",dietary:["vegan","gluten-free"]},
      {name:"Spiced pumpkin latte",price:269,desc:"Autumn spices, espresso and steamed milk.",dietary:["vegetarian","gluten-free"]},
      {name:"Seasonal fruit tart",price:199,desc:"Whatever fruit is best this week, on vanilla custard.",dietary:["vegetarian"]}]}],
  faqs:[["Do you take cake orders online?","Yes — share your design and date on WhatsApp, we confirm within an hour."],
    ["Eggless / vegan options?","Plenty. Most cakes can be made eggless and we keep vegan bakes daily."],
    ["Is there Wi-Fi and seating for work?","Yes, fast Wi-Fi, plug points and a quiet corner for laptop work."],
    ["Bulk / office orders?","We supply offices and events with a day's notice and GST billing."]],
  headlines:["Fresh bakes and slow coffee at {name}","{name} — your corner café{location}","Baked at dawn. Gone by noon.","Coffee worth crossing the street for","Cakes that make the occasion"],
  subs:["Small-batch bakes, honest coffee and a table that's always yours{location}.","Everything is made in-house, every morning. No mixes, no shortcuts.","Custom cakes, fresh breads and brews for {audience}.","Come for the coffee, stay for the croissants.","Single-origin beans, roasted in-house, and bakes still warm from the oven{location}.","A calm corner, honest prices and coffee worth slowing down for."],
  abouts:["{name} began as a home oven and a stubborn idea: bake fresh or don't bake at all. Our beans come from single-origin estates in Chikmagalur and Coorg, roasted in small batches in-house so every cup tastes of where it was grown.",
    "We source beans from Indian estates in Wayanad and Coorg and flour from local mills, then roast in small batches through the week — so what you taste is {location} at its freshest.",
    "Whether it's your morning filter coffee or a wedding cake for 300, {name} bakes it like it's for family. The beans are single-origin, estate-grown in the Western Ghats and roasted here in small batches, never warehoused.",
    "At {name} the day starts with the roaster: beans from Chikmagalur estates, roasted in small batches and rested before brewing, alongside bakes proofed and laminated in-house.",
    "We buy beans directly from estates in Coorg and Wayanad, roast them in small batches in-house, and bake everything fresh each morning — origin you can taste, from farm to cup.",
    "{name} is a neighbourhood café built on two crafts: estate-grown beans roasted in small batches, and bakes made from scratch daily. Come for the origin story, stay for the croissants."],
  ctas:{visit:["Visit us today","Find the café"],booking:["Order a cake","Reserve a table"],sales:["See today's bakes","Order online"],calls:["Call to order"],leads:["Enquire for bulk orders"]},
  goalLabels:{visit:"Visit the café — hours & directions",booking:"Order a custom cake / reserve a table",sales:"See menu & order",calls:"Call / WhatsApp an order",leads:"Bulk & office order enquiries"},
  images:["1554118811-1e0d58224f24","1509042239860-f550ce710b93","1509440159596-0249088772ff","1495474472287-4d71bcdd2085","1501339847302-ac426a4a7cbb","1442512595331-e89e73853f31","1498804103079-a6351b050096","1453614512568-c4024d13c247"],
  testimonials:[{name:"Sneha Reddy",quote:"Their sourdough ruined supermarket bread for me. I plan my Saturdays around it.",role:"Weekend regular"},
    {name:"Vikram Shah",quote:"Ordered a 3-tier cake for my daughter — design exactly like the photo, tasted even better.",role:"Cake order"},
    {name:"Ananya P.",quote:"My work-from-café spot. Great coffee, kind staff, never rushed.",role:"Daily regular"}],
  themes:["cream","terracotta","sunshine"], fonts:["rounded","serif","instrument"], layouts:["banner","center","split"], defaultGoal:"visit", products:true },
{ key:"restaurant", label:"restaurant", match:/\b(?:cloud kitchen|food joint|restaurant|dine-?in|dining|dhaba|biryani|tiffin|catering|mess|eatery)\b/i,
  variants:[{value:"dinein",label:"Dine-in restaurant",match:/\b(?:dine-?in|restaurant|dhaba)\b/i},{value:"cloud",label:"Cloud kitchen / delivery",match:/\b(?:cloud kitchen|delivery only)\b/i},
    {value:"catering",label:"Catering",match:/\bcatering\b/i},{value:"tiffin",label:"Tiffin service",match:/\b(?:tiffin|mess)\b/i}],
  services:[
    {name:"Breakfast combo",price:149,desc:"Idli/dosa or paratha with filter coffee, served hot till 11 AM.",dietary:["vegetarian"]},
    {name:"Lunch thali",price:199,desc:"Rice, dal, two sabzis, roti, curd and sweet — unlimited refills.",dietary:["vegetarian"]},
    {name:"Chicken biryani",price:279,desc:"Seeraga samba rice, dum-cooked, raita and salna on the side."},
    {name:"Family pack (serves 4)",price:699,desc:"Biryani, starter, gravy and dessert — weekend favourite."},
    {name:"Party catering (per head)",price:349,desc:"Live counters optional; we handle setup to cleanup."},
    {name:"Monthly tiffin plan",price:3999,desc:"Home-style lunch + dinner, delivered to PGs and offices."}],
  faqs:[["Do you deliver?","Yes — order on WhatsApp or call; delivery within 45 minutes nearby."],
    ["Bulk / party orders?","Book a day ahead; catering menus are customised to your budget."],
    ["Pure veg options?","Separate veg section and Jain preparations on request."],
    ["Table booking?","Reserve below for weekends — walk-ins wait 15–20 minutes at peak."]],
  headlines:["Hot, fresh and worth the trip — {name}","{name}: where {location} eats well","Recipes from home, portions that satisfy","Come hungry. Leave planning your next visit.","Real food, cooked to order"],
  subs:["No frozen shortcuts — masalas ground in-house, breads from the tandoor{location}.","Family portions, honest prices and taste that brings people back.","Dine in, take away or get it delivered hot to your door.","Loved by {audience} for consistent taste, every single day."],
  abouts:["{name} cooks the way our own family eats: fresh vegetables every morning, spices ground weekly, and nothing reheated twice.",
    "What started as a small eatery{location} now serves hundreds of regulars who trust us for everyday meals and celebrations alike.",
    "Our kitchen team has been with us for years — that's why the biryani tastes the same on your 1st and 100th visit."],
  ctas:{booking:["Reserve a table","Book for tonight"],sales:["Order food now","See the menu"],calls:["Call to order"],visit:["Visit us"],leads:["Catering enquiry"]},
  goalLabels:{booking:"Reserve a table",sales:"See menu & order food",calls:"Call / WhatsApp an order",visit:"Visit us — location & hours",leads:"Catering / party enquiries"},
  images:["1517248135467-4c7edcad34c4","1414235077428-338989a2e8c0","1504674900247-0877df9cc836","1552566626-52f8b828add9"],
  testimonials:[{name:"Deepak N.",quote:"Thali tastes like home food, not hotel food. I eat here four days a week.",role:"Lunch regular"},
    {name:"Farhana K.",quote:"Catered our office lunch for 80 people — hot, on time, everyone asked for the number.",role:"Catering client"},
    {name:"Suresh Babu",quote:"Biryani portion is generous and the salna is superb. Family pack is great value.",role:"Weekend customer"}],
  themes:["terracotta","dark","cream"], fonts:["display","serif","rounded"], layouts:["banner","center","grid"], defaultGoal:"booking" },
{ key:"gym", label:"gym / fitness studio", match:/\b(?:fitness studio|dance studio|dance class(?:es)?|personal trainer|gym|fitness|yoga|zumba|crossfit|workout|pilates)\b/i,
  variants:[{value:"gym",label:"Gym",match:/\b(?:gym|weight training)\b/i},{value:"yoga",label:"Yoga studio",match:/\b(?:yoga|pilates)\b/i},
    {value:"crossfit",label:"CrossFit / functional",match:/\b(?:crossfit|functional training)\b/i},{value:"dance",label:"Dance / Zumba",match:/\b(?:dance|zumba)\b/i}],
  services:[
    {name:"Monthly membership",price:1499,desc:"Full floor access, locker, diet chart and monthly body analysis."},
    {name:"Quarterly plan",price:3999,desc:"Save 11% with freeze option for travel or illness."},
    {name:"Personal training (12 sessions)",price:7999,desc:"1-to-1 coaching, custom program and WhatsApp check-ins."},
    {name:"Yoga batch (monthly)",price:999,desc:"Morning and evening batches for all levels, mats provided."},
    {name:"Weight-loss program (8 weeks)",price:5999,desc:"Training + nutrition + weekly weigh-ins with a coach."},
    {name:"Free trial session",price:0,desc:"Try a full workout with a trainer before you decide."}],
  faqs:[["Is there a free trial?","Yes — your first session is free. Book below and just bring workout shoes."],
    ["What are the timings?","5 AM to 10 PM, all seven days. Peak hours are 6–9 AM and 6–9 PM."],
    ["I'm a complete beginner. Is this for me?","Absolutely — most members start as beginners. Your first week is trainer-guided."],
    ["Can I freeze my membership?","Yes, quarterly and longer plans include freeze days for travel or medical reasons."]],
  headlines:["Stronger every day at {name}","Your first workout at {name} is free","No crowds. No judgement. Just progress.","{name} — fitness that fits your life{location}","Train hard, recover smart, stay consistent"],
  subs:["Certified trainers, clean equipment and plans built for {audience}{location}.","Weight loss, muscle gain or general fitness — a coach tracks your progress weekly.","Open 5 AM–10 PM. Come before work or after; we'll be ready.","Transparent pricing, no lock-in tricks, real results."],
  abouts:["{name} is built for people who have tried and quit before. Small batches, trainers who know your name, and progress you can measure every month.",
    "We keep equipment maintained, floors clean and music motivating — the basics done right, every day{location}.",
    "From first-timers to athletes, {audience} train here because the coaching is personal and the community keeps you honest."],
  ctas:{booking:["Claim free trial","Book a trial session"],leads:["Get membership details"],calls:["Call the gym"],visit:["Visit the gym"],sales:["See plans & pricing"]},
  goalLabels:{booking:"Book a free trial session",sales:"See membership plans & prices",leads:"Enquire about membership",calls:"Call / WhatsApp us",visit:"Visit the gym — timings & location"},
  images:["1534438327276-14e5300c3a48","1571019613454-1cb2f99b2d8b","1517836357463-d25dfeac3438","1544367567-0f2fcb009e0b"],
  testimonials:[{name:"Karthik R.",quote:"Lost 9 kg in three months. The weekly check-ins kept me from giving up.",role:"Weight-loss program"},
    {name:"Meera Joshi",quote:"As a beginner I was nervous, but trainers correct your form without making it awkward.",role:"Member since 2024"},
    {name:"Imran S.",quote:"Equipment is always working and never overcrowded at 6 AM. Rare combination.",role:"Quarterly member"}],
  themes:["dark","slate","sunshine"], fonts:["condensed","geometric","instrument"], layouts:["banner","grid","center"], defaultGoal:"booking" },
{ key:"coaching", label:"coaching / academy", match:/\b(?:spoken english|crash course|online courses?|coaching institute|training institute|coaching|tuition|academy|classes|courses|institute|ielts|neet|jee|upsc|training cent\w*)\b/i,
  variants:[{value:"school",label:"School subjects (6–12)",match:/\b(?:school subjects|class (?:6|7|8|9|10|11|12)|board exams?)\b/i},
    {value:"competitive",label:"Competitive exams",match:/\b(?:neet|jee|upsc|ssc|bank exam|competitive)\b/i},
    {value:"spoken",label:"Spoken English / skills",match:/\b(?:spoken english|ielts|english speaking)\b/i},
    {value:"coding",label:"Coding for kids/adults",match:/\b(?:coding|programming)\b/i}],
  services:[
    {name:"Foundation batch (monthly)",price:2999,desc:"Concept-first teaching for school subjects with weekly tests."},
    {name:"Board exam crash course",price:9999,desc:"Revision, previous papers and answer-writing practice."},
    {name:"Competitive exam program",price:24999,desc:"Full syllabus coverage, test series and rank analysis."},
    {name:"Spoken English (8 weeks)",price:4999,desc:"Daily speaking practice, small groups, interview preparation."},
    {name:"1-to-1 mentoring",price:14999,desc:"Personal teacher, custom plan and parent progress calls."},
    {name:"Free demo class",price:0,desc:"Attend a real class before enrolling — no obligation."}],
  faqs:[["What is the batch size?","Maximum 20 students, so every doubt gets heard."],
    ["Is there a demo class?","Yes, the first class is free — enquire below to reserve a seat."],
    ["How do parents track progress?","Monthly test reports and parent-teacher calls; scores shared on WhatsApp."],
    ["Do you provide study material?","Yes — notes, practice sheets and previous-year papers are included."]],
  headlines:["Small batches. Big results at {name}","{name} — where concepts click","Marks improve when understanding does","Learn from teachers who track every student","Your rank is built in the classroom"],
  subs:["Personal attention, weekly tests and honest progress reports for {audience}{location}.","Experienced faculty, limited seats and a free demo class to start.","We teach concepts first — marks follow naturally.","Batches for school, boards and competitive exams under one roof."],
  abouts:["{name} keeps batches deliberately small. Teachers know each student's weak topics and revisit them until they are strengths.",
    "Parents choose us{location} because we report progress honestly — test scores, attendance and what we are doing about both.",
    "Our faculty combine subject depth with exam strategy, so {audience} walk into the hall calm and prepared."],
  ctas:{leads:["Book a free demo class","Enquire about batches"],booking:["Reserve a demo seat"],calls:["Call the academy"],visit:["Visit the centre"],sales:["See courses & fees"]},
  goalLabels:{leads:"Enquire / book a free demo class",sales:"See courses & fees",booking:"Reserve a seat in the next batch",calls:"Call the academy",visit:"Visit the centre"},
  images:["1522202176988-66273c2fd55f","1509062522246-3755977927d7","1434030216411-0b793f4b4173","1456513080510-7bf3a84b82f8"],
  testimonials:[{name:"Mrs. Lakshmi",quote:"My son's maths went from 58 to 91 in two terms. The weekly tests made the difference.",role:"Parent, Class 10"},
    {name:"Aditya Verma",quote:"NEET mock analysis showed exactly which chapters were costing me marks.",role:"NEET student"},
    {name:"Revathi K.",quote:"Spoken English batch actually made me speak daily. Got through my interview.",role:"Spoken English"}],
  themes:["ocean","sunshine","cream"], fonts:["geometric","instrument","rounded"], layouts:["left","grid","split"], defaultGoal:"leads" },
{ key:"school", label:"school", match:/\b(?:school|kindergarten|playschool|pre-?school|vidyalaya|cbse|icse|matriculation|montessori)\b/i,
  variants:[{value:"preschool",label:"Preschool / kindergarten",match:/\b(?:playschool|pre-?school|kindergarten|montessori)\b/i},
    {value:"primary",label:"Primary school",match:/\bprimary school\b/i},{value:"secondary",label:"Secondary / higher secondary",match:/\b(?:secondary|higher secondary)\b/i},
    {value:"residential",label:"Residential school",match:/\b(?:residential|boarding)\b/i}],
  services:[
    {name:"Pre-KG to UKG program",price:35000,desc:"Play-based early learning, phonics and motor-skill development. Annual fee."},
    {name:"Primary (Classes 1–5)",price:48000,desc:"Strong foundations in language, maths and curiosity-driven science. Annual fee."},
    {name:"Middle school (6–8)",price:55000,desc:"Concept depth, labs, sports and club activities. Annual fee."},
    {name:"Secondary (9–10)",price:62000,desc:"Board-focused teaching with mentoring and career guidance. Annual fee."},
    {name:"Transport facility",price:18000,desc:"GPS-tracked buses with trained attendants. Annual fee."},
    {name:"After-school activities",price:12000,desc:"Music, art, coding and sports clubs. Annual fee."}],
  faqs:[["When do admissions open?","Admissions open in November for the next academic year; early applicants get priority for limited seats."],
    ["What is the student-teacher ratio?","We maintain 20:1 in early years and 30:1 in higher classes."],
    ["Is transport available?","Yes, GPS-tracked buses cover all major areas nearby with a trained attendant on each route."],
    ["Can we visit the campus?","Absolutely — book a campus tour below and meet our teachers."]],
  headlines:["Where {audience} love to learn — {name}","{name}: strong roots, bright futures","Admissions open at {name}","A school that knows every child by name","Learning with joy, growing with values"],
  subs:["Safe campus, caring teachers and a curriculum that builds concepts, not just marks{location}.","Small classes, daily parent updates and activities beyond textbooks.","Book a campus tour and see a school day as it really is.","Admissions open — limited seats per class, transparent fees."],
  abouts:["{name} believes children learn best when they feel safe, known and curious. Our teachers track each child's reading, numeracy and confidence — and share it with parents every term.",
    "Set{location}, our campus balances academics with sports, art and values, so {audience} grow as whole people.",
    "From phonics in kindergarten to board mentoring in Class 10, {name} keeps one promise: no child is invisible here."],
  ctas:{leads:["Apply for admission","Book a campus tour"],booking:["Book a campus visit"],calls:["Call the school office"],visit:["Visit our campus"],sales:["See fee structure"]},
  goalLabels:{leads:"Admission enquiries & campus tours",sales:"See fees & facilities",booking:"Book a campus tour",calls:"Call the school office",visit:"Visit the campus"},
  images:["1580582932707-520aed937b7b","1503676260728-1c00da094a0b","1497633762265-9d179a990aa6","1427504494785-3a9ca7044f45"],
  testimonials:[{name:"Nithya & Raj",quote:"Teachers send daily updates; our daughter runs to school every morning.",role:"Parents, UKG"},
    {name:"S. Balaji",quote:"Class 10 mentoring and revision plan took my son to 96%.",role:"Parent, Class 10"},
    {name:"Dr. Aisha Khan",quote:"As a doctor I checked safety first — transport, infirmary, supervision are all solid.",role:"Parent, Class 4"}],
  themes:["sunshine","ocean","cream"], fonts:["rounded","geometric","humanist"], layouts:["center","split","grid"], defaultGoal:"leads" },
{ key:"agency", label:"agency", match:/\b(?:marketing agency|digital marketing|social media management|design studio|consulting firm|advertising agency|branding agency|agency|advertising|branding|seo)\b/i,
  variants:[{value:"marketing",label:"Marketing agency",match:/\b(?:marketing|seo|ads)\b/i},{value:"design",label:"Design studio",match:/\b(?:design|branding)\b/i},
    {value:"social",label:"Social media studio",match:/\b(?:social media|content studio)\b/i},{value:"consulting",label:"Consulting",match:/\bconsult\w*\b/i}],
  services:[
    {name:"Starter growth package",price:14999,desc:"Social media, Google profile and monthly content plan. Per month."},
    {name:"Growth package",price:29999,desc:"Ads management, landing page and lead tracking dashboard. Per month."},
    {name:"Scale package",price:49999,desc:"Full-funnel campaigns, creative studio and weekly optimisation. Per month."},
    {name:"Brand identity sprint",price:39999,desc:"Logo, colours, typography and brand guidelines in 2 weeks."},
    {name:"Website design & build",price:59999,desc:"Fast, conversion-focused website with copy and SEO basics."},
    {name:"Free growth audit",price:0,desc:"We review your funnel and share 5 fixes — no pitch deck."}],
  faqs:[["How fast can we start?","Kickoff within 3 working days of signing; first campaigns live in week one."],
    ["Is there a lock-in contract?","No — monthly plans, cancel anytime. We earn the renewal every month."],
    ["How do you report results?","A live dashboard plus a weekly summary in plain language: spend, leads, cost per lead."],
    ["Who owns the ad accounts and creative?","You do. Everything is built in your accounts from day one."]],
  headlines:["Marketing that shows up in your sales — {name}","{name} grows {audience} with work that works","More leads. Less guesswork.","Your growth team, without the payroll","Brands people remember, campaigns that convert"],
  subs:["Strategy, creative and ads under one roof — reported in numbers you understand{location}.","We have helped local brands turn enquiries into a predictable pipeline.","No lock-ins, no vanity metrics. Just work tied to revenue.","Book a free audit and see exactly where your funnel leaks."],
  abouts:["{name} is a compact team of strategists, designers and media buyers who prefer results to awards. Every engagement starts with your numbers, not our portfolio.",
    "We work with {audience} who want a partner, not a vendor — weekly calls, transparent dashboards and honest advice when something is not working.",
    "Based{location}, we blend local market insight with disciplined testing, so budgets go to what converts."],
  ctas:{leads:["Get a free growth audit","Book a strategy call"],booking:["Book a discovery call"],sales:["See packages & pricing"],calls:["Call the studio"],visit:["Visit our studio"]},
  goalLabels:{leads:"Get enquiries / free audit requests",sales:"Show packages & pricing",booking:"Book discovery calls",calls:"Call the agency",visit:"Visit the studio"},
  images:["1552664730-d307ca884978","1460925895917-afdab827c52f","1533750349088-cd871a92f312","1553877522-43269d4ea984"],
  testimonials:[{name:"Harish Menon",quote:"Cost per lead dropped 40% in two months, and I can see every rupee on the dashboard.",role:"Clinic chain owner"},
    {name:"Sarah Thomas",quote:"They rebuilt our brand and website; enquiries doubled before ads even started.",role:"Boutique founder"},
    {name:"Naveen Gupta",quote:"First agency that tells us when NOT to spend. That honesty is rare.",role:"D2C brand"}],
  themes:["minimal","royal","dark"], fonts:["geometric","display","instrument"], layouts:["minimal","grid","left"], defaultGoal:"leads" },
{ key:"software", label:"software / IT", match:/\b(?:accounting software|billing software|crm software|app development|web development|it services|tech startup|product studio|software|saas|erp|crm)\b/i,
  variants:[{value:"product",label:"Software product (SaaS)",match:/\b(?:saas|software product)\b/i},{value:"services",label:"IT services",match:/\b(?:it services|outsourc\w*)\b/i},
    {value:"apps",label:"App development",match:/\b(?:app development|mobile app)\b/i},{value:"erp",label:"ERP / business software",match:/\b(?:erp|crm|billing software)\b/i}],
  services:[
    {name:"Starter plan",price:499,desc:"Core features for small teams, email support. Per month."},
    {name:"Growth plan",price:999,desc:"Automations, reports and priority support. Per month."},
    {name:"Scale plan",price:2499,desc:"Advanced controls, API access and dedicated manager. Per month."},
    {name:"Custom development",price:149999,desc:"Web/mobile product built to spec with weekly demos."},
    {name:"Migration & onboarding",price:9999,desc:"Data import, team training and go-live support."},
    {name:"Free trial (14 days)",price:0,desc:"Full Growth features, no card required."}],
  faqs:[["Is there a free trial?","Yes — 14 days of the Growth plan, no credit card needed."],
    ["Can you migrate our existing data?","Yes, we import from Excel and most popular tools during onboarding."],
    ["What support do you offer?","Chat and email on all plans; phone and a dedicated manager on Scale."],
    ["Is our data secure?","Encrypted in transit and at rest, daily backups, role-based access."]],
  headlines:["Software {audience} actually enjoy using","{name} — run your business from one screen","Less spreadsheet chaos. More done.","Built for Indian businesses, priced for them too","Your operations, finally in one place"],
  subs:["Set up in a day, supported by humans who answer fast{location}.","GST-ready billing, WhatsApp updates and reports your CA will love.","Start free for 14 days. Cancel anytime, export everything.","Trusted by teams who outgrew Excel but not their budgets."],
  abouts:["{name} was built after watching small teams drown in registers and spreadsheets. Every feature exists because a real business asked for it.",
    "We are a product team{location} that ships weekly and answers support ourselves — no ticket black holes.",
    "From onboarding to migration, {audience} get a named human who knows their account."],
  ctas:{leads:["Start free trial","Book a demo"],booking:["Book a product demo"],sales:["See pricing"],calls:["Talk to sales"],visit:["Meet the team"]},
  goalLabels:{leads:"Demo & trial signups",sales:"Show plans & pricing",booking:"Book product demos",calls:"Talk to the sales team",visit:"Visit / meet the team"},
  images:["1555066931-4365d14bab8c","1498050108023-c5249f4df085","1461749280684-dccba630e2f6","1517180102446-f3ece451e9d8"],
  testimonials:[{name:"Rohan Kapoor",quote:"Migrated from Excel in two days. Billing time dropped from hours to minutes.",role:"Trading firm"},
    {name:"Jasmine D'Souza",quote:"Support replies in minutes, and features we request actually ship.",role:"Clinic admin"},
    {name:"Prakash Yadav",quote:"The reports alone are worth it — month-end closing is no longer a nightmare.",role:"Distributor"}],
  themes:["slate","royal","minimal"], fonts:["mono","geometric","instrument"], layouts:["grid","minimal","split"], defaultGoal:"leads" },
{ key:"trader", label:"shop / trading", match:/\b(?:general store|wholesale|retail|textile|distributor|trader|shop|store|dealers?)\b/i,
  variants:[{value:"retail",label:"Retail shop",match:/\b(?:retail|shop|store)\b/i},{value:"wholesale",label:"Wholesale / distribution",match:/\b(?:wholesale|distributor)\b/i},
    {value:"textile",label:"Textiles / garments",match:/\b(?:textile|garments?|fabric)\b/i},{value:"hardware",label:"Hardware / building materials",match:/\b(?:hardware|building materials?|plywood|sanitary)\b/i}],
  services:[
    {name:"Bulk / wholesale orders",price:0,desc:"Trade pricing for resellers with GST invoice and credit terms."},
    {name:"Home delivery",price:0,desc:"Free delivery nearby on orders above ₹500, same day."},
    {name:"GST billing",price:0,desc:"Proper GST invoice on every purchase — claim your input credit."},
    {name:"Festival offers",price:0,desc:"Seasonal combos and price drops announced on WhatsApp first."},
    {name:"Easy returns",price:0,desc:"7-day exchange on unused items with bill."},
    {name:"Order on WhatsApp",price:0,desc:"Send your list, we pack and deliver — pay on delivery."}],
  faqs:[["Do you deliver?","Yes, within the city on orders above ₹500, usually the same day."],
    ["GST billing available?","Yes — share your GSTIN and we will issue a proper tax invoice."],
    ["Wholesale rates for resellers?","Yes, trade pricing with volume slabs. Enquire below for the rate card."],
    ["Payment options?","UPI, cards, cash and credit for regular trade customers."]],
  headlines:["Quality stock, honest prices — {name}","{name}: your neighbourhood store{location}","Wholesale rates, retail warmth","Everything you need, priced fairly","Trusted by {audience} for years"],
  subs:["GST billing, home delivery and prices we are happy to print{location}.","Order on WhatsApp, pay on delivery. Simple as that.","Fresh stock every week, old-fashioned service every day.","Trade enquiries welcome — volume pricing that works."],
  abouts:["{name} has served {location} with a simple rule: sell only what we would buy ourselves, at a price we can explain.",
    "From daily needs to bulk trade orders, {audience} rely on our stock depth and honest billing.",
    "We are a family-run business — when you call, you speak to someone who knows the shelves."],
  ctas:{sales:["Order on WhatsApp","See today's offers"],calls:["Call the shop"],visit:["Visit the store"],leads:["Wholesale enquiry"],booking:["Reserve your order"]},
  goalLabels:{sales:"Orders & offers (WhatsApp ordering)",visit:"Visit the store — location & hours",calls:"Call the shop",leads:"Wholesale / trade enquiries",booking:"Reserve items for pickup"},
  images:["1441986300917-64674bd600d8","1472851294608-062f824d29cc","1567401893414-76b7b1e5a7a5","1604719312566-8912e9227c6a"],
  testimonials:[{name:"Muthu Kumar",quote:"Rates are fair and billing is proper GST. My go-to supplier for three years.",role:"Retail customer"},
    {name:"Seema Agarwal",quote:"WhatsApp order delivered in two hours, exactly as listed. Very reliable.",role:"Home delivery"},
    {name:"Joseph Mathew",quote:"Wholesale slabs are transparent — no bargaining games.",role:"Trade buyer"}],
  themes:["cream","sunshine","ocean"], fonts:["classic","instrument","humanist"], layouts:["grid","left","center"], defaultGoal:"sales", products:true },
{ key:"grocery", label:"grocery", match:/\b(?:vegetables? (?:shop|store)|organic store|provision store|daily needs|grocery|kirana|provisions?|supermarket)\b/i,
  variants:[{value:"kirana",label:"Kirana / provision store",match:/\b(?:kirana|provisions?)\b/i},{value:"supermarket",label:"Supermarket",match:/\bsupermarket\b/i},
    {value:"organic",label:"Organic store",match:/\borganic\b/i},{value:"vegetables",label:"Vegetables & fruits",match:/\b(?:vegetables?|fruits?)\b/i}],
  services:[
    {name:"Fresh vegetables (daily)",price:0,desc:"Sourced every morning from the local market — no cold-storage week-olds."},
    {name:"Monthly provisions pack",price:2999,desc:"Rice, atta, dal, oil and essentials for a family of four, delivered monthly."},
    {name:"Home delivery",price:0,desc:"Free within 3 km on orders above ₹499; order by WhatsApp."},
    {name:"Dairy & bakery",price:0,desc:"Milk, curd, paneer and bread stocked fresh twice a day."},
    {name:"Bulk rice & grains",price:0,desc:"25 kg bags at wholesale rates with home delivery."},
    {name:"Monthly credit account",price:0,desc:"Regular families can run a monthly account, settled on salary day."}],
  faqs:[["What are delivery timings?","Order by 8 PM for same-day delivery nearby; morning slots for monthly packs."],
    ["Minimum order for free delivery?","₹499 within 3 km. Smaller orders have a ₹30 delivery fee."],
    ["Do you stock organic / millet options?","Yes — millets, cold-pressed oils and organic staples in a dedicated section."],
    ["Can I order on WhatsApp?","Yes, send your list and we confirm price and delivery time."]],
  headlines:["Fresh every morning at {name}","{name} — groceries without the queue","From farm to your kitchen, daily","Monthly provisions, sorted in one order","Your daily needs, delivered fresh"],
  subs:["Vegetables sourced at dawn, provisions at honest prices{location}.","WhatsApp your list; we deliver within hours.","Monthly family packs and credit accounts for regulars.","Quality {audience} can taste, prices they can trust."],
  abouts:["{name} starts at 4 AM in the wholesale market so your vegetables are hours old, not days. That has been our routine for years.",
    "We know our regulars by name and their monthly lists by heart — kirana service with supermarket range{location}.",
    "Fair weights, printed bills and fresh stock: the three things {audience} ask for, done daily."],
  ctas:{sales:["Order groceries","WhatsApp your list"],visit:["Visit the store"],calls:["Call to order"],leads:["Monthly pack enquiry"],booking:["Schedule delivery"]},
  goalLabels:{sales:"Grocery orders (WhatsApp / delivery)",visit:"Visit the store",calls:"Call to order",leads:"Monthly pack / bulk enquiries",booking:"Schedule a delivery slot"},
  images:["1542838132-92c53300491e","1578911373434-0cb395d2cbfb","1540420773420-3366772f4999","1506617420156-8e4536971650"],
  testimonials:[{name:"Radha Krishnan",quote:"Vegetables are genuinely fresh — my monthly pack arrives on the 1st without reminders.",role:"Monthly customer"},
    {name:"Sameer Khan",quote:"WhatsApp order at 7 PM, delivered by 8:30. Prices match the shop board.",role:"Delivery customer"},
    {name:"Latha Venkat",quote:"They remember my family's list better than I do. Old-school service.",role:"Regular since 2019"}],
  themes:["cream","sunshine","ocean"], fonts:["rounded","instrument","classic"], layouts:["grid","center","left"], defaultGoal:"sales", products:true },
];
INDUSTRIES.push(
{ key:"realestate", label:"real estate", match:/\b(?:real ?estate|housing project|propert\w*|plots?|flats?|apartments?|realtor|villas?)\b/i,
  variants:[{value:"plots",label:"Plots & land",match:/\b(?:plots?|land)\b/i},{value:"flats",label:"Flats & apartments",match:/\b(?:flats?|apartments?)\b/i},
    {value:"rentals",label:"Rentals",match:/\b(?:rentals?|rent)\b/i},{value:"commercial",label:"Commercial spaces",match:/\b(?:commercial|office space|shops? for (?:rent|sale))\b/i}],
  services:[
    {name:"Guided site visit",price:0,desc:"Free site visits with pickup from nearby landmarks on weekends."},
    {name:"Home loan assistance",price:0,desc:"We coordinate with banks and track your loan to disbursal."},
    {name:"Legal verification",price:0,desc:"Title, EC and approval checks shared before you pay a token."},
    {name:"Registration support",price:0,desc:"Documentation and registrar-office assistance end to end."},
    {name:"Resale & rental help",price:0,desc:"List your property with verified buyer/tenant matching."},
    {name:"NRI desk",price:0,desc:"Video walkthroughs and PoA coordination for overseas buyers."}],
  faqs:[["Are titles verified?","Yes — legal verification and approval copies are shared before booking."],
    ["Are site visits free?","Yes, guided visits are free; weekend pickup is available nearby."],
    ["Do you help with home loans?","Yes, we work with major banks and NBFCs and track your application."],
    ["What is the booking amount?","Typically ₹50,000–₹1 lakh depending on the project, fully documented."]],
  headlines:["Homes with clear titles at {name}","{name} — plots and flats you can verify","Buy with confidence{location}","Your next address starts here","Verified properties. Guided visits. No pressure."],
  subs:["Every listing legally verified, every price explained{location}.","Free site visits, loan assistance and registration support under one roof.","For {audience} who want paperwork as clean as the property.","See it, verify it, then decide — in that order."],
  abouts:["{name} sells only properties we have legally verified ourselves. If a title has a problem, it never reaches this page.",
    "We have helped hundreds of families{location} buy without the usual anxiety — transparent pricing, documented advances, guided registration.",
    "From first site visit to key handover, one advisor stays with you. No hand-offs, no surprises."],
  ctas:{booking:["Book a site visit"],leads:["Get property details","Request a callback"],calls:["Call our advisor"],visit:["Visit our office"],sales:["See available properties"]},
  goalLabels:{booking:"Book site visits",leads:"Property enquiries & callbacks",sales:"Show listings & prices",calls:"Call an advisor",visit:"Visit our office"},
  images:["1560518883-ce09059eeffa","1600585154340-be6161a56a0c","1512917774080-9991f1c4c750","1600607687939-ce8a6c25118c"],
  testimonials:[{name:"Venkat Rao",quote:"They showed EC and approvals before asking for any token. That sealed it.",role:"Plot buyer"},
    {name:"Shalini Dubey",quote:"Loan, registration, even interior contacts — handled. We just showed up to sign.",role:"Flat buyer"},
    {name:"George Thomas",quote:"Bought from Dubai over video calls. Paperwork was exactly as promised.",role:"NRI buyer"}],
  themes:["royal","minimal","dark"], fonts:["display","geometric","serif"], layouts:["split","banner","minimal"], defaultGoal:"booking" },
{ key:"wedding", label:"wedding / events", match:/\b(?:wedding planner|event planner|wedding|marriage|banquet|bridal|mehendi|sangeet)\b/i,
  variants:[{value:"planning",label:"Wedding planning",match:/\b(?:wedding planning|planner)\b/i},{value:"decor",label:"Décor & flowers",match:/\b(?:d[eé]cor|flowers?)\b/i},
    {value:"venue",label:"Venue / banquet hall",match:/\b(?:venue|banquet|hall)\b/i},{value:"full",label:"Full-service weddings",match:/\b(?:full-service|complete wedding|end to end)\b/i}],
  services:[
    {name:"Silver package",price:49999,desc:"Décor, stage, lighting and guest management for up to 300 guests."},
    {name:"Gold package",price:99999,desc:"Premium décor, catering coordination, photography and hospitality desk."},
    {name:"Platinum package",price:199999,desc:"Designer themes, celebrity chef catering, films and concierge for family."},
    {name:"Décor only",price:29999,desc:"Stage, entrance, mandap and floral styling to your theme."},
    {name:"Mehendi & sangeet",price:19999,desc:"Artists, dhol, sound and colourful setups for pre-wedding events."},
    {name:"Venue booking",price:39999,desc:"AC hall with dining, rooms for family and ample parking."}],
  faqs:[["How early should we book?","3–6 months ahead for peak dates; popular muhurtham days fill a year early."],
    ["What advance is needed?","30% blocks your date; the rest is split across milestones."],
    ["Can packages be customised?","Completely — themes, menus and rituals are planned around your family."],
    ["Do you travel for destination weddings?","Yes, we plan weddings across India with our own core team."]],
  headlines:["Your day, beautifully planned by {name}","{name} — weddings families remember fondly","You enjoy the day. We run it.","Dream weddings without the running around","Celebrations crafted around your story"],
  subs:["Décor, catering, photography and hospitality — one accountable team{location}.","Transparent packages, milestone payments, zero last-minute surprises.","For {audience} who want to be guests at their own wedding.","Book a date check — peak muhurthams go fast."],
  abouts:["{name} has planned weddings from intimate 100-guest ceremonies to 2,000-guest celebrations. The constant: one team answerable for everything.",
    "We plan around your rituals and your family, not a template — themes, menus and timelines are built with you.",
    "Parents trust us{location} because budgets are written down, vendors are vetted, and the day runs on a minute-by-minute plan."],
  ctas:{booking:["Check my date","Book a consultation"],leads:["Get package details"],calls:["Call our planner"],visit:["Visit our venue"],sales:["See packages"]},
  goalLabels:{booking:"Date checks & consultations",leads:"Package enquiries",sales:"Show packages & prices",calls:"Call the planner",visit:"Visit the venue"},
  images:["1519741497674-611481863552","1511285560929-80b456fea0bc","1465495976277-4387d4b0b4c6","1583939003579-730e3918a45a"],
  testimonials:[{name:"Anitha & Karthik",quote:"We actually enjoyed our wedding. Their team handled everything, even a rain plan.",role:"Married Dec 2025"},
    {name:"Mr. Subramani",quote:"As the bride's father, I was a guest for the first time. Worth every rupee.",role:"Father of the bride"},
    {name:"Ritu Malhotra",quote:"Décor looked like the mood board, catering got compliments all night.",role:"Gold package"}],
  themes:["rose","cream","dark"], fonts:["display","serif","rounded"], layouts:["banner","center","split"], defaultGoal:"booking" },
{ key:"photography", label:"photography", match:/\b(?:photo studio|portrait studio|photograph\w*|videograph\w*|cinematograph\w*|photo ?shoot)\b/i,
  variants:[{value:"portrait",label:"Portraits & family",match:/\b(?:portraits?|family|baby|newborn)\b/i},{value:"commercial",label:"Commercial / product",match:/\b(?:commercial|product photography|brand shoot)\b/i},
    {value:"events",label:"Events & celebrations",match:/\b(?:events?|birthday|corporate)\b/i},{value:"studio",label:"Studio shoots",match:/\bstudio shoots?\b/i}],
  services:[
    {name:"Portrait session",price:4999,desc:"1-hour studio session, 15 edited photos, same-week delivery."},
    {name:"Family / baby shoot",price:7999,desc:"Relaxed 2-hour session at studio or home, props included."},
    {name:"Event coverage (half day)",price:14999,desc:"Candid + traditional coverage, 300+ edited photos."},
    {name:"Product photography (20 SKUs)",price:9999,desc:"E-commerce ready images on white and lifestyle setups."},
    {name:"Corporate headshots (team)",price:14999,desc:"On-site setup, consistent lighting, 48-hour delivery."},
    {name:"Photo album (premium)",price:6999,desc:"Lay-flat album with design proof before printing."}],
  faqs:[["How fast do we get photos?","Edited photos within 5–7 days; rush delivery available."],
    ["Do you travel for shoots?","Yes, across the city included; outstation travel at actuals."],
    ["Can we choose the photos to edit?","Yes — you shortlist from proofs, we edit your favourites."],
    ["What advance is needed?","30% to block your date, balance on delivery."]],
  headlines:["Moments, kept beautifully by {name}","{name} — photography with patience and light","Photos you'll frame, not just post","Stories told in honest frames","Your celebration, seen by an artist's eye"],
  subs:["Candid, unobtrusive coverage and edits that look like you{location}.","Studio, home or venue — we bring the light with us.","For {audience} who want memories, not poses.","Check your date — weekends book out weeks ahead."],
  abouts:["{name} shoots the way memories feel: honest light, real expressions, no over-editing. Every gallery is curated by the photographer who shot it.",
    "From newborns to brand campaigns, {audience} trust our calm direction and dependable delivery.",
    "Based{location}, we travel wherever the story is — with backup gear and backup plans."],
  ctas:{booking:["Check my date","Book a shoot"],leads:["Get a quote"],sales:["See packages"],calls:["Call the studio"],visit:["Visit the studio"]},
  goalLabels:{booking:"Shoot date bookings",leads:"Quote enquiries",sales:"Show packages & prices",calls:"Call the studio",visit:"Visit the studio"},
  images:["1516035069371-29a1b244cc32","1493863641943-9b68992a8d07","1471341971476-ae15ff5dd4ea","1554048612-b6a482bc67e5"],
  testimonials:[{name:"Divya Menon",quote:"Baby shoot was so patient — photos are pure joy, delivered in four days.",role:"Family shoot"},
    {name:"CloudNine Apparel",quote:"Product photos lifted our marketplace conversion noticeably.",role:"E-commerce client"},
    {name:"Rahul & Sneha",quote:"Candid shots caught moments we didn't even see happening.",role:"Event coverage"}],
  themes:["dark","minimal","slate"], fonts:["display","instrument","mono"], layouts:["banner","minimal","grid"], defaultGoal:"booking" },
{ key:"repair", label:"repair / home services", match:/\b(?:appliance repair|service cent\w*|ac service|pest control|home services?|repair\w*|plumb\w*|electrician|appliance|mechanic|carpenter|handyman)\b/i,
  variants:[{value:"appliance",label:"Appliance repair",match:/\b(?:appliance|fridge|washing machine|ac|air condition\w*)\b/i},
    {value:"home",label:"Plumbing / electrical",match:/\b(?:plumb\w*|electric\w*)\b/i},{value:"electronics",label:"Mobile / electronics",match:/\b(?:mobile|electronics|laptop)\b/i},
    {value:"general",label:"General home services",match:/\b(?:home services?|handyman|pest control|carpenter)\b/i}],
  services:[
    {name:"Inspection visit",price:299,desc:"Diagnosis at your door; adjusted in the repair bill if you proceed."},
    {name:"AC general service",price:599,desc:"Foam-jet cleaning, gas check and cooling test."},
    {name:"Washing machine repair",price:999,desc:"Motor, drum, PCB and inlet issues with genuine spares."},
    {name:"Plumbing visit",price:399,desc:"Leaks, blockages, taps and fittings — fixed same visit."},
    {name:"Electrical work",price:399,desc:"Switches, wiring, fans, lights and inverter installation."},
    {name:"Repair with warranty",price:1999,desc:"Major repairs covered by 90-day parts + labour warranty."}],
  faqs:[["Is there a warranty?","90 days on parts and labour for repairs we carry out."],
    ["Same-day service?","Book before noon for a same-day visit in most areas."],
    ["How is pricing decided?","Fixed visit fee, estimate before work begins — no surprises after."],
    ["Are technicians verified?","Yes, ID-verified and trained; you get name and photo before arrival."]],
  headlines:["Fixed today, guaranteed — {name}","{name}: honest repairs{location}","Upfront pricing. Warranty in writing.","The repair team neighbours recommend","Broken? Consider it handled"],
  subs:["Verified technicians, genuine spares and prices told before work starts{location}.","Same-day slots for AC, plumbing, electrical and appliances.","90-day warranty on parts and labour. Always.","Book in a minute; pay after the job is done."],
  abouts:["{name} was built to fix the worst part of repairs: not knowing the price or the person at your door. Both are confirmed before we arrive.",
    "Our technicians are salaried and trained, not gig workers — so quality and warranty actually mean something.",
    "{audience} call us back because estimates hold and repairs last."],
  ctas:{booking:["Book a technician","Book same-day service"],calls:["Call for repair"],leads:["Get an estimate"],visit:["Visit our centre"],sales:["See service prices"]},
  goalLabels:{booking:"Book a service visit",calls:"Call for urgent repair",leads:"Estimate enquiries",sales:"Show service price list",visit:"Visit the service centre"},
  images:["1621905251189-08b45d6a269e","1504148455328-c376907d081c","1530124566582-a618bc2615dc","1581092160562-40aa08e78837"],
  testimonials:[{name:"Geetha R.",quote:"AC cooling fixed same day, price exactly as quoted on the phone.",role:"AC service"},
    {name:"Ashok Patil",quote:"Washing machine PCB repaired with warranty card. Still running a year later.",role:"Appliance repair"},
    {name:"Fathima S.",quote:"Technician photo and ID shared before arrival — felt safe as a woman living alone.",role:"Plumbing"}],
  themes:["ocean","sunshine","slate"], fonts:["instrument","condensed","classic"], layouts:["left","grid","center"], defaultGoal:"booking" },
{ key:"automobile", label:"automobile", match:/\b(?:car service|bike service|car wash|auto parts|car dealer|vehicle service|car repair|bike repair|vehicle repair|two wheeler|four wheeler|automobile|tyres?)\b/i,
  variants:[{value:"service",label:"Vehicle service & repair",match:/\b(?:vehicle|car|bike) (?:service|repair)\b/i},{value:"wash",label:"Car wash & detailing",match:/\b(?:car wash|wash|detailing|polish)\b/i},
    {value:"parts",label:"Auto parts & accessories",match:/\b(?:auto parts|accessories|tyres?)\b/i},{value:"sales",label:"Vehicle sales",match:/\b(?:dealer|vehicle sales|used cars?)\b/i}],
  services:[
    {name:"General service (car)",price:3499,desc:"Oil, filters, 40-point check, wash and vacuum included."},
    {name:"Bike general service",price:999,desc:"Oil change, chain, brakes and full inspection."},
    {name:"Foam wash & interior",price:599,desc:"Exterior foam wash, interior vacuum and dashboard care."},
    {name:"Ceramic coating",price:14999,desc:"Paint correction + 3-year ceramic protection."},
    {name:"AC service & gas refill",price:2499,desc:"Cooling coil clean, leak test and gas top-up."},
    {name:"Doorstep pickup & drop",price:0,desc:"Free pickup and drop within 5 km on service bookings."}],
  faqs:[["Do you use genuine parts?","Yes — OEM or equivalent parts with bill and warranty; old parts returned to you."],
    ["How long does a general service take?","3–4 hours for cars; same-day delivery if dropped by noon."],
    ["Pickup and drop available?","Free within 5 km on service bookings."],
    ["Do you service all brands?","Yes, all major car and bike brands, petrol, diesel and EV checks."]],
  headlines:["Your vehicle, cared for by {name}","{name} — service without the dealership bill","Genuine parts. Honest estimates.","Drive in worried, drive out relaxed","The garage {location} trusts"],
  subs:["Transparent estimates, old parts returned, warranty in writing{location}.","Free pickup & drop, live status updates on WhatsApp.","For {audience} who want dealer quality without dealer prices.","Book a slot — weekend bays fill fast."],
  abouts:["{name} runs like a modern workshop should: digital job cards, photo updates and estimates approved by you before work begins.",
    "Our mechanics are brand-trained and our parts are sourced from authorised distributors — with bills to prove it.",
    "{audience} stay with us because we fix what's needed and say what can wait."],
  ctas:{booking:["Book a service slot"],calls:["Call the workshop"],leads:["Get a service estimate"],visit:["Visit the workshop"],sales:["See service packages"]},
  goalLabels:{booking:"Book service slots",leads:"Estimate enquiries",calls:"Call the workshop",sales:"Show service packages",visit:"Visit the workshop"},
  images:["1486262715619-67b85e0b08d3","1494976388531-d1058494cdd8","1503376780353-7e6692767b70","1613214149922-f1809c99b414"],
  testimonials:[{name:"Sandeep Kulkarni",quote:"Estimate was half the dealership's, car runs smoother. Old parts returned without asking.",role:"Car service"},
    {name:"Aravind M.",quote:"Pickup from office, WhatsApp updates, drop by evening. Effortless.",role:"General service"},
    {name:"Nisha Verma",quote:"Ceramic coating still beads water after a year. Proper job.",role:"Detailing"}],
  themes:["dark","slate","terracotta"], fonts:["condensed","geometric","mono"], layouts:["banner","grid","left"], defaultGoal:"booking" },
{ key:"hotel", label:"hotel / travel", match:/\b(?:guest house|travel agency|tour package|holiday package|hotel|resort|homestay|travels)\b/i,
  variants:[{value:"hotel",label:"Hotel",match:/\bhotel\b/i},{value:"resort",label:"Resort",match:/\bresort\b/i},
    {value:"homestay",label:"Homestay",match:/\b(?:homestay|guest house)\b/i},{value:"travel",label:"Travel / tour packages",match:/\b(?:travel|tour|holiday)\b/i}],
  services:[
    {name:"Deluxe room (per night)",price:2499,desc:"King bed, breakfast, fast Wi-Fi and late checkout on request."},
    {name:"Family suite (per night)",price:4499,desc:"Two rooms, living area and kids stay free under 10."},
    {name:"Weekend getaway package",price:6999,desc:"2 nights, all meals, guided local tour and transfers."},
    {name:"Honeymoon package",price:12999,desc:"Decorated suite, candlelight dinner and couple spa session."},
    {name:"Group / corporate booking",price:0,desc:"Banquet, conference setup and group rates for 20+ guests."},
    {name:"Custom tour package",price:0,desc:"Itinerary, stays, cab and activities planned to your budget."}],
  faqs:[["What is check-in / checkout time?","Check-in 12 noon, checkout 11 AM. Early check-in subject to availability."],
    ["Is breakfast included?","Yes, a full breakfast spread is included in all room rates."],
    ["Cancellation policy?","Free cancellation up to 48 hours before check-in on direct bookings."],
    ["Do you arrange airport transfers?","Yes, at a fixed rate — share your flight details after booking."]],
  headlines:["Stay somewhere that feels like a holiday — {name}","{name}: rest, recharged{location}","Rooms with a view, service with a smile","Your getaway starts at check-in","Travel planned, stays perfected"],
  subs:["Clean rooms, generous breakfasts and staff who remember your name{location}.","Book direct for best rates, free cancellation and late checkout.","For {audience} who travel to actually relax.","Weekend packages with meals, tours and transfers included."],
  abouts:["{name} is run by hosts, not a chain manual. Rooms are inspected daily, food is cooked fresh, and local tips are genuinely local.",
    "Whether it's a family weekend or a work trip, {audience} choose us for calm, cleanliness and honest pricing.",
    "Set{location}, we are close to everything you came for and quiet when you return."],
  ctas:{booking:["Check availability","Book your stay"],leads:["Plan my trip"],calls:["Call reservations"],visit:["Visit us"],sales:["See rooms & packages"]},
  goalLabels:{booking:"Room / package bookings",leads:"Trip planning enquiries",sales:"Show rooms & packages",calls:"Call reservations",visit:"Visit the property"},
  images:["1566073771259-6a8506099945","1582719508461-905c673771fd","1571896349842-33c89424de2d","1503220317375-aaad61436b1b"],
  testimonials:[{name:"Kavya & Rohit",quote:"Honeymoon package was flawless — dinner under the stars, staff thought of everything.",role:"Honeymoon stay"},
    {name:"Col. R. Singh (Retd.)",quote:"Spotless rooms, disciplined service, breakfast worth waking for.",role:"Family stay"},
    {name:"Team Offsite, FinEdge",quote:"40 people, conference + stay handled end to end. Zero hiccups.",role:"Corporate booking"}],
  themes:["ocean","cream","royal"], fonts:["serif","display","humanist"], layouts:["banner","split","center"], defaultGoal:"booking" },
{ key:"jewellery", label:"jewellery", match:/\b(?:gold shop|silver articles|jewellery|jewelry|diamond|ornaments)\b/i,
  variants:[{value:"gold",label:"Gold jewellery",match:/\bgold\b/i},{value:"diamond",label:"Diamond jewellery",match:/\bdiamond\b/i},
    {value:"bridal",label:"Bridal sets",match:/\b(?:bridal|wedding)\b/i},{value:"silver",label:"Silver & fashion jewellery",match:/\b(?:silver|fashion jewellery)\b/i}],
  services:[
    {name:"22K gold chains",price:0,desc:"BIS-hallmarked, daily-wear and occasion designs. Making charges from 8%."},
    {name:"Bridal sets",price:0,desc:"Complete muhurtham sets with exchange and buy-back assurance."},
    {name:"Diamond solitaires",price:0,desc:"Certified stones with buy-back and upgrade options."},
    {name:"Gold savings scheme",price:0,desc:"Monthly plans with bonus instalment on maturity."},
    {name:"Old gold exchange",price:0,desc:"Transparent melting and valuation in front of you."},
    {name:"Custom design studio",price:0,desc:"Bring a photo; we craft it in 10–14 days."}],
  faqs:[["Is your gold hallmarked?","Yes, every piece is BIS-hallmarked with purity certificate."],
    ["How are making charges calculated?","Shown separately on the estimate before you decide — no hidden percentages."],
    ["Old gold exchange value?","Valued transparently in front of you at the day's rate."],
    ["Do you have savings schemes?","Yes, 11+1 monthly plans with the bonus instalment from us."]],
  headlines:["Gold you can trust at {name}","{name} — heirlooms begin here","Hallmarked purity, honest making charges","Bridal sets families pass down","Shine, with paperwork to match"],
  subs:["BIS-hallmarked gold, transparent rates updated daily{location}.","Bridal, daily-wear and custom designs for {audience}.","Old gold exchange valued in front of you.","Savings schemes that make big purchases gentle."],
  abouts:["{name} has sold jewellery the slow way for years: purity certified, charges explained, and designs that outlast trends.",
    "Families{location} return for weddings across generations because our buy-back promise has always been honoured.",
    "From a first gold coin to a full bridal set, {audience} get patience and straight answers."],
  ctas:{visit:["Visit the showroom"],leads:["Enquire about designs"],calls:["Call the showroom"],sales:["See collections"],booking:["Book a bridal consultation"]},
  goalLabels:{visit:"Showroom visits",leads:"Design & price enquiries",sales:"Show collections",calls:"Call the showroom",booking:"Bridal consultations"},
  images:["1515562141207-7a88fb7ce338","1605100804763-247f67b3557e","1611591437281-460bfbe1220a","1573408301185-9146fe634ad0"],
  testimonials:[{name:"Mrs. Kamala Devi",quote:"Bought my daughter's bridal set here, as my mother did for me. Trust is earned.",role:"Bridal customer"},
    {name:"Akhil Reddy",quote:"Making charges explained line by line. Exchange value was the best of three shops.",role:"Gold exchange"},
    {name:"Pooja Sharma",quote:"Custom ring from a Pinterest photo — identical, delivered in 12 days.",role:"Custom design"}],
  themes:["dark","royal","rose"], fonts:["display","serif","instrument"], layouts:["minimal","split","center"], defaultGoal:"visit", products:true },
{ key:"boutique", label:"boutique / fashion", match:/\b(?:ethnic wear|bridal boutique|boutique|fashion|clothing|sarees?|garments|apparel|tailors?)\b/i,
  variants:[{value:"women",label:"Women's boutique",match:/\b(?:women|ladies|sarees?|kurtis?)\b/i},{value:"men",label:"Men's fashion",match:/\b(?:men|menswear)\b/i},
    {value:"kids",label:"Kids wear",match:/\b(?:kids|children)\b/i},{value:"bridal",label:"Bridal / ethnic wear",match:/\b(?:bridal|ethnic|lehenga)\b/i}],
  services:[
    {name:"New festive collection",price:1499,desc:"Season's kurtis, sarees and co-ords from ₹1,499."},
    {name:"Bridal & occasion wear",price:9999,desc:"Lehengas and silk sarees with in-house alteration."},
    {name:"Custom stitching",price:799,desc:"Blouses, kurtis and dresses tailored to your measurements."},
    {name:"Everyday essentials",price:499,desc:"Cotton basics and workwear that survive weekly washes."},
    {name:"Personal styling session",price:0,desc:"Free 30-minute styling help for events and trousseau."},
    {name:"Alterations",price:199,desc:"Fitting adjustments, usually ready in 48 hours."}],
  faqs:[["Do you offer alterations?","Yes, in-house tailoring with 48-hour turnaround on most pieces."],
    ["Exchange policy?","7-day exchange on unused items with tags and bill."],
    ["Do you take custom orders?","Yes — bring a reference; delivery in 7–14 days depending on work."],
    ["Home delivery / video shopping?","Yes, video-call shopping and courier delivery across India."]],
  headlines:["Wear it like you mean it — {name}","{name}: fashion that fits real life","New collections, honest prices{location}","From everyday cotton to bridal silk","Styles {audience} reach for again and again"],
  subs:["Curated collections, in-house tailoring and honest pricing{location}.","Festive, bridal and everyday wear under one roof.","Video shopping and courier delivery across India.","Alterations included on occasion wear."],
  abouts:["{name} curates pieces we would wear ourselves — fabrics that breathe, stitching that lasts, prices that make sense.",
    "Our in-house tailors mean the fit is never a compromise, whether it's a work kurti or a bridal lehenga.",
    "{audience} shop with us season after season because new stock is chosen, not dumped."],
  ctas:{sales:["Shop the collection","See new arrivals"],visit:["Visit the boutique"],leads:["Enquire on WhatsApp"],calls:["Call the boutique"],booking:["Book a styling session"]},
  goalLabels:{sales:"Show collections & sell",visit:"Boutique visits",leads:"WhatsApp enquiries",calls:"Call the boutique",booking:"Styling / trial appointments"},
  images:["1445205170230-053b83016050","1441984904996-e0b6ba687e04","1490481651871-ab68de25d43d","1483985988355-763728e1935b"],
  testimonials:[{name:"Ishita Kapoor",quote:"Bridal lehenga fitted perfectly after one alteration. Compliments all evening.",role:"Bridal wear"},
    {name:"Maria George",quote:"Video shopping from Kochi, delivered in 3 days, exactly as shown.",role:"Online order"},
    {name:"Tanvi Desai",quote:"Cotton kurtis that still look new after a year of washes.",role:"Regular customer"}],
  themes:["rose","minimal","cream"], fonts:["display","serif","geometric"], layouts:["grid","split","banner"], defaultGoal:"sales", products:true },
{ key:"construction", label:"construction / interiors", match:/\b(?:interior design|home interiors|modular kitchen|kitchen renovation|bathroom renovation|civil work|construction|architect\w*|renovation|contractor)\b/i,
  variants:[{value:"construction",label:"Construction",match:/\b(?:construction|civil)\b/i},{value:"interior",label:"Interior design",match:/\b(?:interiors?|modular)\b/i},
    {value:"architecture",label:"Architecture",match:/\barchitect\w*\b/i},{value:"renovation",label:"Renovation",match:/\b(?:renovation|remodel\w*)\b/i}],
  services:[
    {name:"Home construction (per sq ft)",price:1899,desc:"Structure to finish with branded materials and stage-wise billing."},
    {name:"Full home interiors",price:499999,desc:"Modular kitchen, wardrobes, TV unit and lighting for 2/3 BHK."},
    {name:"Modular kitchen",price:149999,desc:"BWP plywood, soft-close hardware, 10-year warranty."},
    {name:"Renovation & painting",price:99999,desc:"Civil repairs, waterproofing, painting and electrical refresh."},
    {name:"Architectural design",price:49999,desc:"Floor plans, 3D elevation and approval drawings."},
    {name:"Free site visit & estimate",price:0,desc:"Measured estimate with material specifications in writing."}],
  faqs:[["How is pricing structured?","Itemised estimate with material brands specified; stage-wise payments linked to progress."],
    ["What warranty do you give?","10 years on modular work, 1 year on civil finishing, written in the agreement."],
    ["How long does a 3 BHK interior take?","45–60 days from design freeze, with weekly photo updates."],
    ["Do you handle approvals?","Yes, plan approval and completion paperwork assistance included."]],
  headlines:["Homes built to last by {name}","{name} — construction without the chaos","Interiors you'll love living in","Transparent estimates. Written timelines.","From foundation to final polish"],
  subs:["Itemised estimates, branded materials and stage-wise payments{location}.","Design, build and interiors with one accountable team.","For {audience} who want progress photos, not excuses.","Free site visit and measured estimate to start."],
  abouts:["{name} exists because building a home shouldn't feel like a gamble. Estimates are itemised, materials are named, and payments follow progress.",
    "Our engineers and designers work in one team{location}, so drawings and site reality never drift apart.",
    "{audience} hand us keys and get back finished homes — on the date written in the agreement."],
  ctas:{leads:["Get a free estimate","Book a site visit"],booking:["Book a consultation"],calls:["Call our team"],visit:["Visit our studio"],sales:["See packages & pricing"]},
  goalLabels:{leads:"Estimate & site-visit enquiries",booking:"Design consultations",sales:"Show packages & per-sq-ft pricing",calls:"Call the team",visit:"Visit the studio"},
  images:["1503387762-592deb58ef4e","1541888946425-d81bb19240f5","1616486338812-3dadae4b4ace","1618221195710-dd6b41faaea6"],
  testimonials:[{name:"Ramesh Chandra",quote:"House handed over 6 days early. Stage payments matched actual progress.",role:"Home construction"},
    {name:"Dr. Neha Pillai",quote:"3 BHK interiors in 52 days, weekly photos, zero follow-up needed from me.",role:"Home interiors"},
    {name:"Mohd. Salim",quote:"Estimate had every material brand named. Final bill matched it.",role:"Renovation"}],
  themes:["slate","terracotta","minimal"], fonts:["condensed","geometric","instrument"], layouts:["split","grid","left"], defaultGoal:"leads" },
{ key:"finance", label:"finance / CA", match:/\b(?:chartered accountant|ca firm|tax consultant|gst filing|insurance advisor|mutual funds?|financial advisor|loan consultant|audit firm|accounting)\b/i,
  variants:[{value:"ca",label:"CA / audit firm",match:/\b(?:chartered|audit)\b/i},{value:"tax",label:"Tax & GST filing",match:/\b(?:tax|gst)\b/i},
    {value:"insurance",label:"Insurance advisory",match:/\binsurance\b/i},{value:"investment",label:"Investment advisory",match:/\b(?:mutual funds?|investment)\b/i}],
  services:[
    {name:"GST filing (monthly)",price:1499,desc:"Returns, reconciliation and notices handled end to end."},
    {name:"Income tax filing",price:999,desc:"Salaried and business ITR with deduction review."},
    {name:"Company incorporation",price:9999,desc:"Pvt Ltd / LLP registration with PAN, TAN and GST."},
    {name:"Monthly accounting",price:4999,desc:"Books, payroll and MIS reports for growing businesses."},
    {name:"Audit & assurance",price:24999,desc:"Statutory and internal audits with clear management letters."},
    {name:"Free first consultation",price:0,desc:"30 minutes to understand your situation — no obligation."}],
  faqs:[["What documents do you need to start?","PAN, Aadhaar and last year's returns if available; we share a checklist."],
    ["Do you work with clients remotely?","Yes — documents on secure upload, calls on video, filings online."],
    ["How are fees charged?","Fixed monthly/annual retainers quoted upfront; no per-call billing."],
    ["Will you remind us of due dates?","Yes, a compliance calendar with reminders before every deadline."]],
  headlines:["Finances in order, mind at ease — {name}","{name}: tax and compliance, handled","Numbers explained in plain language","Your CA who actually calls back","Grow the business. We'll mind the books."],
  subs:["GST, income tax, accounting and audits with deadline reminders{location}.","Fixed retainers, no surprise bills, senior review on every filing.","For {audience} who want compliance without chasing.","First consultation free — bring your questions."],
  abouts:["{name} combines senior chartered accountants with modern systems, so filings are accurate and you always know what's due when.",
    "We serve {audience} who value straight answers: if a deduction won't survive scrutiny, we tell you before filing.",
    "Based{location} and working remotely across India, we keep one promise — no missed deadlines."],
  ctas:{leads:["Book a free consultation"],booking:["Schedule a call"],calls:["Call our office"],visit:["Visit our office"],sales:["See services & fees"]},
  goalLabels:{leads:"Consultation enquiries",booking:"Book consultation calls",sales:"Show services & fees",calls:"Call the office",visit:"Visit the office"},
  images:["1554224155-6726b3ff858f","1554224154-26032ffc0d07","1454165804606-c3d57bc86b40","1611974789855-9c2a0a7236a3"],
  testimonials:[{name:"Kiran Shah",quote:"GST notices stopped after they took over reconciliation. Fees are fixed and fair.",role:"Trading client"},
    {name:"Dr. Anil Bose",quote:"Clinic accounting and tax handled for 4 years. I just sign and relax.",role:"Professional client"},
    {name:"Startup Founder, Bengaluru",quote:"Incorporation to first audit — one team, zero chasing.",role:"Pvt Ltd client"}],
  themes:["royal","ocean","minimal"], fonts:["classic","serif","instrument"], layouts:["minimal","left","split"], defaultGoal:"leads" },
{ key:"generic", label:"business", match:/./,
  variants:[{value:"services",label:"Services business",match:/\bservices?\b/i},{value:"products",label:"Products / shop",match:/\b(?:products?|shop|store)\b/i},
    {value:"professional",label:"Professional practice",match:/\b(?:consult\w*|practice|professional)\b/i},{value:"local",label:"Local business",match:/\b(?:local|nearby)\b/i}],
  services:[
    {name:"Basic service",price:999,desc:"Essential package with clear deliverables and timelines."},
    {name:"Standard service",price:1999,desc:"Our most chosen option — full service with support."},
    {name:"Premium service",price:3999,desc:"Priority handling, extended support and extras included."},
    {name:"Free consultation",price:0,desc:"Understand your need and get an honest estimate first."},
    {name:"Custom quote",price:0,desc:"Tell us the requirement; we price it transparently."}],
  faqs:[["How do I get started?","Send the enquiry form below and we will call you back within working hours."],
    ["Where are you located?","See the contact section below for address, phone and timings."],
    ["How is pricing decided?","Transparent quotes before work begins — no hidden charges later."],
    ["What payment methods do you accept?","UPI, cards and bank transfer, with GST invoice on request."]],
  headlines:["Quality you can trust at {name}","{name} — done right, priced fairly","Service that earns repeat customers","Your neighbourhood experts{location}","Good work, honest prices, happy customers"],
  subs:["Clear pricing, dependable timelines and support after the sale{location}.","For {audience} who value work done properly the first time.","Enquire in a minute; we respond within working hours.","Trusted locally, recommended often."],
  abouts:["{name} is built on repeat customers. We quote clearly, deliver on time and stand behind our work.",
    "Serving {location} with a small, accountable team — when you call, you reach someone who knows your job.",
    "We would rather lose a sale than oversell. That honesty is why {audience} keep coming back."],
  ctas:{leads:["Send an enquiry","Get a free quote"],booking:["Book a consultation"],calls:["Call us"],visit:["Visit us"],sales:["See pricing"]},
  goalLabels:{leads:"Enquiries & quote requests",booking:"Bookings / appointments",sales:"Show services & pricing",calls:"Calls & WhatsApp",visit:"Visits — location & hours"},
  images:["1497366216548-37526070297c","1522071820081-009f0129c71c","1486406146926-c627a92ad1ab","1497366811353-6870744d04b2"],
  testimonials:[{name:"Rajesh Malhotra",quote:"Clear quote, delivered on the promised date. Refreshing.",role:"Customer"},
    {name:"Sunita Patil",quote:"They explained options without pushing the expensive one.",role:"Customer"},
    {name:"Imran Sheikh",quote:"Support after the sale is where they stand out.",role:"Repeat customer"}],
  themes:["cream","ocean","minimal"], fonts:["instrument","geometric","humanist"], layouts:["left","center","split"], defaultGoal:"leads" },
);

export const INDUSTRY_MAP: Record<string, IndustryKB> = Object.fromEntries(INDUSTRIES.map((i) => [i.key, i]));
export function getIndustry(key: string): IndustryKB { return INDUSTRY_MAP[key] ?? INDUSTRY_MAP.generic; }

/**
 * Coherence vocabulary per industry: the words a headline/subject may
 * legitimately anchor on. Used to (a) decide whether a prompt subject
 * is a *specific* niche needing subject-led copy or just the industry
 * restated ("photography studio" is the industry, "drone photography"
 * is a niche), and (b) validate that generated headlines are about
 * this business, not cross-industry slot filler. Generous on purpose:
 * it includes the outcome words each industry's copy bank uses.
 */
export const INDUSTRY_KEYWORDS: Record<string, string[]> = {
  salon: ["salon", "hair", "haircut", "beauty", "spa", "facial", "bridal", "makeup", "nails", "beard", "grooming", "glow", "glowing", "chair", "stylist", "parlour", "parlor", "barber", "keratin", "colour", "color"],
  clinic: ["clinic", "doctor", "dental", "dentist", "health", "care", "treatment", "diagnosis", "patient", "patients", "physio", "ayurveda", "checkup", "hospital", "feel", "better"],
  cafe: ["cafe", "coffee", "bakery", "bakes", "baked", "cake", "cakes", "croissant", "sourdough", "brews", "brew", "corner", "fresh", "dawn"],
  restaurant: ["restaurant", "food", "biryani", "thali", "kitchen", "dine", "dining", "tiffin", "catering", "meals", "hungry", "recipes", "eat", "eats", "dhaba"],
  gym: ["gym", "fitness", "yoga", "workout", "train", "training", "stronger", "muscle", "weight", "trainer", "crossfit", "zumba", "dance", "pilates", "progress"],
  coaching: ["coaching", "tuition", "academy", "classes", "course", "courses", "students", "marks", "rank", "exam", "exams", "learn", "concepts", "teachers", "batch", "batches", "neet", "jee", "english"],
  school: ["school", "children", "child", "admissions", "admission", "kindergarten", "playschool", "learn", "learning", "campus", "students", "teachers", "cbse", "icse"],
  agency: ["agency", "marketing", "brand", "brands", "leads", "growth", "campaigns", "seo", "ads", "design", "digital", "convert", "remember", "sales", "guesswork"],
  software: ["software", "app", "apps", "saas", "platform", "business", "operations", "billing", "erp", "crm", "spreadsheet", "screen", "product"],
  trader: ["shop", "store", "wholesale", "retail", "stock", "prices", "trading", "textile", "distributor", "neighbourhood", "quality", "honest"],
  grocery: ["grocery", "kirana", "vegetables", "fresh", "provisions", "supermarket", "daily", "kitchen", "farm", "organic", "delivered"],
  realestate: ["real", "estate", "property", "properties", "plots", "plot", "flats", "flat", "apartments", "homes", "home", "villas", "titles", "verified", "address", "buy"],
  wedding: ["wedding", "weddings", "bridal", "marriage", "banquet", "venue", "celebration", "celebrations", "photography", "planned", "dream", "day"],
  photography: ["photography", "photo", "photos", "photographer", "portrait", "portraits", "shoot", "shoots", "studio", "moments", "frame", "frames", "light", "album", "video", "videography", "cinematography", "family", "celebration"],
  repair: ["repair", "repairs", "plumbing", "plumber", "electrician", "appliance", "service", "fixed", "broken", "mechanic", "home", "warranty"],
  automobile: ["car", "cars", "bike", "vehicle", "automobile", "garage", "service", "tyre", "wash", "drive", "parts"],
  hotel: ["hotel", "resort", "homestay", "stay", "rooms", "room", "travel", "holiday", "guest", "getaway", "rest"],
  jewellery: ["jewellery", "jewelry", "gold", "diamond", "silver", "bridal", "heirlooms", "hallmarked", "shine", "ornaments"],
  boutique: ["boutique", "fashion", "clothing", "saree", "garments", "apparel", "wear", "collections", "collection", "ethnic", "tailor", "style"],
  construction: ["construction", "interiors", "interior", "homes", "home", "built", "building", "renovation", "architect", "kitchen", "contractor", "living"],
  finance: ["finance", "tax", "accounting", "gst", "ca", "chartered", "accountant", "compliance", "books", "audit", "insurance", "numbers", "finances"],
  generic: ["business", "service", "services", "quality", "trust", "experts", "customers", "work", "prices"],
};
/** Keywords + label/variant/service words for an industry key. */
export function industryKeywords(key: string): string[] {
  const ind = getIndustry(key);
  const out = new Set<string>(INDUSTRY_KEYWORDS[ind.key] ?? []);
  // Service-name filler ("half day", "team", "premium") must not
  // anchor coherence — "Great hair days" is not a photography headline.
  const generic = new Set(["day", "half", "full", "team", "premium",
    "standard", "basic", "custom", "session", "sessions", "package",
    "packages", "plan", "plans", "monthly", "annual", "free", "per",
    "with", "and", "for", "the", "our", "your", "skus"]);
  const add = (s: string) => {
    for (const w of s.toLowerCase().split(/[^a-z]+/)) {
      if (w.length > 2 && !generic.has(w)) out.add(w);
    }
  };
  add(ind.key); add(ind.label);
  for (const v of ind.variants) { add(v.value); add(v.label); }
  for (const s of ind.services) add(s.name);
  return [...out];
}
/**
 * Industry detection, scored — NOT pure earliest-keyword. The old
 * earliest-match rule let a stray word hijack the whole catalogue:
 * "spacious" contains "spa", so a coffee-shop brief generated salon
 * services ("Haircut & styling"), a salon CTA ("Book my chair") and
 * a "Spa & wellness" eyebrow under coffee copy. Match regexes are
 * now word-bounded, and matches score:
 *   multi-word business phrase ("coffee shop", "beauty parlour",
 *   "dental clinic", "modular kitchen")  = 4
 *   single industry word ("salon", "spa") = 1
 *   either inside the subject segment ("website for my X …") = +3
 * Highest score wins; ties break to the earliest match, then KB
 * order ("kirana grocery store" grocery, "wedding photography"
 * wedding, "cake shop" café, "spa-like ambience coffee shop" café —
 * the phrase outranks the adjective).
 */
function subjectSpan(prompt: string): [number, number] {
  const forMatch = prompt.match(
    /\bfor\s+(?:my\s+|our\s+|a\s+|an\s+|the\s+)?([^.;,]+)/i);
  if (forMatch && forMatch.index !== undefined) {
    const start = forMatch.index + forMatch[0].length - forMatch[1].length;
    return [start, start + forMatch[1].length];
  }
  // No "for …" segment: the opening clause carries the subject
  // ("coffee shop website with …", "salon page for bookings" has a
  // for-segment of "bookings", which matches no industry anyway).
  const clause = prompt.split(/[.;,]/)[0] ?? prompt;
  return [0, clause.length];
}
export function detectIndustryKey(prompt: string): string {
  const [spanStart, spanEnd] = subjectSpan(prompt);
  let best = "generic"; let bestScore = 0; let bestPos = Infinity;
  let bestPhrase = false;
  for (const ind of INDUSTRIES) {
    if (ind.key === "generic") continue;
    const global = new RegExp(ind.match.source, "gi");
    for (const m of prompt.matchAll(global)) {
      if (m.index === undefined) continue;
      const phrase = m[0].trim().split(/\s+/).length >= 2;
      const inSubject = m.index >= spanStart && m.index < spanEnd;
      const score = (phrase ? 4 : 1) + (inSubject ? 3 : 0);
      // Ties: a business phrase beats a lone adjective in the
      // opening clause ("spa-like ambience, coffee shop website"),
      // then earliest wins.
      if (score > bestScore ||
          (score === bestScore && phrase && !bestPhrase) ||
          (score === bestScore && phrase === bestPhrase &&
            m.index < bestPos)) {
        bestScore = score; bestPos = m.index; bestPhrase = phrase;
        best = ind.key;
      }
    }
  }
  return best;
}
/** Variant = earliest variant word in the prompt (list order only
 *  breaks ties), so "spa with hair services" is a spa and a stray
 *  later mention cannot relabel the business. */
export function detectVariant(ind: IndustryKB, prompt: string): string | null {
  let best: string | null = null; let bestPos = Infinity;
  for (const v of ind.variants) {
    const m = v.match ? prompt.match(v.match) : null;
    if (m && m.index !== undefined && m.index < bestPos) {
      bestPos = m.index; best = v.value;
    }
  }
  return best;
}

/* ---------------- industry coherence (foreign catalogue gate) ------- */

/**
 * Signature terms per industry: words/phrases that only make sense
 * for that trade. A generated page for industry X whose services,
 * CTA, eyebrow, FAQs or testimonials carry another industry's
 * signature term (or its exact catalogue service/CTA/variant label)
 * is cross-industry leakage — the salon-services-on-a-coffee-shop
 * bug. Terms are deliberately distinctive, never shared vocabulary
 * ("consultation", "membership", "package" belong to many trades).
 */
export const INDUSTRY_SIGNATURE_TERMS: Record<string, string[]> = {
  salon: ["haircut", "beard trim", "beard shaping", "facial", "keratin",
    "manicure", "pedicure", "bridal makeup", "hair colour", "hair color",
    "hair spa", "stylist", "book my chair", "beauty parlour",
    "beauty parlor", "nail studio", "hot-towel shave"],
  clinic: ["doctor consultation", "dental cleaning", "root canal",
    "physiotherapy", "vaccination", "health checkup", "prescription",
    "paediatrics", "pediatrics", "dermatologist", "gynaecologist",
    "gynecologist"],
  cafe: ["cappuccino", "espresso", "croissant", "sourdough",
    "filter coffee", "masala chai", "cold brew", "latte", "barista",
    "patisserie"],
  restaurant: ["biryani", "thali", "tandoor", "cloud kitchen", "salna",
    "raita", "dine-in"],
  gym: ["personal training", "weight-loss program", "crossfit", "zumba",
    "pilates", "dumbbell", "workout", "yoga batch"],
  coaching: ["demo class", "neet", "jee", "spoken english", "crash course",
    "board exam", "tuition", "test series"],
  school: ["campus tour", "admissions open", "pre-kg", "kindergarten",
    "playschool", "montessori", "student-teacher"],
  agency: ["growth audit", "cost per lead", "seo", "brand identity",
    "social media management", "marketing agency"],
  software: ["saas", "api access", "erp", "crm software",
    "14 days free trial", "free trial (14 days)"],
  trader: ["wholesale", "trade pricing", "rate card", "reseller",
    "resellers"],
  grocery: ["kirana", "monthly provisions",
    "provision store", "daily needs"],
  realestate: ["site visit", "home loan", "legal verification",
    "nri desk", "bhk", "plots"],
  wedding: ["sangeet", "mehendi", "banquet", "wedding planner", "mandap"],
  photography: ["photo shoot", "photoshoot", "portrait session",
    "cinematography", "wedding album", "edited gallery"],
  repair: ["plumber", "electrician", "appliance repair", "pest control",
    "carpenter", "handyman"],
  automobile: ["car wash", "tyre", "tyres", "wheel alignment",
    "bike service", "car service", "auto parts"],
  hotel: ["homestay", "guest house", "tour package", "holiday package",
    "resort"],
  jewellery: ["hallmarked", "gold jewellery", "diamond jewellery",
    "silver articles", "ornaments", "karat"],
  boutique: ["saree", "sarees", "lehenga", "ethnic wear", "kurti",
    "kurtis", "tailoring", "garments"],
  construction: ["modular kitchen", "interior design", "renovation",
    "architect", "civil work", "false ceiling", "stage-wise payments",
    "stage payments", "per sq ft", "sq ft billing"],
  finance: ["gst filing", "income tax", "chartered accountant",
    "mutual fund", "mutual funds", "tax consultant"],
  generic: [],
};
/**
 * Industries whose vocabulary legitimately appears on each other's
 * pages (a wedding page sells bridal makeup, sarees and photography;
 * a café and a restaurant share a menu). Signature terms from a
 * related industry are not leakage. Everything else is.
 */
export const RELATED_INDUSTRIES: Record<string, string[]> = {
  cafe: ["restaurant"], restaurant: ["cafe", "hotel"],
  wedding: ["salon", "photography", "hotel", "boutique", "jewellery",
    "restaurant"],
  photography: ["wedding"], hotel: ["wedding", "restaurant"],
  coaching: ["school"], school: ["coaching"],
  trader: ["grocery", "boutique"], grocery: ["trader"],
  boutique: ["trader", "wedding"], jewellery: ["wedding"],
  salon: ["wedding"], construction: ["realestate"],
  realestate: ["construction"],
};
export interface ForeignTerm { term: string; industry: string }
const normPhrase = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Exact catalogue phrases (services/menu items, CTAs, variant
 *  labels) owned by each industry, minus phrases shared with another
 *  industry ("Home delivery", "Book an appointment", "Visit us" are
 *  nobody's signature). */
/** Cross-trade facilities, not signatures: any business may bill
 *  GST, take WhatsApp orders or offer a free consultation. */
const CATALOGUE_PHRASE_EXCLUSIONS = new Set([
  "gst billing", "order on whatsapp", "home delivery",
  "free consultation", "custom quote", "call us", "visit us",
  "see pricing",
]);
const CATALOGUE_PHRASES: Map<string,
  { industry: string; prefixOnly: boolean; firstWord: string }> =
  (() => {
    const owners = new Map<string, Set<string>>();
    const variantLabels = new Set<string>();
    const add = (key: string, phrase: string, variant = false) => {
      const n = normPhrase(phrase);
      if (n.split(" ").length < 2 || CATALOGUE_PHRASE_EXCLUSIONS.has(n))
        return;
      if (!owners.has(n)) owners.set(n, new Set());
      owners.get(n)!.add(key);
      if (variant) variantLabels.add(n);
    };
    for (const ind of INDUSTRIES) {
      // "generic" is the fallback, not a trade — its phrases are
      // nobody's foreign catalogue.
      if (ind.key === "generic") continue;
      for (const s of ind.services) add(ind.key, s.name);
      for (const cat of ind.menuCategories ?? [])
        for (const s of cat.items) add(ind.key, s.name);
      for (const list of Object.values(ind.ctas))
        for (const c of list ?? []) add(ind.key, c);
      for (const v of ind.variants) add(ind.key, v.label, true);
    }
    const out = new Map<string,
      { industry: string; prefixOnly: boolean; firstWord: string }>();
    for (const [phrase, keys] of owners)
      if (keys.size === 1)
        out.set(phrase, { industry: [...keys][0],
          firstWord: phrase.split(" ")[0],
          // Variant labels ("Spa & wellness") are eyebrows: they
          // leak as a prefix ("Spa & wellness in Mannai"), not as a
          // substring of an honest service ("Custom design studio").
          prefixOnly: variantLabels.has(phrase) });
    return out;
  })();
/**
 * Foreign-industry terms in `text` for a page of `industryKey`
 * ("generic" = unknown subject: every known catalogue is foreign).
 * `subject` exempts terms the user's own subject names ("tiffin
 * subscription" may say tiffin); `allowed` exempts exact phrases the
 * user/workspace supplied (prompt-named services, brief buttons,
 * real products) — user intent is not leakage.
 */
export function findForeignIndustryTerms(
  text: string, industryKey: string,
  opts: { subject?: string | null; allowed?: Iterable<string> } = {},
): ForeignTerm[] {
  if (!text) return [];
  const own = getIndustry(industryKey).key;
  const related = new Set(RELATED_INDUSTRIES[own] ?? []);
  const subjectNorm = ` ${normPhrase(opts.subject ?? "")} `;
  const allowed = new Set([...(opts.allowed ?? [])].map(normPhrase));
  const textNorm = ` ${normPhrase(text)} `;
  if (allowed.has(normPhrase(text))) return [];
  const found: ForeignTerm[] = [];
  const seen = new Set<string>();
  const consider = (term: string, industry: string, prefixOnly = false) => {
    const n = normPhrase(term);
    if (!n || seen.has(n) || industry === own || related.has(industry))
      return;
    if (allowed.has(n) || subjectNorm.includes(` ${n} `)) return;
    const hit = prefixOnly
      ? normPhrase(text) === n || normPhrase(text).startsWith(`${n} `)
      : textNorm.includes(` ${n} `) || textNorm.includes(` ${n}s `);
    if (hit) {
      seen.add(n);
      found.push({ term, industry });
    }
  };
  // First-word index keeps this cheap enough to run per generated
  // item: only phrases whose first word appears in the text (or its
  // plural) are ever considered.
  const textWords = new Set(normPhrase(text).split(" ").filter(Boolean));
  const candidates = (firstWord: string) =>
    textWords.has(firstWord) || textWords.has(`${firstWord}s`);
  for (const ind of INDUSTRIES) {
    if (ind.key === own || related.has(ind.key)) continue;
    for (const term of INDUSTRY_SIGNATURE_TERMS[ind.key] ?? [])
      if (candidates(normPhrase(term).split(" ")[0]))
        consider(term, ind.key);
  }
  for (const [phrase, { industry, prefixOnly, firstWord }]
      of CATALOGUE_PHRASES)
    if (candidates(firstWord)) consider(phrase, industry, prefixOnly);
  // Longest first: "Haircut & styling" explains the leak better
  // than the bare "haircut" inside it.
  return found.sort((a, b) => b.term.length - a.term.length);
}

/** Indian cities/areas recognised for location interpolation. */
export const CITIES = ["Chennai","Mumbai","Delhi","New Delhi","Bengaluru","Bangalore","Hyderabad","Pune","Kolkata","Ahmedabad","Jaipur","Coimbatore","Madurai","Salem","Trichy","Tiruchirappalli","Kochi","Ernakulam","Lucknow","Indore","Surat","Nagpur","Patna","Bhopal","Vadodara","Ludhiana","Agra","Nashik","Rajkot","Meerut","Thiruvananthapuram","Guwahati","Chandigarh","Mysuru","Mysore","Tiruppur","Erode","Vellore","Thanjavur","Puducherry","Pondicherry","Visakhapatnam","Vijayawada","Warangal","Hubballi","Mangalore","Kozhikode","Thrissur","Noida","Gurugram","Gurgaon","Faridabad","Ghaziabad","Kanpur","Varanasi","Allahabad","Prayagraj","Jodhpur","Udaipur","Kota","Raipur","Ranchi","Bhubaneswar","Dehradun","Amritsar","Jalandhar","Aurangabad","Solapur","Kolhapur","Belagavi","Tirupati","Nellore","Guntur","Kakinada","Karur","Dindigul","Nagercoil","Hosur","Kanchipuram","Tambaram","Anna Nagar","Velachery","Adyar","Porur","Whitefield","Koramangala","Indiranagar","HSR Layout","Andheri","Bandra","Powai","Thane","Navi Mumbai","Salt Lake","New Town","Hitech City","Kondapur","Baner","Hinjewadi","Kothrud","Sector 62"];

/* ---------------- Form-purpose knowledge ---------------- */
export interface FormFieldDef {
  key: string; label: string; type: string; required: boolean;
  options?: string[]; placeholder?: string; width?: "full" | "half";
  mapTo?: "name" | "email" | "phone" | "company" | "message" | ""; help?: string;
}
export interface FormPurpose {
  key: string; name: string; headline: string; description: string;
  successMessage: string; primary: string; bg: string; image: string;
  fields: FormFieldDef[];
}
const F = (key: string, label: string, type: string, required = false,
  extra: Partial<FormFieldDef> = {}): FormFieldDef => ({ key, label, type, required, ...extra });
const TIME_SLOTS = ["9:00 AM","10:00 AM","11:00 AM","12:00 PM","2:00 PM","3:00 PM","4:00 PM","5:00 PM","6:00 PM","7:00 PM"];
export const FORM_PURPOSES: Record<string, FormPurpose> = {
  "school-admissions": { key:"school-admissions", name:"School Admission Enquiry",
    headline:"Admission enquiry — book a campus tour",
    description:"Tell us about your child and we will call you with seat availability, fees and a campus-tour slot.",
    successMessage:"Thank you! Our admissions team will call you within one working day to schedule your campus tour.",
    primary:"#B45309", bg:"#FFFBEB", image:img("1580582932707-520aed937b7b"),
    fields:[
      F("parent_name","Parent / guardian name","name",true,{mapTo:"name",width:"half",placeholder:"e.g. Priya Sharma"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("child_name","Child's name","text",true,{width:"half"}),
      F("child_age","Child's age","number",false,{width:"half",placeholder:"e.g. 6"}),
      F("class_applying","Class applying for","dropdown",true,{options:["Pre-KG","LKG","UKG","Class 1","Class 2","Class 3","Class 4","Class 5","Class 6","Class 7","Class 8","Class 9","Class 10","Class 11","Class 12"]}),
      F("current_school","Current school (if any)","text",false),
      F("area","Your area / locality","text",true,{placeholder:"e.g. Anna Nagar"}),
      F("transport","Need school transport?","radio",false,{options:["Yes, need bus facility","No, we will drop/pick up","Not sure yet"]}),
      F("callback_time","Best time to call you","dropdown",false,{options:["Morning (9 AM–12 PM)","Afternoon (12–4 PM)","Evening (4–7 PM)","Anytime"]}),
      F("email","Email","email",false,{mapTo:"email"}),
      F("message","Anything you'd like to ask?","textarea",false,{mapTo:"message"}),
    ] },
  "salon-booking": { key:"salon-booking", name:"Salon Appointment Booking",
    headline:"Book your chair",
    description:"Pick a service and a time that suits you — we confirm on WhatsApp within minutes during working hours.",
    successMessage:"You're booked in! We'll confirm your slot on WhatsApp shortly. Please arrive 5 minutes early.",
    primary:"#BE185D", bg:"#FFF1F2", image:img("1560066984-138dadb4c035"),
    fields:[
      F("name","Your name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("service","Service needed","dropdown",true,{options:["Haircut & styling","Beard trim","Facial","Hair colour","Keratin / smoothening","Bridal makeup","Manicure & pedicure","Hair spa","Other"]}),
      F("preferred_date","Preferred date","date",true,{width:"half"}),
      F("preferred_time","Preferred time","appointment",true,{width:"half",options:TIME_SLOTS}),
      F("stylist","Preferred stylist (optional)","text",false),
      F("first_visit","Is this your first visit?","yes_no",false),
      F("message","Notes for your stylist","textarea",false,{mapTo:"message",placeholder:"Reference style, allergies, occasion…"}),
    ] },
  "clinic-appointment": { key:"clinic-appointment", name:"Clinic Appointment",
    headline:"Book a doctor appointment",
    description:"Share your concern and preferred time. For emergencies, please call the clinic directly.",
    successMessage:"Appointment request received. Our front desk will confirm your slot on call/WhatsApp shortly.",
    primary:"#0369A1", bg:"#F0F9FF", image:img("1576091160399-112ba8d25d1d"),
    fields:[
      F("patient_name","Patient name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("age","Patient age","number",false,{width:"half"}),
      F("gender","Gender","radio",false,{width:"half",options:["Female","Male","Other"]}),
      F("concern","Reason for visit / symptoms","textarea",true,{mapTo:"message",placeholder:"e.g. Fever since 2 days, tooth pain…"}),
      F("department","Department / doctor","dropdown",false,{options:["General physician","Dental","Physiotherapy","Paediatrics","Gynaecology","Dermatology","Health checkup","Not sure"]}),
      F("preferred_date","Preferred date","date",true,{width:"half"}),
      F("preferred_time","Preferred time","appointment",false,{width:"half",options:TIME_SLOTS}),
      F("visit_type","Visit type","radio",false,{options:["First visit","Follow-up","Report review"]}),
      F("insurance","Insurance / cashless?","yes_no",false),
    ] },
  "realestate-enquiry": { key:"realestate-enquiry", name:"Property Enquiry",
    headline:"Get property details & book a site visit",
    description:"Tell us what you're looking for — we share verified listings, prices and free site-visit slots.",
    successMessage:"Thanks! Our advisor will call you with matching properties and site-visit options.",
    primary:"#6D28D9", bg:"#F5F3FF", image:img("1560518883-ce09059eeffa"),
    fields:[
      F("name","Your name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("looking_for","I am looking for","dropdown",true,{options:["Plot / land","Flat / apartment","Villa / independent house","Rental home","Commercial space","Resale property"]}),
      F("location_pref","Preferred location / area","text",true,{placeholder:"e.g. Near Porur, within 5 km of IT park"}),
      F("budget","Budget range","dropdown",true,{options:["Under ₹25 lakh","₹25–50 lakh","₹50 lakh–₹1 crore","₹1–2 crore","Above ₹2 crore"]}),
      F("bhk","Configuration","radio",false,{options:["1 BHK","2 BHK","3 BHK","4+ BHK","Not applicable"]}),
      F("timeline","When do you plan to buy/move?","dropdown",false,{options:["Immediately","Within 1–3 months","3–6 months","Just exploring"]}),
      F("loan","Need home-loan assistance?","yes_no",false),
      F("site_visit_date","Preferred site-visit date","date",false),
      F("email","Email","email",false,{mapTo:"email"}),
    ] },
  "gym-trial": { key:"gym-trial", name:"Free Gym Trial",
    headline:"Claim your free trial session",
    description:"One full workout with a trainer, body analysis included. No card, no obligation.",
    successMessage:"Trial booked! Wear workout clothes and carry a water bottle — we'll WhatsApp your slot confirmation.",
    primary:"#B91C1C", bg:"#FEF2F2", image:img("1534438327276-14e5300c3a48"),
    fields:[
      F("name","Your name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("goal","Your fitness goal","dropdown",true,{options:["Weight loss","Muscle gain","General fitness","Strength / powerlifting","Yoga & flexibility","Sports performance"]}),
      F("experience","Experience level","radio",false,{options:["Complete beginner","Worked out before","Regular gym-goer"]}),
      F("preferred_date","Trial date","date",true,{width:"half"}),
      F("preferred_time","Preferred time","appointment",false,{width:"half",options:["6:00 AM","7:00 AM","8:00 AM","5:00 PM","6:00 PM","7:00 PM","8:00 PM"]}),
      F("health_notes","Any injuries / health conditions?","textarea",false,{mapTo:"message",placeholder:"So your trainer can plan safely"}),
    ] },
  "restaurant-reservation": { key:"restaurant-reservation", name:"Table Reservation",
    headline:"Reserve your table",
    description:"Book ahead for weekends and celebrations — we hold tables for 15 minutes past booking time.",
    successMessage:"Table reserved! We'll confirm on WhatsApp. Running late? Just reply to the message.",
    primary:"#C2410C", bg:"#FFF7ED", image:img("1517248135467-4c7edcad34c4"),
    fields:[
      F("name","Your name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("date","Date","date",true,{width:"half"}),
      F("time","Time","appointment",true,{width:"half",options:["12:00 PM","1:00 PM","2:00 PM","7:00 PM","8:00 PM","9:00 PM","10:00 PM"]}),
      F("guests","Number of guests","number",true,{width:"half",placeholder:"e.g. 4"}),
      F("occasion","Occasion (optional)","dropdown",false,{width:"half",options:["Just a meal","Birthday","Anniversary","Family get-together","Business meal","Date night"]}),
      F("seating","Seating preference","radio",false,{options:["Indoor AC","Outdoor","Window seat","No preference"]}),
      F("message","Special requests","textarea",false,{mapTo:"message",placeholder:"Cake, high chair, Jain food, wheelchair access…"}),
    ] },
  "order": { key:"order", name:"Order Form",
    headline:"Place your order",
    description:"Tell us what you'd like and when you need it — we confirm availability and price on WhatsApp.",
    successMessage:"Order received! We'll confirm your items, total and pickup/delivery time on WhatsApp shortly.",
    primary:"#C2410C", bg:"#FFF7ED", image:img("1509440159596-0249088772ff"),
    fields:[
      F("name","Your name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("item","What would you like to order?","textarea",true,{mapTo:"message",placeholder:"e.g. 1 kg chocolate cake, 12 croissants…"}),
      F("quantity","Quantity","number",false,{width:"half",placeholder:"e.g. 2"}),
      F("order_date","Date needed","date",true,{width:"half"}),
      F("fulfilment","Pickup or delivery?","radio",false,{options:["Pickup","Delivery"]}),
      F("address","Delivery address (if delivery)","textarea",false),
      F("message","Notes (flavour, message on cake, allergies…)","textarea",false),
    ] },
  "job-application": { key:"job-application", name:"Job Application",
    headline:"Apply to join our team",
    description:"Fill this in and attach your resume — shortlisted candidates hear from us within a week.",
    successMessage:"Application received! If your profile matches, our team will call you for the next round.",
    primary:"#1D4ED8", bg:"#EFF6FF", image:img("1522071820081-009f0129c71c"),
    fields:[
      F("name","Full name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("email","Email","email",true,{mapTo:"email"}),
      F("position","Position applying for","dropdown",true,{options:["Sales","Customer support","Operations","Accounts","Marketing","Technical / IT","Delivery / field","Other"]}),
      F("experience_years","Years of experience","number",false,{width:"half"}),
      F("current_company","Current company (if any)","text",false,{width:"half"}),
      F("expected_salary","Expected monthly salary (₹)","currency",false,{width:"half"}),
      F("notice_period","Notice period","dropdown",false,{width:"half",options:["Immediate","15 days","1 month","2+ months"]}),
      F("resume","Resume (upload / link)","file",true),
      F("message","Why should we hire you?","textarea",false,{mapTo:"message"}),
    ] },
  "event-registration": { key:"event-registration", name:"Event Registration",
    headline:"Register for the event",
    description:"Seats are limited — register now and get your entry pass on WhatsApp/email.",
    successMessage:"You're registered! Your entry details will arrive on WhatsApp/email shortly.",
    primary:"#7C3AED", bg:"#F5F3FF", image:img("1540575467063-178a50c2df87"),
    fields:[
      F("name","Full name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("email","Email","email",true,{mapTo:"email"}),
      F("ticket_type","Ticket type","dropdown",true,{options:["General","VIP","Student","Group (4+)"]}),
      F("seats","Number of seats","number",true,{width:"half",placeholder:"e.g. 2"}),
      F("organisation","Organisation / college","text",false,{width:"half",mapTo:"company"}),
      F("food_pref","Food preference","radio",false,{options:["Veg","Non-veg","Jain","No meal needed"]}),
      F("hear_about","How did you hear about us?","dropdown",false,{options:["Instagram / social media","Friend / colleague","WhatsApp forward","Google search","Poster / banner"]}),
      F("terms","Terms","terms",true,{help:"I agree to the event terms and code of conduct."}),
    ] },
  "feedback": { key:"feedback", name:"Customer Feedback",
    headline:"How was your experience?",
    description:"Two minutes of honesty helps us serve you better. Every response is read by the owner.",
    successMessage:"Thank you for the feedback — it genuinely helps us improve.",
    primary:"#047857", bg:"#ECFDF5", image:img("1497366216548-37526070297c"),
    fields:[
      F("name","Your name (optional)","name",false,{mapTo:"name",width:"half"}),
      F("phone","Phone (optional)","phone",false,{mapTo:"phone",width:"half"}),
      F("overall_rating","Overall experience","rating",true),
      F("nps","How likely are you to recommend us? (0–10)","nps",false),
      F("liked","What did you like most?","checkboxes",false,{options:["Quality","Price","Staff behaviour","Speed","Ambience / cleanliness","Location"]}),
      F("improve","What should we improve?","textarea",false,{mapTo:"message"}),
      F("visit_again","Will you visit / order again?","yes_no",false),
    ] },
  "coaching-enquiry": { key:"coaching-enquiry", name:"Course Enquiry",
    headline:"Book a free demo class",
    description:"Tell us the class/course and we will reserve a demo seat and share fees and batch timings.",
    successMessage:"Demo seat requested! We'll call you with batch timings and fee details shortly.",
    primary:"#0369A1", bg:"#F0F9FF", image:img("1522202176988-66273c2fd55f"),
    fields:[
      F("student_name","Student name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Parent / student phone (WhatsApp)","phone",true,{mapTo:"phone",width:"half"}),
      F("course","Course / class interested in","dropdown",true,{options:["Class 6–8 foundation","Class 9–10 boards","Class 11–12 boards","NEET","JEE","Spoken English","Coding","Other"]}),
      F("current_class","Current class / qualification","text",false,{width:"half"}),
      F("school_college","School / college name","text",false,{width:"half"}),
      F("batch_timing","Preferred batch timing","radio",false,{options:["Morning","Evening","Weekend only","Flexible"]}),
      F("demo_date","Preferred demo class date","date",false),
      F("message","Subjects you find difficult / questions","textarea",false,{mapTo:"message"}),
    ] },
  "generic-lead": { key:"generic-lead", name:"Enquiry Form",
    headline:"Send an enquiry",
    description:"Tell us what you need and we will call you back within working hours.",
    successMessage:"Thank you! We've received your enquiry and will contact you shortly.",
    primary:"#14532D", bg:"#FAF6EC", image:img("1497366811353-6870744d04b2"),
    fields:[
      F("name","Your name","name",true,{mapTo:"name",width:"half"}),
      F("phone","Phone / WhatsApp","phone",true,{mapTo:"phone",width:"half"}),
      F("email","Email","email",false,{mapTo:"email"}),
      F("interest","I am interested in","dropdown",false,{options:["Pricing","Booking / appointment","Product details","Support","Partnership","Other"]}),
      F("message","How can we help?","textarea",false,{mapTo:"message"}),
    ] },
};
