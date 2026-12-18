import type { Opportunity } from "@grasp-os/shared/opportunities";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { recordEvents } from "../src/brain-next.ts";
import { eraseOwedOnboardingSources } from "../src/onboarding/new-brain.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { Onboarding } from "../src/onboarding/store.ts";
import { proposerOf } from "../src/opportunities.ts";
import { allEvents } from "./audit-events.ts";
import { intakesWith } from "./brain-intakes.ts";
import { consentCode } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  answering,
  answeringWith,
  eachAloneInTheStore,
  noRegionsOwed,
  interviewOf,
  noReviewsOwed,
} from "./interview-link.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import {
  agree,
  fact,
  fiveToldReply,
  intake,
  mapped,
  openLink,
  team,
  told,
  zendeskClaim,
} from "./onboarding-team.ts";
import type { Ids, Key } from "./onboarding-team.ts";
import type { ProviderReply } from "./provider-streams.ts";
import { seedResourceRun } from "./runs.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  outcome,
  routed,
  signedInApi,
  signedInWithRole,
  unique,
} from "./sign-in.ts";
import { namedTeam, teamAs } from "./teams.ts";
import { publishAs } from "./workflow-publishing.ts";

// Opportunities (GRA-1750): each of a team's routines (GRA-1749) as an
// admin reads it, ranked by the hours a week it takes, with its evidence
// and what Grasp proposes for it. The ways it can fail, tried here:
//
// - Staff, another role or a demoted admin learning outcomes or linking;
//   forged evidence, an unpublished or replaced version, a second link,
//   erased proposals, or unrelated runs changing the figures.
// - Anyone but an admin reading the list or dismissing one.
// - A model's answer taken on trust: an App it wasn't given, a system the
//   routine never names (or names only as part of a word), a step it hasn't.
// - A page's request that waits for a model: listing asks nothing, also
//   two lists at once; a proposal is asked when the routine is noted, once,
//   and a failing model is tried again later, never by the list; one owed
//   and forgotten (given up, or never asked) is asked once an admin lists.
// - A back-off counted from when a call began, not when it failed.
// - A proposal written for a drawing that fell while the model answered,
//   kept when its erasure fails or the store stops after the write.
// - A system a shared connection covers listed as setup, because the
//   routine names its product (Gmail) and not the suite.
// - A dismissal that outlives the evidence it was made at, or one that
//   lets go before.
// - A routine seen in activity (GRA-1764) shown once it rests on fewer
//   than five people, or kept after an erasure took it below.

const idp = mockIdp();

/** Seven who tell their own work besides Lea, the lead. */
const seven: readonly Key[] = [
  "lea",
  "max",
  "mia",
  "mo",
  "noor",
  "pim",
  "rik",
  "sam",
];

/** A drawing's answer as the fake model gives it: its numbers, and the rest as is. */
const drawnSchema = z.looseObject({
  numbers: z.array(z.record(z.string(), z.unknown())),
});

/**
 * The tickets as five told them (`fiveToldReply`), each count of how
 * many come in given as the whole team's: 30 to 34 in a quiet week and 50
 * to 54 in a busy one, so 32 and 52, and 42 in the middle; one takes 3 to
 * 45 minutes, 24 in the middle: 16.8 hours a week. With `last`, its last
 * step in other words: new evidence.
 */
const ticketsAsTheTeamCounts = (
  ids: Ids,
  last = "Send the answer."
): ProviderReply => {
  const reply = fiveToldReply(ids, last);
  const drawn = drawnSchema.parse(
    JSON.parse("text" in reply ? reply.text : "{}")
  );
  return {
    ...reply,
    text: JSON.stringify({
      ...drawn,
      numbers: drawn.numbers.map((each) => ({ ...each, of: "team" })),
    }),
  };
};

/** What the model proposes for the tickets: `answer`, as JSON. */
const proposing = (answer: unknown): ProviderReply => ({
  text: JSON.stringify(answer),
  inputTokens: 1000,
  outputTokens: 100,
});

/** The tickets drawn again, `last` their last step, and the team's intake given. */
const drawTickets = async (ids: Ids, last?: string) => {
  await answering(
    [ticketsAsTheTeamCounts(ids, last)],
    async () => await onboardingStore(env).drawNext()
  );
  const { gave } = await intake(ids, [zendeskClaim]);
  if (gave !== `brain:${ids.team}`) {
    throw new Error("The team's intake was never given.");
  }
};

/** A team through the onboarding, its tickets drawn (`last` their last step) and its intake given; and the version of Sam's interview. */
const drawnTeam = async (last?: string) => {
  const ids = await team(seven);
  await mapped(ids);
  await told(ids);
  const sam = await agree(ids.sam, [fact("s1", "step", "Answers the phone.")]);
  await drawTickets(ids, last);
  return { ids, sam };
};

/** The tickets' opportunity, as `api` lists it; and how many model calls the list made (none, ever). */
const ticketsOf = async (
  api: Awaited<ReturnType<typeof signedInApi>>["api"],
  ids: Ids
) => {
  const { requests, result } = await answering(
    [],
    async () => await api.opportunities.list()
  );
  return {
    asked: requests.length,
    tickets: result.find(
      ({ team: of, name }) => of === ids.team && name === "handling new tickets"
    ),
  };
};

/** What Grasp proposes for each routine owed one, as the onboarding's alarm asks it, while the model answers `replies` (from `now`, when given). */
const proposed = async (replies: ProviderReply[], now?: number) => {
  const { requests, result } = await answering(
    replies,
    async () => await onboardingStore(env).proposeNext(now)
  );
  return { calls: requests.length, asked: result };
};

/**
 * An admin lists, with nothing else to wake the store (no alarm set), and
 * then the store's own alarm runs, while the model answers `replies`:
 * whether the list set it, how many calls it made, and the tickets' form.
 */
