import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** What Google tells about a person. `hd` is the domain of a company that Google manages. */
export interface GoogleAccount {
  email: string;
  email_verified: boolean;
  hd?: string | undefined;
  /** Replaces other values in the ID token. */
  [claim: string]: unknown;
}

export interface FalseGoogle {
  url: string;
  clientId: string;
  clientSecret: string;
  /** Each request to exchange a code, also a refused one. */
  exchanges: number;
  /** Google does not answer. */
  isDown: boolean;
  /** Google accepts the connection, but gives no answer. */
  isSilent: boolean;
  /** Does what the page of Google does after the person selected an account. Gives the next address. */
  select(authorizationUrl: string, account: GoogleAccount): string;
  /** The account for each browser that opens the page of Google. */
  account: GoogleAccount;
  close(): Promise<void>;
}

export const ISSUER = "https://accounts.google.com";

const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");

/** A server that answers as Google does. See https://accounts.google.com/.well-known/openid-configuration */
export async function startFalseGoogle(): Promise<FalseGoogle> {
  const codes = new Map<string, { request: URLSearchParams; account: GoogleAccount }>();

  const server = createServer(async (request, response) => {
    if (google.isDown) return void request.socket.destroy();
    if (google.isSilent) return;
    const answer = (status: number, body: object) =>
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const { pathname } = new URL(request.url ?? "/", "http://localhost");

    if (pathname === "/.well-known/openid-configuration") {
      return answer(200, {
        issuer: ISSUER,
        authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint: "https://oauth2.googleapis.com/token",
        jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
        code_challenge_methods_supported: ["plain", "S256"],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (pathname !== "/token") return answer(404, {});

    google.exchanges++;
    let body = "";
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    const [user, password] = Buffer.from(
      request.headers.authorization?.split(" ")[1] ?? "",
      "base64",
    )
      .toString()
      .split(":")
      .map(decodeURIComponent);
    const id = form.get("client_id") ?? user;
    const secret = form.get("client_secret") ?? password;
    const code = form.get("code") ?? "";
    const grant = codes.get(code);
    codes.delete(code);
    const challenge = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (id !== google.clientId || secret !== google.clientSecret) {
      return answer(401, { error: "invalid_client" });
    }
    if (
      form.get("grant_type") !== "authorization_code" ||
      grant?.request.get("code_challenge") !== challenge ||
      grant.request.get("redirect_uri") !== form.get("redirect_uri")
    ) {
      return answer(400, { error: "invalid_grant" });
    }
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: ISSUER,
      aud: google.clientId,
      sub: createHash("sha256").update(grant.account.email).digest("hex").slice(0, 21),
      iat: now,
      exp: now + 3600,
      nonce: grant.request.get("nonce"),
      ...grant.account,
    };
    // The token comes directly from Google with HTTPS, so its receiver need not examine the signature.
    const token = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}.${encode({})}`;
    return answer(200, {
      access_token: randomUUID(),
      expires_in: 3599,
      scope: "openid https://www.googleapis.com/auth/userinfo.email",
      token_type: "Bearer",
      id_token: token,
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");

  const google: FalseGoogle = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    clientId: "test.apps.googleusercontent.com",
    clientSecret: "google-secret",
    exchanges: 0,
    isDown: false,
    isSilent: false,
    account: { email: "", email_verified: false },
    select(authorizationUrl, account) {
      const { searchParams: request } = new URL(authorizationUrl);
      const code = randomUUID();
      codes.set(code, { request, account });
      const next = new URL(request.get("redirect_uri") ?? "");
      const state = request.get("state") ?? "";
      next.search = new URLSearchParams({ code, state, iss: ISSUER }).toString();
      return next.href;
    },
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, "close").catch(() => {});
    },
  };
  return google;
}
