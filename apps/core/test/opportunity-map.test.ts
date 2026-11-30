import type { OpportunityMapResult } from "@grasp-os/shared/opportunity-map";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store.ts";
import { platformAi } from "../src/platform-ai.ts";
import { setObjectEnv } from "./agent-chat.ts";
import { erasuresFailing } from "./brain-erasures-failing.ts";
import { platformMistralKey, platformOpenAiKey } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { aloneInTheStore, answering, onLink } from "./interview-link.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";
import {
  agree,
  eightTeam,
  fact,
  fiveToldReply,
  intake,
  mapped,
  openLink,
  zendeskClaim,
} from "./onboarding-team.ts";
import type { FakeClaim, Ids } from "./onboarding-team.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
  uniqueWord,
} from "./sign-in.ts";

// The opportunity map (src/onboarding/opportunity-map.ts): the audit's
// report Grasp's staff ask for, written on Grasp's key from what the
// company already reads of its interviews. The model provider behind
// connect is the outside system (test/model-provider.ts). The ways it can
// fail, tried here:
//
// - Someone but Grasp's staff asking for it: a member, or the company's
//   own admin, who reads numbers per team and not the map's text.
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

/** Grasp's staff member, as their RPC session has them. */
const asStaff = async () => {
  const session = await signedIn(idp, "grasp-staff", staffPerson());
  const { core } = await openRpc(session);
  return await core.authenticate();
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
  ) => ProviderReply | undefined,
  ask: () => Promise<OpportunityMapResult>
) => {
  let done = false;
  const fake = await answeringProvider(
    (requests) => {
      const last = requests.at(-1);
      return done || last === undefined
        ? undefined
        : reply(callerOf(last), requests);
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

  it("is Grasp's staff's alone: a member and the company's admin are refused before any model is asked", async () => {
    await auditedTeam(uniqueWord());
    const member = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const asMember = await mapWith(
      () => {},
      async () => await member.api.onboarding.opportunityMap()
    );
    const asAdmin = await mapWith(
      () => {},
      async () => await admin.api.onboarding.opportunityMap()
    );
    expect({
      member: asMember.result,
      admin: asAdmin.result,
      asked: asMember.requests.length + asAdmin.requests.length,
      audited: [...asMember.events, ...asAdmin.events].filter(
        ({ action }) => action === "model.call"
      ).length,
    }).toStrictEqual({
      member: "role.forbidden",
      admin: "onboarding.staff_only",
      asked: 0,
      audited: 0,
    });
  });

  it("is written for staff on Grasp's key and audited as theirs, shown no one's name, no interview and no dismissed opportunity", async () => {
    const heard = uniqueWord();
    const ids = await auditedTeam(heard);
    const { api, listed } = await opportunitiesOf();
    const shown = listed.map(({ id }) => id);
    const staff = await asStaff();
    const writes = (caller: ReturnType<typeof callerOf>) => {
      if (caller === "analyst") {
        return analysisOf(shown);
      }
      if (caller === "writer") {
        return draftOf(shown[0] ?? "", "Handling tickets takes the most.");
      }
      return caller === "reviewer" ? passes : undefined;
    };
    const { result, requests, events } = await mapWith(
      writes,
      async () => await staff.onboarding.opportunityMap()
    );
    // The company's admin dismisses every opportunity: none of them is
    // the model's to read any more.
    for (const { routine, evidence } of listed) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as an admin dismisses them
      await api.opportunities.dismiss({ routine, evidence });
    }
    const dismissed = await mapWith(
      writes,
      async () => await staff.onboarding.opportunityMap()
    );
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

  it("gives staff the model's failure, never a map, and asks nothing more", async () => {
    await auditedTeam(uniqueWord());
    const staff = await asStaff();
    const { result, requests, events } = await mapWith(
      () => ({ status: 400, errorType: "invalid_request_error" }),
      async () => await staff.onboarding.opportunityMap()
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
    const staff = await asStaff();
    const { result, requests } = await mapWith(
      (caller) => {
        if (caller === "analyst") {
          return analysisOf(shown);
        }
        if (caller === "writer") {
          return draftOf(shown[0] ?? "", "Max Mol handles the most tickets.");
        }
        // A reviewer who would pass it: the checks in code hold it back.
        return caller === "reviewer" ? passes : undefined;
      },
      async () => await staff.onboarding.opportunityMap()
    );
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
    const staff = await asStaff();
    const { result, requests } = await mapWith(
      (caller) => {
        if (caller === "analyst") {
          return analysisOf(shown);
        }
        if (caller === "writer") {
          return draftOf(shown[0] ?? "", "Handling tickets takes the most.");
        }
        return caller === "reviewer" ? passes : undefined;
      },
      async () => await staff.onboarding.opportunityMap()
    );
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
