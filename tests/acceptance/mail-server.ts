import { once } from "node:events";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";

export interface Mail {
  from: string;
  to: string[];
  /** The headers and the text, without the encoding for the transport. */
  text: string;
}

export interface MailServer {
  /** For the setting SMTP_URL. */
  url: string;
  mails: Mail[];
  /** Refuses each receiver, as a server does for an address that does not exist. */
  refuses: boolean;
  /** Takes each email, but closes the connection and does not tell it. */
  isSilent: boolean;
  close(): void;
}

/** "Quoted-printable" divides long lines and writes "=" as "=3D". */
const decode = (text: string) =>
  text
    .replaceAll("=\r\n", "")
    .replace(/=([\dA-F]{2})/g, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));

/** Receives emails as an SMTP server does, and sends them to nobody. */
export async function startMailServer(): Promise<MailServer> {
  const mails: Mail[] = [];
  const sockets = new Set<Socket>();
  const state = { refuses: false, isSilent: false };

  const server = createServer(async (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket)).on("error", () => {});
    const say = (line: string) => socket.write(`${line}\r\n`);
    say("220 mail.example.com");
    let mail: Mail = { from: "", to: [], text: "" };
    let isText = false;
    for await (const line of createInterface(socket)) {
      if (isText) {
        if (line !== ".") {
          mail.text += `${line.replace(/^\./, "")}\r\n`;
          continue;
        }
        mails.push({ ...mail, text: decode(mail.text) });
        mail = { from: "", to: [], text: "" };
        isText = false;
        if (state.isSilent) socket.end();
        else say("250 OK");
        continue;
      }
      const address = /<(.*)>/.exec(line)?.[1] ?? "";
      if (/^MAIL/i.test(line)) mail.from = address;
      if (/^RCPT/i.test(line)) {
        if (state.refuses) {
          say(`550 ${address} does not exist`);
          continue;
        }
        mail.to.push(address);
      }
      if (/^DATA/i.test(line)) {
        isText = true;
        say("354 Send the text");
      } else if (/^QUIT/i.test(line)) {
        say("221 Bye");
        socket.end();
      } else say("250 OK");
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");

  return Object.assign(state, {
    url: `smtp://127.0.0.1:${(server.address() as AddressInfo).port}`,
    mails,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  });
}
