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
  "Adjustable Desk Lamp": ["💡", 45],
  "Barbell Set 50 kg": ["🏋️", 180],
  "Bedside Table with Drawer": ["🪵", 95],
  "Bike Floor Pump": ["🚲", 32],
  "Braided Leather Bracelet": ["📿", 35],
  "Bread Knife 24 cm": ["🔪", 45],
  "Burr Coffee Grinder": ["⚙️", 95],
  "Canvas Backpack": ["🎒", 45],
  "Cedar Shaving Cream": ["🧴", 12],
  "Coffee Beans Dark Roast 1 kg": ["🫘", 16],
  "Coffee Beans Medium Roast 1 kg": ["🫘", 22],
  "Compact Sofa Bed": ["🛋️", 590],
  "Cycling Water Bottle 650 ml": ["🍶", 12],
  "Decaf Coffee Beans 1 kg": ["🫘", 24],
  "Digital Kitchen Scale": ["⚖️", 26],
  "Digital Running Watch": ["⌚", 90],
  "Double Wall Glass Cups Set of 2": ["🥛", 22],
  "Electric Milk Frother": ["🥛", 42],
  "Enamel Camping Mug": ["☕", 14],
  "Enamel Casserole Pot 5 L": ["🍲", 110],
  "Engraved Disc Necklace": ["📿", 60],
  "Espresso Machine": ["☕", 240],
  "Filter Coffee Machine": ["☕", 120],
  "Folding Bike Lock": ["🔒", 55],
  "Folding Camping Chair": ["🪑", 38],
  "Folding Water Bottle 500 ml": ["🍶", 16],
  "French Press Coffee Maker": ["🫖", 32],
  "Freshwater Pearl Necklace": ["📿", 120],
  "Hex Dumbbells Pair 10 kg": ["🏋️", 45],
  "Inflatable Sleeping Mat": ["🛌", 60],
  "Inflatable Tunnel Tent for 4": ["⛺", 480],
  "Insulated Travel Mug 400 ml": ["🥤", 26],
  "Kids Desk Chair": ["🪑", 95],
  "Kids Sleeping Bag": ["🏕️", 70],
  "Laptop Backpack 15 Inch": ["🎒", 65],
  "Leather Ballet Flats": ["🥿", 75],
  "Leather Biker Jacket": ["🧥", 260],
  "LED Camping Lantern": ["🏮", 30],
  "Lengthening Mascara": ["👁️", 16],
  "Linen Loveseat Sofa": ["🛋️", 690],
  "Modular Corner Sofa": ["🛋️", 1690],
  "Packing Cubes Set of 4": ["📦", 24],
  "Padded Snowboard Bag": ["🎒", 75],
  "Paper Pendant Lamp": ["💡", 40],
  "Paring Knife 9 cm": ["🔪", 24],
  "Piste Skis with Bindings": ["🎿", 420],
  "Quick Dry Sports Towel": ["🛁", 14],
  "Quilted Evening Clutch": ["👛", 55],
  "Roll Top Hiking Backpack 30 L": ["🎒", 90],
  "Shaving Brush": ["🖌️", 22],
  "Silicone Utensil Set of 6": ["🥄", 28],
  "Ski Helmet": ["⛑️", 85],
  "Ski Poles": ["🎿", 40],
  "Snowboard Stomp Pad": ["👣", 16],
  "Snowboard Tuning Kit": ["🧰", 42],
  "Speed Skipping Rope": ["💪", 14],
  "Stainless Steel Grater": ["🧀", 18],
  "Sterling Silver Necklace": ["📿", 75],
  "Stoneware Mug Set of 4": ["🍵", 32],
  "Stovetop Coffee Maker": ["🫖", 36],
  "String Lights 10 m": ["✨", 24],
  "Striped Beach Towel": ["🏖️", 26],
  "Suede Ankle Boots": ["👢", 120],
  "Summer Sleeping Bag": ["🏕️", 80],
  "Vanilla Travel Candle": ["🕯️", 14],
  "Waffle Hand Towels Pack of 2": ["🛁", 18],
  "Wide Brim Felt Hat": ["👒", 55],
  "Yoga Strap": ["🧘", 12],
};
const SOLD_OUT = new Set([
  "Linen Blend Shirt Dress",
  "Suede Loafers",
  "Beginner Snowboard Set",
  "Burr Coffee Grinder",
  "Silk Neck Scarf",
  "Corner Sofa Bed",
  "Relaxed Carpenter Jeans",
  "Leather Biker Jacket",
  "Roll Neck Sweater",
  "Cargo Trousers",
  "Suede Ankle Boots",
  "Small Oval Watch",
  "Paper Pendant Lamp",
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
