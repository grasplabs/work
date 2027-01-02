import { defineTool } from "@earendil-works/pi-durable";
import { nullable, obj, oneOf, str } from "@earendil-works/pi-schema";
import type { Static } from "@earendil-works/pi-schema";
import { isAppNamedIn, plainName } from "@grasp-os/shared/app-names";
import { canConnect, signsInAtOnce } from "@grasp-os/shared/connector-catalog";
import type {
  CatalogEntry,
  ChatConnectionProposal,
} from "@grasp-os/shared/connector-catalog";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isAdmin } from "@grasp-os/shared/roles";

import type { Kind } from "../../brain/sync/rows.ts";
import { brainSyncsTaken } from "../../brain/sync/taken.ts";
import { entryKey } from "../../connections/hidden-connectors.ts";
import { nativeBrainSyncs } from "../../connections/native-connectors.gen.ts";
import { catalogListing } from "../../connections/offered.ts";
import { memberOf } from "../../connections/person.ts";
import {
  checkedClassOf,
  mailboxInputOf,
  nativeClasses,
  takesPlace,
} from "../../connections/tool-classes.ts";
import { resultLimits } from "./code-mode.ts";
import { reachableTools } from "./connections.ts";
import { proposeConnectAppName } from "./messages.ts";
import type { AgentScope } from "./scope.ts";

// What a chat's person has to connect for what they ask: their own mail,
// calendar or files, or an app they name (`proposeConnectApp`).
//
// What can go wrong, and what holds it:
// - They are asked to connect what is connected. What the chat may call for
//   them right now is asked first (`reachableTools`), and nothing shows then.
// - Something connected passes for a way to read what it isn't. Only an
//   allowed tool of their own account that lists their mail, calendar or files
//   counts (`standOf`), by the class core checks its calls against: not one
//   that writes, reads the company's or takes one thing by its ID. One that
//   takes any mailbox is theirs in their own, and not under a grant on one
//   alone, which may be a shared one. What one grant allows is never said of
//   another on the same connection. Of an app whose tools only describe
//   themselves, it is said that nobody knows, and one of theirs that does hold
//   it, but can't be read now, is named beside it.
// - It reads as not connected because the look failed. Then it says neither.
// - A shared account is taken for their own mail, calendar or files. Only one
//   of their own holds those; of any other app what the company shares with
//   them counts too. A colleague's own is never looked in.
// - An app an admin hid shows, or its name does. Only what the catalog lists
//   to this person is looked in (`catalogListing`).
// - One answer shows the same card twice, as it is asked for twice. What a
//   turn showed is kept for the turn, by its tool. A restart in it forgets
//   that: then a card may show again, and nothing worse.
// - A card does more than show. It connects and allows nothing by itself: the
//   person presses it, and then signs in at the app, or its page does the rest.
// - One press signs them in to what they weren't told enough of, or with
//   something still to type. Only an app that takes its sign-in alone is
//   connected from the card (`signsInAtOnce`), and only as their own.

/** What of a person's own may be needed, in whichever app it is. */
interface Service {
  /** As the model is told of it. */
  its: string;
  /** What an app's sync into the Brain holds of it. */
  kind: Kind;
  /** What the catalog files an app for it under. */
  tag: string;
  /** The tools that list what is in it, among those that read a person's own. */
  lists: RegExp;
}

const services = {
  email: {
    its: "mail",
    kind: "mail",
    tag: "Email",
    lists: /\.messages\.list$/u,
  },
  calendar: {
    its: "calendar",
    kind: "event",
    tag: "Calendar",
    lists: /calendar.*\.list$/iu,
  },
  files: {
    its: "files",
    kind: "file",
    tag: "File storage",
    lists: /\.files\..*list$/u,
  },
} as const satisfies Record<string, Service>;

/** What something they ask can't do without, as a model says it. */
const needSchema = obj({
  service: oneOf(["email", "calendar", "files", "other"], {
    description:
      "Their own mail, calendar or files, in whichever app; `other` for anything else, with its app.",
  }),
  app: nullable(
    str({
      minLength: 1,
      maxLength: 120,
      description:
        'The app, as they name it ("Outlook", "Linear"). null where they name none: never guess it, nor ask which.',
    })
  ),
});

