import type { Language } from "./languages.ts";

/** Shoppers write "ü" also as "ue" or "u". The filter `german_normalization` of the engine does the same. */
function normalOf(word: string): string {
  const plain = word.replaceAll("ß", "ss").normalize("NFD").replace(/\p{M}/gu, "");
  if (!/[aou]e/.test(plain)) return plain;
  let result = "";
  let canHaveE = false;
  let isAfterConsonant = true;
  for (const letter of plain) {
    if (letter === "e" && canHaveE) {
      canHaveE = false;
      isAfterConsonant = false;
      continue;
    }
    result += letter;
    canHaveE = letter === "a" || letter === "o" || (letter === "u" && isAfterConsonant);
    isAfterConsonant = !/[aeiouqy]/.test(letter);
  }
  return result;
}
const normalWords = (text: string) => text.trim().split(/\s+/).map(normalOf);

/**
 * The words for products that are often the last part of a longer word, such as "Jacke" in "Lederjacke".
 * A search for "Jacke" then finds the Lederjacke. A shopper who wants a "Kleid" does not want a
 * "Kleiderschrank", so the first part does not count.
 */
const HEADS = normalWords(`
  anzug bikini blazer bluse boots cardigan hemd hoodie hose jacke jeans kleid kostüm leggings loafer
  mantel overall pantoffel parka poncho pulli pullover rock sakko sandale sandalette schuh shirt shorts
  slip slipper sneaker socke stiefel stiefelette strumpf tunika weste
  anhänger beutel börse brille gürtel hut kappe kette koffer krawatte mütze ring rucksack schal schmuck
  tasche tuch uhr
  bank bett bettwäsche bezug bild decke gardine hocker kerze kissen kommode korb laken lampe leuchte matratze möbel
  rahmen regal schrank sessel sofa spiegel stuhl teppich vase vorhang wäsche
  becher besteck brett dose flasche gabel geschirr glas kanne kocher löffel maschine messer mühle pfanne
  schüssel tasse teller topf
  bier brot honig kaffee käse kuchen nuss riegel saft salz schokolade tee wasser wein
  balsam bürste creme lack lotion maske parfum pinsel puder seife serum shampoo spray
  adapter akku drucker hülle kabel kamera ladegerät lautsprecher maus monitor tastatur
  ball buch futter geschenk hantel heft helm kalender karte leine matte napf pflanze puppe puzzle spiel
  spielzeug wagen werkzeug zelt zubehör
  gold holz leder leinen seide silber stahl wolle
  beige blau braun gelb grau grün rosa schwarz weiss
`);
/** The end of many other words, such as "praktisch" or "Brot". It counts only after these parts. */
const HEADS_AFTER = Object.entries({
  licht: "fahrrad nacht rück stand tee",
  öl: "argan baby bart duft haar kokos körper lein massage oliven pflege raps rosen sonnenblumen",
  rad: "drei fahr lauf motor renn",
  rot: "blut dunkel feuer hell kirsch korallen rost rubin wein ziegel",
  tisch:
    "arbeits beistell bistro buchen camping couch eck eichen ess garten glas holz kiefern klapp " +
    "konsolen küchen marmor metall nacht nussbaum schmink schreib steh teak wickel wohnzimmer",
  top: "bikini crop lauf sport tank yoga",
}).map(([head, parts]) => `(?<=${normalWords(parts).join("|")})${normalOf(head)}`);
/** These have a head at their end, but they are a different product, or no product at all. */
const OWN_WORDS = normalWords(`
  armband badeanzug badehose bademantel badeshorts badetuch baumwolle boxershorts brieftasche
  fledermaus halsband handschuh handtuch keyboard kopfhörer kunstleder lippenstift nachthemd ohrring
  schlafanzug schlafsack snowboard stirnband strumpfhose sweatshirt taschentuch tischdecke tischtuch
  unterhemd unterhose
  aufdecke barock beispiel brocken durchmesser entdecke etikett fiberglas frottee gebühr jackett
  krokett parkett pauschal plakett plexiglas schlicht schmutz schwein schweiss trocken verdecke
  vereinzelt
`);