const listedThenAlarmed = async (
  api: Awaited<ReturnType<typeof signedInApi>>["api"],
  ids: Ids,
  replies: ProviderReply[]
) => {
  const store = onboardingStore(env);
  // So the alarm asks only the proposal.
  await noRegionsOwed();
  await noReviewsOwed();
  await runInDurableObject(store, async (instance, state) => {
    await state.storage.deleteAlarm();
    // The fixture holds the alarm with a spy on it: taken off, so the
    // store's own alarm runs.
    vi.spyOn(instance, "alarm").mockRestore();
  });
  const { requests, result: alarmed } = await answering(replies, async () => {
    await api.opportunities.list();
    return await runDurableObjectAlarm(store);
  });
  const { tickets } = await ticketsOf(api, ids);
  return { alarmed, asked: requests.length, form: tickets?.form };
};

/**
 * `provider`'s account `subject`, as an admin connects it for everyone,
 * with every right it asks for.
 */
const connectedForEveryone = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  provider: "google" | "microsoft",
  subject: string
) => {
  const { url } = await admin.api.connections.start({
    provider,
    scope: "shared",
  });
  const authorization = new URL(url);
  const query = new URLSearchParams({
    code: consentCode(
      authorization,
      provider === "google" ? "acme.test" : acmeTenant,
      subject,
      authorization.searchParams.get("scope") ?? undefined
    ),
    state: authorization.searchParams.get("state") ?? "",
  });
  await routed(`/api/connections/callback?${query.toString()}`, {
    headers: { cookie: admin.session },
  });
  const listed = await admin.api.connections.list();
  if (
    !listed.some(
      ({ accountName, status }) =>
        status === "active" && accountName?.startsWith(`${subject}@`) === true
    )
  ) {
    throw new Error(`Expected ${provider}'s shared connection`);
  }
};

/** Kept proposals at `evidence`, as core's database holds them. */
const keptAt = async (evidence: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS kept FROM opportunity_proposals WHERE evidence = ?"
  )
    .bind(evidence)
    .first<{ kept: number }>();
  return row?.kept ?? 0;
};

/** Each member `membersOf` made, by user ID: their name, which erasing them confirms. */
const namesOf = new Map<string, string>();

/** `count` new members of the company, by their user IDs. */
const membersOf = async (count: number): Promise<string[]> =>
  await Promise.all(
    Array.from({ length: count }, async () => {
      const { userId, person } = await signedInWithRole(idp, "user");
      namesOf.set(userId, String(person.name));
      return userId;
    })
  );

/** `userId` removed and erased by `admin`, as a person's erasure does it: their events with them. */
const erasedBy = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  userId: string
): Promise<void> => {
  await admin.api.members.remove(userId);
  await admin.api.members.erase(userId, namesOf.get(userId) ?? "");
};

/** A step as a producer hands it to the Brain: its kind, its system and whether it writes. */
interface Step {
  step: string;
  system: string;
  writes: boolean;
}

/** `first` `hours` ago (one by default) and then `then` now, by each of `people`. */
const eachTook = (
  people: readonly string[],
  first: Step,
  then: Step,
  hours = 1
) =>
  people.flatMap((personId) => [
    {
      key: crypto.randomUUID(),
      personId,
      ...first,
      item: null,
      at: new Date(Date.now() - hours * 3_600_000),
    },
    { key: crypto.randomUUID(), personId, ...then, item: null, at: new Date() },
  ]);

/**
 * Holds the store's alarm for a test that restarts the store: on the
 * class, as the restart makes a new object, which the hold on the object
 * (`aloneInTheStore`) doesn't reach. Its own alarm would otherwise run in
 * the restarted object amid the test, and its calls past it.
 */
const holdAlarmAcrossRestarts = (): void => {
  const alarm = vi.spyOn(Onboarding.prototype, "alarm").mockResolvedValue();
  onTestFinished(() => {
    alarm.mockRestore();
  });
};

/** Past the claim on a proposal being asked (five minutes). */
const proposeClaimPastMs = 5 * 60_000 + 1000;

/** Past the first back-off of a proposal that failed (a minute). */
const pastFirstRetryMs = 61_000;

