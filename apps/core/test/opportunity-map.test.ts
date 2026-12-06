import { actorOf } from "@grasp-os/shared/audit";
import type { Roster } from "@grasp-os/shared/onboarding";
import { eurosPerYear, mapHours } from "@grasp-os/shared/opportunity-map";
import type { OpportunityMapResult } from "@grasp-os/shared/opportunity-map";
import type { Identity } from "@grasp-os/shared/rpc";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import deckFixture from "../../admin/test/opportunity-deck.fixture.json";
import {
  deckSourcesFor,
  makeOpportunityDeck,
} from "../src/onboarding/opportunity-deck.ts";
import type { DeckOutcome } from "../src/onboarding/opportunity-deck.ts";
import {
  mapInputOf,
  writeOpportunityMap,
} from "../src/onboarding/opportunity-map.ts";
import { onboardingStore } from "../src/onboarding/store.ts";
import { platformAi } from "../src/platform-ai.ts";
import { setObjectEnv } from "./agent-chat.ts";
import { erasuresFailing } from "./brain-erasures-failing.ts";
import { platformMistralKey, platformOpenAiKey } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  aloneInTheStore,
  answering,
  noRegionsOwed,
  onLink,
  runAlarmNow,
  noAlarmLeft,
} from "./interview-link.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import {
  agree,
  anonymous,
  eightTeam,
  fact,
  fiveToldReply,
  intake,
  mapped,
  openLink,
  zendeskClaim,
} from "./onboarding-team.ts";
import type { FakeClaim, Ids } from "./onboarding-team.ts";
import { auditedDuring, outcome, signedInApi, uniqueWord } from "./sign-in.ts";

// The opportunity map (src/onboarding/opportunity-map.ts): the audit's
// report Grasp's staff ask for, written on Grasp's key from what the
// company already reads of its interviews. The model provider behind
// connect is the outside system (test/model-provider.ts). The ways it can
// fail, tried here (who may ask for it is the admin deck route's,
// test/admin-deck.test.ts):
//
// - It running on the company's own key or models, or unaudited.
// - The model shown what the company doesn't read: a name from the staff
//   list, anyone's interview, an opportunity an admin dismissed, or a
//   claim that stopped standing when someone behind it withdrew.
// - A failing model taken for a map.
// - A draft that keeps naming someone shown to staff.

const idp = mockIdp();

/** Everyone on the team's staff list, by full name and by surname. */
const staffListNames = [
  "Lea Lind",
  "Max Mol",
  "Mia Moor",
  "Mo Mertens",
  "Noor Nijs",
  "Pim Peeters",
  "Rik Rooms",
  "Sam Smit",
  "Ada Aerts",
  "Lind",
  "Moor",
  "Mertens",
  "Nijs",
  "Peeters",
  "Rooms",
  "Smit",
  "Aerts",
];

/** The fact behind the invoices' claim, as five people said it. */
const invoicesSaid = "Invoices sit in Exact.";

/** The team's claim that invoices sit in Exact: Max, Mia, Mo, Rik and Sam make it. */
const invoicesClaim: FakeClaim = {
  kind: "tool",
  text: "The team keeps its invoices in Exact.",
  cites: [invoicesSaid],
};

/**
 * Lea's team through the onboarding: what each told and agreed to, its
 * tickets drawn and its claims given to the Brain, and the kickoff in.
 * Lea says `heard` in her interview, and Mia wishes for it: words of
 * their interviews alone.
 */
const auditedTeam = async (heard: string): Promise<Ids> => {
  // Eight tell their own work: one withdrawing leaves seven, so what the
  // rest told still shows.
  const ids = await eightTeam();
  await mapped(ids, {
    lines: [
      { from: "stephen", text: "What does your team do all week?" },
      { from: "person", text: `Mostly ${heard}, honestly.`, typed: true },
    ],
  });
  await agree(ids.max, [
    fact("m1", "step", "Opens the ticket in Zendesk."),
    fact("m2", "system", "Tickets arrive in Zendesk."),
    fact("m3", "handoff", "Max hands billing questions to Noor."),
    fact("m4", "system", invoicesSaid),
  ]);
  await agree(ids.mia, [
    fact("i1", "system", "Tickets arrive in Zendesk."),
    fact("i2", "wish", `Would like ${heard} filled in for them.`),
    fact("i3", "system", invoicesSaid),
  ]);
  await agree(ids.mo, [
    fact("o1", "wait", "A ticket waits days for the customer's reply."),
    fact("o2", "system", "New tickets come in through Zendesk."),
    fact("o3", "system", invoicesSaid),
  ]);
  await agree(ids.noor, [
    fact("n1", "step", "Reads the ticket first."),
    fact("n2", "system", "Zendesk is where the tickets land."),
  ]);
  await agree(ids.pim, [
    fact("p1", "step", "Tags the ticket."),
    fact("p2", "system", "Tickets arrive in Zendesk."),
  ]);
  await agree(ids.rik, [
    fact("r1", "step", "Checks the queue at noon."),
    fact("r2", "system", invoicesSaid),
  ]);
  await agree(ids.sam, [
    fact("s1", "step", "Answers the phone."),
    fact("s2", "system", invoicesSaid),
  ]);
  await agree(ids.ada, [fact("a1", "step", "Closes the day's tickets.")]);
  const store = onboardingStore(env);
  await answering([fiveToldReply(ids)], async () => await store.drawNext());
  const { gave } = await intake(ids, [zendeskClaim, invoicesClaim]);
  if (gave !== `brain:${ids.team}`) {
    throw new Error("The team's intake was never given.");
  }
  await store.saveKickoff(
    {
      transcript:
        "Anna (COO): Our support team loses its week to tickets. We want that time back this year.",
      fileName: null,
      reading: {
        fields: {
          goals: {
            text: "Win back the time support spends on tickets.",
            quote: "We want that time back this year.",
          },
        },
        ask: {},
        teams: [],
      },
    },
    { type: "system" },
    await store.purgeMark()
  );
  return ids;
};

