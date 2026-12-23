"use client";

import { useMemo, useState } from "react";
import type { CampaignBlock } from "@/lib/campaign-blocks";
import { saveCampaignBlocks, sendCampaign } from "@/app/dashboard/depth2-actions";

const BLOCK_TYPES: { type: CampaignBlock["type"]; label: string; icon: string }[] = [
  { type: "heading", label: "Heading", icon: "H" },
  { type: "text", label: "Text", icon: "¶" },
  { type: "button", label: "Button", icon: "⬢" },
  { type: "image", label: "Image URL", icon: "🖼" },
  { type: "divider", label: "Divider", icon: "—" },
];

export function CampaignBuilder({
  campaignId, initialBlocks, subject, subjectB, split, segment, orgName,
}: {
  campaignId: string;
  initialBlocks: CampaignBlock[];
  subject: string; subjectB: string; split: number;
  segment: { source?: string; status?: string; min_score?: number; audience?: string };
  orgName: string;
}) {
  const [blocks, setBlocks] = useState<CampaignBlock[]>(
    initialBlocks.length > 0 ? initialBlocks : [
      { type: "heading", text: "Big festive offer 🎉" },
      { type: "text", text: "Hi! This week only — flat 20% off everything." },
      { type: "button", text: "Shop now", url: "https://" },
    ]);
  const preview = useMemo(() => blocks, [blocks]);

  function update(index: number, patch: Partial<CampaignBlock>) {
    setBlocks((prev) => prev.map((b, i) => (i === index ? { ...b, ...patch } : b)));
  }
  function move(index: number, dir: -1 | 1) {
    setBlocks((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form action={saveCampaignBlocks.bind(null, campaignId)} className="space-y-4">
        <input type="hidden" name="blocks_json" value={JSON.stringify(blocks)} />
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-500">Subject A</span>
            <input name="subject" defaultValue={subject} required
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-semibold text-slate-500">Subject B (A/B test, optional)</span>
            <input name="subject_b" defaultValue={subjectB}
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-semibold text-slate-500">
            A/B split — % getting subject A
          </span>
          <input name="ab_split_percent" type="range" min="10" max="90" step="10"
            defaultValue={split} className="w-full accent-pink-600" />
        </label>

        <div className="space-y-2">
          {blocks.map((block, index) => (
            <div key={index} className="rounded-2xl border border-slate-200 bg-white p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wide text-pink-600">
                  {block.type}
                </span>
                <span className="flex gap-1 text-xs font-bold text-slate-400">
                  <button type="button" onClick={() => move(index, -1)} aria-label="Move up">↑</button>
                  <button type="button" onClick={() => move(index, 1)} aria-label="Move down">↓</button>
                  <button type="button" aria-label="Delete block"
                    onClick={() => setBlocks((p) => p.filter((_, i) => i !== index))}
                    className="text-red-500">✕</button>
                </span>
              </div>
              {block.type !== "divider" && (
                <textarea value={block.text ?? ""} rows={block.type === "text" ? 3 : 1}
                  onChange={(e) => update(index, { text: e.target.value })}
                  placeholder={block.type === "image" ? "Alt text" : "Text…"}
                  className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              )}
              {(block.type === "button" || block.type === "image") && (
                <input value={block.url ?? ""} onChange={(e) => update(index, { url: e.target.value })}
                  placeholder="https://…"
                  className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
              )}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {BLOCK_TYPES.map((b) => (
            <button key={b.type} type="button"
              onClick={() => setBlocks((p) => [...p, { type: b.type, text: "", url: "" }])}
              className="rounded-full border border-pink-200 bg-pink-50 px-3.5 py-1.5 text-xs font-bold text-pink-700 hover:border-pink-400">
              + {b.icon} {b.label}
            </button>
          ))}
        </div>

        <fieldset className="rounded-2xl bg-slate-50 p-4">
          <legend className="px-1 text-xs font-bold uppercase tracking-wide text-slate-500">
            Audience segment
          </legend>
          <label className="mb-3 block">
            <span className="mb-1 block text-xs font-semibold text-slate-500">Send to</span>
            <select name="segment_audience" defaultValue={segment.audience ?? "leads"}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm">
              <option value="leads">Leads</option>
              <option value="contacts">Contacts</option>
              <option value="subscribers">Subscribers (recorded email opt-in)</option>
              <option value="all">Leads + contacts (deduped by email)</option>
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-500">Source</span>
              <input name="segment_source" defaultValue={segment.source ?? ""}
                placeholder="any (website, referral…)"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-500">Status</span>
              <input name="segment_status" defaultValue={segment.status ?? ""}
                placeholder="any (new, qualified…)"
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-semibold text-slate-500">Min lead score</span>
              <input name="segment_min_score" type="number" min="0"
                defaultValue={segment.min_score ?? 0}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm" />
            </label>
          </div>
        </fieldset>
        <button className="rounded-xl bg-pink-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-pink-700">
          Save campaign
        </button>
      </form>

      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-widest text-slate-400">
          Live preview
        </p>
        <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-lg">
          <div className="bg-gradient-to-r from-pink-600 to-orange-500 px-6 py-4 text-white">
            <p className="font-extrabold">{orgName}</p>
          </div>
          <div className="space-y-4 px-6 py-6">
            {preview.map((block, i) => {
              if (block.type === "heading")
                return <h2 key={i} className="text-2xl font-extrabold text-slate-900">{block.text}</h2>;
              if (block.type === "button")
                return (
                  <p key={i}>
                    <span className="inline-block rounded-xl bg-indigo-600 px-6 py-3 font-semibold text-white">
                      {block.text || "Button"}
                    </span>
                  </p>
                );
              if (block.type === "divider") return <hr key={i} className="border-slate-200" />;
              if (block.type === "image")
                return block.url
                  ? <img key={i} src={block.url} alt={block.text ?? ""} className="max-w-full rounded-2xl" />
                  : <div key={i} className="rounded-2xl bg-slate-100 px-4 py-10 text-center text-sm text-slate-400">image</div>;
              return <p key={i} className="whitespace-pre-wrap leading-relaxed text-slate-700">{block.text}</p>;
            })}
          </div>
          <p className="border-t border-slate-100 px-6 py-3 text-xs text-slate-400">
            Unsubscribe link is added automatically on send.
          </p>
        </div>
        <form action={sendCampaign.bind(null, campaignId)} className="mt-4">
          <button className="w-full rounded-2xl bg-gradient-to-r from-pink-600 to-orange-500 px-5 py-3.5 font-bold text-white shadow-lg shadow-pink-600/25 hover:opacity-95">
            🚀 Send to segment now
          </button>
          <p className="mt-2 text-center text-xs text-slate-400">
            Save first. Suppressed/unsubscribed emails are skipped. Large sends go in chunks — press Send again to resume the queue.
          </p>
        </form>
      </div>
    </div>
  );
}
