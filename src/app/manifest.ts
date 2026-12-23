import type { MetadataRoute } from "next";

/**
 * Web app manifest (user request 2026-12-22): "Add to Home Screen" on a phone uses the SUC logo
 * (assets/logo.jpeg, resized into public/icons). The logo sits well inside the maskable safe zone,
 * so Android may crop the same image to its icon shape. iPhone uses src/app/apple-icon.png.
 *
 * Android paints the installed app's system bars and splash with these colors, so they are the app
 * bar's navy (--suc-color-brand), not the icon's orange. Keep in step with `viewport` in layout.tsx.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "SUC Services",
    short_name: "SUC",
    description: "SUC Services vehicle maintenance and operations.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#253d93",
    theme_color: "#253d93",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
