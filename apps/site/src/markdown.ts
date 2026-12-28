import type { satteri } from "@astrojs/markdown-satteri";

type Plugin = NonNullable<NonNullable<Parameters<typeof satteri>[0]>["mdastPlugins"]>[number];

/** The place of a page of `docs/` on the site. */
export const toSlug = (file: string) =>
  file === "README.md" ? "docs" : `docs/${file.replace(/\.md$/, "")}`;

/** Changes a page that is correct on GitHub into one that is correct on the site. */
export const onSite = {
  name: "on-site",
  heading(node, context) {
    // The site shows the title itself. See content.config.ts.
    if (node.depth === 1) context.removeNode(node);
  },
  link(node, context) {
    const [, file, anchor = ""] = /^([\w-]+\.md)(#.*)?$/.exec(node.url) ?? [];
    if (file) context.setProperty(node, "url", `/${toSlug(file)}/${anchor}`);
  },
} satisfies Plugin;
