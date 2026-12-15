import type { MetadataRoute } from "next";

/** Web app manifest — home-screen install, no app store (ram's ruling). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "YourBizz",
    short_name: "YourBizz",
    description: "CRM, Books, Desk & more for small companies",
    start_url: "/dashboard",
    display: "standalone",
    background_color: "#f8fafc",
    theme_color: "#4f46e5",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
