import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig, passthroughImageService } from "astro/config";
import { onSite } from "./src/markdown.ts";

export default defineConfig({
  site: "https://primrow.com",
  // Not in node_modules, because the tests build a copy that has the same node_modules.
  cacheDir: "./.astro/cache",
  // The home page permits no style and no script inside its HTML. See infra/demo/Caddyfile.
  build: { inlineStylesheets: "never" },
  vite: { build: { assetsInlineLimit: 0 } },
  // Without it, the home page gets a script that loads each page below the mouse.
  prefetch: false,
  image: { service: passthroughImageService() },
  markdown: { processor: satteri({ mdastPlugins: [onSite] }) },
  integrations: [
    starlight({
      title: "Primrow",
      description: "Open source search and merchandising for e-commerce",
      logo: { src: "../../assets/icon.svg", alt: "" },
      favicon: "/icon.svg",
      // src/pages/404.astro is for the full domain.
      disable404Route: true,
      components: { Head: "./src/Head.astro" },
      customCss: ["./src/docs.css"],
      markdown: { processedDirs: ["../../docs"] },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/umxr/primrow" }],
      sidebar: [
        // The same groups as docs/README.md.
        {
          label: "Start",
          items: [
            { label: "Overview", slug: "docs" },
            "docs/self-hosting",
            "docs/shopify",
            "docs/theme",
          ],
        },
        {
          label: "For merchants",
          items: ["docs/app", "docs/rules", "docs/reports", "docs/people"],
        },
        { label: "For developers", items: ["docs/api", "docs/filters"] },
        { label: "Demo", link: "https://primrow.com/demo" },
      ],
    }),
  ],
});
