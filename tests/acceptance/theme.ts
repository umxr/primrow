import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Context, Liquid, type TagToken, type Template } from "liquidjs";

export const EXTENSION = fileURLToPath(new URL("../../extensions/storefront", import.meta.url));

/** A product as Shopify gives it to a theme. The price is in cents. */
export interface ThemeProduct {
  handle: string;
  title: string;
  price: number;
}
export interface Theme {
  /** The settings that Primrow writes on the installation of the app. */
  connection?: { url: string; key: string } | undefined;
  /** The products in the order of Shopify. */
  products: ThemeProduct[];
  /** The numbers of the collections, for each handle. The page of all products has 0. */
  collections: Record<string, number>;
  country: string;
  language: string;
  /** The start of each address of the language, such as "/fr". The usual language has "/". */
  root: string;
  /** What the merchant changed in the settings of the block. */
  settings: Record<string, unknown>;
  /** The theme of the merchant. The products are at the place of `{block}`, and the suggestions of `{embed}`. */
  layout: string;
}

const TYPES: Record<string, string> = { js: "text/javascript", css: "text/css" };

/** A storefront of Shopify with the block of the extension. It has only what the block uses. */
export async function startTheme(theme: Theme) {
  const texts = JSON.parse(
    await readFile(join(EXTENSION, `locales/${theme.language}.json`), "utf8").catch(() =>
      readFile(join(EXTENSION, "locales/en.default.json"), "utf8"),
    ),
  );
  const engine = new Liquid({
    root: join(EXTENSION, "snippets"),
    extname: ".liquid",
    strictFilters: true,
  });
  engine.registerFilter("asset_url", (name: string) => `/assets/${name}`);
  engine.registerFilter("image_url", (image: string) => image);
  engine.registerFilter("money", (cents: number) => `Shopify ${(cents / 100).toFixed(2)}`);
  engine.registerFilter("t", (name: string, ...values: [string, unknown][]) => {
    const text = name.split(".").reduce((all, part) => all[part], texts);
    if (typeof text !== "string") throw new Error(`The text "${name}" does not exist`);
    return values.reduce((all, [key, value]) => all.replace(`{{ ${key} }}`, String(value)), text);
  });
  engine.registerTag("schema", {
    parse(_token: TagToken, remaining) {
      while (remaining.length > 0) {
        if ((remaining.shift() as TagToken).name === "endschema") return;
      }
      throw new Error("The schema has no end");
    },
    render: () => "",
  });
  /** `paginate <list> by <number>` changes what the list gives. */
  engine.registerTag("paginate", {
    parse(token: TagToken, remaining) {
      const [, , size] = /^(\S+) by (\S+)$/.exec(token.args.trim()) ?? [];
      this.size = size;
      this.templates = [] as Template[];
      const stream = this.liquid.parser
        .parseStream(remaining)
        .on("tag:endpaginate", () => stream.stop())
        .on("template", (one: Template) => this.templates.push(one));
      stream.start();
    },
    *render(context: Context, emitter) {
      const page = context.getSync(["page_number"]) as number;
      const size = Number(this.liquid.evalValueSync(this.size, context));
      const { list } = context.getSync(["shop_list"]) as { list: { size: number; all: unknown[] } };
      list.size = size;
      const pages = Math.ceil(list.all.length / size);
      const link = (number: number) => ({ url: `?page=${number}` });
      context.push({
        paginate: {
          pages,
          ...(page > 1 && { previous: link(page - 1) }),
          ...(page < pages && { next: link(page + 1) }),
        },
      });
      yield this.liquid.renderer.renderTemplates(this.templates, context, emitter);
      context.pop();
    },
  });

  async function render(address: URL) {
    const [, type, handle = "", tag] = address.pathname.replace(theme.root, "/").split(/\/+/);
    const isSearch = type === "search";
    const words = (address.searchParams.get("q") ?? "").toLowerCase();
    const page = Number(address.searchParams.get("page") ?? 1);
    const all = theme.products
      .filter(({ title }) => !isSearch || title.toLowerCase().includes(words))
      .map((product) => ({
        ...product,
        object_type: "product",
        url: `${theme.root.replace(/\/$/, "")}/products/${product.handle}`,
        available: true,
        price_varies: false,
      }));
    const list = { size: 50, all };
    const current = () => list.all.slice((page - 1) * list.size, page * list.size);
    const scope = {
      app: { metafields: { primrow: { connection: { value: theme.connection } } } },
      localization: {
        country: { iso_code: theme.country },
        language: { iso_code: theme.language },
      },
      routes: { root_url: theme.root },
      current_tags: tag ? [tag] : null,
      request: { page_type: isSearch ? "search" : "collection", design_mode: false },
      ...(isSearch
        ? {
            search: {
              terms: words,
              get results() {
                return current();
              },
            },
          }
        : {
            collection: {
              id: theme.collections[handle],
              title: handle,
              // The pages of a vendor and of a type have no number.
              current_vendor: handle === "vendors" ? address.searchParams.get("q") : null,
              current_type: handle === "types" ? address.searchParams.get("q") : null,
              get products() {
                return current();
              },
            },
          }),
      page_number: page,
      shop_list: { list },
    };
    let html = theme.layout;
    for (const [place, name] of [
      ["{block}", "results"],
      ["{embed}", "suggestions"],
    ] as const) {
      if (!html.includes(place)) continue;
      const block = await readFile(join(EXTENSION, `blocks/${name}.liquid`), "utf8");
      const schema = JSON.parse(/{% schema %}([\s\S]*){% endschema %}/.exec(block)?.[1] ?? "{}");
      const settings = Object.fromEntries(
        (schema.settings as { id?: string; default?: unknown }[]).map((one) => [
          one.id,
          one.default,
        ]),
      );
      const content = await engine.parseAndRender(block, {
        ...scope,
        block: { id: "1", settings: { ...settings, ...theme.settings }, shopify_attributes: "" },
      });
      const styles = `<link rel="stylesheet" href="/assets/${schema.stylesheet}">`;
      html = html.replace("</head>", `${styles}</head>`).replace(place, () => content);
    }
    return html;
  }

  const server = createServer(async (request, response) => {
    const address = new URL(request.url ?? "/", "http://shop.example.com");
    const [, folder, name = ""] = address.pathname.replace(theme.root, "/").split(/\/+/);
    try {
      if (folder === "assets") {
        const file = await readFile(join(EXTENSION, "assets", name));
        const type = TYPES[name.split(".").at(-1) ?? ""] ?? "text/plain";
        return void response.writeHead(200, { "content-type": type }).end(file);
      }
      const isList = folder === "search" || (folder === "collections" && name in theme.collections);
      const body = isList ? await render(address) : `<h1>Page ${address.pathname}</h1>`;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