type Need = Static<typeof needSchema>;

interface VisibleEntry extends CatalogEntry {
  offered: boolean;
}

type ConnectApp = Extract<ChatConnectionProposal, { kind: "connect_app" }>;
type Member = NonNullable<Awaited<ReturnType<typeof memberOf>>>;

/** Whether `entry` is a suite with `service` in it. */
const suiteWith = (
  { kind }: Service,
  { source, id }: Pick<CatalogEntry, "id" | "source">
): boolean =>
  source === "native" &&
  Object.hasOwn(nativeBrainSyncs, id) &&
  (nativeBrainSyncs[id] ?? []).some(
    (type) => brainSyncsTaken[type]?.kind === kind
  );

/** Whether a chat can list their own `service` by `tool` of the suite `provider`. */
const listsOwn = (
  { lists }: Service,
  provider: string,
  tool: string
): boolean =>
  lists.test(tool) &&
  checkedClassOf(provider, tool) === "read-own" &&
  !takesPlace(provider, tool);

/** Whether `entry`, a suite with `service`, has a tool that lists what is in it. */
const listsIt = (service: Service, { id }: Pick<CatalogEntry, "id">): boolean =>
  [...(nativeClasses.get(id)?.keys() ?? [])].some((tool) =>
    listsOwn(service, id, tool)
  );

/** Whether `entry` is an app for `service`, a suite or not. */
const isFor = (service: Service, entry: CatalogEntry): boolean =>
  suiteWith(service, entry) || entry.categories.includes(service.tag);

/** Source precedence when two entries tie: native before connector. */
const sourceRank = (source: CatalogEntry["source"]): number =>
  source === "native" ? 0 : 1;

/**
 * Finds the catalog entry matching `query` by ID, name, or product name.
 * Exact matches always win; substring matches resolve only when unambiguous
 * or when the best match starts with the query.
 */
const matchCatalogEntry = (
  entries: readonly VisibleEntry[],
  query: string
): { match?: VisibleEntry; suggestions: VisibleEntry[] } => {
  const wanted = plainName(query);
  if (wanted === "") {
    return { suggestions: [] };
  }
  const scored: { entry: VisibleEntry; rank: number; starts: boolean }[] = [];
  for (const entry of entries) {
    const id = plainName(entry.id);
    const name = plainName(entry.name);
    const products = (entry.products ?? []).map(plainName);
    if (id === wanted || name === wanted) {
      scored.push({ entry, rank: 0, starts: true });
    } else if (products.includes(wanted)) {
      scored.push({ entry, rank: 1, starts: true });
    } else if (
      wanted.length >= 3 &&
      (name.includes(wanted) ||
        id.includes(wanted) ||
        products.some((product) => product.includes(wanted)))
    ) {
      scored.push({
        entry,
        rank: 2,
        starts: name.startsWith(wanted) || id.startsWith(wanted),
      });
    }
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(b.entry.offered) - Number(a.entry.offered) ||
      sourceRank(a.entry.source) - sourceRank(b.entry.source) ||
      Number(b.starts) - Number(a.starts) ||
      a.entry.name.length - b.entry.name.length
  );
  const [best] = scored;
  if (best === undefined) {
    return { suggestions: [] };
  }
  if (best.rank <= 1 || scored.length === 1 || best.starts) {
    return { match: best.entry, suggestions: [] };
  }
  return { suggestions: scored.slice(0, 3).map(({ entry }) => entry) };
};

/** The catalog entries `member` may see. */
const entriesFor = async (
  env: Env,
  { identity }: Member
): Promise<VisibleEntry[]> => {
  const [catalog, listing] = await Promise.all([
    env.CONNECT.catalog(),
    catalogListing(env, identity.role),
  ]);
  return catalog.entries
    .filter(
      ({ source, id, supersededBy }) =>
        supersededBy === undefined && listing.listedTo(source, id)
    )
    .map((entry) => ({
      ...entry,
      offered: !listing.hidden.has(entryKey(entry.source, entry.id)),
    }));
};

/**
 * The entry they mean by `app`. Where that is for a `service`, the one suite
 * with it whose name or product stands in their words is meant as well:
 * "Outlook Agenda", for a calendar.
 */
