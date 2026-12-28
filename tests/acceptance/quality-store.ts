// What a person expects from each search in the store of the demo.
import { PRODUCTS } from "../../apps/demo/products.ts";

/** The best answers first. A product in `good` helps the shopper, but is not the answer. */
export interface Expectation {
  q: string;
  best: string[];
  good?: string[];
}

const ofType = (...types: string[]) =>
  PRODUCTS.filter(([, type]) => types.includes(type)).map(([title]) => title);
const except = (titles: string[], ...others: string[]) =>
  titles.filter((title) => !others.includes(title));

const FROTHER = "Electric Milk Frother";
const COFFEE_TABLES = except(
  ofType("Tables"),
  "Extendable Dining Table",
  "Bedside Table with Drawer",
);
const YOGA_MATS = ["Non Slip Yoga Mat", "Thick Yoga Mat 10 mm", "Foldable Travel Yoga Mat"];
const SUITCASES = except(ofType("Luggage"), "Packing Cubes Set of 4");
const SNOWBOARD = {
  best: ofType("Snowboards"),
  good: ofType("Snowboard Boots", "Snowboard Parts"),
};
const T_SHIRT = {
  best: except(ofType("T-Shirts"), "Striped Long Sleeve Tee"),
  good: ["Striped Long Sleeve Tee"],
};
const RUNNING_SHOES = ["Trail Running Shoes", "Road Running Shoes"];

