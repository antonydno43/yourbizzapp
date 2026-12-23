/**
 * GST place-of-supply split (P0-A, MASTER_AUDIT §2.3).
 *
 * Rule (CGST/IGST Acts, domestic supply of goods/services):
 *  - Place of supply == seller's state  -> intra-state: CGST + SGST,
 *    each half the tax.
 *  - Place of supply != seller's state  -> inter-state: IGST, the
 *    whole tax.
 * The total tax never changes; only the heads it is reported under.
 *
 * Seller state comes from the workspace GSTIN (first two digits are
 * the GST state code — the authoritative registration state). Place
 * of supply comes from the buyer's GSTIN when present (its state
 * code), else the free-text customer_state collected on the invoice
 * (state name or 2-digit code). When either side is unknown we say
 * so (`interState: null`) instead of guessing: callers fall back to
 * the historic CGST/SGST display and must not claim IGST.
 */

/** GST state codes (first two GSTIN digits) -> state/UT name. */
export const GST_STATE_NAMES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab",
  "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
  "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
  "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh",
  "13": "Nagaland", "14": "Manipur", "15": "Mizoram",
  "16": "Tripura", "17": "Meghalaya", "18": "Assam",
  "19": "West Bengal", "20": "Jharkhand", "21": "Odisha",
  "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
  "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra",
  "29": "Karnataka", "30": "Goa", "31": "Lakshadweep",
  "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana",
  "37": "Andhra Pradesh", "38": "Ladakh",
};

const norm = (s: string) =>
  s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim();

const NAME_TO_CODE: Record<string, string> = {};
for (const [code, name] of Object.entries(GST_STATE_NAMES)) {
  NAME_TO_CODE[norm(name)] = code;
}
// Common spellings / former names users actually type.
Object.assign(NAME_TO_CODE, {
  "orissa": "21", "uttaranchal": "05", "pondicherry": "34",
  "j and k": "01", "jammu kashmir": "01", "new delhi": "07",
  "nct of delhi": "07", "andaman and nicobar": "35",
  "andaman nicobar": "35", "dadra and nagar haveli": "26",
  "daman and diu": "26", "chattisgarh": "22", "tamilnadu": "33",
});

/** State code from a GSTIN, or null when absent/malformed. */
export function gstinStateCode(gstin: string | null | undefined): string | null {
  const g = String(gstin ?? "").trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z0-9]{13}$/.test(g)) return null;
  const code = g.slice(0, 2);
  return code in GST_STATE_NAMES ? code : null;
}

/** State code from free text: "33", "Tamil Nadu", "tamilnadu". */
export function stateCodeFromText(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (/^\d{1,2}$/.test(text)) {
    const code = text.padStart(2, "0");
    return code in GST_STATE_NAMES ? code : null;
  }
  return NAME_TO_CODE[norm(text)] ?? null;
}

export interface PlaceOfSupply {
  sellerStateCode: string | null;
  placeOfSupplyCode: string | null;
  /** true = IGST, false = CGST+SGST, null = cannot tell (missing GSTIN/state). */
  interState: boolean | null;
}

export function resolvePlaceOfSupply(input: {
  sellerGstin?: string | null;
  buyerGstin?: string | null;
  buyerState?: string | null;
}): PlaceOfSupply {
  const sellerStateCode = gstinStateCode(input.sellerGstin);
  const placeOfSupplyCode =
    gstinStateCode(input.buyerGstin) ?? stateCodeFromText(input.buyerState);
  const interState =
    sellerStateCode && placeOfSupplyCode
      ? sellerStateCode !== placeOfSupplyCode
      : null;
  return { sellerStateCode, placeOfSupplyCode, interState };
}

export interface GstSplit { cgstPaise: number; sgstPaise: number; igstPaise: number }

/**
 * Split a tax amount (paise) into heads. Inter-state -> all IGST.
 * Intra-state (or unknown, the historic default) -> CGST/SGST halves
 * that always sum back to the exact tax, odd paise to SGST.
 */
export function splitGst(taxPaise: number, interState: boolean | null): GstSplit {
  const tax = Math.max(0, Math.round(taxPaise || 0));
  if (interState) return { cgstPaise: 0, sgstPaise: 0, igstPaise: tax };
  const cgstPaise = Math.round(tax / 2);
  return { cgstPaise, sgstPaise: tax - cgstPaise, igstPaise: 0 };
}
