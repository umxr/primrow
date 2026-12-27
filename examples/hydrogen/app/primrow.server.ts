import { connect, primrow } from "./primrow.ts";

/**
 * All shoppers come to Primrow from the one address of this server, and a public key has a limit for
 * each address. A secret key does not have this limit. The browser must never get it.
 */
const key = process.env.PRIMROW_SECRET_KEY;
export const serverPrimrow = key ? connect(key) : primrow;
