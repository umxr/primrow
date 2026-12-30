// UMA-325: a shopper who writes German finds the products, also with a compound word.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { shareOpenSearch } from "./opensearch.ts";
import { startPostgres, type TestDatabase } from "./postgres.ts";
import { createPrimrowServer, type PrimrowServer } from "./primrow-server.ts";
import { installShop, type Parameters, type Shop } from "./shop.ts";
import { type FalseShopify, startFalseShopify } from "./shopify-server.ts";
import { gid, type TestProduct } from "./shopify-store.ts";

const PRODUCTS: TestProduct[] = [
  { title: "Lederjacke", productType: "Jacken" },
  { title: "Jacke aus Wolle", productType: "Jacken" },
  { title: "Winterhandschuhe", productType: "Handschuhe" },
  { title: "Laufschuhe für den Sommer", productType: "Schuhe" },
  { title: "Blaue Hose", productType: "Hosen" },
  { title: "Stuhl aus Eiche", productType: "Möbel" },
  { title: "Kleiderschrank", productType: "Möbel" },
  { title: "Sommerkleid", productType: "Kleider" },
  { title: "Weiße Kaffeetasse", productType: "Geschirr" },
  { title: "LED Lampe", productType: "Licht" },
  { title: "Gürtel aus Leder", productType: "Accessoires" },
  { title: "Sofa", productType: "Möbel" },
  { title: "Schuhputzmittel", productType: "Pflege" },
].map((product, index) => ({ id: index + 1, ...product }));

/** Usual sentences of a German store. Their words end with the letters of a product. */
const SENTENCES: TestProduct[] = [
  { title: "Kopfhörer", description: "Vom Hersteller geprüft. Zum Ausprobieren." },
  { title: "Wandregal", description: "Leicht anzubringen. Verringert den Lärm beim Berühren." },
  { title: "Kissenbezug", description: "Kann bei 30 Grad gewaschen werden." },
  { title: "Steckdose", description: "Mit perfektem Zusammenspiel und Zufuhr von Strom." },
  { title: "Dessertteller", description: "" },
  { title: "Goldring", description: "" },
  { title: "Teekanne", description: "" },
  { title: "Armbanduhr", description: "" },
  { title: "Brotdose", description: "" },
  { title: "Weizenbier", description: "" },
  { title: "Unterwäsche", description: "" },
  { title: "Jeans", description: "Maschinenwäsche bei 40 Grad." },
  {
    title: "Pullover",
    description: "Nur Handwäsche, nicht waschen. Hält warm, angenehm zu tragen.",
  },
  { title: "Träger für das Autodach", description: "" },
  { title: "Halter aus Metall", description: "" },
  { title: "Wanne aus Zink", description: "" },
  { title: "Reiniger ohne Duft", description: "" },
  {
    title: "Proteinpulver",
    description: "Wann? Zum Einrühren nach dem Sport. Das Glas danach reinigen.",
  },
  { title: "Bügel aus Holz", description: "" },
  { title: "Bluse", description: "Nicht bügeln, nicht schleudern." },
  { title: "Grill für den Balkon", description: "" },
  { title: "Zange", description: "Zum Grillen und zum Wandern." },
  { title: "Kuchen im Glas", description: "" },
  { title: "Hocker", description: "Für die moderne Küche. Behält lange seine Form." },
  { title: "Behälter aus Glas", description: "" },
  { title: "SUP Board", description: "" },
  { title: "Hemd", description: "Super leicht und modern." },
  { title: "Cape gegen Regen", description: "" },
  { title: "Cap mit Logo", description: "" },
  { title: "Kette Silber", description: "" },
  { title: "Kette Gold", description: "" },
  { title: "Sandale Kim", description: "Bequem und kabellos." },
  { title: "Sandale Leo", description: "Mit hohem Absatz." },
  { title: "Weihnachtsstern rot", productType: "Pflanzen", description: "" },
  { title: "Rose rot", productType: "Pflanzen", description: "" },
  { title: "Zimtsterne", description: "" },
  { title: "Zimt gemahlen", description: "" },
  { title: "Strohstern", description: "" },
  { title: "Korb aus Stroh", description: "Hergestellt in Polen." },
  { title: "Polster Set", description: "" },
  { title: "Silvester Feuerwerk", description: "" },
  { title: "Ballon Silver", description: "" },
  { title: "Magen Tee", description: "" },
  { title: "Chili Tee", description: "Für alle, die es scharf und herb mögen. Wer mag?" },
  { title: "Kranz für den Herbst", description: "" },
  { title: "Topf Terrakotta", description: "" },
  { title: "Ton weiß", description: "Zum Töpfern." },
  { title: "Umhang grün", description: "" },
  { title: "Rucksack", description: "Auch zum Umhängen." },
  { title: "Tüte aus Papier", description: "" },
  { title: "Badesalz", description: "Tut gut, in 5 min fertig. Gar nicht teuer." },
  { title: "Mine für Stifte", description: "" },
  { title: "Anhänger Nichte", description: "" },
  { title: "Papiertüten", description: "" },
  { title: "Falter aus Filz", description: "" },
  { title: "Gardine", description: "Fällt in Falten. Vom Institut geprüft." },
  { title: "Shirt langärmelig", description: "" },
  { title: "Oberteil kurzärmlig", description: "" },
].map((product, index) => ({ id: index + 1, ...product }));
/** In English, these types are different words. In German, they have the same form. */
const ENGLISH: TestProduct[] = [
  { title: "Evening Dress in Black Satin with Long Sleeves", productType: "Dresses" },
  { title: "Oak Dress Dresser", productType: "Dressers" },
  { title: "Monstera Plant with Large Green Leaves", productType: "Plants" },
  { title: "Self-Watering Plant Pot", productType: "Planters" },
].map((product, index) => ({ id: index + 1, ...product }));

