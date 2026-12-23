/** The messages of PostgreSQL, which have a code, and of JSON.parse can contain data of a merchant. */
export const describeError = (error: unknown): string => {
  const { code, name, message } = error as Error & { code?: string };
  return code ?? (error instanceof SyntaxError ? name : message);
};

/**
 * PostgreSQL refused a value (classes 22 and 23) or its size (54), or the item does not have the
 * shape that we know.
 */
export const isAboutData = (error: unknown) =>
  error instanceof TypeError || /^(22|23|54)/.test((error as { code?: string }).code ?? "");
