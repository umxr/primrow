import { describe, expect, it } from "vitest";
import { GERMAN } from "./german.ts";
import { splitCompound, textKey, typeKeysIn, typeKeysOf, wordsOf } from "./words.ts";

/** Each line has the forms of one word. */
const FORMS = `
  Hemd Hemden Hemdes
  Jacke Jacken
  Kleid Kleider Kleidern
  Mantel Mäntel Mänteln Maentel
  Schuh Schuhe Schuhen
  Stuhl Stühle Stühlen Stuehle
  Stiefel Stiefeln
  Hut Hüte Hüten
  Glas Gläser Gläsern Glaeser
  Tuch Tücher Tüchern
  Rad Räder
  Fuß Füße Fuss
  Sofa Sofas
  Pulli Pullis
  Party Partys Parties
  Baby Babys Babies
  Sneaker Sneakers
  Tee Tees
  Top Tops
  Reise Reisen
  Schale Schalen
  Schal Schals
  Bus Busse
  Öl Öle Oel
  Größe Größen Groesse
  Rot rote roter rotes roten rotem
  Weiß weiße weisse weiss
  Blau blaue blauer blaues
  Leder
  LED
  Kanne Kannen
  Kann
  Messer Messers Messern
  messen
  Drucker Druckern Druckers
  Druck Drucke
  drucken drücken
  Kocher Kochern
  Spiel Spiele
  spielen
  Spieler Spielern
  kochen
  Wolle
  wollen
  Matte Matten
  matt
  Weste Westen
  West
  Buch Bücher
  Buche
  Reis
  Post
  Poster
  Leine
  Leinen
  Boot
  Boots
  Wäsche
  waschen
  Träger Trägern
  tragen
  Halter Haltern Halters
  halten hält
  Reiniger Reinigern
  reinigen
  Sauger Saugern
  saugen
  Leiter Leitern
  leiten
  Rolle Rollen
  Roller Rollern
  Box Boxen
  Boxer Boxern
  Stick Sticks
  Sticker Stickern
  sticken
  Sitz Sitze
  sitzen
  Fass Fässer Fässern
  fassen
  Sieb Siebe
  sieben
  Wanne Wannen
  wann
  weit weite weiter weiten
  weitere weiteren weiteres
  warm warme warmer Wärme
  Eis
  Tablett Tabletts
  Tablette Tabletten
  Watt
  Watte
  Kelle Kellen
  Keller Kellern
  Kohl
  Kohle Kohlen
  spät späte später
  Spaten
  Bügel Bügels
  bügeln
  Löffel Löffeln
  Schüssel Schüsseln
  Grill Grills
  grillen
  Wand Wände Wänden
  wandern
  Zelt Zelte
  zelten
  Föhn
  föhnen
  Schleuder
  schleudern
  Trage
  wachsen wächst
  Klett
  klettern
  seid
  Fall
  Schmuck
  schmücken
  Kamm Kämme
  kämmen
  Bad Bäder Bädern
  baden
  Falle Fallen
  Hafer
  Hafen
  Spitze Spitzen
  Spitzer
  Kuchen Kuchens Küchen
  Küche
  Behälter Behältern
  behalten behält
  Marke Marken
  Marker Markern
  Dünger Düngern
  düngen
  Lenker Lenkern
  lenken
  Creme Cremes
  cremen
  Ruder
  rudern
  Leber
  Leben
  Holster Holstern
  SUP
  Super
  Cap Caps
  Cape Capes
  Kit Kits
  Kite Kites kiten
  Pumps
  Pumpe Pumpen
  Mode Moden
  Modem Modems
  Modern moderne moderner modernes modernen
  Extern externe externer externes externen
  Intern interne interner internes internen
  Bitter bittere bitterer bitteres bitteren
  Bitte
  Wahl
  wählen
  Ton Töne
  Toner Tonern
  Burg
  Burger Burgern Burgers
  Lader Ladern
  laden
  Jogger Joggern Joggers
  joggen
  Plan Pläne
  Planer Planern
  Print Prints
  Printer Printern
  Trimmer Trimmern
  trimmen
  Spinne Spinnen
  Spinner Spinnern
  Rutsche Rutschen
  Rutscher Rutschern
  Kabellos kabellose kabelloser kabelloses kabellosen
  nahtlos nahtlose
  luxuriös luxuriöse
  Silo Silos
  Dunkel dunkle dunkler dunkles dunklen dunklem
  flexibel flexible flexibles
  edel edle edles
  sauer saure saures
  teuer teure teures
  bequem bequeme bequemer bequemes bequemen
  extrem extreme
  Silber silbern silberne silberner silbernes silbernen
  Kupfer kupfern kupferne
  Holz Hölzer hölzern hölzerne
  steinern steinerne Stein Steine
  Seide seiden seidene seidenes
  Eisen eisern eiserne
  Akku Akkus
  Menü Menüs
  Plateau Plateaus
  Keks Kekse Keksen
  Lachs Lachse
  Wachs Wachse
  Fuchs Füchse
  Dach Dächer
  Dachs Dachse
  Vlies Vliese
  Türkis türkise türkises
  Rollo Rollos
  Känguru Kängurus
  Gusseisen gusseisern gusseiserne
  einzeln einzelne einzelnes
  Tandem Tandems
  Ei Eier Eiern
  Kaktus Kakteen
  Stern Sterne Sternen
  Weihnachtsstern Weihnachtssterne Weihnachtssternen
  Kürbiskern Kürbiskerne
  Zimt
  Zimtstern Zimtsterne Zimtsternen
  Stroh
  Strohstern Strohsterne Strohsternen
  Goldstern Goldsterne
  Morgenstern Morgensterne
  Papierstern Papiersterne
  Seestern Seesterne
  Dachfenster Dachfenstern
  Muster Mustern
  Polster Polstern
  Polen
  Meister Meistern
  meist
  Lager Lagern
  Lage Lagen
  Schiefer
  schief schiefe
  Schwester Schwestern
  schwer schwere
  Silvester Silvesters
  Silver
  Herbst Herbste Herbstes
  herb herbe herber herbes
  Magen
  mag
  Maler Malern
  malen
  mal
  Topf Töpfe Töpfen
  töpfern
  Rauch
  räuchern
  Schweiß
  schweißen
  Putz
  putzen
  still stille stilles
  stillen
  Nähe
  nähen
  fast
  fasten
  Umhang Umhänge
  umhängen
  Beton
  betonen
  Glut
  Gluten
  Trauer
  trauen
  Tüte Tüten
  tut
  Mine Minen
  min
  Skate Skates skaten
  garen
  gar
  Garer
  lose loser losen loses losem
  los
  Jack
  Nichte Nichten
  nicht
  spitz
  Diffuser
  diffus diffuse diffuses
  Charger
  Charge Chargen
  Laser
  las
  Cooler
  cool coole cooles
  Bowl Bowls
  Straße Straßen
  Strass
  Karte Karten
  Kart Karts
  Decke Decken
  Deck Decks
  Tinte Tinten
  Tint
  Seite Seiten
  seit
  Mittel Mitteln
  mittels
  mager magere magerer mageres
  stricken
  Strick
  Rinde Rinden
  Rind Rinder
  Etagere Etageren
  Etage Etagen
  Biber
  Bib Bibs
  Ginger
  ging
  weinen
  Wein Weine
  Pump
  Geländer Geländern
  Gelände
  Rüde Rüden
  Skater Skatern
  Skat
  Barbier Barbiere
  Barbie
  Meter Metern
  Met
  Fischer Fischern
  Fisch Fische Fischen
  Halfter Halftern
  Hälfte Hälften
  Rocker Rockern
  Rock Röcke Röcken
  Puffer Puffern
  Puff
  Ringer Ringern
  Ring Ringe Ringen
  Bowler Bowlern
  Bowle Bowlen
  Trucker Truckern
  Truck Trucks
  Collier Colliers
  Collie Collies
  Topas Topase Topasen
  Moos Moose
  Fels Felsen
  Wels Welse
  Banner Bannern
  Schokostern Schokosterne
  Klebestern Klebesterne
  Locke Locken
  locker lockere lockerer lockeres
  Regalsystem Regalsysteme Regalsystems
  Gewächs Gewächse
  Zimmergewächs Zimmergewächse
  Emblem Embleme Emblems
  hochmodern hochmoderne
  superbequem superbequeme
  Fenster Fenstern
  Kürbis Kürbisse
  Ananas Ananasse
  Kiefer Kiefern kieferne kiefernes
  Schnaps Schnäpse
  System Systeme Systems
  Öse Ösen
  Fee Feen
  Statue Statuen
  Mate
  Falter Faltern
  Falte Falten
  langärmelig langärmlig langärmelige langärmliger langaermeliges
  kurzärmelig kurzärmlig kurzärmelige kurzärmliges
  halbärmelig halbärmlig
  Langarm
`
  .trim()
  .split("\n")
  .map((line) => line.trim().split(" "));