/** The opportunities the company's admin reads, by their ids on the map, with whether one is dismissed. */
const opportunitiesOf = async () => {
  const { api } = await signedInApi(idp, "admin");
  const listed = await api.opportunities.list();
  return {
    api,
    listed: listed.map(({ routine, name, evidence, dismissed }) => ({
      id: `opportunity:${routine}`,
      routine,
      name,
      evidence,
      dismissed,
    })),
  };
};

/** Grasp's staff member, as the deck's maker has them (src/onboarding/opportunity-deck.ts). */
const staff: Identity = {
  userId: "console:staff@grasp.test",
  email: "staff@grasp.test",
  name: "staff@grasp.test",
  role: "admin",
  teams: [],
  staff: true,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/** The map written for Grasp's staff, as the deck's maker writes it. */
const mapForStaff = async (): Promise<OpportunityMapResult> => {
  const input = await mapInputOf(env, staff);
  return typeof input === "string"
    ? { status: "too_early", reason: input }
    : await writeOpportunityMap(env, input, actorOf(staff));
};

/** Which of the map's three callers a request is, by the instructions it was sent with. */
const callerOf = (
  request: SentRequest
): "analyst" | "writer" | "reviewer" | "other" => {
  const text = JSON.stringify(request.body) ?? "";
  if (text.includes("You are the analyst")) {
    return "analyst";
  }
  if (text.includes("You are a senior partner")) {
    return "writer";
  }
  return text.includes("You are the partner who signs off")
    ? "reviewer"
    : "other";
};

const answered = (value: unknown): ProviderReply => ({
  text: JSON.stringify(value),
  inputTokens: 2000,
  outputTokens: 400,
});

/** The analyst's themes: every opportunity on the map in one, low effort. */
const analysisOf = (opportunities: readonly string[]): ProviderReply =>
  answered({
    themes: [
      {
        title: "Tickets",
        claim: "Support's week goes to tickets, which leadership wants back.",
        opportunities,
      },
    ],
    efforts: opportunities.map((opportunity) => ({
      opportunity,
      effort: "low",
    })),
  });

/** A one-slide deck resting on `opportunity`, its summary saying `point`. */
const draftOf = (opportunity: string, point: string): ProviderReply =>
  answered({
    headline: "Tickets are where support's week goes.",
    slides: [
      {
        kind: "summary",
        title: "Tickets are where support's week goes.",
        points: [{ text: point, sources: [opportunity] }],
        quotes: [{ text: "We want that time back", from: "kickoff" }],
      },
    ],
  });

const passes: ProviderReply = answered({ pass: true, notes: [] });

/**
 * The map as Grasp's staff ask for it while the model answers each of its
 * callers as `reply` says: the result (or the refusal's code), every
 * request that reached a provider, and the audit events of core.
 */
const mapWith = async (
  reply: (
    caller: ReturnType<typeof callerOf>,
    requests: readonly SentRequest[]
  ) => ProviderReply | undefined | Promise<ProviderReply | undefined>,
  ask: () => Promise<OpportunityMapResult>
) => {
  let done = false;
  const fake = await answeringProvider(
    async (requests) => {
      const last = requests.at(-1);
      return done || last === undefined
        ? undefined
        : await reply(callerOf(last), requests);
    },
    { platformKeys: [platformMistralKey, platformOpenAiKey] }
  );
  const settled: { result: OpportunityMapResult | string } = { result: "" };
  try {
    const events = await auditedDuring(async () => {
      const asked = ask();
      const code = await outcome(asked);
      settled.result = code === "ok" ? await asked : code;
    });
    return { result: settled.result, requests: fake.requests, events };
  } finally {
    done = true;
  }
};

describe("the opportunity map", { timeout: 180_000 }, () => {
  beforeEach(aloneInTheStore);
  afterEach(noAlarmLeft);

  it("is written for staff on Grasp's key and audited as theirs, shown no one's name, no interview and no dismissed opportunity", async () => {
    const heard = uniqueWord();
    const ids = await auditedTeam(heard);
    const { api, listed } = await opportunitiesOf();
    const shown = listed.map(({ id }) => id);
    const writes = (caller: ReturnType<typeof callerOf>) => {
      if (caller === "analyst") {
        return analysisOf(shown);
      }
      if (caller === "writer") {
        return draftOf(shown[0] ?? "", "Handling tickets takes the most.");
      }
      return caller === "reviewer" ? passes : undefined;
    };
    const { result, requests, events } = await mapWith(writes, mapForStaff);
    // The company's admin dismisses every opportunity: none of them is
    // the model's to read any more.
    for (const { routine, evidence } of listed) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as an admin dismisses them
      await api.opportunities.dismiss({ routine, evidence });
    }
    const dismissed = await mapWith(writes, mapForStaff);
    const prompt = JSON.stringify(requests.map(({ body }) => body));
    const calls = events.filter(({ action }) => action === "model.call");
    expect({
      dismissed: {
        result: dismissed.result,
        asked: dismissed.requests.length,
      },
      status: typeof result === "string" ? result : result.status,
      callers: requests.map(callerOf),
      models: requests.map(({ body }) =>
        typeof body === "object" && body !== null && "model" in body
          ? body.model
          : null
      ),
      keys: requests.map(({ headers }) => headers.get("authorization")),
      audited: calls.map(({ actor, detail }) => ({
        actor: actor.type,
        purpose: detail?.purpose,
        credential: detail?.credential,
        outcome: detail?.outcome,
      })),
      shown: {
        names: staffListNames.filter((name) => prompt.includes(name)),
        // People's ids on the staff list; the team's own is the map's to name.
        ids: Object.entries(ids)
          .filter(([key, id]) => key !== "team" && prompt.includes(id))
          .map(([key]) => key),
        interview: [heard, "billing", "customer's reply"].filter((words) =>
          prompt.includes(words)
        ),
        opportunities:
          shown.length > 0 && shown.every((id) => prompt.includes(id)),
        claim: prompt.includes(zendeskClaim.text),
      },
    }).toStrictEqual({
      dismissed: {
        result: { status: "too_early", reason: "no_opportunities" },
        asked: 0,
      },
      status: "ready",
      callers: ["analyst", "writer", "reviewer"],
      models: Array.from({ length: 3 }, () =>
        platformAi.opportunityMap.model.slice("openai/".length)
      ),
      keys: Array.from({ length: 3 }, () => `Bearer ${platformOpenAiKey}`),
      audited: Array.from({ length: 3 }, () => ({
        actor: "staff",
        purpose: "onboarding.opportunity_map",
        credential: "platform",
        outcome: "answered",
      })),
      shown: {
        names: [],
        ids: [],
        interview: [],
        opportunities: true,
        claim: true,
      },
    });
  });

  it("puts the deck together on Grasp's key alone, its drawings' words too, whatever the company chose", async () => {
    await auditedTeam(uniqueWord());
    const { listed } = await opportunitiesOf();
    const shown = listed.map(({ id }) => id);
    const { requests } = await mapWith(
      (caller) => {
        if (caller === "analyst") {
          return analysisOf(shown);
        }
        if (caller === "writer") {
          return draftOf(shown[0] ?? "", "Handling tickets takes the most.");
        }
        // The drawings' words: refused, which is enough to see where they went.
        return caller === "reviewer"
          ? passes
          : { status: 400, errorType: "invalid_request_error" };
      },
      async () => {
        await makeOpportunityDeck(env, staff, actorOf(staff), "Acme");
        return { status: "too_early", reason: "no_kickoff" };
      }
    );
    const drawings = requests.filter(
      (request) => callerOf(request) === "other"
    );
    expect({
      asked: drawings.length > 0,
      models: [
        ...new Set(
          drawings.map(({ body }) =>
            typeof body === "object" && body !== null && "model" in body
              ? body.model
              : null
          )
        ),
      ],
      keys: [
        ...new Set(drawings.map(({ headers }) => headers.get("authorization"))),
      ],
    }).toStrictEqual({
      asked: true,
      models: [platformAi.opportunityMap.model.slice("openai/".length)],
      keys: [`Bearer ${platformOpenAiKey}`],
    });
  });

  it("gives staff the model's failure, never a map, and asks nothing more", async () => {
    await auditedTeam(uniqueWord());
    const { result, requests, events } = await mapWith(
      () => ({ status: 400, errorType: "invalid_request_error" }),
      mapForStaff
    );
    expect({
      result,
      callers: requests.map(callerOf),
      audited: events
        .filter(({ action }) => action === "model.call")
        .map(({ actor, detail }) => [actor.type, detail?.outcome]),
    }).toStrictEqual({
      result: "model.request_refused",
      callers: ["analyst"],
      audited: [["staff", "failed"]],
    });
  });

  it("holds back a draft that still names someone on the staff list after the last round, saying where and never the name", async () => {
    await auditedTeam(uniqueWord());
    const { listed } = await opportunitiesOf();
    const shown = listed.map(({ id }) => id);
    const { result, requests } = await mapWith((caller) => {
      if (caller === "analyst") {
        return analysisOf(shown);
      }
      if (caller === "writer") {
        return draftOf(shown[0] ?? "", "Max Mol handles the most tickets.");
      }
      // A reviewer who would pass it: the checks in code hold it back.
      return caller === "reviewer" ? passes : undefined;
    }, mapForStaff);
    expect({
      result,
      named: JSON.stringify(result).includes("Max"),
      callers: requests.map(callerOf),
    }).toStrictEqual({
      result: {
        status: "blocked",
        problems: ["slide 1 (summary) names someone on the staff list."],
        rounds: 3,
      },
      named: false,
      callers: [
        "analyst",
        "writer",
        "reviewer",
        "writer",
        "reviewer",
        "writer",
        "reviewer",
      ],
    });
  });

  it("leaves out a claim that fell when someone behind it withdrew, though it waits in the store for its erasure", async () => {
    const ids = await auditedTeam(uniqueWord());
    // Rik is one of the five behind the invoices' claim: withdrawing, he
    // takes it down at once, and the team's drawing with it until the
    // tickets are drawn and taken in again without him. The Brain's
    // erasures fail, so the claim stays in the store, owed its erasure
    // until core's clock runs.
    const restore = await setObjectEnv(onboardingStore(env), {
      BRAIN_STORE: erasuresFailing().BRAIN_STORE,
    });
    try {
      await onLink(
        { action: "withdraw", ...(await openLink(ids.rik)) },
        erasuresFailing()
      );
    } finally {
      await restore();
    }
    const standing = await onboardingStore(env).standingClaims();
    const fell = !standing.some(({ text }) => text === invoicesClaim.text);
    await answering(
      [fiveToldReply(ids)],
      async () => await onboardingStore(env).drawNext()
    );
    await intake(ids, [zendeskClaim]);
    const owed = await runInDurableObject(
      onboardingStore(env),
      (_instance, state) =>
        state.storage.sql
          .exec<{ erase: number }>(
            "SELECT erase FROM brain_claims WHERE text = ?",
            invoicesClaim.text
          )
          .toArray()
          .map(({ erase }) => erase)
    );
    const { listed } = await opportunitiesOf();
    const shown = listed.map(({ id }) => id);
    const { result, requests } = await mapWith((caller) => {
      if (caller === "analyst") {
        return analysisOf(shown);
      }
      if (caller === "writer") {
        return draftOf(shown[0] ?? "", "Handling tickets takes the most.");
      }
      return caller === "reviewer" ? passes : undefined;
    }, mapForStaff);
    const prompt = JSON.stringify(requests.map(({ body }) => body));
    expect({
      fell,
      owed,
      status: typeof result === "string" ? result : result.status,
      withdrawn: [invoicesClaim.text, invoicesSaid].filter((words) =>
        prompt.includes(words)
      ),
      standing: prompt.includes(zendeskClaim.text),
    }).toStrictEqual({
      fell: true,
      owed: [1],
      status: "ready",
      withdrawn: [],
      standing: true,
    });
  });
});