const entryNamed = (
  entries: readonly VisibleEntry[],
  app: string,
  service: Service | undefined
) => {
  const found = matchCatalogEntry(entries, app);
  if (found.match !== undefined || service === undefined) {
    return found;
  }
  const [suite, ...others] = entries.filter(
    (entry) =>
      suiteWith(service, entry) &&
      isAppNamedIn(
        { name: entry.name, products: [entry.id, ...(entry.products ?? [])] },
        app
      )
  );
  return suite === undefined || others.length > 0
    ? found
    : { match: suite, suggestions: [] };
};

const keyOf = ({ source, id }: Pick<CatalogEntry, "id" | "source">) =>
  entryKey(source, id);

/** How an app stands for what they need of it, what counts first above. */
const states = [
  /** It can be used now. */
  "usable",
  /** Connected, and only its tools themselves say whether one reads this. */
  "unsure",
  /** It has to be signed in to again, which they can. */
  "ended",
  /** Connected, but its tools for this aren't allowed, or are turned off. */
  "closed",
  /** Connected, but no tool it has lists this: the Brain alone holds it. */
  "unlisted",
  /** They can connect it. */
  "new",
  /** An admin hid it. */
  "hidden",
  /** Only an admin can connect it, open it to them or sign in to it again. */
  "admin",
] as const;
type State = (typeof states)[number];

/** Those an answer can start on. */
const ready: ReadonlySet<State> = new Set(["usable", "unsure", "unlisted"]);

interface Stand {
  entry: VisibleEntry;
  state: State;
  /** Whether they can connect it themselves. */
  able: boolean;
  /** Whether its card signs them in to their own account there itself. */
  signsIn: boolean;
  /** What to use it through: each grant on a connection, or its ID, with its own tools for this. */
  through: {
    name: string;
    connection: string;
    tools: string[];
    reads: boolean;
  }[];
}

type Access = Pick<
  Awaited<ReturnType<typeof reachableTools>>,
  "tools" | "visible"
>;

/** What they have, as one look found it. */
interface Known {
  member: Member;
  entries: VisibleEntry[];
  access: Access;
}

const standOf = (
  entry: VisibleEntry,
  service: Service | undefined,
  { tools, visible }: Access,
  { identity }: Member
): Stand => {
  const own = ({ ownerUserId }: Access["visible"][number]) =>
    ownerUserId === identity.userId;
  const theirs = visible.filter(
    (each) =>
      entryKey(each.source, each.provider) === keyOf(entry) &&
      (service === undefined || own(each))
  );
  const suite = service !== undefined && suiteWith(service, entry);
  const through = theirs.flatMap(({ id, name }) => {
    const allowed = tools.filter(
      ({ connectionId, action, reads, scoped }) =>
        connectionId === id &&
        (service === undefined || reads) &&
        (!suite ||
          (listsOwn(service, entry.id, action) &&
            (!scoped || typeof mailboxInputOf(entry.id, action) !== "string")))
    );
    return [...Map.groupBy(allowed, ({ connection }) => connection)].map(
      ([connection, its]) => ({
        name,
        connection,
        tools: suite ? its.map(({ action }) => action) : [],
        reads: its.some(({ reads }) => reads),
      })
    );
  });
  const able = canConnect(entry, identity);
  const state = (): State => {
    if (through.length > 0) {
      return service === undefined || suite ? "usable" : "unsure";
    }
    if (theirs.some(({ status }) => status === "active")) {
      return suite && !listsIt(service, entry) ? "unlisted" : "closed";
    }
    // Who signs in again to the company's own is an admin.
    if (theirs.some((each) => own(each) || isAdmin(identity.role))) {
      return "ended";
    }
    if (!entry.offered) {
      return "hidden";
    }
    return able ? "new" : "admin";
  };
  const stands = state();
  return {
    entry,
    state: stands,
    able,
    // Grasp's staff have none of their own, and only an admin signs in again
    // to the company's.
    signsIn:
      able &&
      !identity.staff &&
      signsInAtOnce(entry) &&
      (stands === "new" || (stands === "ended" && theirs.some(own))),
    through,
  };
};

