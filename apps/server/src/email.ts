import { createTransport } from "nodemailer";

export interface Email {
  to: string;
  subject: string;
  text: string;
}
/** The message of an error can contain the address, but its code cannot. */
export type SendEmail = (email: Email) => Promise<void>;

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