let database: TestDatabase;
let engine: { url: string };
let shopify: FalseShopify;
let server: PrimrowServer;
/** The first store has German as its primary language, and the second one has it as a translation. */
let german: Shop;
let translated: Shop;
let sentences: Shop;
let english: Shop;

async function install(domain: string, locales: string[], products: TestProduct[]) {
  const shop = await installShop(server, shopify, domain, {
    locales: locales.map((locale) => ({ locale, published: true })),
    markets: [{ id: 1, countries: ["DE"], currency: "EUR", rate: 1 }],
    definitions: [],
    products,
    collections: [],
  });
  for (const end = Date.now() + 60_000; ; ) {
    const response = await shop.search("search");
    if (response.ok && ((await response.json()) as { total: number }).total === products.length)
      return shop;
    if (Date.now() > end) throw new Error(`The index is not ready: ${server.log}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

beforeAll(async () => {
  [database, engine, shopify] = await Promise.all([
    startPostgres(),
    shareOpenSearch(),
    startFalseShopify(),
  ]);
  server = await createPrimrowServer(database.url, shopify.url, engine.url, {
    TRUSTED_PROXIES: "1",
  });
  await server.start();
  const translations = PRODUCTS.map(
    ({ id, title }): TestProduct => ({
      id,
      title: `Product ${id}`,
      translations: { de: { title } },
    }),
  );
  [german, translated, sentences, english] = await Promise.all([
    install("german.myshopify.com", ["de"], PRODUCTS),
    install("translated.myshopify.com", ["en", "de"], translations),
    install("sentences.myshopify.com", ["de"], SENTENCES),
    install("english.myshopify.com", ["en", "de", "fr"], ENGLISH),
  ]);
}, 180_000);
afterAll(async () => {
  await Promise.all([server?.crash(), shopify?.close()]);
  await database?.stop();
});

async function idsOf(shop: Shop, path: string, q: string, more: Parameters = {}) {
  const { products, partial } = await shop.get(path, { q, locale: "de", ...more });
  // A partial answer or a typing error hides that the rules do not know a word.
  expect(partial, q).toBeUndefined();
  return products.map(({ id }) => Number(id.split("/").at(-1)));
}
const search = (q: string, more?: Parameters) => idsOf(german, "search", q, more);
const sorted = (ids: number[]) => ids.toSorted((a, b) => a - b);

describe("the forms of a word", () => {
  it.each([
    ["jacken", [1, 2]],
    ["hosen", [5]],
    ["blaue hosen", [5]],
    ["blau", [5]],
    ["stühle", [6]],
    ["Stuehle", [6]],
    ["stuhle", [6]],
    ["weisse tassen", [9]],
    ["weiß", [9]],
    ["sofas", [12]],
    ["guertel", [11]],
  ])("%s", async (q, expected) => {
    expect(sorted(await search(q))).toEqual(expected);
  });

  it("does not need the small words of a sentence", async () => {
    expect(await search("die jacke mit wolle")).toEqual([2]);
    expect(await search("einen stuhl und eiche")).toEqual([6]);
  });

  it("does not make one word of leather and of a LED", async () => {
    // The shopper can continue to write "led", so the products of leather can come after it.
    expect((await search("led"))[0]).toBe(10);
    expect(sorted(await search("leder"))).not.toContain(10);
  });
});

describe("a compound word", () => {
  it.each([
    ["jacke", [1, 2]],
    ["leder jacke", [1]],
    ["lederjacken", [1]],
    ["schrank", [7]],
    ["kaffee tassen", [9]],
    ["tasse", [9]],
    ["wolljacke", [2]],
    ["ledergürtel", [11]],
  ])("%s", async (q, expected) => {
    expect(sorted(await search(q))).toEqual(expected);
  });

  it("is what its last word tells, if this is not a different product", async () => {
    expect(await search("schuhe"), "gloves are not shoes").toEqual([4]);
    expect(await search("handschuhe")).toEqual([3]);
    expect((await search("kleid"))[0], "a wardrobe is not a dress").toBe(8);
  });

  it("has its last word in the suggestions too", async () => {
    const complete = async (q: string) => sorted(await idsOf(german, "autocomplete", q));
    // "Jack" is the full form of "Jacke", so it also finds a product without the starts of its words.
    for (const q of ["jac", "jack"]) expect(await complete(q), q).toEqual([1, 2]);
    expect(await complete("lederj")).toEqual([1]);
    expect(await complete("stüh")).toEqual([6]);
    expect(await complete("schuhe")).toEqual([4]);
  });
});

it("does not find a product only because a usual word ends with the same letters", async () => {
  for (const [q, expected] of [
    ["teller", [5]],
    ["ring", [6]],
    ["ringe", [6]],
    ["kanne", [7]],
    ["uhren", [8]],
    ["dose", [9]],
    ["bier", [10]],
    ["wäsche", [11]],
    ["waschen", [13]],
    ["träger", [14]],
    ["tragen", [13]],
    ["halter", [15]],
    ["wanne", [16]],
    ["reiniger", [17]],
    ["bügel", [19]],
    ["bügeln", [20]],
    ["grill", [21]],
    ["wandern", [22]],
    ["kuchen", [23]],
    // The words differ in one letter, so "Kuchen" comes second as a typing error, in each language.
    ["küche", [24, 23]],
    ["behälter", [25]],
    ["sup", [26]],
    ["cape", [28]],
    ["caps", [29]],
    ["modern", [27, 24]],
    ["silberne kette", [30]],
    ["bequeme sandale", [32]],
    ["kabellose sandale", [32]],
    ["weihnachtssterne", [34]],
    ["rote weihnachtssterne", [34]],
    ["zimtsterne", [36]],
    ["zimtstern", [36]],
    ["strohsterne", [38]],
    ["polster", [40]],
    ["silvester", [41]],
    ["magen tee", [43]],
    ["herbst", [45]],
    ["topf", [46]],
    ["töpfern", [47]],
    ["umhang", [48]],
    ["umhängen", [49]],
    ["tüten", [54, 50]],
    ["falter", [55]],
    ["falten", [56]],
    ["langärmliges shirt", [57]],
    ["kurzärmelig", [58]],
    ["minen", [52]],
    ["nichte", [53]],
    ["garen", []],
    ["spiel", []],
  ] as const) {
    const { products, partial } = await sentences.get("search", { q, locale: "de" });
    const ids = products.map(({ id }) => Number(id.split("/").at(-1)));
    // Without a product, the answer can have products with similar words.
    if (expected.length > 0) expect(partial, q).toBeUndefined();
    expect(expected.length > 0 ? ids : ids.filter((id) => id === 4), q).toEqual(expected);
  }
});

it("changes nothing for a shopper who writes a different language", async () => {
  for (const locale of ["en", "fr"]) {
    for (const [q, first] of [
      ["dress", 1],
      ["plant", 3],
    ] as const) {
      expect((await idsOf(english, "search", q, { locale }))[0], `${q} ${locale}`).toBe(first);
    }
  }
  expect((await idsOf(english, "autocomplete", "dress", { locale: "en" }))[0]).toBe(1);
});

it("has the same rules for a translation", async () => {
  for (const [q, expected] of [
    ["jacken", [1, 2]],
    ["stuehle", [6]],
    ["leder jacke", [1]],
    ["schuhe", [4]],
  ] as const) {
    expect(sorted(await idsOf(translated, "search", q)), q).toEqual(expected);
  }
});

it("uses a rule and a synonym of the merchant for each form of a word", async () => {
  const draft = {
    rules: [{ name: "Leather", queries: ["Jacke"], pin: [gid("Product", 11)] }],
    synonyms: [{ words: ["Sofa", "Couch"] }],
  };
  const saved = await german.send("PUT", "rules/draft", draft);
  expect(saved.status, await saved.clone().text()).toBe(200);
  const { version } = (await saved.json()) as { version: number };
  expect((await german.send("POST", "rules/publish", { version })).status).toBe(200);
  await expect
    .poll(() => search("jacken"), { timeout: 20_000 })
    .toEqual(expect.arrayContaining([11, 1, 2]));
  expect(await search("sofas")).toEqual([12]);
  expect(await search("couch")).toEqual([12]);
});