/**
 * The apps for `service` that stand best, all alike, and `beside` those
 * nobody knows to hold it, what they have connected that can't be read now.
 * Only a suite is offered where they named none: any other app for it counts
 * once it is connected.
 */
const standsFor = (
  { entries, access, member }: Known,
  service: Service
): { stands: Stand[]; beside: Stand[] } => {
  const all = entries.flatMap((entry) => {
    if (!isFor(service, entry)) {
      return [];
    }
    const suite = suiteWith(service, entry);
    const stand = standOf(entry, service, access, member);
    return (!suite || !entry.offered) &&
      ["new", "hidden", "admin"].includes(stand.state)
      ? []
      : [stand];
  });
  const best = states.find((state) => all.some((each) => each.state === state));
  return {
    stands: all.filter(({ state }) => state === best),
    beside:
      best === "unsure"
        ? all.filter(({ state }) => state === "ended" || state === "closed")
        : [],
  };
};

/** How what they need stands, or the app nobody knows. */
interface Found {
  service: Service | undefined;
  stands: Stand[];
  beside: Stand[];
  unknown?: { app: string; suggestions: VisibleEntry[] };
}

const find = (known: Known, { service: asked, app }: Need): Found => {
  const service = asked === "other" ? undefined : services[asked];
  if (app === null) {
    return {
      service,
      ...(service === undefined
        ? { stands: [], beside: [] }
        : standsFor(known, service)),
    };
  }
  const { entries, access, member } = known;
  const { match, suggestions } = entryNamed(entries, app, service);
  return match === undefined
    ? { service, stands: [], beside: [], unknown: { app, suggestions } }
    : {
        service,
        stands: [standOf(match, service, access, member)],
        beside: [],
      };
};

const quoted = (names: readonly string[]): string =>
  names.map((name) => JSON.stringify(name)).join(" or ");

const namesOf = (stands: readonly Stand[]): string =>
  quoted(stands.map(({ entry }) => entry.name));

const unable =
  "Say so in a sentence or two, with what they can give you here instead.";

/**
 * How the model asks them to do `what`, with what shows under its answer.
 * Where they sign in from there, the chat goes on by itself once they did
 * (`goesOn`; chat/connections.ts `goOnConnected`), but not where a routine
 * asked. What they do on a page starts no turn either: they write first.
 */
const asksThem = (what: string, goesOn: boolean): string =>
  `Your whole answer is one or two short sentences, as to a colleague, in Dutch with "je" and in Spanish with "tú". Ask them to ${what}. If they only wanted that, stop there. ${
    goesOn
      ? "Else name the useful first step you take then: you go on here by yourself once they did, so never ask them to write here or to ask again."
      : "Else have them write here once done: a word is enough, never their request again. Name a useful first step you can take then, never as if it starts by itself."
  } If they want it at set times and no routine of theirs does it yet, propose that routine too, where you have \`proposeRoutine\`, and say that it can't read this until they did. Only that you do their work in this chat alone, where you were told to say so, comes after it.`;

/** What shows for an app that stands so, and what the model says of it. */
const steps: Partial<Record<State, { shows: string; what: string }>> = {
  ended: {
    shows: "What signs them in again",
    what: "sign in again under your answer",
  },
  closed: {
    shows: "Its page",
    what: "open its page under your answer and allow a tool there",
  },
  new: {
    shows: "What connects it",
    what: "connect it under your answer",
  },
};

/** What the model is told where connect couldn't say what they have. */
const unread =
  "What they have connected couldn't be read just now, so say neither that this is connected nor that it isn't. Say that you can't get to it at the moment, and that they can look under Connectors or ask you again in a while.";

/** What the model is told of those of `stands` no tool can search for `service`. */
const searchlessSays = (
  stands: readonly Stand[],
  service: Service | undefined
): string[] => {
  const searchless =
    service === undefined
      ? []
      : stands.filter(
          ({ entry }) => suiteWith(service, entry) && !listsIt(service, entry)
        );
  return searchless.length === 0
    ? []
    : [
        `${namesOf(searchless)} can't be searched, also once it is connected: what is in it comes into the Brain in time, not at once. Promise no search there.`,
      ];
};

