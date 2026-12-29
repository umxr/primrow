import { getConnInfo } from "@hono/node-server/conninfo";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { LINK_MINUTES, ROLES, SESSION_DAYS, type SignIn, type StoreId } from "@primrow/core";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { CookieOptions } from "hono/utils/cookie";
import type { PersonLogin } from "./api.ts";
import { limitBody } from "./body-limit.ts";
import { clientOf } from "./client-address.ts";
import { isNotSent, type SendEmail } from "./email.ts";
import { CALLBACK_PATH, codeOf, type Google, isStoppedByPerson } from "./google.ts";
import { content, failure, refuseAfterRemoval } from "./http.ts";
import { createRateLimiter } from "./rate-limiter.ts";
import type { SessionLimit } from "./session-limit.ts";

export interface SignInDependencies {
  signIn: SignIn;
  sendEmail: SendEmail;
  /** Absent on a server without the sign-in with Google. */
  google?: Google | undefined;
  /** The origin that people write in their browser. */
  publicUrl: string;
  /** All uses of the sessions must share one. */
  sessionLimit: SessionLimit;
  /** Tells the names of the stores that a platform knows. */
  nameStores: (ids: StoreId[]) => Promise<Map<StoreId, string>>;
  trustedProxies?: number | undefined;
  /** Gets only error codes. */
  log?: ((message: string) => void) | undefined;
}

/** The name in the API description. */
const SESSION = "session";
const COOKIE = "primrow_session";
/**
 * Shows that the answer of Google belongs to this browser. Each sign-in has its own cookie, because a
 * person can start one in more than one tab.
 */
const GOOGLE_COOKIE = "primrow_google_";
const googleCookieOf = (state: string) => GOOGLE_COOKIE + state.slice(0, 8);
const GOOGLE_COOKIE_NAME = new RegExp(`^${GOOGLE_COOKIE}[\\w-]{8}$`);
/**
 * A page of a different site can start sign-ins in the browser of a person. Without this limit, their
 * cookies become too large, and the server then refuses each request of this browser.
 */
const MAX_GOOGLE_COOKIES = 5;
const GOOGLE_MINUTES = 10;
export const STORE_HEADER = "Primrow-Store";
const MAX_BYTES = 10_000;
/** For the links and the sessions of one client, and again for its visits to Google. */
const RATE = { perSecond: 0.2, burst: 30 };

const SessionAnswer = z
  .object({
    email: z.string(),
    stores: z.array(
      z.object({
        id: z.string().openapi({ description: `Send it in the header ${STORE_HEADER}` }),
        name: z.string(),
        role: z.enum(ROLES),
      }),
    ),
  })
  .openapi("Session");

/**
 * A page of a different site can make the browser send the cookie, but the browser then also tells
 * the origin of that page.
 */
function requireOrigin(c: Context, publicUrl: string) {
  if (["GET", "HEAD"].includes(c.req.method) || c.req.header("origin") === publicUrl) return;
  throw new HTTPException(403, { message: "This request comes from a different site" });
}

/** Without HTTPS, a browser refuses the prefix. Only a server on the same computer has no HTTPS. */
const isSecure = (publicUrl: string) => publicUrl.startsWith("https:");
const readCookie = (c: Context, publicUrl: string, name = COOKIE) =>
  isSecure(publicUrl) ? getCookie(c, name, "host") : getCookie(c, name);

export const sessionLogin = ({
  signIn,
  publicUrl,
  sessionLimit,
}: Pick<SignInDependencies, "signIn" | "publicUrl" | "sessionLimit">): PersonLogin => ({
  scheme: SESSION,
  isOutsidePlatform: true,
  async findPerson(c) {
    const session = readCookie(c, publicUrl);
    // The page in the admin of a platform sends its own token, and a browser can add the cookie.
    if (!session || c.req.header("authorization")) return undefined;
    requireOrigin(c, publicUrl);
    const store = c.req.header(STORE_HEADER) ?? "";
    return sessionLimit.use(c, session, () => signIn.findPerson(session, store));
  },
});

/** The page tells the problem. */
const problemPage = (problem: "failed" | "stopped" | "no-proof" | "no-access" | "busy") =>
  `/#sign-in-problem=${problem}`;

const emailText = (link: string, minutes: number) => `Use this link to sign in to Primrow:

${link}

The link operates one time, for ${minutes} minutes. If you did not ask for it, ignore this email. Do not send the link to a different person.
${minutes > LINK_MINUTES ? "\nThis address got many emails today. So the next one can come only after an hour.\n" : ""}`;

