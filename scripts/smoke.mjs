#!/usr/bin/env node
/**
 * Post-deploy smoke test against the live site.
 * Usage: node scripts/smoke.mjs [baseUrl]
 * Checks public pages + health without needing credentials.
 */
const base = (process.argv[2] ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://yourbizzapp.vercel.app").replace(/\/$/, "");

const checks = [
  { path: "/", expect: 200, contains: "YourBizz" },
  { path: "/status", expect: 200, contains: "System status" },
  { path: "/help", expect: 200, contains: "Help centre" },
  { path: "/security", expect: 200, contains: "Security" },
  { path: "/docs/api", expect: 200, contains: "API documentation" },
  { path: "/changelog", expect: 200, contains: "Changelog" },
  { path: "/login", expect: 200 },
  { path: "/signup", expect: 200 },
  { path: "/api/health", expect: 200, contains: "supabase" },
  { path: "/robots.txt", expect: 200 },
  { path: "/sitemap.xml", expect: 200 },
];

let failed = 0;
for (const check of checks) {
  try {
    const res = await fetch(`${base}${check.path}`, { redirect: "follow" });
    const text = await res.text();
    const okStatus = res.status === check.expect;
    const okBody = !check.contains || text.includes(check.contains);
    if (okStatus && okBody) {
      console.log(`PASS ${check.path} (${res.status})`);
    } else {
      failed++;
      console.log(`FAIL ${check.path} status=${res.status} bodyMatch=${okBody}`);
    }
  } catch (err) {
    failed++;
    console.log(`FAIL ${check.path} ${err.message}`);
  }
}
console.log(failed === 0 ? "\nAll smoke checks passed." : `\n${failed} smoke check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