/** A head can have the ending of a plural or of a case. */
const ENDING = "(?:e|en|em|er|ern|es|n|s|ens)?";
/** With one group for each first letter, the engine leaves out almost all words after one comparison. */
function anyOf(words: string[]): string {
  const groups = Map.groupBy(words, (word) => word.slice(0, 1));
  const parts = [...groups].map(
    ([first, all]) => `${first}(?:${all.map((word) => word.slice(1)).join("|")})`,
  );
  return parts.join("|");
}
const ANY_HEAD = `(?:${anyOf([...HEADS, ...OWN_WORDS])}|${HEADS_AFTER.join("|")})${ENDING}`;
/**
 * The first group is the first part of a compound word, and the second group is the head. The first
 * part has the fewest letters, so that the longest head counts: "Winterhandschuh" has "Handschuh".
 */
export const COMPOUND = `^(?!(?:${anyOf(OWN_WORDS)})${ENDING}$)(.{3,}?)(${ANY_HEAD})$`;
const COMPOUND_WORD = new RegExp(COMPOUND, "u");

/** The next rules remove the endings that the light stemmer of the engine does not know. */
export const PLURAL_S = "^(?!.*(?:glas|gras)$)(.{2,}(?:[acopwy]|[^ae]i|er)|.+ee)s$";
export const DATIVE_N = "(el)n$";
const [PLURAL_S_WORD, DATIVE_N_WORD] = [new RegExp(PLURAL_S, "u"), new RegExp(DATIVE_N, "u")];

/** Words for which the stemmer has a wrong rule. They have the form that the rules above give. */
const IRREGULAR = [
  "leder => leder",
  "leinen => leinen",
  "poster => poster",
  "reise, reisen => reise",
  "schale, schalen => schale",
  "boots => boots",
  "bus, busse, bussen => bus",
  "ol, ole, olen => ol",
  "ski, skis, skier, skiern => ski",
  "bh, bhs => bh",
  "baby, babies => baby",
  "party, parties => party",
];
const IRREGULAR_WORDS = new Map(
  IRREGULAR.flatMap((rule) => {
    const [forms = "", stem = ""] = rule.split(" => ");
    return forms.split(", ").map((form) => [form, stem] as const);
  }),
);

/** The same rules as the stemmer `light_german` of the engine. */
function lightStemOf(word: string): string {
  const { length } = word;
  let stem = word;
  if (length > 5 && word.endsWith("ern")) stem = word.slice(0, -3);
  else if (length > 4 && /e[mnrs]$/.test(word)) stem = word.slice(0, -2);
  else if (length > 3 && word.endsWith("e")) stem = word.slice(0, -1);
  else if (length > 3 && /[bdfghklmnt]s$/.test(word)) stem = word.slice(0, -1);
  if (stem.length > 5 && stem.endsWith("est")) return stem.slice(0, -3);
  if (stem.length > 4 && /(e[nr]|[bdfghklmnt]st)$/.test(stem)) return stem.slice(0, -2);
  return stem;
}

function stemOf(word: string): string {
  const own = normalOf(word).replace(PLURAL_S_WORD, "$1").replace(DATIVE_N_WORD, "$1");
  return IRREGULAR_WORDS.get(own) ?? lightStemOf(own);
}

/** A search for "ohne Kapuze" or "kein Zucker" needs these words, so they are not in this list. */
const SMALL_WORDS = new Set(
  (
    "aber als am an auf aus bei beim da das dein deine deinen dem den der des die dies diese diesem " +
    "diesen dieser dieses du ein eine einem einen einer eines er es für fuer ich ihr ihre ihren im in " +
    "ist man mein meine meinem meinen meiner mich mir mit nach oder sein seine seinen sich sie sind " +
    "über ueber um und uns unser unsere vom von wie zu zum zur"
  ).split(" "),
);

export const GERMAN: Language = {
  name: "german",
  code: "de",
  smallWords: SMALL_WORDS,
  irregularWords: IRREGULAR,
  hasMainWord: true,
  keyOf: stemOf,
  splitCompound(word) {
    const [, first, head] = COMPOUND_WORD.exec(normalOf(word)) ?? [];
    return first && head ? { first, head } : undefined;
  },
};
