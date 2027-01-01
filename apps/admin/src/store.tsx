import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useAnswer } from "./answer.ts";
import { Filters } from "./filters-page.tsx";
import { HelpLink } from "./help.tsx";
import { History } from "./history.tsx";
import { type ApiKey, ApiKeys } from "./keys.tsx";
import type { StoreFacts } from "./list.ts";
import { Merchandising } from "./merchandising.tsx";
import { type Message, People, type Person, type Role } from "./people.tsx";
import { type Billing, isStoppedByPlan, PlanNote, useUsage } from "./plan.tsx";
import { Reports } from "./reports.tsx";
import type { CallServer } from "./server.ts";
import { useList } from "./server-list.ts";
import { type AskPermission, StoppedBy } from "./theme-order.tsx";
import { type Webhook, Webhooks } from "./webhooks.tsx";
import { Words } from "./words.tsx";

const VIEWS = {
  merchandising: "Merchandising",
  words: "Synonyms and redirects",
  filters: "Filters",
  reports: "Reports",
  history: "History",
  people: "People and keys",
};
export type ViewName = keyof typeof VIEWS;
/** The part of the documentation about each view. */
const HELP: Record<ViewName, string> = {
  merchandising: "app/#merchandising",
  words: "app/#synonyms-and-redirects",
  filters: "app/#filters",
  reports: "app/#reports",
  history: "app/#history",
  people: "app/#people-and-keys",
};
/** The browser remembers the view that the person used last. */
const SELECTED_VIEW = "primrow-view";

// A browser can refuse the storage to a page in a frame, such as the Shopify admin.
function readSelected(): ViewName {
  try {
    const name = localStorage.getItem(SELECTED_VIEW) ?? "";
    return Object.hasOwn(VIEWS, name) ? (name as ViewName) : "merchandising";
  } catch {
    return "merchandising";
  }
}
function remember(view: ViewName) {
  try {
    localStorage.setItem(SELECTED_VIEW, view);
  } catch {
    // The page then opens with the first view.
  }
}

interface StoreProps {
  callServer: CallServer;
  hasSignIn: boolean;
  /** Only in the Shopify admin. */
  askPermission?: AskPermission;
  /** Changes when an import ends. The page then reads the catalog again. Only in the Shopify admin. */
  imports?: number;
  /** The part above the views. The role and the plan are absent until the server tells them. */
  top?: (parts: {
    role: Role | undefined;
    billing: Billing | undefined;
    open: (view: ViewName) => void;
  }) => ReactNode;
}

/** What a person sees of a store, in the Shopify admin and outside of it. */
export function Store({ callServer, hasSignIn, askPermission, imports, top }: StoreProps) {
  const [view, setView] = useState(readSelected);
  const [people, setPeople] = useState<Person[]>();
  const [keys, readKeys, changeKeys] = useList<ApiKey>(callServer, "keys");
  const [webhooks, readWebhooks, changeWebhooks] = useList<Webhook>(callServer, "webhooks");
  const { data: store } = useAnswer<StoreFacts>(callServer, "/v1/store");
  const plan = useUsage(callServer);
  const [error, setError] = useState<string>();
  /** Not in the view, because the owner can open a different view before all is done. */
  const [messages, setMessages] = useState<Message[]>([]);
  /** The work of a view that is not open now. */
  const [lost, setLost] = useState<string>();

  /** The number of the last question, and of the one that gave the present list. */
  const reads = useRef({ last: 0, used: 0 });
  const readPeople = useCallback(async () => {
    const number = ++reads.current.last;
    const { people } = await callServer<{ people: Person[] }>("GET", "/v1/people");
    // An older list can come after a newer one.
    if (number < reads.current.used) return;
    reads.current.used = number;
    setPeople(people);
  }, [callServer]);
  useEffect(() => {
    readPeople().catch((error: Error) => setError(error.message));
  }, [readPeople]);

  const role = people?.find(({ isYou }) => isYou)?.role;
  const isOwner = role === "owner";
  const canEdit = isOwner || role === "editor";
  function select(name: ViewName) {
    remember(name);
    setView(name);
    setLost(undefined);
    setMessages((all) => all.filter(({ limited }) => limited));
  }
  const nav = useRef<HTMLElement>(null);
  /** From a button outside of the views. The person then continues at the view. */
  function open(name: ViewName) {
    select(name);
    nav.current?.scrollIntoView();
    const buttons = nav.current?.querySelectorAll("button");
    buttons?.[Object.keys(VIEWS).indexOf(name)]?.focus({ preventScroll: true });
  }
  const onLostIn = (view: ViewName) => (message: string) =>
    setLost(`Your last work in “${VIEWS[view]}” is not complete. ${message}`);
  const stoppedByPlan = isStoppedByPlan(plan.billing) ? "plan" : undefined;
  return (
    <StoppedBy value={store?.isStopped ? "operator" : stoppedByPlan}>
      {store?.isStopped && (
        <p role="alert">
          Primrow is stopped for your store, so shoppers get no products from Primrow now. A Shopify
          theme shows the products of Shopify in that time. An owner or an editor can still change
          the rules. The person who operates this Primrow server can tell you the reason and start
          Primrow again.
        </p>
      )}
      {top?.({ role, billing: plan.billing, open })}
      <nav aria-label="Primrow" ref={nav}>
        {(Object.keys(VIEWS) as ViewName[]).map((name) => (
          <button
            key={name}
            type="button"
            aria-current={name === view ? "page" : undefined}
            onClick={() => select(name)}
          >
            {VIEWS[name]}
          </button>
        ))}
        <HelpLink about={VIEWS[view]} part={HELP[view]}>
          Help
        </HelpLink>
      </nav>
      {/* Below the buttons, because it comes late and must not move them. */}
      <PlanNote {...{ ...plan, canEdit }} />
      {error && <p role="alert">{error}</p>}
      {lost && <p role="alert">{lost}</p>}
      {view === "merchandising" && (
        <Merchandising
          {...{ callServer, canEdit, askPermission, imports }}
          onLost={onLostIn("merchandising")}
        />
      )}
      {view === "words" && <Words {...{ callServer, canEdit }} onLost={onLostIn("words")} />}
      {view === "filters" && (
        <Filters {...{ callServer, canEdit, imports }} onLost={onLostIn("filters")} />
      )}
      {view === "reports" && (
        <Reports {...{ callServer, canEdit, askPermission }} onLost={onLostIn("reports")} />
      )}
      {view === "history" && (
        <History {...{ callServer, canEdit, people }} onLost={onLostIn("history")} />
      )}
      {view === "people" && (
        <>
          {people ? (
            <People
              {...{ callServer, people, isOwner, hasSignIn, messages, setMessages }}
              {...{ keys, readKeys, webhooks, readWebhooks }}
              onChange={readPeople}
            />
          ) : (
            !error && <p>Reading the people…</p>
          )}
          <ApiKeys {...{ callServer, isOwner, people, keys, readKeys, changeKeys }} />
          {isOwner && (
            <Webhooks {...{ callServer, people, keys, webhooks, readWebhooks, changeWebhooks }} />
          )}
        </>
      )}
    </StoppedBy>
  );
}