/** What the map's callers and the deck's drawing words answer: a deck put together, its drawings in their own words. */
const deckReplies =
  (shown: readonly string[]) =>
  (
    caller: ReturnType<typeof callerOf>,
    requests: readonly SentRequest[]
  ): ProviderReply | undefined => {
    if (caller === "analyst") {
      return analysisOf(shown);
    }
    if (caller === "writer") {
      return draftOf(shown[0] ?? "", "Handling tickets takes the most.");
    }
    if (caller === "reviewer") {
      return passes;
    }
    const asked = JSON.stringify(requests.at(-1)?.body) ?? "";
    return answered(
      asked.includes("You label stops") ? { runs: [] } : { processes: [] }
    );
  };

/** Whether a request is one of the map's or the deck's, by its instructions. */
const ofTheDeck = (request: SentRequest): boolean =>
  callerOf(request) !== "other" ||
  /You label|short label/u.test(JSON.stringify(request.body) ?? "");

/** Puts `value` under the onboarding's KV `key`, as a stored ask or count is. */
const keptAs = async (key: string, value: unknown): Promise<void> => {
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.kv.put(key, value);
  });
};

/** The day the tests ask for decks on, with none asked yet that day: never today, which may turn over mid-test. */
const askDay = "2026-01-06";

/** Asks for the deck as the staff member, on `askDay` with none asked before that day. */
const deckAsked = async (): Promise<void> => {
  await keptAs("opportunity_deck_asks", { day: askDay, count: 0 });
  await onboardingStore(env).askDeck(
    staff.email,
    actorOf(staff),
    `${askDay}T09:00:00.000Z`
  );
};

