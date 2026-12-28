import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { docsSchema } from "@astrojs/starlight/schema";
import { defineCollection } from "astro/content/config";
import { glob, type Loader } from "astro/loaders";
import { toSlug } from "./markdown.ts";

const pages = glob({
  base: "../../docs",
  pattern: "*.md",
  generateId: ({ entry }) => toSlug(entry),
});

/** The pages have no settings, because GitHub shows settings as a table. Their first line is the title. */
const loader: Loader = {
  name: "docs",
  load: (context) =>
    pages.load({
      ...context,
      async parseData(page) {
        const file = page.filePath ?? "";
        const [, title] = /^# (.+)/.exec(await readFile(file, "utf8")) ?? [];
        const editUrl = `https://github.com/umxr/primrow/edit/main/docs/${basename(file)}`;
        return context.parseData({ ...page, data: { ...page.data, title, editUrl } });
      },
    }),
};

export const collections = { docs: defineCollection({ loader, schema: docsSchema() }) };