it("has one key for the forms of a word, and different keys for different words", () => {
  const keys = FORMS.map((forms) => new Set(forms.map((form) => textKey(form, "de"))));
  for (const [index, own] of keys.entries()) expect(own.size, FORMS[index]?.join(" ")).toBe(1);
  expect(new Set(keys.flatMap((own) => [...own])).size).toBe(FORMS.length);
});

it("has the rules only for German", () => {
  for (const locale of ["de", "de-AT", "de_CH", "DE"])
    expect(textKey("Lampen", locale), locale).toBe("lamp");
  for (const locale of ["en", "fr", "den", ""])
    expect(textKey("Lampen", locale), locale).toBe("lampen");
});

describe("a compound word", () => {
  it.each([
    ["Lederjacken", "leder", "jacken"],
    ["Leder-Jacke", "leder", "jacke"],
    ["Kleiderschränke", "kleider", "schranke"],
    // The longest last part counts.
    ["Winterhandschuhe", "winter", "handschuhe"],
    ["Esstisch", "ess", "tisch"],
    ["Olivenöl", "oliven", "ol"],
    ["dunkelroter", "dunkel", "roter"],
    ["Unterwäsche", "unter", "wasche"],
    ["Leinenbettwäsche", "leinen", "bettwasche"],
    ["Schlüsselring", "schlussel", "ring"],
    ["Taucheruhren", "taucher", "uhren"],
    ["Frühstücksteller", "fruhstucks", "teller"],
    ["Haselnüsse", "hasel", "nusse"],
    ["Kräutertee", "krauter", "tee"],
    ["Edelstahl", "edel", "stahl"],
    ["Übertopf", "uber", "topf"],
    ["Rotweingläser", "rotwein", "glaser"],
    ["Hundeleine", "hunde", "leine"],
    // Not a "Spiel".
    ["Plattenspieler", "platten", "spieler"],
    ["Werkbank", "werk", "bank"],
    ["Allzweckmesser", "allzweck", "messer"],
    ["Spardosen", "spar", "dosen"],
    ["Salatteller", "salat", "teller"],
    ["Regencapes", "regen", "capes"],
    ["Basecaps", "base", "caps"],
    ["Regalsysteme", "regal", "systeme"],
    ["Butterkekse", "butter", "kekse"],
    ["Wolldecke", "woll", "decke"],
    ["Postkarten", "post", "karten"],
    ["Papiertüte", "papier", "tute"],
    ["Geschenktüten", "geschenk", "tuten"],
    ["Zuckertüte", "zucker", "tute"],
  ])("%s has a first part and a head", (word, first, head) => {
    expect(splitCompound(word, "de")).toEqual({ first, head });
  });

  it.each([
    ...["Jacke", "Handschuhe", "Armband", "Baumwolle", "Strumpfhosen", "Durchmesser"],
    ...["praktisch", "elastische", "Schweiß", "Beispiele", "Gebühren", "Etiketten", "Laptop"],
    ...["Brot", "Barock", "trocken", "schlichte", "Preis", "Flasche"],
    ...["Hersteller", "Softwarehersteller", "Aussteller", "anbringen", "verringern", "Boxspring"],
    ...["Layering", "berühren", "Zufuhr", "Reiseführer", "ausprobieren", "Kaffeegenuss"],
    ...["einschränken", "aufleuchten", "verriegeln", "abzudecken", "verstopfen", "überdecken"],
    ...["Zusammenspiel", "Schauspiel", "Erscheinungsbild", "ausbilden"],
    ...["Diskette", "Sorbett", "Kakerlaken", "Südwesten", "gerunzelter", "Diebstahl", "Wilhelm"],
    ...["Black", "Komitee", "Kakteen", "Mangold", "Metamorphosen", "Geschwindigkeitsmesser"],
    ...["Powerbank", "Datenbank", "Steckdose", "Fernglas", "Zahnseide", "Kernbuche", "Madeleine"],
    ...["Maschinenwäsche", "Handwäsche", "einrühren", "unterrühren"],
    ...["Landscape", "Handicap", "Institute", "Forschungsinstituten", "Substitute"],
  ])("%s has no head", (word) => {
    expect(splitCompound(word, "de")).toBeUndefined();
  });

  it("has no head in a different language", () => {
    expect(splitCompound("Lederjacke", "en")).toBeUndefined();
    expect(splitCompound("Lederjacke", "nl")).toBeUndefined();
  });

  it("does not need much time, also when it is very long", () => {
    const start = performance.now();
    for (const part of ["a", "jacke", "handschuh", "ae"])
      splitCompound(part.repeat(200_000 / part.length), "de");
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

it("leaves out the small words, but not a word that changes the meaning", () => {
  const read = (text: string) => wordsOf(text, "de").needed.map(({ word }) => word);
  expect(read("eine Jacke für den Winter")).toEqual(["Jacke", "Winter"]);
  expect(read("Jacke ohne Kapuze")).toEqual(["Jacke", "ohne", "Kapuze"]);
  for (const word of GERMAN.smallWords) expect(word).toBe(word.toLowerCase());
});

it("finds the type of a product in a longer word", () => {
  const typesIn = (text: string) => [...typeKeysIn(wordsOf(text, "de").needed, "de").keys()];
  for (const text of ["jacke", "regenjacke", "blaue Regenjacken für Damen"])
    expect(typesIn(text), text).toContainEqual(expect.toBeOneOf(typeKeysOf("Jacken")));
  // "Dresser" and "dress" have the same form in German, but they are different products.
  for (const locale of ["en", "fr"])
    expect([...typeKeysIn(wordsOf("dress", locale).needed, locale).keys()]).not.toContainEqual(
      expect.toBeOneOf(typeKeysOf("Dressers")),
    );
  expect(typesIn("jacke")).not.toContainEqual(expect.toBeOneOf(typeKeysOf("Regenjacken")));
  expect(typesIn("handschuhe")).not.toContainEqual(expect.toBeOneOf(typeKeysOf("Schuhe")));
});
