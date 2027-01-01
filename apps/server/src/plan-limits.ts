// What a plan can have, for the command of the operator and for the setting SHOPIFY_PLANS.

/** The largest number of the database. */
export const MAX_OF_PLAN = 2 ** 31 - 1;
/** The name is in a sentence of the app and in the table of the operator. */
const NAME = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} ._+-]{0,38}[\p{L}\p{M}\p{N}+])?$/u;

export const isPlanName = (text: string) => NAME.test(text);

/** Gives undefined for a text that is not a possible maximum. */
export function readMaximum(text: string): number | undefined {
  const number = /^\d+$/.test(text) ? Number(text) : 0;
  return number >= 1 && number <= MAX_OF_PLAN ? number : undefined;
}
