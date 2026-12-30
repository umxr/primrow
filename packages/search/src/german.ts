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
  anhänger beutel börse brille gürtel hut kappe kette koffer krawatte mütze rucksack schal schmuck
  tasche tuch
  bett bettwäsche bezug bild decke gardine hocker kerze kissen kommode korb laken lampe leuchte matratze möbel
  rahmen regal schrank sessel sofa spiegel stuhl teppich vase vorhang wäsche
  becher besteck brett flasche gabel geschirr kanne kocher löffel maschine mühle pfanne schüssel tasse topf
  brot honig kaffee käse keks kuchen riegel saft salz schokolade wasser wein
  balsam bürste creme lotion maske parfum pinsel puder seife serum shampoo spray
  adapter akku drucker hülle kabel kamera ladegerät lautsprecher maus monitor tastatur
  ball futter geschenk hantel heft kalender karte matte napf pflanze puppe puzzle spiel
  spielzeug system wagen werkzeug zubehör
  gold holz leder leinen silber wolle
  beige blau braun gelb grau grün rosa schwarz weiss
`);
/** The end of many other words, such as "praktisch" or "Hersteller". It counts only after these parts. */
const HEADS_AFTER = Object.entries({
  bank:
    "bier eck ess fitness flach garten hantel holz klapp küchen metall park polster schlaf schräg " +
    "schuh sitz trainings truhen werk",
  bier: "craft fass flaschen lager malz schwarz stark weiss weizen",
  buch:
    "back bilder foto gäste hör kinder koch lehr lese mal märchen notiz rezept sach schul skizzen " +
    "sticker tage taschen vorlese wörter",
  cap: "base baseball snapback",
  cape: "fleece kinder poncho regen strick winter woll",
  dose:
    "aufbewahrungs blech brot brotzeit butter frischhalte getränke gewürz glas kaffee keks " +
    "konserven lunch metall pillen schmuck snack spar tee vorrats zucker",
  glas:
    "bier champagner cocktail dessert einmach gewürz gin honig kaffee kristall latte likör longdrink " +
    "marmeladen martini saft schnaps sekt tee trink vorrats wasser weck wein weiss whiskey whisky",
  helm: "bau fahrrad integral jet kinder klapp kletter motorrad reit roller schutz skater ski snowboard",
  lack: "acryl auto bunt gel haar holz klar möbel nagel sprüh",
  leine: "flexi führ hunde lauf leder schlepp wäsche zelt",
  licht: "fahrrad nacht rück stand tee",
  messer:
    "allzweck brot butter chef cutter damast filet fleisch gemüse jagd käse keramik klapp koch " +
    "kräuter küchen obst outdoor rasier santoku schäl steak tafel taschen teppich tranchier universal",
  nuss: "cashew erd hasel kokos macadamia muskat para pekan wal",
  öl: "argan baby bart duft haar kokos körper lein massage oliven pflege raps rosen sonnenblumen",
  rad: "drei fahr lauf motor renn",
  ring:
    "damen diamant dichtungs edelstahl ehe finger freundschafts gold herren memoire nasen partner " +
    "perlen rubin saphir schlüssel schwimm servietten siegel silber solitär titan trau verlobungs zehen",
  rot: "blut dunkel feuer hell kirsch korallen rost rubin wein ziegel",
  seide: "chiffon kunst maulbeer natur roh satin wild",
  stahl: "carbon damast edel feder kohlenstoff werkzeug",
  tee:
    "bio brennnessel eis fenchel früchte grün hagebutten ingwer jasmin kamillen kräuter mate matcha " +
    "minz oolong pfefferminz rooibos rotbusch salbei schwarz weiss",
  teller:
    "brot dessert dinner ess frühstücks glas grill holz kinder kompott kuchen papp pasta pizza " +
    "platz porzellan salat servier speise suppen torten unter",
  tisch:
    "arbeits beistell bistro buchen camping couch eck eichen ess garten glas holz kiefern klapp " +
    "konsolen küchen marmor metall nacht nussbaum schmink schreib steh teak wickel wohnzimmer",
  top: "bikini crop lauf sport tank yoga",
  tüte:
    "abfall advents back blockboden bonbon brot brötchen bäcker cellophan einkaufs eis flaschen " +
    "frühstücks gebäck geburtstags gefrier geschenk keks klarsicht kraftpapier mitgebsel müll obst " +
    "papier party plastik pommes popcorn samen schul snack spitz stoff süssigkeiten trage " +
    "überraschungs weihnachts wunder zellophan zucker",
  zelt:
    "camping dach falt familien festival garten iglu kinder kuppel party pavillon spiel strand tipi " +
    "trekking tunnel vor wurf",
})
  // The head comes before the check of the first part, because the engine can then stop at one letter.
  .map(([head, parts]) => [normalOf(head), normalWords(parts).join("|")])
  .map(([head, parts]) => `${head}(?<=(?:${parts})${head})`)
  // Almost each word is a watch, but not "Zufuhr" or "ausführen".
  .concat("uhr(?<!fuhr)");
/** These have a head at their end, but they are a different product, or no product at all. */
const OWN_WORDS = normalWords(`
  armband badeanzug badehose bademantel badeshorts badetuch baumwolle boxershorts brieftasche
  fledermaus halsband handschuh handtuch keyboard kopfhörer kunstleder lippenstift nachthemd ohrring
  schlafanzug schlafsack snowboard stirnband strumpfhose sweatshirt taschentuch tischdecke tischtuch
  unterhemd unterhose
  barock beispiel brocken etikett frottee gebühr jackett krokett parkett pauschal plakett schlicht
  schmutz schwein schweiss trocken vereinzelt
  anrühr aufruhr bankette berühr buttercreme diskette durchrühr ebenbild einrühr eiscreme
  erscheinungsbild farbenspiel farbspiel herrühr kakerlake leitbild mangold metamorphose nordweste nudelholz scherbett schauspiel
  schriftbild sinnbild sorbett spieler stahlwolle streichholz südweste torhüter türdrücker überdecke
  umrühr unterrühr verrühr verstopf wechselspiel
  buntwäsche feinwäsche handwäsche kochwäsche maschinenwäsche schonwäsche vorwäsche
