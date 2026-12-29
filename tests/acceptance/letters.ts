const LETTERS = Array.from({ length: 0x110000 }, (_, code) => code)
  .filter((code) => code < 0xd800 || code > 0xdfff)
  .map((code) => String.fromCodePoint(code))
  .filter((letter) => /\p{L}/u.test(letter));

/** Letters that are together in Unicode are in the same script. */
const TOGETHER = 500;

/**
 * Gives a different text for each number. Each text has only letters of one script, as a real one has,
 * and many texts together have all scripts. A second run gives the same texts.
 */
export function writeText(number: number, length = 90): string {
  let state = number + 1;
  const next = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state;
  };
  // The first numbers of near seeds are near too.
  for (let count = 0; count < 3; count++) next();
  const start = next() % (LETTERS.length - TOGETHER);
  return Array.from({ length }, () => LETTERS[start + (next() % TOGETHER)]).join("");
}
