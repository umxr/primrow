import { COUNTRY, LOCALE } from "@primrow/example-hydrogen/app/market.ts";
import { PAGE_SIZE } from "@primrow/example-hydrogen/app/primrow.ts";
import { products, published } from "../../catalogue.ts";
import { readRuleRequest, toRule } from "../visitor-rule.ts";
import type { Route } from "./+types/rule.ts";

const TIMEOUT_MS = 5000;
const IDS = new Set(products.map(({ id }) => id));
const refuse = (status: number) =>
  Response.json({ error: "The demo refused the rule" }, { status });

/** Without it, a link to this address writes a long error into the log. */
export const loader = () =>
  Response.json({ error: "Use POST" }, { status: 405, headers: { Allow: "POST" } });

/**
 * Searches with the rule of one visitor, which Primrow does not save. The secret key stays on this
 * server. The address has the parameters of the page.
 */
export async function action({ request }: Route.ActionArgs) {
  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q")?.trim();
  const wanted = readRuleRequest(await request.json().catch(() => undefined), (id) => IDS.has(id));
  if (!q || !wanted) return refuse(400);

  const query = new URLSearchParams({
    ...{ q, country: COUNTRY, locale: LOCALE },
    ...{ count: "store", limit: String(PAGE_SIZE) },
  });
  for (const [name, value] of searchParams) {
    const isKnown = name === "sort" || name === "page" || name.startsWith("filter.");
    if (isKnown && value) query.append(name, value);
  }
  const { VITE_PRIMROW_URL: url } = import.meta.env;
  try {
    const answer = await fetch(`${url}/v1/preview/search?${query}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.PRIMROW_SECRET_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ rules: [toRule(q, wanted)], synonyms: published.synonyms }),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    if (answer.ok) return Response.json(await answer.json());
    console.error(`Primrow refused a rule with status ${answer.status}`);
    return refuse(answer.status);
  } catch (error) {
    // The visitor made a different change before the answer. Nobody reads this one.
    if (request.signal.aborted) return refuse(499);
    console.error("Primrow gave no answer to a rule:", (error as Error).name);
    return refuse(503);
  }
}