`);
/** With one of these at its start, a word such as "verriegeln" or "abzudecken" tells what a person does. */
const VERB_START =
  "(?:auf|aus|durch|ein|ent|her|hin|los|mit|nach|ver|vor|weg|weiter|wider|wieder|zer|zurück|zusammen)";
/** The same with "zu". Two letters such as "ab" are too short for the first part of a compound word. */
const NO_FIRST_PART = `(?:${normalOf(VERB_START)}(?:zu)?|(?:ab|an|um)zu)`;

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
const ANY_HEAD = `(?:${anyOf([...HEADS, ...HEADS_AFTER, ...OWN_WORDS])})${ENDING}`;
/**
 * The first group is the first part of a compound word, and the second group is the head. The first
 * part has the fewest letters, so that the longest head counts: "Winterhandschuh" has "Handschuh".
 */
export const COMPOUND = `^(?!(?:${anyOf(OWN_WORDS)})${ENDING}$|${NO_FIRST_PART}${ANY_HEAD}$)(.{3,30}?)(${ANY_HEAD})$`;
const COMPOUND_WORD = new RegExp(COMPOUND, "u");

/** The next rules remove the endings that `CUT` does not know. */
export const PLURAL_S =
  "^(?!(?:.*glas|.*gras|.{3,}(?<!rol|cel)los|pumps)$)(.{2,}(?:[acopwy]|[^ae]i|er)|.+ee|.*(?:akku|eau|iglu|kanguru|kanu|menu))s$";
/**
 * `CUT` keeps the end of "Mänteln". From "Weihnachtsstern" it cuts "ern", but from the plural only "e".
 * Without the ending, it cuts both in the same way. "Bügeln" is almost always the verb, as in "nicht bügeln".
 */
export const LONG_ENDING =
  "((?<!^bug)el(?=n$)|(?:^.{3,}(?:st|k)|ext|int|mod)ern(?=e)|gewachs(?=e)|" +
  "(?:bequ|diad|embl|extr|probl|syst|tand|tot)em(?=[es]))(?:e[mnrs]?|n|s)$";
const [PLURAL_S_WORD, LONG_ENDING_WORD] = [new RegExp(PLURAL_S, "u"), new RegExp(LONG_ENDING, "u")];

/**
 * `CUT` removes "-er", as in "roter", and then a "Halter" is equal to "halten", and a "Roller" to
 * a "Rolle". A noun that has the letters of an adjective is not in this list: a shopper writes
 * "Wärmer" as "warmer" too, and a "Locher" as "Löcher".
 */
const NOUNS_WITH_ER = normalWords(`
  anhänger banner barbier behälter biber binder blender bohrer bomber bowler boxer brenner bronzer
  burger camper charger choker collier cooler dämpfer diffuser drucker dünger entsafter falter fischer
  fleischer füller garer geländer ginger hafer halfter halter hänger heber heizer highlighter hocker
  holster jogger kammer keller kicker kleber kocher kopierer kühler lader lager laser läufer leber
  leiter lenker leuchter löscher lüfter lüster maler marker meister messer meter mischer mixer
  öffner ordner planer polster primer printer puffer rasierer raster rechner reiniger ringer rocker
  roller röster router rührer rutscher sauger scanner schäler schalter schieber schiefer schläger
  schleifer schneider schreiber schwester sender skater speicher spender spieler spinner spitzer
  ständer stecker sticker strahler streuer tanker taucher toaster toner träger trailer trauer
  trimmer trockner trucker verdampfer verteiler wanderer weber wecker wischer wunder zähler
  zerkleinerer zerstäuber