export const SEARCHES: Expectation[] = [
  // The name of a product or of a type
  { q: "linen shirt", best: ["Linen Shirt"], good: ["Linen Blend Shirt Dress"] },
  { q: "jeans", best: ofType("Jeans"), good: ["Denim Jacket"] },
  { q: "snowboard", ...SNOWBOARD },
  { q: "yoga mat", best: YOGA_MATS },
  { q: "sofa", best: ofType("Sofas") },
  { q: "watch", best: ofType("Watches") },
  { q: "tent", best: ofType("Tents") },
  {
    q: "coffee",
    best: except(ofType("Coffee"), FROTHER),
    good: [FROTHER, "Stoneware Mug Set of 4", ...COFFEE_TABLES],
  },
  { q: "coffee table", best: COFFEE_TABLES },
  { q: "table lamp", best: ["Ceramic Table Lamp"], good: ["Adjustable Desk Lamp"] },
  {
    q: "lamp",
    best: ["Brass Floor Lamp", "Ceramic Table Lamp", "Adjustable Desk Lamp", "Paper Pendant Lamp"],
    good: ["Glass Wall Light"],
  },
  { q: "dress", best: ofType("Dresses") },
  { q: "scarf", best: ofType("Scarves") },
  { q: "gloves", best: ofType("Gloves") },
  { q: "knife", best: ofType("Knives"), good: ["Bamboo Cutting Board"] },
  { q: "chefs knife", best: ["Chef's Knife 20 cm"] },
  {
    q: "yoga",
    best: [...ofType("Yoga"), "High Waist Yoga Leggings"],
    good: ["Sports Bra", "Exercise Ball 65 cm"],
  },
  // Singular and plural, hyphens and spaces
  { q: "shirts", best: ofType("Shirts"), good: ["Linen Blend Shirt Dress"] },
  { q: "dresses", best: ofType("Dresses") },
  { q: "sock", best: ofType("Socks") },
  { q: "suitcases", best: SUITCASES },
  { q: "t-shirt", ...T_SHIRT },
  { q: "tshirt", ...T_SHIRT },
  { q: "t shirt", ...T_SHIRT },
  {
    q: "slip on shoes",
    best: ["Canvas Slip-On Shoes"],
    good: ["Suede Loafers", "Leather Ballet Flats"],
  },
  { q: "tables", best: ofType("Tables"), good: ["Ceramic Table Lamp"] },
  // Typing errors
  { q: "snowbord", ...SNOWBOARD },
  {
    q: "leahter belt",
    best: ["Leather Belt", "Reversible Leather Belt"],
    good: ["Slim Waist Belt"],
  },
  { q: "suitcse", best: SUITCASES },
  { q: "sweter", best: ["Chunky Knit Sweater", "Roll Neck Sweater"] },
  { q: "cashmre scarf", best: ["Cashmere Scarf"] },
  { q: "expresso machine", best: ["Espresso Machine"], good: ["Filter Coffee Machine"] },
  { q: "runing shoes", best: RUNNING_SHOES },
  { q: "sunglases", best: ofType("Sunglasses") },
  {
    q: "neckalce",
    best: ["Sterling Silver Necklace", "Freshwater Pearl Necklace", "Engraved Disc Necklace"],
  },
  { q: "duvet cver", best: ["Linen Duvet Cover"] },
  // A property and a type
  { q: "red dress", best: ["Floral Summer Dress", "Wrap Midi Dress"] },
  {
    q: "black dress",
    best: [
      "Black Evening Dress",
      "Satin Slip Dress",
      "Wrap Midi Dress",
      "Everyday Jersey Dress",
      "Sequin Party Dress",
    ],
  },
  { q: "navy shirt", best: ["Linen Shirt", "Corduroy Shirt"], good: ["Linen Blend Shirt Dress"] },
  { q: "waterproof jacket", best: ["Waterproof Rain Jacket"] },
  { q: "winter jacket", best: ["Down Puffer Jacket"], good: ["Hooded Parka Coat"] },
  { q: "wool coat", best: ["Wool Overcoat", "Double Breasted Pea Coat"] },
  { q: "summer hat", best: ["Straw Sun Hat", "Canvas Bucket Hat"] },
  {
    q: "winter boots",
    best: ["Lined Winter Boots", "Leather Chelsea Boots"],
    good: ofType("Snowboard Boots"),
  },
  { q: "leather bag", best: ["Leather Crossbody Bag", "Leather Shoulder Bag"] },
  { q: "white sneakers", best: ["White Leather Sneakers", "High Top Canvas Sneakers"] },
  { q: "running shoes women", best: ["Road Running Shoes"] },
  { q: "shoes for men", best: ["Trail Running Shoes", "Suede Loafers"] },
  { q: "linen bedding", best: ["Linen Duvet Cover"] },
  { q: "cast iron pan", best: ["Cast Iron Frying Pan 28 cm"], good: ["Enamel Casserole Pot 5 L"] },
  { q: "camping", best: ofType("Tents", "Sleeping Bags", "Camping"), good: ["Enamel Camping Mug"] },
  { q: "ski", best: [...ofType("Ski"), "Ski Gloves"] },
  // The brand
  {
    q: "fellmarrow jacket",
    best: ["Waterproof Rain Jacket", "Down Puffer Jacket", "Fleece Jacket"],
    good: ["Hooded Parka Coat"],
  },
  { q: "pacewren shorts", best: ["Running Shorts"] },
  { q: "rivetsome jeans", best: ofType("Jeans") },
  {
    q: "baristowe lab",
    best: PRODUCTS.filter(([, , vendor]) => vendor === "Baristowe Lab").map(([title]) => title),
  },
  // Numbers
  { q: "laptop backpack 15", best: ["Laptop Backpack 15 Inch"] },
  { q: "spf 50", best: ["Sunscreen SPF 50"] },
  { q: "16 kg kettlebell", best: ["Cast Iron Kettlebell 16 kg"] },
  { q: "16kg kettlebell", best: ["Cast Iron Kettlebell 16 kg"] },
  { q: "750ml bottle", best: ["Insulated Water Bottle 750 ml"] },
  // Only the description tells it
  { q: "moisturiser", best: ["Hydrating Face Cream"] },
  { q: "wellies", best: ["Rubber Rain Boots"] },
  {
    q: "trainers",
    best: ["White Leather Sneakers", "Retro Suede Sneakers", "High Top Canvas Sneakers"],
  },
  {
    q: "handbag",
    best: ["Leather Crossbody Bag", "Leather Shoulder Bag"],
    good: ["Quilted Evening Clutch"],
  },
  { q: "hand luggage", best: ["Cabin Suitcase", "Soft Cabin Trolley"] },
  { q: "wedding", best: ["Black Evening Dress"] },
  // A full question
  {
    q: "gift for men",
    best: PRODUCTS.filter(([, , , tags]) => /\bmen\b/.test(tags) && /\bgift\b/.test(tags)).map(
      ([title]) => title,
    ),
  },
  { q: "a warm hat for winter", best: ["Wool Beanie"], good: ["Wide Brim Felt Hat"] },
  { q: "shoes to run on the road", best: ["Road Running Shoes"] },
  // Words that this store does not use. A person knows the product.
  { q: "couch", best: ofType("Sofas") },
  {
    q: "pullover",
    best: [
      "Merino Wool Jumper",
      "Chunky Knit Sweater",
      "Cable Knit Jumper",
      "Roll Neck Sweater",
      "Cotton Crew Neck Jumper",
    ],
  },
  {
    q: "backpack for school",
    best: ["Canvas Backpack", "Laptop Backpack 15 Inch"],
    good: ["Roll Top Hiking Backpack 30 L"],
  },
];