/** Keeps a deck as made from what a deck would be made from now. */
const keptCurrent = async (): Promise<void> => {
  await keptAs("opportunity_deck", deckFixture);
  await keptAs(
    "opportunity_deck_sources",
    await deckSourcesFor(env, staff.email)
  );
};

/** Whether the deck kept is shown, read as the admin reads it (src/admin-deck.ts). */
const shown = async (): Promise<boolean> => {
  const { deck } = await onboardingStore(env).deckView(
    await deckSourcesFor(env, staff.email)
  );
  return deck !== null;
};

/** Whether the onboarding's storage holds a deck, read or not. */
const deckStored = async (): Promise<boolean> =>
  await runInDurableObject(
    onboardingStore(env),
    (_instance, state) =>
      state.storage.kv.get("opportunity_deck") !== undefined ||
      state.storage.kv.get("opportunity_deck_sources") !== undefined
  );

/** The kickoff replaced with another conversation. */
const kickoffReplaced = async (): Promise<void> => {
  const store = onboardingStore(env);
  await store.saveKickoff(
    {
      transcript: "Anna (COO): We start over with finance first.",
      fileName: null,
      reading: { fields: {}, ask: {}, teams: [] },
    },
    { type: "system" },
    await store.purgeMark()
  );
};

/** The list saved with `people` changed as `change` says, and `teams` added. */
const listSaved = async (
  change: (people: Roster["people"]) => Roster["people"],
  teams: Roster["teams"] = []
): Promise<void> => {
  const store = onboardingStore(env);
  const { roster } = await store.view();
  if (roster === null) {
    throw new Error("The team has no list.");
  }
  await store.saveRoster(
    { teams: [...roster.teams, ...teams], people: change(roster.people) },
    { type: "system" }
  );
};