`);
/**
 * Usual verbs of a description. A search for a "Bügel" or a "Grill" must not find "nicht bügeln" or "zum
 * Grillen". A verb that is equal to a usual plural, such as "liegen", is not in this list, because a
 * search for "Liegen" must find a "Liege".
 */
const VERBS = normalWords(`
  baden betonen bügeln cremen drucken fassen fasten föhnen garen grillen kämmen kleiden klettern
  malen nähen putzen rahmen räuchern reifen rösten rudern schleudern schmücken schweißen sieben
  sitzen spielen spülen sticken stillen stricken tanken töpfern tragen umhängen wachsen wählen
  wandern waschen weben weinen zelten
`);

/** The other forms lose the "e" before the "l", as in "dunkle". */
const ADJECTIVES_WITH_EL = normalWords(`
  dunkel edel flexibel komfortabel kompatibel nobel portabel sensibel simpel variabel übel
`);
/** A search for "silberne Ringe" must find "Ringe aus Silber". */
const MATERIALS = Object.entries({
  eisen: "eisern",
  glas: "gläsern",
  gusseisen: "gusseisern",
  holz: "hölzern",
  kiefer: "kiefern",
  kupfer: "kupfern",
  leder: "ledern",
  seide: "seiden",
  silber: "silbern",
  stahl: "stählern",
  stein: "steinern",
});
/** The endings of an adjective, such as "rote" and "roter". */
const ADJECTIVE_ENDINGS = ["e", "em", "en", "er", "es"];
const withEndings = (word: string) => ADJECTIVE_ENDINGS.map((ending) => word + ending).join(", ");

/**
 * Without the "e", each of these is a different word, such as "tut", "min", "nicht", "spitz" or "Deck".
 * Descriptions have the short words very often.
 */
const NOUNS_WITH_E = normalWords(`
  bowle decke jacke karte mine nichte pumpe rinde seite spitze straße tinte tüte
