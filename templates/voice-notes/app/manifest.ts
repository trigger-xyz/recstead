import type { MetadataRoute } from "next"

/** With this, people can put the notes on the home screen of their phone. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Voice notes",
    short_name: "Notes",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  }
}