/** What the model does where no app that may hold it turns out to read it. */
const noneSays = (its: string, beside: readonly Stand[]): string =>
  beside.length === 0
    ? `say that you can't read ${its} there, and ask in which app they keep it`
    : `call \`${proposeConnectAppName}\` with ${namesOf(beside)} as the app, which is connected too but can't be read now`;

/** What the model is told of an app the catalog doesn't know. */
const unknownSays = (
  { app, suggestions }: NonNullable<Found["unknown"]>,
  { identity }: Member
): string => {
  const hint =
    suggestions.length > 0
      ? ` Closest matches: ${suggestions.map(({ name }) => name).join(", ")}.`
      : "";
  const next = isAdmin(identity.role)
    ? " If it has an MCP server URL, you can propose adding it with proposeAddMcp."
    : " The person can request it on the Connectors page.";
  return `No app matching ${JSON.stringify(app)} was found in the catalog.${hint}${next}`;
};

/**
 * What the model is told where `cards` show under its answer, beside those
 * it showed `before`, which are for this as well. Their page and its buttons
 * are not for it to describe, so it hears of none.
 */
const cardSays = (
  state: State,
  cards: readonly Stand[],
  before: readonly Stand[],
  service: Service | undefined
): string => {
  const apps = namesOf(cards);
  const its = service === undefined ? undefined : `their ${service.its}`;
  const beside = [
    ...(before.length === 0
      ? []
      : [
          `The same for ${namesOf(before)} shows there already, and is for this as well.`,
        ]),
    ...searchlessSays([...cards, ...before], service),
  ];
  const what = its === undefined ? `use ${apps}` : `read ${its}`;
  const why: Partial<Record<State, string>> = {
    ended: `The sign-in to ${apps} ended. Right under your answer they can sign in again.`,
    closed: `${apps} is connected, but you may use no tool there${its === undefined ? "" : ` that lists ${its}`}. Right under your answer they can open its page and allow one, unless the app has none or the organization turned it off.`,
    new:
      cards.length === 1
        ? `You can't ${what}${its === undefined ? "" : ` in ${apps}`} yet. Right under your answer they can connect it.`
        : `You can't ${what} yet. Right under your answer they choose their app for it, so don't ask which, and connect it.`,
    hidden: `${apps} is hidden in the catalog, so nobody can connect it now. Its page can be opened right under your answer.`,
    admin: `You can't use ${apps} here, and only an admin can change that: connect it, open the company's connection to them, or sign in to it again. Its page can be opened right under your answer.`,
  };
  return [why[state] ?? "", ...beside].join(" ");
};

/**
 * What the model is told where nothing has to be connected: asked to connect
 * it alone, it reads none.
 */
const readySays = (
  state: State,
  { stands, beside, service }: Found
): string => {
  const its = service === undefined ? "it" : `their ${service.its}`;
  if (state === "unlisted") {
    return `${namesOf(stands)} is connected, but no tool there lists ${its}. What is in it comes into the Brain in time: look there for what they mean, and ask them to add it here where you don't find it. Promise no search in the app itself, and don't ask them to connect anything.`;
  }
  const through = stands
    .flatMap((each) => each.through)
    .map(({ name, connection, tools, reads }) =>
      [
        `${JSON.stringify(name)} (${connection})`,
        ...(tools.length === 0 ? [] : [` by ${tools.join(" or ")}`]),
        ...(reads ? [] : [", which you may change but not read"]),
      ].join("")
    )
    .join(", ");
  const use =
    "Use it with the connections tools where they want something done with it: don't ask them to paste it here. Where they only asked to connect it, say that it is: that alone is no reason to read it.";
  const only =
    "Say nothing of what is in it before a tool gave you some, and promise no more than the tool's own description does.";
  return state === "unsure"
    ? `Connected, but not known to read ${its}: ${through}. Look for a tool there that does, by its own description. Where there is one: ${use} Where there is none, ${noneSays(its, beside)}. ${only}`
    : `What is already connected for it: ${through}. ${use} ${only}`;
};

/** The card that offers `stands`; none for none. */
const cardOf = (stands: readonly Stand[]): ChatConnectionProposal | null => {
  const [card, ...others] = stands.map(
    ({ entry, state, able, signsIn }): ConnectApp => ({
      kind: "connect_app",
      source: entry.source,
      id: entry.id,
      name: entry.name,
      offered: entry.offered,
      connected: state === "closed",
      canConnect: able,
      ...(signsIn ? { signsIn } : {}),
    })
  );
  if (card === undefined || others.length === 0) {
    return card ?? null;
  }
  return { kind: "connect_one_of", apps: [card, ...others] };
};

