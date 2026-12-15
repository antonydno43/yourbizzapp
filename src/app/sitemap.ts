import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = (process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || "https://yourbizz.app");
  const pages = ["", "/signup", "/login", "/privacy", "/terms", "/refund",
    "/help", "/security", "/status", "/roadmap", "/changelog", "/partners",
    "/academy", "/careers", "/enterprise", "/press", "/compare", "/blog",
    "/glossary", "/trust", "/about", "/roi", "/migration",
    "/tools/gst-calculator", "/docs/api"];
  return pages.map((path) => ({
    url: `${base}${path}`,
    changeFrequency: path === "" ? "weekly" : "monthly",
    priority: path === "" ? 1 : 0.6,
  }));
}
