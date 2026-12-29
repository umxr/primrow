import { createTransport } from "nodemailer";

export interface Email {
  to: string;
  subject: string;
  text: string;
}
/** The message of an error can contain the address, but its code cannot. */
export type SendEmail = (email: Email) => Promise<void>;

/** The first ones occur only before the text of the email. With the last one, the server refuses the text. */
const NOT_SENT = ["EDNS", "EAUTH", "EENVELOPE", "EMESSAGE"];

/**
 * After each other error, for example a slow answer, the person can have the email. A server that
 * refuses the connection has no code of its own in this library.
 */
export const isNotSent = (error: { code?: string; originalCode?: string }) =>
  NOT_SENT.includes(error.code ?? "") || error.originalCode === "ECONNREFUSED";

const TIMEOUT_MS = 10_000;

export function createEmailSender(url: string, from: string): SendEmail {
  const transport = createTransport({
    url,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return async (email) => void (await transport.sendMail({ from, ...email }));
}
