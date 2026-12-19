/**
 * Flow 1 — Live menu from Inventory.
 *
 * The menu is the org's real `products` rows: active + menu_published
 * only (unpublished/inactive items are hidden), grouped by category,
 * ₹ price from price_paise, dietary tags from dietary_tags, soldOut
 * when stock_quantity is 0. There is deliberately NO fallback/hard-
 * coded menu: an empty inventory returns empty with an honest flag
 * so the page can say "menu coming soon — add items in Inventory"
 * instead of showing dishes the business does not sell.
 *
 * Before migration 20261219200000 the category/dietary/gst/published
 * columns do not exist; the read degrades to name/price/stock with
 * category "Menu" and no tags, and says so in `steps`.
 */

import {
  formatINR, isMissingColumnError, type FlowStep, type Svc,
} from "./common.ts";

export interface MenuItem {
  id: string;
  name: string;
  description: string | null;
  category: string;
  pricePaise: number;
  priceLabel: string;
  dietaryTags: string[];
  stockQuantity: number;
  soldOut: boolean;
  unit: string;
  sku: string | null;
  /** Per-item GST % when set in Inventory, else null (org/default). */
  gstRatePercent: number | null;
}

export interface MenuCategory {
  name: string;
  items: MenuItem[];
}

export interface LiveMenu {
  ok: boolean;
  /** True when there is nothing to show (see `emptyReason`). */
  empty: boolean;
  emptyReason: "inventory_empty" | "nothing_published" | null;
  /** Honest owner-facing hint when empty; null when items exist. */
  emptyMessage: string | null;
  categories: MenuCategory[];
  items: MenuItem[];
  totalItems: number;
  soldOutCount: number;
  steps: FlowStep[];
  error?: { code: string; message: string };
}

const KNOWN_DIETARY = new Set([
  "vegan", "vegetarian", "gluten-free", "jain", "eggless",
  "dairy-free", "nut-free", "spicy", "chef-special", "bestseller",
]);

/** Normalise dietary tags: lowercase, hyphenated, de-duplicated.
 *  Unknown tags are kept (renderer badges the ones it knows). */
export function normalizeDietaryTags(raw: unknown): string[] {
  const values = Array.isArray(raw) ? raw : [];
  const tags: string[] = [];
  for (const value of values) {
    const tag = String(value ?? "").trim().toLowerCase()
      .replace(/[\s_]+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 40);
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags.sort((a, b) =>
    (KNOWN_DIETARY.has(b) ? 1 : 0) - (KNOWN_DIETARY.has(a) ? 1 : 0));
}

interface ProductRow {
  id: string;
  name: string;
  description: string | null;
  price_paise: number;
  stock_quantity: number;
  unit: string | null;
  sku: string | null;
  active: boolean;
  category?: string | null;
  dietary_tags?: unknown;
  gst_rate?: number | string | null;
  menu_published?: boolean | null;
}

export async function getLiveMenu(
  svc: Svc,
  orgId: string,
  options?: { limit?: number }
): Promise<LiveMenu> {
  const steps: FlowStep[] = [];
  const limit = Math.min(1000, Math.max(1, options?.limit ?? 500));

  const full = await svc.from("products")
    .select("id, name, description, price_paise, stock_quantity, unit, sku, active, category, dietary_tags, gst_rate, menu_published")
    .eq("org_id", orgId).order("name").limit(limit)
    .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));

  let rows: ProductRow[] | null = (full.data as ProductRow[] | null) ?? null;
  if (!rows && isMissingColumnError(full.error as never)) {
    steps.push({
      step: "menu_columns", status: "skipped",
      detail: "Menu columns not migrated yet (20261219200000); showing name/price/stock only.",
    });
    const basic = await svc.from("products")
      .select("id, name, description, price_paise, stock_quantity, unit, sku, active")
      .eq("org_id", orgId).order("name").limit(limit)
      .then((r) => r, () => ({ data: null, error: { message: "query failed" } }));
    rows = (basic.data as ProductRow[] | null) ?? null;
    if (!rows) {
      return {
        ok: false, empty: true, emptyReason: null, emptyMessage: null,
        categories: [], items: [], totalItems: 0, soldOutCount: 0, steps,
        error: { code: "unavailable", message: "Menu could not be loaded right now." },
      };
    }
  } else if (!rows) {
    return {
      ok: false, empty: true, emptyReason: null, emptyMessage: null,
      categories: [], items: [], totalItems: 0, soldOutCount: 0, steps,
      error: { code: "unavailable", message: "Menu could not be loaded right now." },
    };
  }

  const inventoryEmpty = rows.length === 0;
  const visible = rows.filter(
    (r) => r.active !== false && r.menu_published !== false);

  const items: MenuItem[] = visible.map((r) => {
    const stock = Math.max(0, Number(r.stock_quantity ?? 0));
    const gst = r.gst_rate == null ? null : Number(r.gst_rate);
    return {
      id: String(r.id),
      name: String(r.name),
      description: r.description?.trim() ? r.description.trim() : null,
      category: r.category?.trim() ? r.category.trim() : "Menu",
      pricePaise: Math.max(0, Number(r.price_paise ?? 0)),
      priceLabel: formatINR(Math.max(0, Number(r.price_paise ?? 0))),
      dietaryTags: normalizeDietaryTags(r.dietary_tags),
      stockQuantity: stock,
      soldOut: stock <= 0,
      unit: r.unit?.trim() ? r.unit.trim() : "pcs",
      sku: r.sku?.trim() ? r.sku.trim() : null,
      gstRatePercent: gst != null && Number.isFinite(gst) ? gst : null,
    };
  });

  const byCategory = new Map<string, MenuItem[]>();
  for (const item of items) {
    const list = byCategory.get(item.category) ?? [];
    list.push(item);
    byCategory.set(item.category, list);
  }
  const categories = [...byCategory.entries()]
    .map(([name, categoryItems]) => ({ name, items: categoryItems }))
    .sort((a, b) =>
      a.name === "Menu" ? 1 : b.name === "Menu" ? -1
        : a.name.localeCompare(b.name));

  const empty = items.length === 0;
  steps.push({
    step: "live_menu", status: "ok",
    detail: empty
      ? inventoryEmpty
        ? "Inventory is empty; no menu items to show."
        : "Inventory has items but none are active + published for the menu."
      : `${items.length} item(s) in ${categories.length} categor${categories.length === 1 ? "y" : "ies"}; ${items.filter((i) => i.soldOut).length} sold out.`,
  });

  return {
    ok: true,
    empty,
    emptyReason: empty
      ? inventoryEmpty ? "inventory_empty" : "nothing_published"
      : null,
    emptyMessage: empty
      ? inventoryEmpty
        ? "No menu yet — add your dishes in Inventory and they will appear here automatically."
        : "No dishes are published on the menu yet — publish items from Inventory to show them here."
      : null,
    categories,
    items,
    totalItems: items.length,
    soldOutCount: items.filter((i) => i.soldOut).length,
    steps,
  };
}
