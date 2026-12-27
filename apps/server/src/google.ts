import * as oidc from "openid-client";

/** The secrets of one sign-in. Only the browser of the person keeps them. */
export interface GoogleFlow {
  state: string;
  nonce: string;
  verifier: string;
}

export interface Google {
  /** Gives the page of Google where the person selects an account. */
  start(): Promise<{ url: string; flow: GoogleFlow }>;
  /**
   * Reads the answer that the browser brings back in the query of the address. Gives undefined when
   * Google does not prove that the person owns the address.
   */
  readAddress(query: string, flow: GoogleFlow): Promise<string | undefined>;
}

const ISSUER = new URL("https://accounts.google.com");
export const CALLBACK_PATH = "/auth/google/callback";
/** The person waits with an empty page. */
const TIMEOUT_S = 5;

/**
 * Google verifies an address of a different company only one time, and a different person can own it
 * later. See https://developers.google.com/identity/sign-in/web/backend-auth
 */
const isProven = ({ email, email_verified, hd }: oidc.IDToken) =>
  email_verified === true &&
  ((typeof hd === "string" && hd !== "") || /^[^@]+@gmail\.com$/i.test(String(email)));

export const isStoppedByPerson = (error: unknown) =>
  error instanceof oidc.AuthorizationResponseError && error.error === "access_denied";

/** Gives a code for the log. The message of an error can contain data of the person. */
export function codeOf(error: unknown) {
  // Such as "invalid_client". An error in the address can contain any text, so it has no detail.
  const detail =
    error instanceof oidc.ResponseBodyError && /^[a-z_]{1,40}$/.test(error.error)
      ? ` ${error.error}`
      : "";
  // Without a connection, only the cause has a code.
  const { code, cause, name } = error as Error & { code?: string; cause?: { code?: string } };
  return `${code ?? cause?.code ?? name}${detail}`;
}

export function createGoogle(clientId: string, secret: string, publicUrl: string): Google {
  const callback = `${publicUrl}${CALLBACK_PATH}`;
  let configuration: Promise<oidc.Configuration> | undefined;
  /** At the first sign-in, so that the server also starts without Google. */
  const configure = () => {
    configuration ??= oidc
      .discovery(ISSUER, clientId, secret, undefined, { timeout: TIMEOUT_S })
      .catch((error) => {
        configuration = undefined;
        throw error;
      });
    return configuration;
  };

  return {
    async start() {
      const configuration = await configure();
      const flow = {
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
        verifier: oidc.randomPKCECodeVerifier(),
      };
      const url = oidc.buildAuthorizationUrl(configuration, {
        redirect_uri: callback,
        scope: "openid email",
        // A person with many accounts selects the one that has access.
        prompt: "select_account",
        state: flow.state,
        nonce: flow.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
        code_challenge_method: "S256",
      });
      return { url: url.href, flow };
    },

    async readAddress(query, { state, nonce, verifier }) {
      const tokens = await oidc.authorizationCodeGrant(
        await configure(),
        new URL(`${callback}${query}`),
        { expectedState: state, expectedNonce: nonce, pkceCodeVerifier: verifier },
      );
      const claims = tokens.claims();
      return claims && isProven(claims) ? String(claims.email) : undefined;
    },
  };
}
