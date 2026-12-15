"use client";

import { useState } from "react";
import { importRecords } from "../growth-actions";
import { SubmitButton } from "@/components/submit-button";
import { Field, inputCls } from "@/components/ui";
import { parseCsv } from "@/lib/csv";

export function ImportForm() {
  const [csvText, setCsvText] = useState("");
  const [fileName, setFileName] = useState("");
  const rows = csvText ? parseCsv(csvText) : [];
  const dataCount = Math.max(0, rows.length - 1);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setFileName(file.name);
    setCsvText(await file.text());
  }

  return (
    <form action={importRecords} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Import into">
          <select name="entity" className={inputCls} defaultValue="leads">
            <option value="leads">Leads</option>
            <option value="contacts">Contacts</option>
            <option value="accounts">Accounts (companies)</option>
            <option value="products">Products / inventory</option>
          </select>
        </Field>
        <Field label="CSV file (from Excel, Zoho, Tally…)">
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => onFile(e.target.files?.[0])}
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-1 file:text-sm file:font-semibold file:text-indigo-700"
          />
        </Field>
      </div>
      <Field label="…or paste CSV here">
        <textarea
          name="csv_text"
          value={csvText}
          onChange={(e) => { setCsvText(e.target.value); setFileName(""); }}
          rows={6}
          placeholder={"First Name,Last Name,Email,Phone,Company\nPriya,Sharma,priya@acme.com,9876543210,Acme Traders"}
          className={`${inputCls} font-mono text-xs`}
        />
      </Field>
      <p className="text-xs text-slate-500">
        {fileName && <span className="font-semibold text-slate-700">{fileName} · </span>}
        {dataCount > 0
          ? `${dataCount} data rows detected. Headers are matched automatically (First Name, Email, Phone, Company…). Duplicates by email/name are skipped.`
          : "First row must be headers. Up to 2,000 rows per import; duplicates are skipped automatically."}
      </p>
      <SubmitButton
        pendingText="Importing…"
        className="rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/30 hover:bg-indigo-700"
      >
        Import records
      </SubmitButton>
    </form>
  );
}
