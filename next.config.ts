import type { NextConfig } from "next";

/**
 * Security headers for every response.
 * CSP allows exactly what the app uses: Supabase (REST + realtime
 * websockets), Razorpay Checkout (script + iframe), and inline
 * styles/scripts that Next.js itself emits. Everything else is
 * denied by default; framing is denied so the app cannot be
 * clickjacked inside another site.
 */
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.razorpay.com",
  "frame-src https://api.razorpay.com https://checkout.razorpay.com https://www.google.com https://maps.google.com https://www.openstreetmap.org",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(self \"https://checkout.razorpay.com\")",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    // Public-form file uploads (4 MB cap enforced in
    // src/lib/engagement.ts) and record attachments ride server
    // actions; the 1 MB default would reject them before our own
    // validation ever runs.
    serverActions: { bodySizeLimit: "11mb" },
  },
  reactStrictMode: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    // Public form/widget embeds are meant to be iframed on customer sites;
    // everything else may only be framed by itself (draft preview overlay).
    const embedHeaders = securityHeaders.map((h) =>
      h.key === "Content-Security-Policy"
        ? { ...h, value: h.value.replace("frame-ancestors 'self'", "frame-ancestors *") }
        : h.key === "X-Frame-Options"
          ? { ...h, value: "ALLOWALL" }
          : h);
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/f/:path*", headers: embedHeaders },
      { source: "/widget/:path*", headers: embedHeaders },
    ];
  },
};

export default nextConfig;
