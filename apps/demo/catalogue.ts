import type { Market, Product, RuleSet, StoreFilter } from "@primrow/core";
import { BASE } from "./address.ts";
import { PRODUCTS, type Row } from "./products.ts";

/** One market for all countries, so that each visitor sees the products. `seed.ts` needs its ID. */
export const MARKET = { id: "primrow-demo", currency: "GBP", countries: ["GB"] } satisfies Market;

/** The picture and the usual price of each product type. An emoji needs no licence for a picture. */
const TYPES: Record<string, [picture: string, price: number]> = {
  Bags: ["👜", 65],
  Bedding: ["🛏️", 70],
  Belts: ["🪢", 35],
  Blouses: ["👚", 85],
  Boots: ["🥾", 120],
  Bottles: ["🍶", 28],
  Camping: ["🔥", 55],
  Candles: ["🕯️", 24],
  Chairs: ["🪑", 190],
  Coats: ["🧥", 220],
  Coffee: ["☕", 45],
  Cookware: ["🍳", 60],
  Cycling: ["🚲", 48],
  Dresses: ["👗", 95],
  Fitness: ["💪", 22],
  Gloves: ["🧤", 40],
  Haircare: ["🧴", 14],
  Hats: ["🧢", 25],
  Hoodies: ["🧥", 50],
  Jackets: ["🧥", 130],
  Jeans: ["👖", 80],
  Jewellery: ["💍", 75],
  Kettles: ["🫖", 55],
  "Kitchen Tools": ["🥢", 26],
  Knitwear: ["🧶", 90],
  Knives: ["🔪", 85],
  Leggings: ["🩱", 45],
  Lighting: ["💡", 110],
  Luggage: ["🧳", 140],
  Makeup: ["💄", 18],
  Mugs: ["☕", 32],
  Nightwear: ["🌙", 42],
  Sandals: ["👡", 55],
  Scarves: ["🧣", 60],
  Shaving: ["🪒", 34],
  Shirts: ["👔", 55],
  Shoes: ["👟", 95],
  Shorts: ["🩳", 35],
  Skincare: ["🧴", 22],
  Ski: ["🥽", 75],
  Skirts: ["👗", 65],
  "Sleeping Bags": ["🏕️", 160],
  Slippers: ["🥿", 48],
  "Snowboard Boots": ["🥾", 210],
  "Snowboard Parts": ["🔩", 150],
  Snowboards: ["🏂", 380],
  Socks: ["🧦", 14],
  Sofas: ["🛋️", 990],
  Sportswear: ["🎽", 38],
  Sunglasses: ["🕶️", 70],
  Swimwear: ["🩱", 42],
  "T-Shirts": ["👕", 24],
  Tables: ["🪵", 320],
  Tea: ["🍵", 9],
  Tents: ["⛺", 240],
  Towels: ["🛁", 38],
  Trousers: ["👖", 65],
  Underwear: ["🩲", 26],
  Watches: ["⌚", 160],
  Weights: ["🏋️", 90],
  Yoga: ["🧘", 30],
};
/** For products that would look the same in one list, or would have a strange price. */
const SPECIAL: typeof TYPES = {
  "Burr Coffee Grinder": ["⚙️", 95],
  "Coffee Beans Dark Roast 1 kg": ["🫘", 16],
  "Espresso Machine": ["☕", 240],
  "French Press Coffee Maker": ["🫖", 32],
  "Stoneware Mug Set of 4": ["🍵", 32],
};
const SOLD_OUT = new Set([
  "Linen Blend Shirt Dress",
  "Suede Loafers",
  "Beginner Snowboard Set",
  "Burr Coffee Grinder",
  "Silk Neck Scarf",
  "Corner Sofa Bed",
]);

const text = (en: string) => ({ en });

function toProduct([title, type, vendor, tags, description, options]: Row, index: number) {
  const usual = SPECIAL[title] ?? TYPES[type];
  if (!usual) throw new Error(`The product type "${type}" has no picture and no price`);
  const [picture, price] = usual;
  const handle = title
    .toLowerCase()
    .replaceAll("'", "")
    .replace(/[^a-z\d]+/g, "-");
  const values = options?.split(",") ?? [];
  const name = /^\d+$/.test(values[0] ?? "") ? "Size" : "Color";
  // Different prices make the order by price useful.
  const amount = (price * (1 + (index % 4) / 10)).toFixed(2);
  const variants = (values.length > 0 ? values : [undefined]).map((value) => ({
    id: value ?? "one",
    available: !SOLD_OUT.has(title),
    options: value ? [{ name: text(name), value: text(value) }] : [],
    prices: { [MARKET.id]: { amount, currency: MARKET.currency } },
  }));
  const product: Product = {
    id: handle,
    handle: text(handle),
    title: text(title),
    description: text(description),
    vendor,
    productType: text(type),
    tags: tags.split(","),
    images: [{ url: `${BASE}/pictures/${handle}.svg`, alt: text("") }],
    publishedIn: [MARKET.id],
    variants,
    metafields: {},
  };
  return { product, picture };
}

const ALL = PRODUCTS.map(toProduct);
export const products = ALL.map(({ product }) => product);
/** The emoji of each product. The key is the handle. */
export const pictures = new Map(ALL.map(({ product, picture }) => [product.id, picture]));

export const filters: StoreFilter[] = ["type", "vendor", "option.Color", "price", "available"].map(
  (name) => ({ name }),
);

/** What the merchant of the demo published. */
export const published = {
  rules: [],
  synonyms: [
    { words: ["sofa", "couch"] },
    { words: ["trousers", "pants"] },
    { words: ["sneakers", "trainers"] },
    { words: ["jumper", "sweater", "pullover"] },
  ],
} satisfies RuleSet;