/** A Billing team, for `ids`'s team's people to move to. */
const billingOf = (ids: Ids): Roster["teams"][number] => ({
  id: `${ids.team}-billing`,
  name: "Billing",
  lead: null,
  does: "",
  off: false,
});

/** Max takes back the fact behind the invoices' claim. */
const factTakenBack = async (ids: Ids): Promise<void> => {
  await agree(
    ids.max,
    [
      fact("m1", "step", "Opens the ticket in Zendesk."),
      fact("m2", "system", "Tickets arrive in Zendesk."),
      fact("m3", "handoff", "Max hands billing questions to Noor."),
    ],
    1
  );
};

/** Mia leaves the fact behind the invoices' claim only counted anonymously. */
const factLeftAnonymous = async (ids: Ids): Promise<void> => {
  await agree(
    ids.mia,
    [
      fact("i1", "system", "Tickets arrive in Zendesk."),
      fact("i2", "wish", "Would like it filled in for them."),
      anonymous(fact("i3", "system", invoicesSaid)),
    ],
    1
  );
};

/**
 * Everything a deck rests on that may change after it was made, each as it
 * changes. A fact taken back or left anonymous takes the deck from storage
 * at once (`deckErasures`).
 */
const deckChanges: { what: string; change: (ids: Ids) => Promise<void> }[] = [
  {
    what: "a piece of work is drawn again",
    change: async (ids) => {
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "system", invoicesSaid),
          fact("r3", "step", "Closes the ticket once answered."),
        ],
        1
      );
      await answering(
        [fiveToldReply(ids, "Close the ticket.")],
        async () => await onboardingStore(env).drawNext()
      );
    },
  },
  {
    what: "a claim is no longer made",
    change: async (ids) => {
      await agree(
        ids.rik,
        [
          fact("r1", "step", "Checks the queue at noon."),
          fact("r2", "system", invoicesSaid),
          fact("r3", "step", "Closes the ticket once answered."),
        ],
        1
      );
      await answering(
        [fiveToldReply(ids)],
        async () => await onboardingStore(env).drawNext()
      );
      await intake(ids, [zendeskClaim]);
    },
  },
  {
    what: "a team falls under five",
    change: async (ids) => {
      const moving = new Set([ids.noor, ids.pim, ids.rik, ids.sam, ids.ada]);
      await listSaved(
        (people) =>
          people.map((person) =>
            moving.has(person.id)
              ? { ...person, team: billingOf(ids).id }
              : person
          ),
        [billingOf(ids)]
      );
    },
  },
  {
    what: "someone moves to another team",
    change: async (ids) => {
      await listSaved(
        (people) =>
          people.map((person) =>
            person.id === ids.ada
              ? { ...person, team: billingOf(ids).id }
              : person
          ),
        [billingOf(ids)]
      );
    },
  },
  {
    what: "a name is added to the list",
    change: async (ids) => {
      await listSaved((people) => [
        ...people,
        {
          id: `joris-${ids.team}`,
          name: "Joris Janssens",
          email: "",
          team: ids.team,
          title: "",
          away: false,
        },
      ]);
    },
  },
  {
    what: "someone's name changes",
    change: async (ids) => {
      await listSaved((people) =>
        people.map((person) =>
          person.id === ids.ada ? { ...person, name: "Ada Lovelace" } : person
        )
      );
    },
  },
  { what: "the kickoff is replaced", change: kickoffReplaced },
  {
    what: "the company's admin dismisses an opportunity",
    change: async () => {
      const { api, listed } = await opportunitiesOf();
      const [first] = listed;
      if (first === undefined) {
        throw new Error("The team has no opportunity.");
      }
      await api.opportunities.dismiss({
        routine: first.routine,
        evidence: first.evidence,
      });
    },
  },
];

