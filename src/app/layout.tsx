import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Instrument_Sans } from "next/font/google";

const instrumentSans = Instrument_Sans({ subsets: ["latin"], display: "swap", variable: "--font-instrument" });
import { CookieBanner } from "@/components/cookie-banner";

const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "");

export const metadata: Metadata = {
  ...(appUrl ? { metadataBase: new URL(appUrl) } : {}),
  title: {
    default: "YourBizz — CRM, Books, Desk & more for small companies",
    template: "%s · YourBizz",
  },
  description:
    "YourBizz is the all-in-one business suite for small companies: CRM, GST invoicing, support desk, projects, HR, web forms, campaigns and automation — one login, one workspace, priced for India.",
  keywords: [
    "CRM", "small business software", "GST invoicing", "help desk",
    "project management", "HR software", "Zoho alternative", "YourBizz",
  ],
  openGraph: {
    title: "YourBizz — Run your whole business in one place",
    description:
      "CRM, Books, Desk, Projects, People, Forms and Automation under one login. Start free, no card required.",
    type: "website",
    siteName: "YourBizz",
  },
  twitter: {
    card: "summary_large_image",
    title: "YourBizz — Run your whole business in one place",
    description:
      "CRM, Books, Desk, Projects, People, Forms and Automation under one login. Start free.",
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffd964",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={instrumentSans.variable}>
      <body>{children}<CookieBanner /></body>
    </html>
  );
}