`);

/** Words for which `CUT` is wrong. They have the form that the rules above give. */
const IRREGULAR = [
  ...NOUNS_WITH_ER.map((noun) => `${noun}, ${noun}n => ${noun}`),
  ...NOUNS_WITH_E.map((noun) => `${noun}, ${noun}n => ${noun}`),
  ...VERBS.map((verb) => `${verb} => ${verb}`),
  ...ADJECTIVES_WITH_EL.map((word) => `${withEndings(word.replace(/el$/, "l"))} => ${word}`),
  ...MATERIALS.map(([noun, word]) => {
    const adjective = normalOf(word);
    return `${noun}, ${adjective}, ${withEndings(adjective)} => ${noun}`;
  }),
  // These are not the same words as "kann", "wann", "weit", "wollen", "matt" and "West".
  "kanne, kannen => kanne",
  "wanne, wannen => wanne",
  "weitere, weiteren, weiterem, weiterer, weiteres => weitere",
  "woll, wolle => wolle",
  "matte, matten => matte",
  "weste, westen => weste",
  "buche, buchen => buche",
  "leinen => leinen",
  "poster => poster",
  // "Mag" is also the verb, as in "wer es süß mag". A "Rüde" is a dog.
  "magen => magen",
  "ruder => ruder",
  "gluten => gluten",
  "etagere, etageren => etagere",
  // "Lose" is also the form of "los", as in "los geht's". "Mittels" is not a "Mittel".
  "lose, loser, losen, loses, losem => lose",
  "mittels => mittels",
  // Both spellings are correct.
  ...["lang", "kurz", "halb"].map(
    (length) => `${length}armelig, ${withEndings(`${length}armelig`)} => ${length}armlig`,
  ),
  // "Reis", "Eis", "Tablett", "Watt", "seid", "Fall", "Kohl" and "spät" are different words too.
  "reise, reisen => reise",
  // "Küchen" stays equal to "Kuchen", because shoppers also write "ü" as "u".
  "kuchen, kuchens => kuchen",
  "kuche => kuche",
  "tablette, tabletten => tablette",
  "watte => watte",
  "wachst => wachsen",
  // `CUT` removes the end of these words, but not of "moderne" and "bittere".
  "modern => modern",
  "extern => extern",
  "intern => intern",
  `einzel, ${withEndings("einzeln")} => einzel`,
  `bitter, ${withEndings("bitter")} => bitter`,
  `mager, ${withEndings("mager")} => mager`,
  `locker, ${withEndings("locker")} => locker`,
  `sauer, ${withEndings("saur")} => sauer`,
  `teuer, ${withEndings("teur")} => teuer`,
  // The plural rule removed the "s" of "luxuriös" and "Schnaps", and `CUT` removes that of "Keks".
  "luxurio => luxurios",
  "schnap => schnaps",
  ...["dachs", "fels", "fuchs", "keks", "krebs", "lachs", "luchs", "vlies", "wachs", "wels"].map(
    (s) => `${s} => ${s}`,
  ),
  "turki => turkis",
  "topa => topas",
  "moo => moos",
  // These are too short for `CUT`. "Statuen" is "statun", because "ue" is "ü".
  "ose, osen => ose",
  "feen => fee",
  "eier, eiern => ei",
  "kakteen, kaktusse, kaktussen => kaktus",
  "kurbi, kurbisse, kurbissen => kurbis",
  "anana, ananasse, ananassen => ananas",
  "statun => statu",
  // "SUP", "Cap", "Kit", "Mat", "Mode" and "Pumpe" are different words. "Super" is in many texts.
  "super => super",
  "cape, capes => cape",
  "kite, kites, kiten => kite",
  "skate, skates, skaten => skate",
  "mate => mate",
  "modem, modems => modem",
  "pumps => pumps",
  "falle, fallen => falle",
  "kohle, kohlen => kohle",
  "spaten => spaten",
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

const KEPT = anyOf([...new Set(IRREGULAR_WORDS.values())]);
/**
 * Removes the ending of a plural, a case or an adjective. The stemmer `light_german` of the engine also
 * removes "-st" and "-est", and then "Herbst" is "herb", "Zimtstern" is "zimt", and "Silvester" is
 * "Silver".
 */
export const CUT = `^(?!(?:${KEPT})$)(?:(.{3,})ern|(.{3,})e[mnrs]|(.{3,})e|(.{2,}[bdfghklmnt])s)$`;
export const CUT_WORD = "$1$2$3$4";
/** "Trockene" is "trocken" after the first cut, and "trocken" is "trock". */
export const CUT_AGAIN = `^(?!(?:${KEPT})$)(.{3,})e[nr]$`;
const [CUT_RULE, CUT_AGAIN_RULE] = [new RegExp(CUT, "u"), new RegExp(CUT_AGAIN, "u")];

function stemOf(word: string): string {
  const own = normalOf(word).replace(PLURAL_S_WORD, "$1").replace(LONG_ENDING_WORD, "$1");
  const known = IRREGULAR_WORDS.get(own) ?? own;
  return known.replace(CUT_RULE, CUT_WORD).replace(CUT_AGAIN_RULE, "$1");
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
  typeMark: "de:",
  keyOf: stemOf,
  splitCompound(word) {
    const [, first, head] = COMPOUND_WORD.exec(normalOf(word)) ?? [];
    return first && head ? { first, head } : undefined;
  },
};