/** What erases what a deck may hold: each takes the deck from storage at once, read or not. */
const deckErasures: { what: string; erase: (ids: Ids) => Promise<void> }[] = [
  { what: "someone takes back a fact", erase: factTakenBack },
  {
    what: "someone leaves a fact only counted anonymously",
    erase: factLeftAnonymous,
  },
  {
    what: "someone withdraws",
    erase: async (ids) => {
      await onLink({ action: "withdraw", ...(await openLink(ids.rik)) });
    },
  },
  {
    what: "someone deletes their interview",
    erase: async (ids) => {
      await onLink({ action: "delete", ...(await openLink(ids.rik)) });
    },
  },
  {
    what: "the kickoff is deleted",
    erase: async () => {
      await onboardingStore(env).deleteKickoff({ type: "system" });
    },
  },
  {
    what: "the teams are erased from the Brain",
    erase: async () => {
      await onboardingStore(env).eraseTeamsFromBrain({ type: "system" });
    },
  },
];

describe(
  "the opportunity deck in the onboarding's alarm",
  { timeout: 180_000 },
  () => {
    beforeEach(aloneInTheStore);
    afterEach(noAlarmLeft);

    it("puts the deck asked for together once and keeps it", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const store = onboardingStore(env);
      const { requests } = await mapWith(
        deckReplies(listed.map(({ id }) => id)),
        async () => {
          await deckAsked();
          // As the alarm puts it together (held in these tests: `aloneInTheStore`).
          await store.deckNext();
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      const view = await store.deckView();
      expect({
        made: view.deck !== null,
        making: view.making,
        heldBack: view.heldBack,
        asked: requests.some(ofTheDeck),
      }).toStrictEqual({
        made: true,
        making: null,
        heldBack: null,
        asked: true,
      });
    });

    it("puts a deck asked for together on the next alarm, a minute on, when a step before it took the alarm's time for model work", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const store = onboardingStore(env);
      // So the alarm owes nothing else.
      await noRegionsOwed();
      const after: { left: boolean; armedIn: number | null } = {
        left: false,
        armedIn: null,
      };
      const { requests } = await mapWith(
        deckReplies(listed.map(({ id }) => id)),
        async () => {
          await deckAsked();
          ({ armedIn: after.armedIn } = await runAlarmNow({
            slow: "forget_lines",
          }));
          const left = await store.deckView();
          after.left = left.making !== null && left.deck === null;
          await runAlarmNow();
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      const view = await store.deckView();
      expect({
        left: after.left,
        // Never at once, as then a slow step before it ran again and again.
        aMinuteOn:
          after.armedIn !== null &&
          after.armedIn > 1000 &&
          after.armedIn <= 60_000,
        made: view.deck !== null,
        asked: requests.some(ofTheDeck),
      }).toStrictEqual({
        left: true,
        aMinuteOn: true,
        made: true,
        asked: true,
      });
    });

    it("keeps all the map wrote and checked in the deck: its headline, its themes and every slide whole", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const store = onboardingStore(env);
      await mapWith(deckReplies(listed.map(({ id }) => id)), async () => {
        await deckAsked();
        await store.deckNext();
        return { status: "too_early", reason: "no_kickoff" };
      });
      const { deck } = await store.deckView();
      expect({
        headline: deck?.headline,
        themes: deck?.themes.map(({ title, claim }) => ({ title, claim })),
        report: deck?.report,
      }).toStrictEqual({
        headline: "Tickets are where support's week goes.",
        themes: [
          {
            title: "Tickets",
            claim:
              "Support's week goes to tickets, which leadership wants back.",
          },
        ],
        report: [
          {
            kind: "summary",
            title: "Tickets are where support's week goes.",
            points: ["Handling tickets takes the most."],
            quotes: ["We want that time back"],
          },
        ],
      });
    });

    it("leaves a kickoff quote that names someone out of the deck, and so out of its file, keeping one that names no one", async () => {
      await auditedTeam(uniqueWord());
      const store = onboardingStore(env);
      await store.saveKickoff(
        {
          transcript:
            "Anna (COO): Lea Lind loses her week to tickets. We want that time back.",
          fileName: null,
          reading: { fields: {}, ask: {}, teams: [] },
        },
        { type: "system" },
        await store.purgeMark()
      );
      const { listed } = await opportunitiesOf();
      const ids = listed.map(({ id }) => id);
      const replies = deckReplies(ids);
      await mapWith(
        (caller, requests) =>
          caller === "writer"
            ? answered({
                headline: "Tickets are where support's week goes.",
                slides: [
                  {
                    kind: "asked",
                    title: "Leadership wants the week back.",
                    points: [
                      {
                        text: "Handling tickets takes the most.",
                        sources: [ids[0] ?? ""],
                      },
                    ],
                    quotes: [
                      {
                        text: "Lea Lind loses her week to tickets",
                        from: "kickoff",
                      },
                      { text: "We want that time back", from: "kickoff" },
                    ],
                  },
                ],
              })
            : replies(caller, requests),
        async () => {
          await deckAsked();
          await store.deckNext();
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      const { deck } = await store.deckView();
      expect({
        quotes: deck?.report.flatMap(({ quotes }) => quotes),
        named: JSON.stringify(deck).includes("Lea Lind"),
      }).toStrictEqual({ quotes: ["We want that time back"], named: false });
    });

    it("sizes each piece of work on the deck and the map alike: its euros from its hours as they are, and its range between people's counts", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const { api } = await signedInApi(idp, "admin");
      const all = await api.opportunities.list();
      const opportunity = all.find(({ hoursPerWeek }) => hoursPerWeek !== null);
      const input = await mapInputOf(env, staff);
      const outcomes: DeckOutcome[] = [];
      await mapWith(deckReplies(listed.map(({ id }) => id)), async () => {
        outcomes.push(
          await makeOpportunityDeck(env, staff, actorOf(staff), "Acme")
        );
        return { status: "too_early", reason: "no_kickoff" };
      });
      const [made] = outcomes;
      const hours = opportunity?.hoursPerWeek ?? 0;
      const range = opportunity?.casesRange;
      const cases = opportunity?.casesPerWeek ?? 1;
      const deck = made !== undefined && "deck" in made ? made.deck : null;
      const between =
        range?.between === "people"
          ? {
              low: (hours * range.low) / cases,
              high: (hours * range.high) / cases,
            }
          : null;
      const sized = all
        .filter(({ dismissed }) => !dismissed)
        .reduce((sum, each) => sum + (each.hoursPerWeek ?? 0), 0);
      expect({
        euros: deck?.processes[0]?.euros,
        // The whole of it as the map says it: from the hours as they are.
        total: deck?.total,
        // The deck's range as the map writes hours.
        deckRange: deck?.processes[0]?.range,
        range:
          typeof input === "string"
            ? input
            : input.opportunities.find(
                ({ id }) => id === `opportunity:${opportunity?.routine}`
              )?.hoursRange,
      }).toStrictEqual({
        euros: eurosPerYear(hours),
        total: { hours: mapHours(sized), euros: eurosPerYear(sized) },
        deckRange:
          between === null
            ? null
            : [mapHours(between.low), mapHours(between.high)],
        range: between,
      });
    });

    it("holds back a deck whose drawings' words name someone on the staff list, saying where and never the name", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const map = deckReplies(listed.map(({ id }) => id));
      const outcomes: DeckOutcome[] = [];
      await mapWith(
        (caller, requests) => {
          const asked = JSON.stringify(requests.at(-1)?.body) ?? "";
          const id = /opportunity:[\w-]+/u.exec(asked)?.[0];
          // The drawings' words: a trigger that names Max.
          return caller === "other" && !asked.includes("You label stops")
            ? answered({
                processes: [
                  {
                    id,
                    trigger: "Max Mol forwards the ticket",
                    own: null,
                    steps: [],
                    waits: [],
                    exceptions: [],
                    phases: [],
                  },
                ],
              })
            : map(caller, requests);
        },
        async () => {
          outcomes.push(
            await makeOpportunityDeck(env, staff, actorOf(staff), "Acme")
          );
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      const [made] = outcomes;
      const { api } = await signedInApi(idp, "admin");
      const [first] = await api.opportunities.list();
      const title = first?.local ?? first?.name ?? "";
      expect({
        heldBack:
          made !== undefined && "heldBack" in made ? made.heldBack : made,
        named: JSON.stringify(made).includes("Max"),
      }).toStrictEqual({
        heldBack: [
          `process 1 (${JSON.stringify(title)}), what starts it names someone on the staff list.`,
        ],
        named: false,
      });
    });

    it("holds back a deck with no work drawn in it, before any model is asked", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      // Every piece of work stands with no step drawn: nothing to put on a slide.
      await runInDurableObject(onboardingStore(env), (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE brain_drawings SET drawing = json_set(drawing, '$.steps', json('[]'))"
        );
      });
      const outcomes: DeckOutcome[] = [];
      const { requests } = await mapWith(
        deckReplies(listed.map(({ id }) => id)),
        async () => {
          outcomes.push(
            await makeOpportunityDeck(env, staff, actorOf(staff), "Acme")
          );
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      expect({ made: outcomes, asked: requests.length }).toStrictEqual({
        made: [{ heldBack: ["nothing_drawn"] }],
        asked: 0,
      });
    });

    it("gives up a deck cut off on its way, asking no model for it again", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const store = onboardingStore(env);
      // An alarm began putting it together and was cut off before it was done.
      await keptAs("opportunity_deck_owed", {
        email: staff.email,
        since: new Date(Date.now() - 20 * 60_000).toISOString(),
        mark: await store.purgeMark(),
        started: new Date(Date.now() - 19 * 60_000).toISOString(),
      });
      const { requests } = await mapWith(
        deckReplies(listed.map(({ id }) => id)),
        async () => {
          // The next alarm finds it, and the one after that.
          await store.deckNext();
          await store.deckNext();
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      const view = await store.deckView();
      expect({
        making: view.making,
        deck: view.deck,
        heldBack: view.heldBack?.reasons,
        asked: requests.filter(ofTheDeck).length,
      }).toStrictEqual({
        making: null,
        deck: null,
        heldBack: ["cut_off"],
        asked: 0,
      });
    });

    it("holds back a deck asked for past the day's limit, owing nothing", async () => {
      const store = onboardingStore(env);
      const now = "2026-01-05T09:00:00.000Z";
      await keptAs("opportunity_deck_asks", { day: "2026-01-05", count: 3 });
      const view = await store.askDeck(staff.email, actorOf(staff), now);
      expect({
        making: view.making,
        heldBack: view.heldBack?.reasons,
      }).toStrictEqual({ making: null, heldBack: ["daily_limit"] });
    });

    it.each(deckChanges)(
      "takes the deck out of use at its next read once $what",
      async ({ change }) => {
        const ids = await auditedTeam(uniqueWord());
        await keptCurrent();
        const before = await shown();
        await change(ids);
        const after = await onboardingStore(env).deckView(
          await deckSourcesFor(env, staff.email)
        );
        expect({
          before,
          after: { deck: after.deck, heldBack: after.heldBack?.reasons },
          stored: await deckStored(),
        }).toStrictEqual({
          before: true,
          after: { deck: null, heldBack: ["changed"] },
          stored: false,
        });
      }
    );

    it("keeps the deck through a save of the list that changes nothing, and a look at where it stands", async () => {
      await auditedTeam(uniqueWord());
      const store = onboardingStore(env);
      await keptCurrent();
      const { roster } = await store.view();
      if (roster === null) {
        throw new Error("The team has no list.");
      }
      await store.saveRoster(roster, { type: "system" });
      expect({ status: await shown(), read: await shown() }).toStrictEqual({
        status: true,
        read: true,
      });
    });

    it.each(deckErasures)(
      "forgets the deck from storage, unread, once $what",
      async ({ erase }) => {
        const ids = await auditedTeam(uniqueWord());
        await keptCurrent();
        await keptAs("opportunity_deck_held", {
          at: new Date().toISOString(),
          reasons: ["failed"],
        });
        await erase(ids);
        await expect(deckStored()).resolves.toBeFalsy();
      }
    );

    it("keeps no deck whose sources changed while it was being made", async () => {
      await auditedTeam(uniqueWord());
      const { listed } = await opportunitiesOf();
      const store = onboardingStore(env);
      const replies = deckReplies(listed.map(({ id }) => id));
      let changed = false;
      await mapWith(
        async (caller, requests) => {
          // The kickoff is replaced while the drawings are labelled.
          if (caller === "other" && !changed) {
            changed = true;
            await kickoffReplaced();
          }
          return replies(caller, requests);
        },
        async () => {
          await deckAsked();
          await store.deckNext();
          return { status: "too_early", reason: "no_kickoff" };
        }
      );
      const view = await store.deckView();
      expect({
        changed,
        deck: view.deck,
        heldBack: view.heldBack?.reasons,
      }).toStrictEqual({ changed: true, deck: null, heldBack: ["changed"] });
    });
  }
);
