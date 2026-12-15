export async function GET() {
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? "https://yourbizzapp.vercel.app")
    .replace(/\/$/, "");
  const items = [
    ["100 more upgrades: intelligence to company standard", "2026-12-15"],
    ["50 efficiency upgrades across every app", "2026-12-15"],
    ["YourBizz launches: 12 apps, one workspace", "2026-12-15"],
  ].map(([title, date]) => `
    <item>
      <title>${title}</title>
      <link>${appUrl}/changelog</link>
      <pubDate>${new Date(date).toUTCString()}</pubDate>
      <guid>${appUrl}/changelog#${date}-${title.slice(0, 12)}</guid>
    </item>`).join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>YourBizz changelog</title>
  <link>${appUrl}/changelog</link>
  <description>What shipped in YourBizz</description>${items}
</channel></rss>`;
  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
