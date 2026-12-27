// What a person expects from each search in the store of the demo.

/** The best answers first. A product in `good` helps the shopper, but is not the answer. */
export interface Expectation {
  q: string;
  best: string[];
  good?: string[];
}

const JEANS = ["Slim Fit Jeans", "High Waist Mom Jeans"];
const RUNNING_SHOES = ["Trail Running Shoes", "Road Running Shoes"];
const SUITCASES = ["Cabin Suitcase", "Large Check-In Suitcase"];
const SNOWBOARDS = ["All Mountain Snowboard", "Beginner Snowboard Set"];
const YOGA = ["Non Slip Yoga Mat", "Cork Yoga Block", "High Waist Yoga Leggings"];

export const SEARCHES: Expectation[] = [
  // The name of a product or of a type
  { q: "linen shirt", best: ["Linen Shirt"], good: ["Linen Blend Shirt Dress"] },
  { q: "jeans", best: JEANS, good: ["Denim Jacket"] },
  { q: "snowboard", best: SNOWBOARDS, good: ["Snowboard Boots", "Snowboard Bindings"] },
  { q: "yoga mat", best: ["Non Slip Yoga Mat"] },
  { q: "sofa", best: ["Velvet Sofa 3 Seater", "Corner Sofa Bed"] },
  { q: "watch", best: ["Classic Leather Watch"] },
  { q: "tent", best: ["Two Person Tent", "Family Tent for 6"] },
  {
    q: "coffee",
    best: [
      "Espresso Machine",
      "French Press Coffee Maker",
      "Coffee Beans Dark Roast 1 kg",
      "Burr Coffee Grinder",
    ],
    good: ["Stoneware Mug Set of 4", "Oak Coffee Table"],
  },
  { q: "coffee table", best: ["Oak Coffee Table"] },
  { q: "table lamp", best: ["Ceramic Table Lamp"] },
  { q: "lamp", best: ["Brass Floor Lamp", "Ceramic Table Lamp"] },
  {
    q: "dress",
    best: [
      "Linen Blend Shirt Dress",
      "Floral Summer Dress",
      "Black Evening Dress",
      "Knitted Midi Dress",
    ],
  },
  { q: "scarf", best: ["Cashmere Scarf", "Silk Neck Scarf"] },
  { q: "gloves", best: ["Leather Gloves", "Ski Gloves"] },
  { q: "knife", best: ["Chef's Knife 20 cm"], good: ["Bamboo Cutting Board"] },
  { q: "chefs knife", best: ["Chef's Knife 20 cm"] },
  { q: "yoga", best: YOGA, good: ["Sports Bra"] },
  // Singular and plural, hyphens and spaces
  {
    q: "shirts",
    best: ["Linen Shirt", "Oxford Cotton Shirt", "Flannel Check Shirt"],
    good: ["Linen Blend Shirt Dress"],
  },
  {
    q: "dresses",
    best: [
      "Linen Blend Shirt Dress",
      "Floral Summer Dress",
      "Black Evening Dress",
      "Knitted Midi Dress",
    ],
  },
  { q: "sock", best: ["Pack of 5 Ankle Socks", "Merino Hiking Socks"] },
  { q: "suitcases", best: SUITCASES },
  {
    q: "t-shirt",
    best: ["Organic Cotton T-Shirt", "Graphic Print T-Shirt"],
    good: ["Striped Long Sleeve Tee"],
  },
  {
    q: "tshirt",
    best: ["Organic Cotton T-Shirt", "Graphic Print T-Shirt"],
    good: ["Striped Long Sleeve Tee"],
  },
  {
    q: "t shirt",
    best: ["Organic Cotton T-Shirt", "Graphic Print T-Shirt"],
    good: ["Striped Long Sleeve Tee"],
  },
  { q: "slip on shoes", best: ["Canvas Slip-On Shoes"], good: ["Suede Loafers"] },
  {
    q: "tables",
    best: ["Oak Coffee Table", "Extendable Dining Table"],
    good: ["Ceramic Table Lamp"],
  },
  // Typing errors
  { q: "snowbord", best: SNOWBOARDS, good: ["Snowboard Boots", "Snowboard Bindings"] },
  { q: "leahter belt", best: ["Leather Belt"] },
  { q: "suitcse", best: SUITCASES },
  { q: "sweter", best: ["Chunky Knit Sweater"] },
  { q: "cashmre scarf", best: ["Cashmere Scarf"] },
  { q: "expresso machine", best: ["Espresso Machine"] },
  { q: "runing shoes", best: RUNNING_SHOES },
  { q: "sunglases", best: ["Polarised Sunglasses"] },
  { q: "neckalce", best: ["Sterling Silver Necklace"] },
  { q: "duvet cver", best: ["Linen Duvet Cover"] },
  // A property and a type
  { q: "red dress", best: ["Floral Summer Dress"] },
  { q: "black dress", best: ["Black Evening Dress"] },
  { q: "navy shirt", best: ["Linen Shirt"], good: ["Linen Blend Shirt Dress"] },
  { q: "waterproof jacket", best: ["Waterproof Rain Jacket"] },
  { q: "winter jacket", best: ["Down Puffer Jacket"] },
  { q: "wool coat", best: ["Wool Overcoat"] },
  { q: "summer hat", best: ["Straw Sun Hat"] },
  { q: "winter boots", best: ["Leather Chelsea Boots"], good: ["Snowboard Boots"] },
  { q: "leather bag", best: ["Leather Crossbody Bag"] },
  { q: "white sneakers", best: ["White Leather Sneakers"] },
  { q: "running shoes women", best: ["Road Running Shoes"] },
  { q: "shoes for men", best: ["Trail Running Shoes", "Suede Loafers"] },
  { q: "linen bedding", best: ["Linen Duvet Cover"] },
  { q: "cast iron pan", best: ["Cast Iron Frying Pan 28 cm"] },
  {
    q: "camping",
    best: ["Two Person Tent", "Family Tent for 6", "Down Sleeping Bag", "Camping Stove"],
  },
  { q: "ski", best: ["Ski Gloves", "Ski Goggles"] },
  // The brand
  { q: "fellmarrow jacket", best: ["Waterproof Rain Jacket", "Down Puffer Jacket"] },
  { q: "pacewren shorts", best: ["Running Shorts"] },
  { q: "rivetsome jeans", best: JEANS },
  {
    q: "baristowe lab",
    best: [
      "Espresso Machine",
      "French Press Coffee Maker",
      "Coffee Beans Dark Roast 1 kg",
      "Burr Coffee Grinder",
      "Stoneware Mug Set of 4",
    ],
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
  { q: "trainers", best: ["White Leather Sneakers"] },
  { q: "handbag", best: ["Leather Crossbody Bag"] },
  { q: "hand luggage", best: ["Cabin Suitcase"] },
  { q: "wedding", best: ["Black Evening Dress"] },
  // A full question
  { q: "gift for men", best: ["Classic Leather Watch", "Beard Grooming Kit"] },
  { q: "a warm hat for winter", best: ["Wool Beanie"] },
  { q: "shoes to run on the road", best: ["Road Running Shoes"] },
  // Words that this store does not use. A person knows the product.
  { q: "couch", best: ["Velvet Sofa 3 Seater", "Corner Sofa Bed"] },
  { q: "pullover", best: ["Merino Wool Jumper", "Chunky Knit Sweater"] },
  { q: "backpack for school", best: ["Laptop Backpack 15 Inch"] },
];