export function addSignInRoutes(
  app: OpenAPIHono,
  {
    signIn,
    sendEmail,
    google,
    publicUrl,
    sessionLimit,
    nameStores,
    trustedProxies = 0,
    log = () => {},
  }: SignInDependencies,
) {
  const limitClient = createRateLimiter(RATE);
  // A page of a different site can cause these visits, and must not use up the links of a person.
  const limitVisits = createRateLimiter(RATE);
  const cookie: CookieOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    ...(isSecure(publicUrl) && { secure: true, prefix: "host" as const }),
  };

  const startSession = (c: Context, session: string) => {
    sessionLimit.remember(session);
    setCookie(c, COOKIE, session, { ...cookie, maxAge: SESSION_DAYS * 86_400 });
  };

  async function describe(session: string) {
    const found = await signIn.read(session);
    if (!found) return undefined;
    const names = await nameStores(found.stores.map(({ id }) => id));
    const stores = found.stores.map(({ id, role }) => ({ id, name: names.get(id) ?? id, role }));
    return { email: found.email, stores };
  }

  /** After the answer, so that its time does not tell if the address has access. */
  async function sendLink(email: string) {
    let token: string | undefined;
    try {
      const link = await signIn.createLink(email);
      if (!link) return;
      token = link.token;
      // A browser does not send the part after "#" to a server, so the token is in no log.
      const text = emailText(`${publicUrl}/#sign-in=${token}`, link.minutes);
      await sendEmail({ to: link.email, subject: "Sign in to Primrow", text });
    } catch (error) {
      const { code, name } = error as Error & { code?: string };
      log(`The server did not send an email for a sign-in: ${code ?? name}`);
      // Without the database, the link stays until it is too old.
      if (token && isNotSent(error as { code?: string }))
        await signIn.dropLink(token).catch(() => {});
    }
  }

  app.openAPIRegistry.registerComponent("securitySchemes", SESSION, {
    type: "apiKey",
    in: "cookie",
    name: isSecure(publicUrl) ? `__Host-${COOKIE}` : COOKIE,
    description: `The cookie of a person who signed in at this address. Also send the ID of the store in the header ${STORE_HEADER}`,
  });

  app.use("/auth/*", async (c, next) => {
    requireOrigin(c, publicUrl);
    c.header("Cache-Control", "no-store");
    const isVisit = c.req.path.startsWith("/auth/google");
    if (c.req.method === "POST" || isVisit) {
      const socket = getConnInfo(c).remote.address;
      const forwardedFor = c.req.header("x-forwarded-for");
      const limit = isVisit ? limitVisits : limitClient;
      const waitS = limit(clientOf({ socket, forwardedFor }, trustedProxies));
      if (waitS > 0) {
        // The browser opens the addresses of Google as a page.
        if (c.req.method === "GET") return c.redirect(problemPage("busy"));
        c.header("Retry-After", String(Math.ceil(waitS)));
        return c.json({ error: "Too many requests" }, 429);
      }
    }
    return next();
  });
  app.use("/auth/*", limitBody(MAX_BYTES));

  const refusals = {
    400: failure("The request is not valid"),
    403: failure("The request comes from a different site"),
    413: failure("The request is too large"),
    415: failure("The content type is not application/json"),
    429: failure("Too many requests. Wait for the seconds in Retry-After"),
  };
  const noStore = failure(
    "The merchants of all stores of this person removed Primrow, or a different site sent the request",
  );
  const noSession = failure("There is no session, or it is too old. Sign in again");

  app.openapi(
    createRoute({
      method: "post",
      path: "/auth/link",
      summary: "Send an email with a link for the sign-in",
      description:
        "The answer is always the same, so it does not tell if the address has access to a store.",
      request: {
        body: {
          content: content(z.object({ email: z.email().max(254) }).openapi("SignInAddress")),
          required: true,
        },
      },
      responses: {
        202: {
          description: "The server sends the email if the address has access",
          content: content(z.object({ minutes: z.number() }).openapi("SignInLink")),
        },
        ...refusals,
      },
    }),
    (c) => {
      void sendLink(c.req.valid("json").email);
      return c.json({ minutes: LINK_MINUTES }, 202);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/auth/session",
      summary: "Use a link to start a session",
      request: {
        body: {
          content: content(z.object({ token: z.string().min(1).max(100) }).openapi("SignInToken")),
          required: true,
        },
      },
      responses: {
        200: {
          description: "The session starts. The answer sets the cookie",
          content: content(SessionAnswer),
        },
        401: failure("The link is used, too old or wrong. Ask for a new one"),
        ...refusals,
        403: noStore,
      },
    }),
    async (c) => {
      const session = await signIn.useLink(c.req.valid("json").token);
      const answer = session && (await describe(session));
      if (!answer) {
        return c.json({ error: "This link is used or too old. Ask for a new one" }, 401);
      }
      if (answer.stores.length === 0) return refuseAfterRemoval(c);
      startSession(c, session);
      return c.json(answer, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/auth/methods",
      summary: "Read how a person can sign in",
      responses: {
        200: {
          description: "For Google, open /auth/google in the browser",
          content: content(
            z.object({ email: z.boolean(), google: z.boolean() }).openapi("SignInMethods"),
          ),
        },
      },
    }),
    (c) => c.json({ email: true, google: google !== undefined }, 200),
  );

  if (google) addGoogleRoutes(google);

  /** The browser opens these addresses, so each answer sends it to a page. */
  function addGoogleRoutes(google: Google) {
    const fail = (c: Context, error: unknown, text = "The sign-in with Google failed") => {
      log(`${text}: ${codeOf(error)}`);
      return c.redirect(problemPage("failed"));
    };

    /** Makes a place for one more cookie. The order of the cookies is different in each browser. */
    function deleteOldCookies(c: Context) {
      const prefix = isSecure(publicUrl) ? "__Host-" : "";
      const startOf = (value: string) => Number(value.split(".")[3]) || 0;
      const oldest = Object.entries(getCookie(c))
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, value]) => ({ name: name.slice(prefix.length), start: startOf(value) }))
        .filter(({ name }) => GOOGLE_COOKIE_NAME.test(name))
        .sort((one, other) => one.start - other.start)
        .slice(0, 1 - MAX_GOOGLE_COOKIES);
      for (const { name } of oldest) deleteCookie(c, name, cookie);
    }

    app.get("/auth/google", async (c) => {
      try {
        const { url, flow } = await google.start();
        const value = [flow.state, flow.nonce, flow.verifier, Date.now()].join(".");
        const maxAge = GOOGLE_MINUTES * 60;
        deleteOldCookies(c);
        setCookie(c, googleCookieOf(flow.state), value, { ...cookie, maxAge });
        return c.redirect(url);
      } catch (error) {
        return fail(c, error);
      }
    });

    app.get(CALLBACK_PATH, async (c) => {
      const name = googleCookieOf(c.req.query("state") ?? "");
      const [state, nonce, verifier] = readCookie(c, publicUrl, name)?.split(".") ?? [];
      if (!state || !nonce || !verifier) return c.redirect(problemPage("failed"));
      let email: string | undefined;
      try {
        // A person can write a cookie with a name that this function refuses.
        deleteCookie(c, name, cookie);
        const query = new URL(c.req.url).search;
        email = await google.readAddress(query, { state, nonce, verifier });
      } catch (error) {
        return isStoppedByPerson(error) ? c.redirect(problemPage("stopped")) : fail(c, error);
      }
      if (!email) return c.redirect(problemPage("no-proof"));
      try {
        const session = await signIn.start(email);
        if (!session) return c.redirect(problemPage("no-access"));
        startSession(c, session);
        return c.redirect("/");
      } catch (error) {
        return fail(c, error, "The server did not start a session");
      }
    });
  }

  app.openapi(
    createRoute({
      method: "get",
      path: "/auth/session",
      summary: "Read who signed in, and the stores of this person",
      responses: {
        200: { description: "The session", content: content(SessionAnswer) },
        401: noSession,
        403: noStore,
        429: refusals[429],
      },
    }),
    async (c) => {
      const session = readCookie(c, publicUrl);
      const answer = session && (await sessionLimit.use(c, session, () => describe(session)));
      if (!answer) return c.json({ error: "Sign in again" }, 401);
      return answer.stores.length > 0 ? c.json(answer, 200) : refuseAfterRemoval(c);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/auth/session",
      summary: "Sign out on this device",
      responses: {
        204: { description: "The session does not exist now" },
        403: refusals[403],
        429: refusals[429],
      },
    }),
    async (c) => {
      const session = readCookie(c, publicUrl);
      if (session) {
        await sessionLimit.use(c, session, async () => (await signIn.end(session)) || undefined);
      }
      deleteCookie(c, COOKIE, cookie);
      return c.body(null, 204);
    },
  );
}
