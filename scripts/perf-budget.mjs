#!/usr/bin/env node
/**
 * Performance budget: fail CI if the built client JS grows past budget.
 * Run after `npm run build`.
 */
import { readdirSync, statSync, existsSync } from "fs";
import { join } from "path";

const BUDGET_MB = Number(process.env.PERF_BUDGET_MB ?? 8);
const dir = ".next/static";
if (!existsSync(dir)) {
  console.log("No .next/static yet — run build first. Skipping.");
  process.exit(0);
}
let total = 0;
function walk(d) {
  for (const entry of readdirSync(d)) {
    const p = join(d, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (p.endsWith(".js")) total += st.size;
  }
}
walk(dir);
const mb = total / 1024 / 1024;
console.log(`Client JS total: ${mb.toFixed(2)} MB (budget ${BUDGET_MB} MB)`);
if (mb > BUDGET_MB) {
  console.error("Performance budget exceeded.");
  process.exit(1);
}
console.log("Within performance budget.");