describe("opportunities", { timeout: 120_000 }, () => {
  eachAloneInTheStore();

  it("give an admin each routine with its figures and the form proposed, asked once when the routine is noted and held to what the model was given, and never asked by the list", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    const first = await proposed([
      proposing({
        form: "workflow",
        // An App it was never given, a system the routine never names, one
        // it names only inside a word, and a step it hasn't: all left out.
        covers: "app-it-was-never-given",
        systems: ["Zendesk", "Salesforce", "e"],
        personApproves: [3, 9],
      }),
    ]);
    const again = await proposed([]);
    const listed = await ticketsOf(api, ids);
    expect({
      first,
      again,
      listed: listed.tickets,
      listCalls: listed.asked,
    }).toMatchObject({
      first: { calls: 1, asked: 1 },
      again: { calls: 0, asked: 0 },
      listed: {
        teamName: "Ops",
        casesPerWeek: 42,
        hoursPerWeek: 16.8,
        basis: "described",
        form: "workflow",
        covers: null,
        // Named whole in what starts one, and not connected: a setup step.
        setup: ["Zendesk"],
        personApproves: [3],
        steps: [
          "Open the ticket.",
          "Ask someone when the customer number is missing.",
          "Send the answer.",
        ],
      },
      listCalls: 0,
    });
  });

  it("pins one published version to the interview estimate and counts only its subsequent runs and actual reviews", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow", systems: ["Zendesk"] })]);
    const admin = await signedInApi(idp, "admin");
    const { api } = admin;
    const people = await membersOf(5);
    await teamAs(ids.team, "Ops", ...people);
    await recordEvents(
      env,
      eachTook(
        people,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "mail.send", system: "microsoft", writes: true }
      )
    );
    const { tickets } = await ticketsOf(api, ids);
    if (tickets?.drawingSource === undefined || tickets.basis !== "both") {
      throw new Error("Expected the interview proposal paired with activity.");
    }
    const proposal = {
      routine: tickets.routine,
      drawingSource: tickets.drawingSource,
    };
    const workflow = await api.workflowResources.create(
      `tickets-${unique()}`,
      "Review tickets"
    );
    const link = {
      ...proposal,
      evidence: tickets.evidence,
      workflowId: workflow.id,
      version: 1,
    };
    const read = async () => await api.opportunities.workflowOutcome(proposal);
    const before = await read();
    const draft = await outcome(api.opportunities.linkWorkflow(link));
    const published = await publishAs(admin, workflow.id, greetingOf());
    const stale = await outcome(
      api.opportunities.linkWorkflow({
        ...link,
        evidence: tickets.drawingSource,
      })
    );
    const attempts = await Promise.all([
      outcome(api.opportunities.linkWorkflow(link)),
      outcome(api.opportunities.linkWorkflow(link)),
    ]);
    expect({
      before,
      draft,
      stale,
      attempts: attempts.toSorted(),
    }).toStrictEqual({
      before: null,
      draft: "brain.opportunity_changed",
      stale: "brain.opportunity_changed",
      attempts: ["brain.opportunity_changed", "ok"],
    });
    const first = await read();
    if (first === null) {
      throw new Error("Expected the adopted workflow.");
    }
    expect(first).toStrictEqual({
      name: workflow.name,
      title: "Review tickets",
      version: 1,
      label: published.label,
      linkedAt: new Date(first.linkedAt).toISOString(),
      baseline: { casesPerWeek: 42, casesRange: null, hoursPerWeek: 16.8 },
      runs: 0,
      completed: 0,
      failed: 0,
      reviewed: 0,
    });
    const at = Date.parse(first.linkedAt);
    const run = {
      workflow: workflow.id,
      principal: admin.userId,
      createdAt: at,
    };
    const [reviewed, failed, waiting] = await Promise.all([
      seedResourceRun({ ...run, status: "completed" }),
      seedResourceRun({ ...run, status: "failed" }),
      seedResourceRun({ ...run, status: "running" }),
      seedResourceRun({ ...run, status: "cancelled" }),
      seedResourceRun({
        ...run,
        status: "completed",
        createdAt: at - 1,
        endedAt: at + 1,
      }),
    ]);
    const decision = (id: string, step: string, status: string) =>
      env.DB.prepare(
        "INSERT INTO workflow_decisions (id, resource_run_id, step, deciders, description, status, opened_at, expires_at, decided_by) VALUES (?, ?, ?, 'role:admin', 'Private text', ?, ?, ?, ?)"
      ).bind(
        unique(),
        id,
        step,
        status,
        at,
        at + 1,
        status === "open" ? null : admin.userId
      );
    await env.DB.batch([
      decision(reviewed, "a", "approved"),
      decision(reviewed, "b", "approved"),
      decision(failed, "a", "rejected"),
      decision(waiting, "a", "open"),
    ]);
    await publishAs(admin, workflow.id, greetingOf(undefined, "Updated"));
    await seedResourceRun({ ...run, version: 2, status: "completed" });
    await erasedBy(admin, people[0] ?? "");
    const current = await ticketsOf(api, ids);
    expect({
      basis: current.tickets?.basis,
      outcome: await read(),
    }).toStrictEqual({
      basis: "described",
      outcome: { ...first, runs: 4, completed: 1, failed: 1, reviewed: 2 },
    });
    const linkedId = await env.DB.prepare(
      "SELECT id FROM opportunity_workflows WHERE routine = ?"
    )
      .bind(tickets.routine)
      .first<string>("id");
    const logged = await allEvents();
    const events = logged.filter(
      ({ action }) => action === "opportunity.workflow_linked"
    );
    expect(
      events.map(({ target, detail, actor }) => ({ target, detail, actor }))
    ).toStrictEqual([
      {
        target: { type: "opportunity_link", id: linkedId },
        detail: {},
        actor: { type: "person", userId: admin.userId },
      },
    ]);
    await interviewOf(await openLink(ids.pim)).withdraw();
    const withdrawn = await outcome(read());
    await eraseOwedOnboardingSources(env);
    const kept = await env.DB.prepare(
      "SELECT COUNT(*) AS kept FROM opportunity_workflows WHERE routine = ?"
    )
      .bind(tickets.routine)
      .first("kept");
    expect({ withdrawn, kept }).toStrictEqual({
      withdrawn: "request.not_found",
      kept: 0,
    });
  });

  it("keeps adoption private to current organization admins", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow" })]);
    const admin = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(admin.api, ids);
    if (tickets?.drawingSource === undefined) {
      throw new Error("Expected an interview proposal.");
    }
    const proposal = {
      routine: tickets.routine,
      drawingSource: tickets.drawingSource,
    };
    const workflow = await admin.api.workflowResources.create(
      `tickets-${unique()}`
    );
    await publishAs(admin, workflow.id, greetingOf());
    const link = {
      ...proposal,
      evidence: tickets.evidence,
      workflowId: workflow.id,
      version: 1,
    };
    const staff = await intakesWith(idp).asStaff();
    const builder = await signedInApi(idp, "builder");
    const staffList = await staff.opportunities.list();
    const refusedLinks = await Promise.all(
      [staff, builder.api].map(
        async (api) => await outcome(api.opportunities.linkWorkflow(link))
      )
    );
    expect({
      source: staffList.find(({ routine }) => routine === tickets.routine)
        ?.drawingSource,
      refusedLinks,
    }).toStrictEqual({
      source: undefined,
      refusedLinks: ["role.forbidden", "role.forbidden"],
    });
    await admin.api.opportunities.linkWorkflow(link);
    const refused = await Promise.all(
      [staff, builder.api].map(
        async (api) =>
          await outcome(api.opportunities.workflowOutcome(proposal))
      )
    );
    expect(refused).toStrictEqual(["role.forbidden", "role.forbidden"]);
    const other = await signedInApi(idp, "admin");
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(admin.userId)
      .run();
    const demoted = await outcome(
      admin.api.opportunities.workflowOutcome(proposal)
    );
    expect(["request.not_found", "role.forbidden"]).toContain(demoted);
    await other.api.workflowResources.delete(workflow.id);
    await expect(
      outcome(other.api.opportunities.workflowOutcome(proposal))
    ).resolves.toBe("workflow.resource_unavailable");
  });

  it("size a routine people counted only for themselves by the middle of their counts times how many do it, ranging from the quietest person to the busiest, saying how many it rests on", async () => {
    const ids = await team(seven);
    await mapped(ids);
    await told(ids);
    await agree(ids.sam, [fact("s1", "step", "Answers the phone.")]);
    // Each of the five gave their own count, never the team's: 30 to 34 quiet, 50 to 54 busy.
    await answering(
      [fiveToldReply(ids)],
      async () => await onboardingStore(env).drawNext()
    );
    await intake(ids, [zendeskClaim]);
    const doers = await onboardingStore(env).doersOfWorkflows();
    const { api } = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    const doing = doers[tickets?.routine ?? ""] ?? 0;
    expect({
      doing: doing > 1,
      casesPerWeek: tickets?.casesPerWeek,
      casesRange: tickets?.casesRange,
      countFrom: tickets?.countFrom,
    }).toStrictEqual({
      doing: true,
      // Each one's own week is the middle of their quiet and busy one: 40 to 44, 42 in the middle.
      casesPerWeek: 42 * doing,
      casesRange: { low: 40 * doing, high: 44 * doing, between: "people" },
      countFrom: 5,
    });
  });

  it("size a routine from one person's own count, leaving out anyone whose own figure is more than a working week", async () => {
    const ids = await team(seven);
    await mapped(ids);
    await told(ids);
    await agree(ids.sam, [fact("s1", "step", "Answers the phone.")]);
    // Max gave 10 to 20 a week at 30 minutes; Mia 300 to 400, which is no one's week.
    const reply = fiveToldReply(ids);
    if (!("text" in reply)) {
      throw new Error("A drawing is a text reply.");
    }
    const drawn = z
      .object({ numbers: z.array(z.record(z.string(), z.unknown())) })
      .loose()
      .parse(JSON.parse(reply.text));
    // Max didn't say whose count it is: taken as his own.
    const numbers = [
      { person: ids.max, quiet: 10, busy: 20, minutes: [20, 30, 40], of: "" },
      { person: ids.mia, quiet: 300, busy: 400, minutes: [20, 30, 40] },
    ].map((given) => ({ of: "me", per: "week", wrong: -1, ...given }));
    await answering(
      [{ ...reply, text: JSON.stringify({ ...drawn, numbers }) }],
      async () => await onboardingStore(env).drawNext()
    );
    await intake(ids, [zendeskClaim]);
    const doers = await onboardingStore(env).doersOfWorkflows();
    const { api } = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    const doing = doers[tickets?.routine ?? ""] ?? 0;
    expect({
      casesPerWeek: tickets?.casesPerWeek,
      hoursPerWeek: tickets?.hoursPerWeek,
      countFrom: tickets?.countFrom,
      // One person's count spans nothing.
      casesRange: tickets?.casesRange,
    }).toStrictEqual({
      casesPerWeek: 15 * doing,
      hoursPerWeek: 7.5 * doing,
      countFrom: 1,
      casesRange: null,
    });
  });

  it("size no routine from own counts the interviews don't back", async () => {
    const ids = await team(seven);
    await mapped(ids);
    await told(ids);
    await agree(ids.sam, [fact("s1", "step", "Answers the phone.")]);
    // Each of the five gave their own count, but no fact of theirs says it.
    await answering(
      [fiveToldReply(ids)],
      async () => await onboardingStore(env).drawNext()
    );
    await intake(
      ids,
      [zendeskClaim],
      (part) => !part.startsWith("They themselves do about")
    );
    const { api } = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    expect({
      casesPerWeek: tickets?.casesPerWeek,
      countFrom: tickets?.countFrom,
    }).toStrictEqual({ casesPerWeek: null, countFrom: null });
  });

  it("list a routine at once with no form proposed yet, two lists at once asking nothing", async () => {
    const { ids } = await drawnTeam();
    const [one, other] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "admin"),
    ]);
    const { requests, result } = await answering(
      [],
      async () =>
        await Promise.all([
          one.api.opportunities.list(),
          other.api.opportunities.list(),
        ])
    );
    const forms = result.map((listed) => {
      const found = listed.find(({ team: of }) => of === ids.team);
      return found === undefined ? "missing" : found.form;
    });
    expect({ calls: requests.length, forms }).toStrictEqual({
      calls: 0,
      forms: [null, null],
    });
  });

  it("try a failing model again after its back-off, never sooner, while the list shows the routine at once", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    const now = Date.now();
    // No answer: the call fails.
    const failed = await proposed([], now);
    const listed = await ticketsOf(api, ids);
    const tooSoon = await proposed([proposing({ form: "skill" })], now + 1000);
    const later = await proposed(
      [proposing({ form: "skill", systems: [] })],
      now + pastFirstRetryMs
    );
    const after = await ticketsOf(api, ids);
    expect({
      failed: failed.asked,
      listed: { form: listed.tickets?.form, calls: listed.asked },
      tooSoon: tooSoon.calls,
      later: later.asked,
      form: after.tickets?.form,
    }).toStrictEqual({
      failed: 1,
      listed: { form: null, calls: 0 },
      tooSoon: 0,
      later: 1,
      form: "skill",
    });
  });

  it("ask a proposal given up again once an admin lists, by the alarm and not the list", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    // The model fails through every retry: a minute, five and thirty.
    let tried = Date.now();
    for (const wait of [0, 61_000, 301_000, 1_801_000]) {
      tried += wait;
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await proposed([], tried);
    }
    const givenUp = await proposed(
      [proposing({ form: "skill", systems: [] })],
      tried + 24 * 60 * 60 * 1000
    );
    const listed = await listedThenAlarmed(api, ids, [
      proposing({ form: "skill", systems: [] }),
    ]);
    expect({ givenUp: givenUp.calls, listed }).toStrictEqual({
      givenUp: 0,
      listed: { alarmed: true, asked: 1, form: "skill" },
    });
  });

  it("ask a routine never proposed once an admin lists, when nothing else wakes the store", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    // Noted while the store's alarm was held: never asked, and no row of
    // asking it, no alarm set.
    const listed = await listedThenAlarmed(api, ids, [
      proposing({ form: "workflow", systems: [] }),
    ]);
    expect(listed).toStrictEqual({
      alarmed: true,
      asked: 1,
      form: "workflow",
    });
  });

  it("wait a failed proposal's back-off from when its call failed, not from when it began", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    const start = Date.now();
    // The model holds the call three minutes, then fails it.
    const failedAt = start + 3 * 60_000;
    try {
      await answeringWith(
        () => {
          vi.useFakeTimers({ toFake: ["Date"], now: failedAt });
        },
        async () => await onboardingStore(env).proposeNext(start)
      );
    } finally {
      vi.useRealTimers();
    }
    const soon = await proposed(
      [proposing({ form: "skill", systems: [] })],
      failedAt + 30_000
    );
    const later = await proposed(
      [proposing({ form: "skill", systems: [] })],
      failedAt + pastFirstRetryMs
    );
    const { tickets } = await ticketsOf(api, ids);
    expect({
      soon: soon.calls,
      later: later.calls,
      form: tickets?.form,
    }).toStrictEqual({ soon: 0, later: 1, form: "skill" });
  });

  it("neither ask a proposal twice at once nor lose it when the store stops mid-call", async () => {
    holdAlarmAcrossRestarts();
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    const gate = Promise.withResolvers<boolean>();
    const reached = Promise.withResolvers<boolean>();
    // The model is asked and holds its answer; the store stops meanwhile.
    const held = answeringWith(
      async () => {
        reached.resolve(true);
        await gate.promise;
        return proposing({ form: "workflow", systems: [] });
      },
      async () => await store.proposeNext()
    ).catch(() => "stopped");
    await reached.promise;
    await runInDurableObject(store, (_instance, state) => {
      state.abort("Stopped by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the stop.
    });
    gate.resolve(true);
    await held;
    // Started again: still claimed, so nothing is asked now.
    const again = await proposed([proposing({ form: "app", systems: [] })]);
    // Past the claim, it is asked, and kept.
    const later = await proposed(
      [proposing({ form: "app", systems: [] })],
      Date.now() + proposeClaimPastMs
    );
    const { tickets } = await ticketsOf(api, ids);
    expect({
      again: again.calls,
      later: later.calls,
      form: tickets?.form,
    }).toStrictEqual({ again: 0, later: 1, form: "app" });
  });

  it("ask which routines are owed a proposal in one bound value, however many there are", async () => {
    const sources = Array.from({ length: 150 }, () => crypto.randomUUID());
    const bound: number[] = [];
    const db = new Proxy(env.DB, {
      get: (target, name): unknown => {
        const member: unknown = Reflect.get(target, name);
        if (name !== "prepare" || typeof member !== "function") {
          return typeof member === "function" ? member.bind(target) : member;
        }
        return (query: string) => {
          const statement = target.prepare(query);
          return new Proxy(statement, {
            get: (inner, key): unknown => {
              const value: unknown = Reflect.get(inner, key);
              if (key === "bind" && typeof value === "function") {
                return (...values: unknown[]) => {
                  bound.push(values.length);
                  return inner.bind(...values);
                };
              }
              return typeof value === "function" ? value.bind(inner) : value;
            },
          });
        };
      },
    });
    const owed = await proposerOf({ ...env, DB: db }).owed(sources);
    expect({ owed: owed.length, mostBound: Math.max(...bound) }).toStrictEqual({
      owed: 150,
      mostBound: 1,
    });
  });

  it("point a routine an existing App covers at that App, as a change to it, and drop a change that names no known App", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    const { id: app } = await api.apps.create({ name: "Ticket desk" });
    const started = Date.now();
    // A change pointing at an unknown App or no App is rejected as unusable.
    await proposed(
      [
        proposing({
          form: "change",
          covers: "app-it-was-never-given",
          systems: [],
          personApproves: [],
        }),
      ],
      started
    );
    const unknownApp = await ticketsOf(api, ids);
    await proposed(
      [
        proposing({
          form: "change",
          covers: null,
          systems: [],
          personApproves: [],
        }),
      ],
      started + pastFirstRetryMs
    );
    const noApp = await ticketsOf(api, ids);
    // Once a known App is named, the routine becomes a change to that App.
    await proposed(
      [
        proposing({
          form: "app",
          covers: app,
          systems: [],
          personApproves: [],
        }),
      ],
      started + 10 * 60_000
    );
    const covered = await ticketsOf(api, ids);
    // A pre-existing stored change with covers: null also lists with no form.
    await env.DB.prepare(
      "UPDATE opportunity_proposals SET proposal = ? WHERE routine = ?"
    )
      .bind(
        JSON.stringify({
          form: "change",
          covers: null,
          systems: [],
          personApproves: [],
        }),
        covered.tickets?.routine ?? ""
      )
      .run();
    const storedUncovered = await ticketsOf(api, ids);

    expect({
      unknownApp: {
        form: unknownApp.tickets?.form,
        covers: unknownApp.tickets?.covers,
      },
      noApp: {
        form: noApp.tickets?.form,
        covers: noApp.tickets?.covers,
      },
      covered: {
        form: covered.tickets?.form,
        covers: covered.tickets?.covers,
      },
      storedUncovered: {
        form: storedUncovered.tickets?.form,
        covers: storedUncovered.tickets?.covers,
      },
    }).toStrictEqual({
      unknownApp: { form: null, covers: null },
      noApp: { form: null, covers: null },
      covered: { form: "change", covers: { app, name: "Ticket desk" } },
      storedUncovered: { form: null, covers: null },
    });
  });

  it("mark a dismissed opportunity for every admin until its evidence changes or an admin restores it", async () => {
    const { ids, sam } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    const other = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    if (tickets === undefined) {
      throw new Error("The tickets were never listed.");
    }
    const at = { routine: tickets.routine, evidence: tickets.evidence };
    await api.opportunities.dismiss(at);
    const dismissed = await ticketsOf(other.api, ids);
    // The other admin restores it, and dismisses it again.
    await other.api.opportunities.restore(at);
    const restored = await ticketsOf(api, ids);
    await other.api.opportunities.dismiss(at);
    // Sam adds to his interview, and the tickets are drawn anew, their
    // last step told otherwise: new evidence.
    await agree(
      ids.sam,
      [
        fact("s1", "step", "Answers the phone."),
        fact("s2", "step", "Closes the ticket once answered."),
      ],
      sam
    );
    await drawTickets(ids, "Close the ticket once answered.");
    const redrawn = await ticketsOf(api, ids);
    expect({
      dismissed: dismissed.tickets?.dismissed,
      restored: restored.tickets?.dismissed,
      redrawn: redrawn.tickets?.dismissed,
      newEvidence: redrawn.tickets?.evidence !== tickets.evidence,
    }).toStrictEqual({
      dismissed: true,
      restored: false,
      redrawn: false,
      newEvidence: true,
    });
  });

  it("drop a routine's opportunity as a withdrawal takes its drawing down, and keep nothing of it once the drawing is erased", async () => {
    const { ids } = await drawnTeam();
    const { api } = await signedInApi(idp, "admin");
    await proposed([proposing({ form: "workflow", systems: ["Zendesk"] })]);
    const { tickets } = await ticketsOf(api, ids);
    if (tickets === undefined) {
      throw new Error("The tickets were never listed.");
    }
    await interviewOf(await openLink(ids.pim)).withdraw();
    const withdrawn = await ticketsOf(api, ids);
    await eraseOwedOnboardingSources(env);
    expect({
      withdrawn: withdrawn.tickets,
      kept: await keptAt(tickets.evidence),
    }).toStrictEqual({ withdrawn: undefined, kept: 0 });
  });

  it("keep no proposal for a drawing a withdrawal took down while the model answered", async () => {
    const { ids } = await drawnTeam();
    const before = await onboardingStore(env).standingDrawings();
    const drawing = before.find(({ team: of }) => of === ids.team);
    let withdrew = false;
    await answeringWith(
      async () => {
        // Pim withdraws while the model answers, and the drawing's erasure
        // runs before the answer is kept.
        if (!withdrew) {
          withdrew = true;
          await interviewOf(await openLink(ids.pim)).withdraw();
          await eraseOwedOnboardingSources(env);
        }
        return proposing({ form: "workflow", systems: ["Zendesk"] });
      },
      async () => await onboardingStore(env).proposeNext()
    );
    expect({
      withdrew,
      kept: await keptAt(drawing?.source ?? ""),
    }).toStrictEqual({ withdrew: true, kept: 0 });
  });

  it("erase a proposal written for a drawing that fell while the model answered, though the store stopped right after the write", async () => {
    holdAlarmAcrossRestarts();
    const { ids } = await drawnTeam();
    const store = onboardingStore(env);
    const standing = await store.standingDrawings();
    const evidence =
      standing.find(({ team: of }) => of === ids.team)?.source ?? "";
    let stop: DurableObjectState | undefined;
    await runInDurableObject(store, (_instance, state) => {
      stop = state;
    });
    // D1's statements as every Worker of this isolate prepares them, the
    // store's included (as d1-calls.ts wraps them).
    const database = Reflect.getPrototypeOf(env.DB);
    const prepare: unknown =
      database === null ? undefined : Reflect.get(database, "prepare");
    if (database === null || typeof prepare !== "function") {
      throw new Error("Expected D1's class in the env");
    }
    try {
      await answeringWith(
        async () => {
          // Pim withdraws while the model answers, and the drawing's
          // erasure runs before the answer is written; then the store
          // stops as it goes to erase what it wrote.
          await interviewOf(await openLink(ids.pim)).withdraw();
          await eraseOwedOnboardingSources(env);
          Reflect.set(
            database,
            "prepare",
            function stopped(this: unknown, ...args: unknown[]): unknown {
              const [query] = args;
              if (
                typeof query === "string" &&
                query.startsWith('delete from "opportunity_proposals"')
              ) {
                stop?.abort("Stopped by the test after the write");
                throw new Error("Stopped by the test after the write");
              }
              const statement: unknown = Reflect.apply(prepare, this, args);
              return statement;
            }
          );
          return proposing({ form: "workflow", systems: ["Zendesk"] });
        },
        async () => await store.proposeNext()
      ).catch(() => "stopped");
    } finally {
      Reflect.set(database, "prepare", prepare);
    }
    const written = await keptAt(evidence);
    // Started again, once the call's claim runs out: erased, no model asked.
    const swept = await proposed([], Date.now() + proposeClaimPastMs);
    expect({
      written,
      swept: swept.calls,
      kept: await keptAt(evidence),
    }).toStrictEqual({ written: 1, swept: 0, kept: 0 });
  });

  it("ask no setup for a system a connection for everyone covers, as the catalog describes it", async () => {
    const { ids } = await drawnTeam(
      "Send the answer by Gmail or Outlook, with the file from Google Drive, OneDrive or SharePoint."
    );
    const admin = await signedInApi(idp, "admin");
    await proposed([
      proposing({
        form: "workflow",
        systems: [
          "Gmail",
          "Google Drive",
          "Outlook",
          "OneDrive",
          "SharePoint",
          "Zendesk",
        ],
      }),
    ]);
    const before = await ticketsOf(admin.api, ids);
    await connectedForEveryone(admin, "google", `team-${crypto.randomUUID()}`);
    const google = await ticketsOf(admin.api, ids);
    await connectedForEveryone(
      admin,
      "microsoft",
      `team-${crypto.randomUUID()}`
    );
    const both = await ticketsOf(admin.api, ids);
    expect({
      before: before.tickets?.setup,
      google: google.tickets?.setup,
      both: both.tickets?.setup,
    }).toStrictEqual({
      before: [
        "Gmail",
        "Google Drive",
        "Outlook",
        "OneDrive",
        "SharePoint",
        "Zendesk",
      ],
      google: ["Outlook", "OneDrive", "SharePoint", "Zendesk"],
      both: ["Zendesk"],
    });
  });

  it("keep activity on its own until the team describes enough to pair it", async () => {
    const ids = await team(seven);
    await mapped(ids);
    await told(ids);
    const sam = await agree(ids.sam, [
      fact("s1", "step", "Answers the phone."),
    ]);
    const five = [ids.max, ids.mia, ids.mo, ids.noor, ids.pim];
    const store = onboardingStore(env);
    await answering(
      [
        proposing({
          starts: "A ticket arrives in Zendesk.",
          starts_by: five,
          steps: ["Open the ticket.", "Read the question."].map((text) => ({
            text,
            who: "Agent",
            tool: "Zendesk",
            by: five,
          })),
          notes: [],
          numbers: [],
          open: [],
        }),
      ],
      async () => await store.drawNext()
    );
    await intake(ids, [zendeskClaim]);
    const drawings = await store.standingDrawings();
    expect(drawings.map(({ drawing }) => drawing.steps.length)).toStrictEqual([
      2,
    ]);

    const admin = await signedInApi(idp, "admin");
    const ops = await membersOf(5);
    await teamAs(ids.team, "Ops", ...ops);
    await recordEvents(
      env,
      eachTook(
        ops,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "mail.send", system: "microsoft", writes: true }
      )
    );
    const listed = async () => {
      const cards = await admin.api.opportunities.list();
      return cards.filter((card) => card.team === ids.team);
    };
    const observed = await listed();
    await agree(
      ids.sam,
      [
        fact("s1", "step", "Answers the phone."),
        fact("s2", "step", "Sends the answer."),
      ],
      sam
    );
    await drawTickets(ids);
    const paired = await listed();
    await erasedBy(admin, ops[0] ?? "");

    expect(observed).toMatchObject([
      {
        basis: "observed",
        steps: [],
        form: null,
        seen: { steps: [{ step: "tickets.read" }, { step: "mail.send" }] },
      },
    ]);
    expect(paired).toMatchObject([
      {
        name: "handling new tickets",
        basis: "both",
        seen: observed[0]?.seen,
      },
    ]);
    await expect(listed()).resolves.toMatchObject([
      { basis: "described", seen: null },
    ]);
  });

  it("show paired and observed actions with system differences and writes until only four people remain", async () => {
    const { ids } = await drawnTeam("Send the answer from the Excel sheet.");
    // The systems the tickets were told in, as their proposal found them.
    await proposed([
      proposing({ form: "workflow", systems: ["Zendesk", "Excel"] }),
    ]);
    const admin = await signedInApi(idp, "admin");
    // Before a Settings › Members team exists, the staff-list name ("Ops") shows.
    const initial = await ticketsOf(admin.api, ids);
    const beforeMembers = initial.tickets?.teamName;
    // The team whose tickets were described, under its one id (GRA-2055):
    // renamed to "Operations" in Settings › Members while the staff list still
    // calls it "Ops", so Settings › Members' name wins and nothing splits.
    const ops = await membersOf(5);
    await teamAs(ids.team, "Operations", ...ops);
    const roster = await onboardingStore(env).companyTeams();
    const staffListName = roster?.teams.find(({ id }) => id === ids.team)?.name;
    const finance = await membersOf(5);
    const financeTeam = await teamAs(
      crypto.randomUUID(),
      "Finance",
      ...finance
    );
    await recordEvents(env, [
      // Read in Zendesk, as described; then mailed from Microsoft 365.
      ...eachTook(
        ops,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "mail.send", system: "microsoft", writes: true }
      ),
      // Read in one system and written into another: described by no one.
      ...eachTook(
        finance,
        { step: "invoices.read", system: "exact", writes: false },
        { step: "rows.add", system: "sheets", writes: true }
      ),
    ]);
    const seenOf = async () => {
      const listed = await admin.api.opportunities.list();
      return listed.flatMap(
        ({ basis, team: of, teamName, name, seen, differs }) =>
          of === ids.team || basis === "observed"
            ? [{ basis, team: of, teamName, name, seen, differs }]
            : []
      );
    };
    const both = await seenOf();
    // One of each team erased: what rests on four falls at the next list.
    await erasedBy(admin, ops[0] ?? "");
    await erasedBy(admin, finance[0] ?? "");

    expect({
      beforeMembers,
      staffListName,
      both,
      after: await seenOf(),
    }).toStrictEqual({
      beforeMembers: "Ops",
      staffListName: "Ops",
      // The described one first: it has hours a week to rank by.
      both: [
        {
          basis: "both",
          // Described and seen: one team, by its one id (GRA-2035).
          team: ids.team,
          teamName: "Operations",
          name: "handling new tickets",
          seen: {
            steps: [
              {
                system: "zendesk",
                step: "tickets.read",
                hoursAfter: null,
                possibleCrossSystemEffect: false,
              },
              {
                system: "Microsoft 365",
                step: "mail.send",
                hoursAfter: 1,
                possibleCrossSystemEffect: true,
              },
            ],
            variants: [],
          },
          differs: { seenOnly: ["Microsoft 365"], toldOnly: ["Excel"] },
        },
        {
          basis: "observed",
          team: financeTeam,
          teamName: "Finance",
          name: "exact invoices.read → sheets rows.add",
          seen: {
            steps: [
              {
                system: "exact",
                step: "invoices.read",
                hoursAfter: null,
                possibleCrossSystemEffect: false,
              },
              {
                system: "sheets",
                step: "rows.add",
                hoursAfter: 1,
                possibleCrossSystemEffect: true,
              },
            ],
            variants: [],
          },
          differs: null,
        },
      ],
      after: [
        {
          basis: "described",
          team: ids.team,
          teamName: "Operations",
          name: "handling new tickets",
          seen: null,
          differs: null,
        },
      ],
    });
  });

  it("pair a routine described for a staff-list team an earlier release saved, under an id no members' team has, with the one seen in the Settings team of its name", async () => {
    const { ids } = await drawnTeam("Send the answer from the Excel sheet.");
    const admin = await signedInApi(idp, "admin");
    const tag = crypto.randomUUID().slice(0, 8);
    // The list's team keeps the id an earlier release gave it; the members'
    // team of its name is another (GRA-2055): they pair by the name.
    await onboardingStore(env).renameTeam(ids.team, `Ops ${tag}`);
    const ops = await membersOf(5);
    await namedTeam(`ops ${tag.toUpperCase()}`, ...ops);
    await recordEvents(
      env,
      eachTook(
        ops,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "tickets.update", system: "zendesk", writes: true }
      )
    );
    const { tickets } = await ticketsOf(admin.api, ids);
    // What was seen goes with its people, so no later test meets it.
    for (const person of ops) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await erasedBy(admin, person);
    }

    expect(tickets?.basis).toBe("both");
  });

  it("pair no routine by a name two Settings teams share, for a staff-list team an earlier release saved under an id no members' team has", async () => {
    const { ids } = await drawnTeam("Send the answer from the Excel sheet.");
    const admin = await signedInApi(idp, "admin");
    const tag = crypto.randomUUID().slice(0, 8);
    await onboardingStore(env).renameTeam(ids.team, `Ops ${tag}`);
    // Two members' teams of the list team's name: neither is it.
    const ops = await membersOf(5);
    await namedTeam(`Ops ${tag}`, ...ops);
    await namedTeam(`Ops ${tag}`);
    await recordEvents(
      env,
      eachTook(
        ops,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "tickets.update", system: "zendesk", writes: true }
      )
    );
    const { tickets } = await ticketsOf(admin.api, ids);
    for (const person of ops) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await erasedBy(admin, person);
    }

    expect(tickets?.basis).toBe("described");
  });

  it("pair a routine with the staff-list team it is by id, never with another Settings team of the same name seen doing it", async () => {
    const { ids } = await drawnTeam("Send the answer from the Excel sheet.");
    const admin = await signedInApi(idp, "admin");
    const tag = crypto.randomUUID().slice(0, 8);
    // The list's team, as a members' team, and another of its name: only
    // the other one is seen doing the routine.
    await teamAs(ids.team, `Ops ${tag}`);
    await onboardingStore(env).renameTeam(ids.team, `Ops ${tag}`);
    const others = await membersOf(5);
    await namedTeam(`Ops ${tag}`, ...others);
    await recordEvents(
      env,
      eachTook(
        others,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "tickets.update", system: "zendesk", writes: true }
      )
    );
    const { tickets } = await ticketsOf(admin.api, ids);
    for (const person of others) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await erasedBy(admin, person);
    }

    expect(tickets?.basis).toBe("described");
  });

  it("say which systems were described and not seen only once a proposal names them, never that both use the same before", async () => {
    const { ids } = await drawnTeam("Send the answer from the Excel sheet.");
    const admin = await signedInApi(idp, "admin");
    const ops = await membersOf(5);
    await teamAs(ids.team, "Ops", ...ops);
    // Seen in Zendesk alone; the description names Zendesk and Excel.
    await recordEvents(
      env,
      eachTook(
        ops,
        { step: "tickets.read", system: "zendesk", writes: false },
        { step: "tickets.update", system: "zendesk", writes: true }
      )
    );
    const differsNow = async () => {
      const { tickets } = await ticketsOf(admin.api, ids);
      return { basis: tickets?.basis, differs: tickets?.differs };
    };
    const before = await differsNow();
    await proposed([
      proposing({ form: "workflow", systems: ["Zendesk", "Excel"] }),
    ]);
    const after = await differsNow();
    // What was seen goes with its people, so no later test meets it.
    for (const person of ops) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await erasedBy(admin, person);
    }

    expect({ before, after }).toStrictEqual({
      // Which systems the description names isn't known yet.
      before: { basis: "both", differs: { seenOnly: [], toldOnly: null } },
      after: { basis: "both", differs: { seenOnly: [], toldOnly: ["Excel"] } },
    });
  });

  it("resurface hidden opportunities for new activity or a new cross-system write while ignoring timing changes", async () => {
    const { ids } = await drawnTeam();
    const admin = await signedInApi(idp, "admin");
    const ops = await membersOf(10);
    await teamAs(ids.team, "Ops", ...ops);
    const finance = await membersOf(15);
    await teamAs(crypto.randomUUID(), "Finance", ...finance);
    const ticketsRead = {
      step: "tickets.read",
      system: "zendesk",
      writes: false,
    } as const;
    const answered = {
      step: "mail.send",
      system: "microsoft",
      writes: true,
    } as const;
    const invoicesRead = {
      step: "invoices.read",
      system: "exact",
      writes: false,
    } as const;
    const rows = { step: "rows.add", system: "sheets", writes: false } as const;
    /** The first opportunity listed now that `where` holds for. */
    const listedWhere = async (where: (each: Opportunity) => boolean) => {
      const listed = await admin.api.opportunities.list();
      return listed.find(where);
    };
    const hide = async (opportunity: Opportunity | undefined) => {
      if (opportunity === undefined) {
        throw new Error("No opportunity to hide");
      }
      const { routine, evidence } = opportunity;
      await admin.api.opportunities.dismiss({ routine, evidence });
    };
    // The tickets, described alone, hidden; then seen for the first time.
    const described = await listedWhere(
      ({ team: of, name, basis }) =>
        of === ids.team &&
        name === "handling new tickets" &&
        basis === "described"
    );
    await hide(described);
    await recordEvents(env, eachTook(ops.slice(0, 5), ticketsRead, answered));
    const seenFirst = await listedWhere(
      ({ name, basis }) => name === "handling new tickets" && basis === "both"
    );
    // Hidden again, and only a timing moves: five more take longer.
    await hide(seenFirst);
    await recordEvents(env, eachTook(ops.slice(5), ticketsRead, answered, 5));
    const pairedTiming = await listedWhere(
      ({ name }) => name === "handling new tickets"
    );
    // Seen only: hidden, then a timing moves, then five write in another system.
    await recordEvents(env, eachTook(finance.slice(0, 5), invoicesRead, rows));
    const observed = await listedWhere(({ basis }) => basis === "observed");
    await hide(observed);
    await recordEvents(
      env,
      eachTook(finance.slice(5, 10), invoicesRead, rows, 5)
    );
    const observedOf = async () =>
      await listedWhere(({ routine }) => routine === observed?.routine);
    const observedTiming = await observedOf();
    await recordEvents(
      env,
      eachTook(finance.slice(10), invoicesRead, { ...rows, writes: true })
    );
    const written = await observedOf();

    expect({
      seenFirst: seenFirst?.dismissed,
      pairedTiming: pairedTiming?.dismissed,
      observedTiming: observedTiming?.dismissed,
      written: {
        dismissed: written?.dismissed,
        writes: written?.seen?.steps.map(
          ({ possibleCrossSystemEffect }) => possibleCrossSystemEffect
        ),
      },
    }).toStrictEqual({
      seenFirst: false,
      pairedTiming: true,
      observedTiming: true,
      written: { dismissed: false, writes: [false, true] },
    });
  });

  it("refuse anyone but an admin, listing, dismissing or restoring", async () => {
    const { api } = await signedInApi(idp, "user");
    const at = { routine: "a", evidence: "b" };
    expect({
      list: await outcome(api.opportunities.list()),
      dismiss: await outcome(api.opportunities.dismiss(at)),
      restore: await outcome(api.opportunities.restore(at)),
    }).toStrictEqual({
      list: "role.forbidden",
      dismiss: "role.forbidden",
      restore: "role.forbidden",
    });
  });
});
