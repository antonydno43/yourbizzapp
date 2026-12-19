/**
 * "Start from a template" gallery: hand-built SVG thumbnails (mini
 * browser mock in each template's colours with its own icon), name,
 * one-line description, and Use template — creates a draft named after
 * the workspace, ready to edit in the canvas.
 */
import { createFromTemplate } from "@/app/dashboard/pages/actions";
import { Icon, type IconName } from "@/components/icons";

interface Template {
  key: string; name: string; desc: string; sections: string;
  bg: string; primary: string; accent: string; icon: IconName;
}

const TEMPLATES: Template[] = [
  { key: "salon", name: "Salon / Spa", desc: "Services with prices, bridal packages and booking enquiries.",
    bg: "#FFF5F6", primary: "#BE185D", accent: "#FDE68A",
    icon: "sparkles", sections: "Hero · Services & prices · Gallery · FAQ · Booking form" },
  { key: "clinic", name: "Clinic", desc: "Treatments, doctor timings, FAQs and appointment requests.",
    bg: "#EFF6FB", primary: "#0369A1", accent: "#BAE6FD",
    icon: "shield", sections: "Hero · Treatments · About · FAQ · Appointment form" },
  { key: "agency", name: "Agency", desc: "Portfolio-style services, pricing plans and lead capture.",
    bg: "#F3F1FA", primary: "#4338CA", accent: "#F59E0B",
    icon: "trend", sections: "Hero · Services · Pricing plans · Reviews · Lead form" },
  { key: "trader", name: "Trader / Shop", desc: "Product highlights, best sellers and WhatsApp ordering.",
    bg: "#FFF7D6", primary: "#14532D", accent: "#FFC93C",
    icon: "products", sections: "Hero · Products · Best sellers · FAQ · Enquiry form" },
  { key: "restaurant", name: "Restaurant", desc: "Menu categories with prices, gallery and table enquiries.",
    bg: "#FBF3EC", primary: "#C2410C", accent: "#FDE68A",
    icon: "star", sections: "Hero · Menu & prices · Gallery · FAQ · Enquiry form" },
  { key: "generic", name: "Generic business", desc: "A clean all-rounder: about, services, pricing, FAQ, enquiry form.",
    bg: "#FAF6EC", primary: "#14532D", accent: "#FFD964",
    icon: "globe", sections: "Hero · About · Services · Pricing · FAQ · Enquiry form" },
];

function Thumb({ t }: { t: Template }) {
  return (
    <div className="relative h-32 overflow-hidden" style={{ background: t.bg }} aria-hidden>
      <div className="absolute inset-x-4 top-3 rounded-t-xl bg-white/90 shadow-sm">
        <div className="flex items-center gap-1.5 border-b border-black/5 px-3 py-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-black/15" /><span className="h-1.5 w-1.5 rounded-full bg-black/15" /><span className="h-1.5 w-1.5 rounded-full bg-black/15" />
          <span className="ml-1.5 h-2 w-16 rounded-full bg-black/10" />
        </div>
        <div className="px-3.5 pb-3 pt-2.5">
          <span className="block h-2.5 w-3/4 rounded-full" style={{ background: t.primary }} />
          <span className="mt-1.5 block h-2 w-1/2 rounded-full bg-black/15" />
          <span className="mt-2.5 inline-block rounded-full px-2.5 py-1 text-[9px] font-bold"
            style={{ background: t.primary, color: t.accent }}>Enquire now</span>
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((i) => (
              <span key={i} className="block h-7 rounded-md" style={{ background: i === 1 ? t.accent : `${t.primary}22` }} />
            ))}
          </div>
        </div>
      </div>
      <span className="absolute bottom-3 right-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-white shadow-md"
        style={{ color: t.primary }}><Icon name={t.icon} className="h-7 w-7" /></span>
    </div>
  );
}

export function TemplateGallery({ orgName }: { orgName: string }) {
  return (
    <section id="page-templates" className="scroll-mt-24">
      <h3 className="text-lg font-semibold text-slate-900">Start from a template</h3>
      <p className="mt-1 text-sm text-slate-500">
        One click creates a draft for <b>{orgName}</b> with services, pricing, FAQ and an enquiry form — edit it in the canvas, then publish.
      </p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {TEMPLATES.map((t) => (
          <article key={t.key}
            className="flex flex-col overflow-hidden rounded-3xl border border-[#e7dfd0] bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
            <Thumb t={t} />
            <div className="flex flex-1 flex-col p-4">
              <h4 className="font-semibold text-slate-900">{t.name}</h4>
              <p className="mt-1 text-sm text-slate-500">{t.desc}</p>
              <p className="mt-2 flex-1 text-xs font-medium uppercase tracking-wide text-slate-400">{t.sections}</p>
              <form action={createFromTemplate} className="mt-3">
                <input type="hidden" name="industry" value={t.key} />
                <input type="hidden" name="title" value={orgName} />
                <button className="w-full rounded-xl border border-emerald-900 px-4 py-2.5 text-sm font-semibold text-emerald-900 transition hover:bg-emerald-900 hover:text-yellow-200">
                  Use template</button>
              </form>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
