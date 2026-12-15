"use client";

import { useState } from "react";
import { createQuote } from "../../actions";
import { Card, Field, inputCls } from "@/components/ui";

interface Product {
  id: string;
  name: string;
  price_paise: number;
}

interface Item {
  product_id: string;
  description: string;
  qty: number;
  unit_price_paise: number;
}

export function QuoteForm({
  deals,
  accounts,
  contacts,
  products,
}: {
  deals: { id: string; title: string }[];
  accounts: { id: string; name: string }[];
  contacts: { id: string; first_name: string; last_name: string }[];
  products: Product[];
}) {
  const [items, setItems] = useState<Item[]>([
    { product_id: "", description: "", qty: 1, unit_price_paise: 0 },
  ]);
  const total = items.reduce((s, i) => s + i.qty * i.unit_price_paise, 0);

  function pickProduct(idx: number, productId: string) {
    const p = products.find((x) => x.id === productId);
    setItems((prev) =>
      prev.map((it, i) =>
        i === idx
          ? {
              ...it,
              product_id: productId,
              description: p ? p.name : it.description,
              unit_price_paise: p ? p.price_paise : it.unit_price_paise,
            }
          : it
      )
    );
  }

  return (
    <Card className="p-6">
      <form
        action={async (fd: FormData) => {
          fd.set("items", JSON.stringify(items));
          await createQuote(fd);
        }}
        className="space-y-5"
      >
        <div className="grid gap-5 sm:grid-cols-3">
          <Field label="Deal">
            <select name="deal_id" className={inputCls} defaultValue="">
              <option value="">No deal</option>
              {deals.map((d) => (
                <option key={d.id} value={d.id}>{d.title}</option>
              ))}
            </select>
          </Field>
          <Field label="Account">
            <select name="account_id" className={inputCls} defaultValue="">
              <option value="">No account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Contact">
            <select name="contact_id" className={inputCls} defaultValue="">
              <option value="">No contact</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
              ))}
            </select>
          </Field>
          <Field label="Valid until"><input name="valid_until" type="date" className={inputCls} /></Field>
          <Field label="Notes">
            <input name="notes" placeholder="Payment terms, etc." className={inputCls} />
          </Field>
        </div>

        <div>
          <h3 className="mb-3 font-semibold text-slate-900">Line items</h3>
          <div className="space-y-3">
            {items.map((it, idx) => (
              <div key={idx} className="grid gap-3 rounded-2xl border border-slate-200 p-3 sm:grid-cols-12">
                <select
                  value={it.product_id}
                  onChange={(e) => pickProduct(idx, e.target.value)}
                  className={`${inputCls} sm:col-span-4`}
                >
                  <option value="">Custom item</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <input
                  value={it.description}
                  onChange={(e) => setItems((prev) => prev.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))}
                  placeholder="Description"
                  className={`${inputCls} sm:col-span-4`}
                />
                <input
                  type="number"
                  min={1}
                  value={it.qty}
                  onChange={(e) => setItems((prev) => prev.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) || 1 } : x)))}
                  placeholder="Qty"
                  className={`${inputCls} sm:col-span-1`}
                />
                <input
                  type="number"
                  min={0}
                  value={it.unit_price_paise / 100}
                  onChange={(e) => setItems((prev) => prev.map((x, i) => (i === idx ? { ...x, unit_price_paise: Math.round((Number(e.target.value) || 0) * 100) } : x)))}
                  placeholder="₹"
                  className={`${inputCls} sm:col-span-2`}
                />
                <button
                  type="button"
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded-xl border border-red-200 px-2 text-sm text-red-600 hover:bg-red-50 sm:col-span-1"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setItems((prev) => [...prev, { product_id: "", description: "", qty: 1, unit_price_paise: 0 }])}
            className="mt-3 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            + Add line
          </button>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 pt-4">
          <span className="text-sm text-slate-500">Total (excl. taxes)</span>
          <span className="text-xl font-extrabold text-slate-900">₹{(total / 100).toLocaleString("en-IN")}</span>
        </div>
        <button className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white hover:bg-indigo-700">Create quote</button>
      </form>
    </Card>
  );
}