/**
 * Web-chat tool that shows what connects an app, or a person's mail, calendar
 * or files, on a card that signs them in, or links straight to its connector
 * page: one for the app they named, or for each suite that has the service,
 * and none where it can be used already. Made once for a turn, which shows
 * each app once, asked by a routine or not (`byRoutine`). The model hears of
 * no card: told of one, it describes it to them.
 */
export const proposeConnectAppTool = (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  byRoutine: boolean
) => {
  /** The apps this turn shows a card of, and the services it does so for. */
  const shown = new Set<string>();

  /** What they have now; null where that can't be read. Refused for who is no member. */
  const look = async (): Promise<Known | null> => {
    try {
      const member = await memberOf(env, scope.personId);
      if (member === null) {
        throw permissionErrors.create("permission.person_inactive");
      }
      const [entries, access] = await Promise.all([
        entriesFor(env, member),
        reachableTools(env, scope),
      ]);
      return { member, entries, access };
    } catch (error) {
      if (permissionErrors.codeOf(error) !== undefined) {
        throw error;
      }
      log.warn("chat.apps_unread", errorFields(error));
      return null;
    }
  };

  /** Those of `stands` this turn shows none of yet, which it shows from now on. */
  const toShow = ({ stands, service }: Found, asked: Need): Stand[] => {
    // Shown for a service already, no other app for it shows unless they name it.
    const left =
      asked.app === null && shown.has(asked.service)
        ? []
        : stands.filter(({ entry }) => !shown.has(keyOf(entry)));
    // An app they named may be for something else than it was asked for.
    if (
      service !== undefined &&
      stands.some(({ entry }) => isFor(service, entry))
    ) {
      shown.add(asked.service);
    }
    for (const { entry } of left) {
      shown.add(keyOf(entry));
    }
    return left;
  };

  /** The card for what they need, and what the model is told of it. */
  const offer = async (
    need: Need
  ): Promise<{ text: string; details: ChatConnectionProposal | null }> => {
    if (need.service === "other" && need.app === null) {
      throw new Error("Not done: name the `app` where `service` is `other`.");
    }
    const known = await look();
    if (known === null) {
      return { text: unread, details: null };
    }
    const found = find(known, need);
    const { service, stands, unknown } = found;
    if (unknown !== undefined) {
      throw new Error(unknownSays(unknown, known.member));
    }
    const [first] = stands;
    if (first === undefined) {
      return {
        text: `Nothing for their ${service?.its ?? "work"} can be connected here now, so you can't read it. ${unable} Offer no other app as if it were theirs.`,
        details: null,
      };
    }
    const { state } = first;
    if (ready.has(state)) {
      return { text: readySays(state, found), details: null };
    }
    const before = stands.filter(({ entry }) => shown.has(keyOf(entry)));
    const cards = toShow(found, need);
    // Of any other there is a page to open, and nothing to press on it.
    const { shows, what } = steps[state] ?? { shows: "Its page", what: null };
    return {
      text: [
        ...(cards.length === 0
          ? [
              `${shows} shows under your answer already.`,
              ...searchlessSays(before, service),
            ]
          : [cardSays(state, cards, before, service)]),
        what === null
          ? unable
          : asksThem(
              what,
              !byRoutine && stands.every(({ signsIn }) => signsIn)
            ),
      ].join(" "),
      details: cardOf(cards),
    };
  };

  return defineTool<typeof needSchema, ChatConnectionProposal | null>({
    name: proposeConnectAppName,
    callers: ["model"],
    outputLimits: resultLimits,
    description:
      "Shows the person, right under your answer, what connects an app or signs them in to it again: without it they have nothing to press. Where it is connected already, it says so and shows nothing. Call it before you write a word to them, and answer once, by what it says.",
    parameters: needSchema,
    execute: async (asked) => {
      const { text, details } = await offer(asked);
      return { output: [{ type: "text" as const, text }], details };
    },
  });
};
