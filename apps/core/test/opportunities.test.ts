import type {
  OpportunitiesApi,
  Opportunity,
} from "@grasp-os/shared/opportunities";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { recordEvents as recordBrainEvents } from "../src/brain/index.ts";
import { eraseOwedOnboardingSources } from "../src/onboarding/brain-bridge.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { Onboarding } from "../src/onboarding/store.ts";
import {
  discoverOpportunities,
  dismissOpportunity,
  listOpportunities,
  restoreOpportunity,
  proposerOf,
} from "../src/opportunities/opportunities.ts";
import { publishApp } from "./app-definitions.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { intakesWith } from "./brain-intakes.ts";
import { routinesReadAnew } from "./brain-routines.ts";
import { consentCode } from "./connect-providers.ts";
import { racingDb } from "./d1-faults.ts";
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
import { notesFiles } from "./notes-client-app.ts";
import { drawingHeld } from "./onboarding-drawings.ts";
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
  refusalCode,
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
// - List order revealing an adoption to staff, a made-up dismissal
//   lowering priority, or activity naming a tool that no longer exists.
// - Staff or a demoted admin changing a company decision. An old Undo
//   removing a replacement at identical evidence, even in one millisecond.
// - A competing plain hide silently overriding a solved decision.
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
 * `provider`'s account `subject`, as an admin connects it,
 * with every right it asks for.
 */
const connectedAccount = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  provider: "google" | "microsoft",
  subject: string,
  scope: "personal" | "shared" = "shared"
) => {
  const { url } = await admin.api.connections.start({
    provider,
    scope,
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
  const connected = listed.find(
    ({ accountName, status }) =>
      status === "active" && accountName?.startsWith(`${subject}@`) === true
  );
  if (connected === undefined) {
    throw new Error(`Expected ${provider}'s ${scope} connection`);
  }
  return connected.id;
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

/** A version's figures before any run of it. */
const untracked = {
  runs: 0,
  completed: 0,
  failed: 0,
  reviewed: 0,
  assessed: 0,
  useful: 0,
  timed: 0,
  savedMinutes: null,
};

/** Link a proposal to a new workflow and seed runs from when it was linked. */
const linkProposal = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  card: Opportunity | undefined
) => {
  if (card?.drawingSource === undefined) {
    throw new Error("Expected an interview proposal.");
  }
  const proposal = {
    routine: card.routine,
    drawingSource: card.drawingSource,
  };
  const workflow = await admin.api.workflowResources.create(
    `routine-${unique()}`
  );
  await publishAs(admin, workflow.id, greetingOf());
  await admin.api.opportunities.linkWorkflow({
    ...proposal,
    evidence: card.evidence,
    workflowId: workflow.id,
    version: 1,
  });
  const read = async () => {
    const got = await admin.api.opportunities.workflowOutcome(proposal);
    if (got === null) {
      throw new Error("Expected the linked workflow.");
    }
    return got;
  };
  const { linkedAt } = await read();
  const at = Date.parse(linkedAt);
  const run = async (
    status: "running" | "completed" | "failed" | "cancelled",
    seeded: { createdAt?: number; version?: number; workflow?: string } = {}
  ) =>
    await seedResourceRun({
      workflow: workflow.id,
      principal: admin.userId,
      createdAt: at,
      status,
      ...seeded,
    });
  const linkId = await env.DB.prepare(
    "SELECT id FROM opportunity_workflows WHERE routine = ?"
  )
    .bind(proposal.routine)
    .first<string>("id");
  return { proposal, workflow, at, run, read, linkId };
};

const linkedTickets = async () => {
  const { ids } = await drawnTeam();
  await proposed([proposing({ form: "workflow" })]);
  const admin = await signedInApi(idp, "admin");
  const { tickets } = await ticketsOf(admin.api, ids);
  return { ids, admin, ...(await linkProposal(admin, tickets)) };
};

/** An assessment as recorded: `manual` and `actual` minutes, or untimed. */
const someToken: unknown = expect.any(String);
const judged = (useful: boolean, manual?: number, actual?: number) => ({
  revision: someToken,
  useful,
  minutes:
    manual === undefined || actual === undefined ? null : { manual, actual },
});

/** The revision token of each run's assessment `api` reads, or null. */
const tokensOf = async (
  api: Awaited<ReturnType<typeof signedInApi>>["api"],
  proposal: { routine: string; drawingSource: string }
) => {
  const { runs } = await api.opportunities.assessableRuns({
    ...proposal,
    after: null,
  });
  return new Map(
    runs.map(({ id, assessment }) => [id, assessment?.revision ?? null])
  );
};

/** What `api` reports of `runId`, as an organization admin's form sends it. */
const assessing =
  (
    api: Awaited<ReturnType<typeof signedInApi>>["api"],
    proposal: { routine: string; drawingSource: string }
  ) =>
  async (
    runId: string,
    useful: boolean,
    minutes: { manual: number; actual: number } | null = null,
    revision: string | null = null
  ) =>
    await outcome(
      api.opportunities.assessRun({
        ...proposal,
        runId,
        revision,
        useful,
        minutes,
      })
    );

/** Records `events`, seen by the next read of the routines. */
const recordEvents: typeof recordBrainEvents = async (...events) => {
  await recordBrainEvents(...events);
  await routinesReadAnew();
};

/**
 * How a routine sending the answer as `last` says differs from what its
 * team was seen doing: read in Zendesk, then mailed from Microsoft 365.
 */
const differsOf = async (last: string) => {
  const { ids } = await drawnTeam(last);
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
  const { tickets } = await ticketsOf(admin.api, ids);
  // What was seen goes with its people, so no later routine meets it.
  for (const person of ops) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    await erasedBy(admin, person);
  }
  return { basis: tickets?.basis, differs: tickets?.differs };
};

const observedMail = async () => {
  const admin = await signedInApi(idp, "admin");
  const people = await membersOf(5);
  const group = await namedTeam("Mail", ...people);
  const read = {
    system: "google",
    step: "gmail.users.messages.list",
    writes: false,
  };
  const get = { ...read, step: "gmail.users.messages.get" };
  await recordEvents(env, eachTook(people, read, get));

  const cards = async (
    api: { opportunities: Pick<OpportunitiesApi, "list"> } = admin.api
  ) => {
    const listed = await api.opportunities.list();
    return listed.filter((card) => card.team === group);
  };
  return { admin, people, read, get, cards };
};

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
    const offered = await api.opportunities.discovery("highlight");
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
      offered: offered.highlight?.routine,
      reason: offered.highlight?.reason,
      adopted: await api.opportunities.discovery("highlight"),
      draft,
      stale,
      attempts: attempts.toSorted(),
    }).toStrictEqual({
      before: null,
      offered: tickets.routine,
      reason: { hoursPerWeek: 16.8 },
      adopted: { pending: false, highlight: null },
      draft: "brain.opportunity_changed",
      stale: "brain.opportunity_changed",
      attempts: ["brain.opportunity_changed", "ok"],
    });
    const first = await read();
    if (first === null) {
      throw new Error("Expected the adopted workflow.");
    }
    expect(first).toStrictEqual({
      workflowId: workflow.id,
      name: workflow.name,
      title: "Review tickets",
      linkedAt: new Date(first.linkedAt).toISOString(),
      baseline: { casesPerWeek: 42, casesRange: null, hoursPerWeek: 16.8 },
      linked: {
        ...untracked,
        version: 1,
        label: published.label,
        since: first.linkedAt,
      },
      improved: null,
      trackable: null,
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
    await api.opportunities.assessRun({
      ...proposal,
      runId: failed,
      revision: null,
      useful: false,
      minutes: { manual: 10, actual: 25 },
    });
    const updated = await publishAs(
      admin,
      workflow.id,
      greetingOf(undefined, "Updated")
    );
    await seedResourceRun({ ...run, version: 2, status: "completed" });
    await erasedBy(admin, people[0] ?? "");
    const current = await ticketsOf(api, ids);
    expect({
      basis: current.tickets?.basis,
      outcome: await read(),
    }).toStrictEqual({
      basis: "described",
      outcome: {
        ...first,
        linked: {
          ...first.linked,
          runs: 4,
          completed: 1,
          failed: 1,
          reviewed: 2,
          assessed: 1,
          timed: 1,
          savedMinutes: -15,
        },
        trackable: { version: 2, label: updated.label },
      },
    });
    const linkedId = await env.DB.prepare(
      "SELECT id FROM opportunity_workflows WHERE routine = ?"
    )
      .bind(tickets.routine)
      .first<string>("id");
    const logged = await allEvents();
    const events = logged.filter(({ action }) =>
      action.startsWith("opportunity.")
    );
    expect(
      events.map(({ action, target, detail, actor }) => ({
        action,
        target,
        detail,
        actor,
      }))
    ).toStrictEqual(
      ["opportunity.workflow_linked", "opportunity.run_assessed"].map(
        (action) => ({
          action,
          target: { type: "opportunity_link", id: linkedId },
          detail: {},
          actor: { type: "person", userId: admin.userId },
        })
      )
    );
    await interviewOf(await openLink(ids.pim)).withdraw();
    const withdrawn = await Promise.all([
      outcome(read()),
      outcome(
        api.opportunities.assessRun({
          ...proposal,
          runId: reviewed,
          revision: null,
          useful: true,
          minutes: null,
        })
      ),
    ]);
    await eraseOwedOnboardingSources(env);
    const kept = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM opportunity_workflows WHERE routine = ?) + (SELECT COUNT(*) FROM opportunity_run_assessments WHERE link_id = ?) AS kept"
    )
      .bind(tickets.routine, linkedId)
      .first("kept");
    expect({ withdrawn, kept }).toStrictEqual({
      withdrawn: ["request.not_found", "request.not_found"],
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
      discovery: await staff.opportunities.discovery("highlight"),
      source: staffList.find(({ routine }) => routine === tickets.routine)
        ?.drawingSource,
      refusedLinks,
    }).toStrictEqual({
      discovery: { pending: false, highlight: null },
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

  it("lets organization admins assess finished linked runs, failures included, counting reported minutes over timed runs alone", async () => {
    const { admin, proposal, at, run, read, linkId } = await linkedTickets();
    const { api } = admin;
    const assess = assessing(api, proposal);
    const other = await admin.api.workflowResources.create(`other-${unique()}`);
    const [saved, lost, even, untimed, failed] = await Promise.all([
      run("completed", { createdAt: at + 1 }),
      run("completed", { createdAt: at + 2 }),
      run("failed", { createdAt: at + 3 }),
      run("completed", { createdAt: at + 4 }),
      run("failed", { createdAt: at + 5 }),
    ]);
    const wrong = await Promise.all([
      run("running"),
      run("cancelled"),
      run("completed", { createdAt: at - 1 }),
      run("completed", { version: 2 }),
      run("completed", { workflow: other.id }),
    ]);
    const assessed = await Promise.all([
      assess(saved, true, { manual: 30, actual: 10 }),
      assess(lost, false, { manual: 5, actual: 20 }),
      assess(even, true, { manual: 15, actual: 15 }),
      assess(untimed, true),
      ...[...wrong, "no-such-run"].map(async (id) => await assess(id, true)),
    ]);
    const malformed = await Promise.all(
      [
        { manual: 5 },
        { manual: -1, actual: 2 },
        { manual: 1.5, actual: 1 },
      ].map(
        async (minutes) =>
          await outcome(
            api.opportunities.assessRun({
              ...proposal,
              runId: failed,
              revision: null,
              useful: true,
              // @ts-expect-error -- half or wrong, as a page could send them
              minutes,
            })
          )
      )
    );
    const figures = await read();
    const listed = await api.opportunities.assessableRuns({
      ...proposal,
      after: null,
    });
    expect({
      assessed,
      malformed,
      figures: figures.linked,
      listed,
    }).toStrictEqual({
      assessed: [
        ...Array.from({ length: 4 }, () => "ok"),
        ...Array.from({ length: 6 }, () => "brain.outcome_changed"),
      ],
      malformed: Array.from({ length: 3 }, () => "request.not_found"),
      figures: {
        ...figures.linked,
        runs: 7,
        completed: 3,
        failed: 2,
        assessed: 4,
        useful: 3,
        timed: 3,
        savedMinutes: 5,
      },
      listed: {
        runs: [
          { id: failed, status: "failed", assessment: null },
          { id: untimed, status: "completed", assessment: judged(true) },
          { id: even, status: "failed", assessment: judged(true, 15, 15) },
          { id: lost, status: "completed", assessment: judged(false, 5, 20) },
          { id: saved, status: "completed", assessment: judged(true, 30, 10) },
        ].map((each, index) => ({
          ...each,
          version: 1,
          startedAt: new Date(at + 5 - index).toISOString(),
        })),
        next: null,
      },
    });
    const tokens = await tokensOf(api, proposal);
    const token = (runId: string) => tokens.get(runId) ?? null;
    const second = await signedInApi(idp, "admin");
    const raced = await Promise.all([
      assess(saved, false, { manual: 30, actual: 40 }, token(saved)),
      assessing(second.api, proposal)(saved, true, null, token(saved)),
      assess(failed, false),
      assessing(second.api, proposal)(failed, true),
    ]);
    const withdraw = async (runId: string, revision: string | null) =>
      await outcome(
        api.opportunities.withdrawAssessment({
          ...proposal,
          runId,
          revision: revision ?? "none",
        })
      );
    // A tab still showing the first assessment of `lost` can neither
    // correct nor withdraw the one recorded after it was withdrawn.
    const corrections = [
      await withdraw(lost, token(even)),
      await withdraw(lost, token(lost)),
      await withdraw(lost, token(lost)),
      await assess(lost, true, { manual: 5, actual: 20 }, token(lost)),
      await assess(lost, false),
      await assess(lost, true, { manual: 5, actual: 20 }, token(lost)),
      await withdraw(lost, token(lost)),
      await assess(even, true, { manual: 20, actual: 15 }, token(even)),
    ];
    const corrected = await read();
    const { runs: now } = await api.opportunities.assessableRuns({
      ...proposal,
      after: null,
    });
    const savedNow = now.find(({ id }) => id === saved)?.assessment;
    const timedNow = savedNow?.minutes === null ? 1 : 2;
    expect({
      races: [raced.slice(0, 2).toSorted(), raced.slice(2).toSorted()],
      corrections,
      revisions: now.map(({ id, assessment }) => {
        if (assessment === null) {
          return null;
        }
        return assessment.revision === token(id) ? "same" : "new";
      }),
      distinct: new Set(now.map(({ assessment }) => assessment?.revision)).size,
      figures: [corrected.linked.assessed, corrected.linked.timed],
    }).toStrictEqual({
      races: [
        ["brain.outcome_changed", "ok"],
        ["brain.outcome_changed", "ok"],
      ],
      corrections: [
        "brain.outcome_changed",
        "ok",
        "brain.outcome_changed",
        "brain.outcome_changed",
        "ok",
        "brain.outcome_changed",
        "brain.outcome_changed",
        "ok",
      ],
      // Newest first: failed, untimed, even, lost, saved.
      revisions: ["new", "same", "new", "new", "new"],
      distinct: 5,
      figures: [5, timedNow],
    });
    // More than a page, several started at once: each run once, newest first.
    await Promise.all(
      Array.from(
        { length: 18 },
        async (_, index) =>
          await run("completed", { createdAt: at + 10 + (index % 3) })
      )
    );
    const page = await api.opportunities.assessableRuns({
      ...proposal,
      after: null,
    });
    const rest = await api.opportunities.assessableRuns({
      ...proposal,
      after: page.next,
    });
    const paged = [...page.runs, ...rest.runs];
    // Another workflow's run, or none, positions no page.
    const foreign = await Promise.all(
      [wrong[4] ?? "", "no-such-run"].map(
        async (after) =>
          await api.opportunities.assessableRuns({ ...proposal, after })
      )
    );
    const logged = await allEvents();
    // The link's opaque ID alone ties an event to it: never a run.
    const events = logged.filter(
      ({ action, target }) =>
        action !== "opportunity.workflow_linked" &&
        JSON.stringify(target) ===
          JSON.stringify({ type: "opportunity_link", id: linkId })
    );
    expect({
      sizes: [page.runs.length, rest.runs.length],
      next: rest.next,
      foreign,
      distinct: new Set(paged.map(({ id }) => id)).size,
      newestFirst: paged.every(
        ({ startedAt }, index) =>
          index === 0 || (paged[index - 1]?.startedAt ?? "") >= startedAt
      ),
      actions: events.map(({ action }) => action).toSorted(),
      details: events.every(({ detail }) => Object.keys(detail).length === 0),
      runsNamed: [saved, lost, even, untimed, failed].some((id) =>
        JSON.stringify(logged).includes(id)
      ),
    }).toStrictEqual({
      sizes: [20, 3],
      next: null,
      foreign: Array.from({ length: 2 }, () => ({ runs: [], next: null })),
      distinct: 23,
      newestFirst: true,
      actions: [
        "opportunity.assessment_corrected",
        "opportunity.assessment_corrected",
        "opportunity.assessment_withdrawn",
        ...Array.from({ length: 6 }, () => "opportunity.run_assessed"),
      ],
      details: true,
      runsNamed: false,
    });
  });

  it("tracks one later published version apart, keeping the version linked first, its baseline and its figures", async () => {
    const { admin, proposal, workflow, at, run, read } = await linkedTickets();
    const { api } = admin;
    const assess = assessing(api, proposal);
    const linkedRun = await run("completed", { createdAt: at + 1 });
    await assess(linkedRun, true, { manual: 20, actual: 5 });
    const track = async (
      by: Awaited<ReturnType<typeof signedInApi>>["api"],
      version: number
    ) => await outcome(by.opportunities.trackVersion({ ...proposal, version }));
    const before = await read();
    const unpublished = await track(api, 2);
    const improved = await publishAs(
      admin,
      workflow.id,
      greetingOf(undefined, "Improved")
    );
    const offered = await read();
    const second = await signedInApi(idp, "admin");
    const staff = await intakesWith(idp).asStaff();
    const builder = await signedInApi(idp, "builder");
    const refused = await Promise.all([
      outcome(staff.opportunities.trackVersion({ ...proposal, version: 2 })),
      track(builder.api, 2),
      track(api, 1),
    ]);
    const raced = await Promise.all([track(api, 2), track(second.api, 2)]);
    const tracked = await read();
    if (tracked.improved === null) {
      throw new Error("Expected the improved version tracked.");
    }
    const since = Date.parse(tracked.improved.since);
    const [improvedRun] = await Promise.all([
      run("failed", { version: 2, createdAt: since + 1 }),
      run("completed", { version: 2, createdAt: since - 1 }),
      run("completed", { createdAt: since + 1 }),
    ]);
    await assess(improvedRun, true, { manual: 20, actual: 30 });
    const tokens = await tokensOf(api, proposal);
    const misfiled = await assess(
      linkedRun,
      false,
      null,
      tokens.get(linkedRun)
    );
    await publishAs(admin, workflow.id, greetingOf(undefined, "Again"));
    const after = await read();
    expect({
      before: before.trackable,
      unpublished,
      offered: offered.trackable,
      refused,
      raced: raced.toSorted(),
      misfiled,
      baseline: after.baseline,
      linkedAt: after.linkedAt,
      linked: after.linked,
      improved: after.improved,
      trackable: after.trackable,
    }).toStrictEqual({
      before: null,
      unpublished: "brain.outcome_changed",
      offered: { version: 2, label: improved.label },
      refused: ["role.forbidden", "role.forbidden", "brain.outcome_changed"],
      raced: ["brain.outcome_changed", "ok"],
      misfiled: "ok",
      baseline: before.baseline,
      linkedAt: before.linkedAt,
      linked: {
        ...before.linked,
        runs: 2,
        completed: 2,
        assessed: 1,
        useful: 0,
        timed: 0,
        savedMinutes: null,
      },
      improved: {
        ...untracked,
        version: 2,
        label: improved.label,
        since: tracked.improved.since,
        runs: 1,
        failed: 1,
        assessed: 1,
        useful: 1,
        timed: 1,
        savedMinutes: -10,
      },
      trackable: null,
    });
  });

  it("keeps assessments to current organization admins of a live workflow, with no person in them, and removes them with the proposal", async () => {
    const { ids, admin, proposal, workflow, at, run, linkId } =
      await linkedTickets();
    const finished = await run("completed", { createdAt: at + 1 });
    const staff = await intakesWith(idp).asStaff();
    const builder = await signedInApi(idp, "builder");
    const sent = {
      ...proposal,
      runId: finished,
      revision: null,
      useful: true,
      minutes: null,
    };
    const refused = await Promise.all(
      [staff, builder.api].flatMap((api) => [
        outcome(api.opportunities.assessRun(sent)),
        outcome(api.opportunities.assessableRuns({ ...proposal, after: null })),
        outcome(
          api.opportunities.withdrawAssessment({
            ...proposal,
            runId: finished,
            revision: "any",
          })
        ),
      ])
    );
    expect(refused).toStrictEqual(
      Array.from({ length: 6 }, () => "role.forbidden")
    );
    const second = await signedInApi(idp, "admin");
    await second.api.opportunities.assessRun(sent);
    await admin.api.members.remove(second.userId);
    await admin.api.members.erase(second.userId, String(second.person.name));
    const kept = await admin.api.opportunities.assessableRuns({
      ...proposal,
      after: null,
    });
    const revision = kept.runs[0]?.assessment?.revision ?? "none";
    const demoted = await signedInApi(idp, "admin");
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(demoted.userId)
      .run();
    const demotedWrites = await Promise.all([
      outcome(demoted.api.opportunities.assessRun({ ...sent, revision })),
      outcome(
        demoted.api.opportunities.withdrawAssessment({
          ...proposal,
          runId: finished,
          revision,
        })
      ),
    ]);
    // Refused by the session, else an empty page from the statement.
    const demotedList = await demoted.api.opportunities
      .assessableRuns({ ...proposal, after: null })
      .catch(refusalCode);
    await admin.api.workflowResources.delete(workflow.id);
    const deleted = await Promise.all([
      outcome(admin.api.opportunities.assessRun({ ...sent, revision })),
      admin.api.opportunities.assessableRuns({ ...proposal, after: null }),
    ]);
    expect({
      kept: kept.runs.map(({ assessment }) => assessment),
      // Refused by the session once it sees the demotion, else by the write.
      demotedWrites: demotedWrites.every((code) =>
        ["brain.outcome_changed", "role.forbidden"].includes(code)
      ),
      demotedList: [
        JSON.stringify({ runs: [], next: null }),
        JSON.stringify("role.forbidden"),
      ].includes(JSON.stringify(demotedList)),
      deleted,
    }).toStrictEqual({
      kept: [judged(true)],
      demotedWrites: true,
      demotedList: true,
      deleted: ["brain.outcome_changed", { runs: [], next: null }],
    });
    await interviewOf(await openLink(ids.pim)).withdraw();
    await eraseOwedOnboardingSources(env);
    const left = await env.DB.prepare(
      "SELECT COUNT(*) AS left FROM opportunity_run_assessments WHERE link_id = ?"
    )
      .bind(linkId)
      .first("left");
    expect(left).toBe(0);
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

  it("size no routine when nobody's own count fits a working week, by their own time or the others'", async () => {
    const ids = await team(seven);
    await mapped(ids);
    await told(ids);
    const sam = await agree(ids.sam, [
      fact("s1", "step", "Answers the phone."),
    ]);
    const reply = fiveToldReply(ids);
    if (!("text" in reply)) {
      throw new Error("A drawing is a text reply.");
    }
    const drawn = z
      .object({ numbers: z.array(z.record(z.string(), z.unknown())) })
      .loose()
      .parse(JSON.parse(reply.text));
    // Max said no time of his own; at Mia's 30 minutes his count is no one's week either.
    const numbers = [
      { person: ids.max, minutes: [] },
      { person: ids.mia, minutes: [20, 30, 40] },
    ].map((given) => ({
      of: "me",
      per: "week",
      quiet: 300,
      busy: 400,
      wrong: -1,
      ...given,
    }));
    const draw = async () =>
      await answering(
        [{ ...reply, text: JSON.stringify({ ...drawn, numbers }) }],
        async () => await onboardingStore(env).drawNext()
      );
    await draw();
    await intake(ids, [zendeskClaim]);
    const { api } = await signedInApi(idp, "admin");
    const sizeNow = async () => {
      const { tickets } = await ticketsOf(api, ids);
      const { routine = "", casesPerWeek, hoursPerWeek } = tickets ?? {};
      const own = await onboardingStore(env).ownCountsOfWorkflows();
      return { own: own[routine], casesPerWeek, hoursPerWeek };
    };
    const checked = await sizeNow();
    // Drawn anew, the counts wait for the next check, and the drawing of
    // before still stands.
    await agree(
      ids.sam,
      [
        fact("s1", "step", "Answers the phone."),
        fact("s2", "step", "Closes the ticket once answered."),
      ],
      sam
    );
    await draw();

    expect({ checked, drawnAnew: await sizeNow() }).toStrictEqual({
      checked: {
        own: [
          { weekly: 350, minutes: null },
          { weekly: 350, minutes: 30 },
        ],
        casesPerWeek: null,
        hoursPerWeek: null,
      },
      drawnAnew: { own: undefined, casesPerWeek: null, hoursPerWeek: null },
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
    // A Home or Library read must leave the abandoned work asleep.
    await expect(
      api.opportunities.discovery("highlight")
    ).resolves.toStrictEqual({
      pending: false,
      highlight: null,
    });
    // Nor does an admin's decision on one of its cards.
    const standing = await onboardingStore(env).standingDrawings();
    const tickets = standing.find(
      ({ team: of, name }) => of === ids.team && name === "handling new tickets"
    );
    await api.opportunities.dismiss({
      routine: tickets?.workflow ?? "",
      evidence: tickets?.source ?? "",
    });
    const other = await signedInApi(idp, "admin");
    const cached = await other.api.whoami();
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(cached.userId)
      .run();
    await expect(outcome(listOpportunities(env, cached))).resolves.toBe(
      "role.forbidden"
    );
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

  it("shows new evidence in the Library but only recommends solved work again after restoration", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow", systems: ["Zendesk"] })]);
    const admin = await signedInApi(idp, "admin");
    const { api } = admin;
    const { tickets } = await ticketsOf(api, ids);
    if (!tickets) {
      throw new Error("Missing ticket proposal.");
    }
    const { routine, evidence } = tickets;
    const before = await api.opportunities.discovery("highlight");
    expect(before.highlight?.routine).toBe(routine);
    await api.opportunities.dismiss({ routine, evidence, reason: "solved" });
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
    const fresh = await signedInApi(idp, "admin");
    const changed = await ticketsOf(fresh.api, ids);
    expect(changed.tickets).toMatchObject({
      routine,
      basis: "both",
      dismissed: false,
      form: "workflow",
    });
    await expect(api.opportunities.discovery("pending")).resolves.toStrictEqual(
      { pending: true, highlight: null }
    );
    await expect(
      api.opportunities.discovery("highlight")
    ).resolves.toStrictEqual({ pending: true, highlight: null });
    const current = changed.tickets;
    if (!current?.previouslySolved) {
      throw new Error("Missing earlier solved decision.");
    }
    const staff = await intakesWith(idp).asStaff();
    const staffCards = await staff.opportunities.list();
    const staffView = staffCards.find((card) => card.routine === routine);
    const previous = current.previouslySolved;
    const undo = {
      routine: current.routine,
      evidence: previous.evidence,
      id: previous.id,
      reason: "solved" as const,
    };
    await fresh.api.opportunities.restore(undo);
    // A lost reply can be retried without a second event.
    await fresh.api.opportunities.restore(undo);
    const events = await allEvents();
    const audit = events.find(
      (event) =>
        event.action === "opportunity.restored" && event.target?.id === routine
    );
    const restored = await api.opportunities.discovery("highlight");
    await erasedBy(admin, people[0] ?? "");
    const at = { routine, evidence };
    const reverted = await ticketsOf(api, ids);
    const plain = await api.opportunities.dismiss(at);
    const staleSolved = await outcome(fresh.api.opportunities.restore(undo));
    const stillPlain = await ticketsOf(api, ids);
    await api.opportunities.restore({ ...at, ...plain });
    const newer = await api.opportunities.dismiss({ ...at, reason: "solved" });
    // Force a clock collision with the first decision.
    await env.DB.prepare(
      "UPDATE opportunity_dismissals SET created_at = ? WHERE id = ?"
    )
      .bind(previous.solvedAt, newer.id)
      .run();
    const sameTimestamp = await outcome(fresh.api.opportunities.restore(undo));
    const staleHide = await outcome(
      fresh.api.opportunities.restore({ ...at, ...plain })
    );
    const stillSolved = await ticketsOf(api, ids);
    const finalEvents = await allEvents();
    const restores = finalEvents.filter(
      (event) =>
        event.action === "opportunity.restored" && event.target?.id === routine
    );
    expect({
      routine: restored.highlight?.routine,
      changed: restored.highlight?.key !== before.highlight?.key,
      staff: staffView?.previouslySolved,
      audit: audit?.detail,
      reverted: reverted.tickets?.evidence,
      staleSolved,
      sameTimestamp,
      staleHide,
      plain: stillPlain.tickets?.dismissal,
      newer: stillSolved.tickets?.dismissal,
      restores: restores.length,
      plainAudit: restores.find((event) => event.detail?.id === plain.id)
        ?.detail,
    }).toStrictEqual({
      routine,
      changed: true,
      staff: undefined,
      audit: { evidence, id: previous.id, reason: "solved" },
      reverted: evidence,
      staleSolved: "brain.opportunity_changed",
      sameTimestamp: "brain.opportunity_changed",
      staleHide: "brain.opportunity_changed",
      plain,
      newer,
      restores: 2,
      plainAudit: { ...plain, evidence },
    });
  });

  it("undoes only the exact solved decision a fresh card identified, preserving later hides", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow", systems: ["Zendesk"] })]);
    const admin = await signedInApi(idp, "admin");
    const { api } = admin;
    const read = async () => {
      const { tickets } = await ticketsOf(api, ids);
      if (!tickets) {
        throw new Error("Missing ticket proposal.");
      }
      return tickets;
    };
    const solve = async ({ routine, evidence }: Opportunity) => {
      await api.opportunities.dismiss({ routine, evidence, reason: "solved" });
    };
    const original = await read();
    await solve(original);
    const people = await membersOf(10);
    await teamAs(ids.team, "Ops", ...people);
    const first = { step: "tickets.read", system: "zendesk", writes: false };
    const last = { step: "mail.send", system: "microsoft", writes: false };
    await recordEvents(env, eachTook(people.slice(0, 5), first, last));
    const paired = await read();
    await solve(paired);
    await recordEvents(
      env,
      eachTook(people.slice(5), first, { ...last, writes: true })
    );
    const changed = await read();
    const previous = changed.previouslySolved;
    if (!previous) {
      throw new Error("Missing solved decisions.");
    }
    expect(previous).toMatchObject({ count: 2, evidence: paired.evidence });
    const { routine, evidence } = changed;
    const undo = {
      routine,
      evidence: previous.evidence,
      id: previous.id,
      reason: "solved" as const,
    };
    const stale = await outcome(
      api.opportunities.restore({ ...undo, id: crypto.randomUUID() })
    );
    const unchanged = await read();
    expect({ stale, previous: unchanged.previouslySolved }).toStrictEqual({
      stale: "brain.opportunity_changed",
      previous,
    });
    await api.opportunities.restore(undo);
    const earlier = await read();
    expect(earlier.previouslySolved).toMatchObject({
      count: 1,
      evidence: original.evidence,
    });
    await expect(
      api.opportunities.discovery("highlight")
    ).resolves.toMatchObject({ highlight: null });
    if (!earlier.previouslySolved) {
      throw new Error("Missing initial decision.");
    }
    await api.opportunities.dismiss({ routine, evidence });
    await api.opportunities.restore({
      routine,
      evidence: earlier.previouslySolved.evidence,
      id: earlier.previouslySolved.id,
      reason: "solved",
    });
    await expect(read()).resolves.toMatchObject({
      routine,
      evidence,
      dismissed: true,
    });
    for (const person of people.slice(0, 6)) {
      // oxlint-disable-next-line no-await-in-loop -- one member erasure at a time
      await erasedBy(admin, person);
    }
  });

  it("keeps a connection-only recommendation in the list without offering a disabled action", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "connection" })]);
    const { api } = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    expect(tickets?.form).toBe("connection");
    await expect(api.opportunities.discovery("pending")).resolves.toStrictEqual(
      { pending: false, highlight: null }
    );
  });

  it("keeps a solved decision over a competing hide and audits each change once", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow" })]);
    const { api } = await signedInApi(idp, "admin");
    const other = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    if (!tickets) {
      throw new Error("Missing ticket proposal.");
    }
    const at = { routine: tickets.routine, evidence: tickets.evidence };
    const solve = { ...at, reason: "solved" as const };
    const plain = await api.opportunities.dismiss(at);
    await expect(other.api.opportunities.dismiss(at)).resolves.toStrictEqual(
      plain
    );
    const solved = await other.api.opportunities.dismiss(solve);
    expect(solved.id).not.toBe(plain.id);
    const staleHide = await outcome(
      api.opportunities.restore({ ...at, ...plain })
    );
    await expect(api.opportunities.dismiss(solve)).resolves.toStrictEqual(
      solved
    );
    await expect(outcome(api.opportunities.dismiss(at))).resolves.toBe(
      "brain.opportunity_changed"
    );
    const events = await allEvents();
    const writes = events.filter(
      (event) =>
        event.action === "opportunity.dismissed" &&
        event.target?.id === at.routine
    );
    const wrongReason = await outcome(
      api.opportunities.restore({ ...at, ...solved, reason: null })
    );
    await api.opportunities.restore({ ...at, ...solved });
    const [hide, winner] = await Promise.all([
      outcome(api.opportunities.dismiss(at)),
      other.api.opportunities.dismiss(solve),
    ]);
    const after = await ticketsOf(api, ids);
    expect({
      staleHide,
      wrongReason,
      expectedHide: ["ok", "brain.opportunity_changed"].includes(hide),
      writes: writes.map((event) => event.detail),
      decision: after.tickets?.dismissal,
    }).toStrictEqual({
      staleHide: "brain.opportunity_changed",
      wrongReason: "brain.opportunity_changed",
      expectedHide: true,
      writes: [
        { evidence: at.evidence, ...plain },
        { evidence: at.evidence, ...solved },
      ],
      decision: { ...winner, reason: "solved" },
    });
  });

  it("refuses a dismissal when the admin loses access between listing and the write", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow" })]);
    const { api } = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    if (!tickets) {
      throw new Error("Missing ticket proposal.");
    }
    const { routine, evidence } = tickets;
    const other = await signedInApi(idp, "admin");
    const cached = await other.api.whoami();
    const db = racingDb(async (database) => {
      await database
        .prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
        .bind(cached.userId)
        .run();
    });
    await expect(
      outcome(
        dismissOpportunity({ ...env, DB: db }, cached, { routine, evidence })
      )
    ).resolves.toBe("role.forbidden");
    const after = await ticketsOf(api, ids);
    expect(after.tickets).toMatchObject({
      routine,
      evidence,
      dismissed: false,
    });
    const events = await allEvents();
    expect(
      events.filter(
        (event) =>
          event.action === "opportunity.dismissed" &&
          event.target?.id === routine
      )
    ).toHaveLength(0);
  });

  it("refuses staff and a cached admin after demotion without changing decisions or their audit trail", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "workflow" })]);
    const { api } = await signedInApi(idp, "admin");
    const staff = await intakesWith(idp).asStaff();
    const other = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    if (!tickets) {
      throw new Error("Missing ticket proposal.");
    }
    const at = { routine: tickets.routine, evidence: tickets.evidence };
    const solve = { ...at, reason: "solved" as const };
    const decision = await api.opportunities.dismiss(at);
    const undo = { ...at, ...decision };
    const cached = await other.api.whoami();
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(cached.userId)
      .run();
    const changes = async () => {
      const events = await allEvents();
      return events.filter(
        (event) =>
          event.target?.id === at.routine &&
          event.action.startsWith("opportunity.")
      );
    };
    const before = await changes();
    await expect(
      Promise.all([
        outcome(staff.opportunities.dismiss(solve)),
        outcome(staff.opportunities.restore(undo)),
        outcome(dismissOpportunity(env, cached, solve)),
        outcome(restoreOpportunity(env, cached, undo)),
      ])
    ).resolves.toStrictEqual([
      "role.forbidden",
      "role.forbidden",
      "role.forbidden",
      "role.forbidden",
    ]);
    const after = await ticketsOf(api, ids);
    expect(after.tickets?.dismissal).toStrictEqual(decision);
    await expect(changes()).resolves.toStrictEqual(before);
  });

  it("mark a dismissed opportunity for every admin until its evidence changes or an admin restores it", async () => {
    const { ids, sam } = await drawnTeam();
    await proposed([proposing({ form: "workflow" })]);
    const { api } = await signedInApi(idp, "admin");
    const initial = await api.opportunities.discovery("highlight");
    const demoted = await signedInApi(idp, "admin");
    await demoted.api.opportunities.discovery("highlight");
    await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
      .bind(demoted.userId)
      .run();
    const lost = await demoted.api.opportunities
      .discovery("highlight")
      .catch(refusalCode);
    const other = await signedInApi(idp, "admin");
    const { tickets } = await ticketsOf(api, ids);
    if (tickets === undefined) {
      throw new Error("The tickets were never listed.");
    }
    const at = { routine: tickets.routine, evidence: tickets.evidence };
    const decision = await api.opportunities.dismiss(at);
    const dismissed = await ticketsOf(other.api, ids);
    await expect(
      other.api.opportunities.discovery("highlight")
    ).resolves.toStrictEqual({
      pending: false,
      highlight: null,
    });
    // The other admin restores it, and dismisses it again.
    await other.api.opportunities.restore({ ...at, ...decision });
    const restored = await ticketsOf(api, ids);
    await expect(
      api.opportunities.discovery("highlight")
    ).resolves.toStrictEqual(initial);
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
    await proposed([proposing({ form: "workflow" })]);
    const redrawn = await ticketsOf(api, ids);
    const changed = await api.opportunities.discovery("highlight");
    expect([
      initial.highlight?.routine,
      changed.highlight?.routine,
    ]).toStrictEqual([tickets.routine, tickets.routine]);
    expect(changed.highlight?.key).not.toBe(initial.highlight?.key);
    expect({
      withheld:
        lost === "role.forbidden" ||
        (typeof lost === "object" && !lost.pending && lost.highlight === null),
      dismissed: dismissed.tickets?.dismissed,
      restored: restored.tickets?.dismissed,
      redrawn: redrawn.tickets?.dismissed,
      newEvidence: redrawn.tickets?.evidence !== tickets.evidence,
    }).toStrictEqual({
      withheld: true,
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

  it("only checks shared tools for undismissed activity when descriptions cannot establish a pending suggestion", async () => {
    const { ids } = await drawnTeam();
    await proposed([proposing({ form: "skill" })]);
    const { admin, cards, people } = await observedMail();
    const google = await connectedAccount(
      admin,
      "google",
      `mail-${crypto.randomUUID()}`
    );
    const microsoft = await connectedAccount(
      admin,
      "microsoft",
      `office-${crypto.randomUUID()}`
    );
    const me = await admin.api.whoami();
    const check = async (mode: "pending" | "highlight" = "pending") => {
      const calls: string[] = [];
      const discovery = await discoverOpportunities(
        {
          ...env,
          CONNECT: new Proxy(env.CONNECT, {
            get(target, property): unknown {
              if (property === "listConnections") {
                return async (
                  ...args: Parameters<typeof target.listConnections>
                ) => {
                  calls.push("list");
                  return await target.listConnections(...args);
                };
              }
              if (property === "connectionToolChoices") {
                return async (
                  ...args: Parameters<typeof target.connectionToolChoices>
                ) => {
                  calls.push(
                    z.object({ connectionId: z.string() }).parse(args[0])
                      .connectionId
                  );
                  return await target.connectionToolChoices(...args);
                };
              }
              return Reflect.get(target, property);
            },
          }),
        },
        me,
        mode
      );
      return { pending: discovery.pending, calls };
    };
    const { tickets } = await ticketsOf(admin.api, ids);
    const [mail] = await cards();
    if (!tickets || !mail) {
      throw new Error("Missing routines.");
    }
    const described = await check();
    await admin.api.opportunities.dismiss({
      routine: tickets.routine,
      evidence: tickets.evidence,
    });
    const unhandled = await check();
    await admin.api.opportunities.dismiss({
      routine: mail.routine,
      evidence: mail.evidence,
    });
    const hidden = await check();
    await expect(check("highlight")).resolves.toStrictEqual({
      pending: false,
      calls: [],
    });
    const office = await membersOf(5);
    await namedTeam("Office", ...office);
    await recordEvents(
      env,
      eachTook(
        office,
        { system: "microsoft", step: "one.read", writes: false },
        { system: "microsoft", step: "two.read", writes: false }
      )
    );
    const relevant = await check();
    await admin.api.connections.disconnect(google);
    await admin.api.connections.disconnect(microsoft);
    await erasedBy(admin, people[0] ?? "");
    await erasedBy(admin, office[0] ?? "");
    expect({ described, unhandled, hidden, relevant }).toStrictEqual({
      described: { pending: true, calls: [] },
      unhandled: { pending: true, calls: ["list", google] },
      hidden: { pending: false, calls: [] },
      relevant: { pending: false, calls: ["list", microsoft] },
    });
  });

  it.each(["pending", "highlight"] as const)(
    "respects a dismissal or demotion that lands while Connect is listing shared systems for %s",
    async (mode) => {
      const { admin, people, read, get, cards } = await observedMail();
      const connection = await connectedAccount(
        admin,
        "google",
        `mail-${crypto.randomUUID()}`
      );
      const yesterday = new Date(Date.now() - 24 * 3_600_000);
      await recordEvents(
        env,
        eachTook(people, read, get, 0).map((event) => ({
          ...event,
          at: yesterday,
        }))
      );
      const [card] = await cards();
      if (!card) {
        throw new Error("Missing observed routine.");
      }
      const { routine, evidence } = card;
      const other = await signedInApi(idp, "admin");
      const me = await other.api.whoami();
      const competing = async (change: () => Promise<void>) =>
        await discoverOpportunities(
          {
            ...env,
            CONNECT: new Proxy(env.CONNECT, {
              get(target, property): unknown {
                if (property !== "listConnections") {
                  return Reflect.get(target, property);
                }
                return async (
                  ...args: Parameters<typeof target.listConnections>
                ) => {
                  const result = await target.listConnections(...args);
                  await change();
                  return result;
                };
              },
            }),
          },
          me,
          mode
        );
      await expect(
        admin.api.opportunities.discovery("highlight")
      ).resolves.toMatchObject({ highlight: { routine } });
      const dismissed = await competing(async () => {
        await admin.api.opportunities.dismiss({ routine, evidence });
      });
      const decision = await admin.api.opportunities.dismiss({
        routine,
        evidence,
      });
      await admin.api.opportunities.restore({ routine, evidence, ...decision });
      const demoted = await competing(async () => {
        await env.DB.prepare(
          "UPDATE members SET role = 'user' WHERE user_id = ?"
        )
          .bind(me.userId)
          .run();
      });
      const none = { pending: false, highlight: null };
      expect({ dismissed, demoted }).toStrictEqual({
        dismissed: none,
        demoted: none,
      });
      await expect(
        competing(() => {
          throw new Error("A demoted reader reached Connect.");
        })
      ).resolves.toStrictEqual(none);
      await admin.api.connections.disconnect(connection);
      await erasedBy(admin, people[0] ?? "");
    }
  );

  it("hides activity by its evidence without reading what the company connected", async () => {
    const { admin, people, cards } = await observedMail();
    const [card] = await cards();
    if (card === undefined) {
      throw new Error("No activity is listed.");
    }
    const { routine, evidence } = card;
    const person = await admin.api.whoami();
    const connect = new Proxy(env.CONNECT, {
      get: (target, name): unknown => {
        if (name === "listConnections") {
          return async () => {
            await Promise.reject(new Error("Connections were read"));
          };
        }
        const value: unknown = Reflect.get(target, name);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });

    await dismissOpportunity({ ...env, CONNECT: connect }, person, {
      routine,
      evidence,
    });

    await expect(cards()).resolves.toMatchObject([
      { routine, evidence, dismissed: true },
    ]);
    // Four people's activity shows nothing: none is left for other tests.
    await erasedBy(admin, people[0] ?? "");
  });

  it("suggests exploring only observed actions offered by active shared connections", async () => {
    const { admin, people, read, get, cards } = await observedMail();
    await expect(cards()).resolves.toMatchObject([
      { form: null, setup: ["Google Workspace"] },
    ]);
    const connectionId = await connectedAccount(
      admin,
      "google",
      `mail-${crypto.randomUUID()}`
    );
    const { requests, result } = await answering([], async () => await cards());
    expect({
      calls: requests.length,
      source: result[0]?.drawingSource,
      discovery: await admin.api.opportunities.discovery("highlight"),
    }).toStrictEqual({
      calls: 0,
      source: undefined,
      discovery: { pending: true, highlight: null },
    });
    expect(result).toMatchObject([
      {
        basis: "observed",
        steps: [],
        seen: {
          repeated: false,
          steps: [{ step: read.step }, { step: get.step }],
        },
        casesPerWeek: null,
        hoursPerWeek: null,
        setup: [],
        form: "workflow",
        covers: null,
      },
    ]);
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    await recordEvents(
      env,
      eachTook(people, read, get, 0).map((event) => ({
        ...event,
        at: yesterday,
      }))
    );
    const repeated = await admin.api.opportunities.discovery("highlight");
    const workflow = await admin.api.workflowResources.create(
      `mail-${unique()}`
    );
    await publishAs(admin, workflow.id, greetingOf());
    const grant = await requestGranted(idp, admin, {
      subject: { type: "workflow", workflowId: workflow.id },
      object: { type: "connection", connectionId },
      actions: [read.step, get.step],
      binding: "MAIL",
    });
    const [related] = await cards();
    const covered = await admin.api.opportunities.discovery("highlight");
    await admin.api.permissions.revoke(grant);
    const [revoked] = await cards();
    expect([
      result[0]?.relatedAutomation,
      repeated.highlight?.reason,
      related?.relatedAutomation,
      covered.highlight,
      revoked?.relatedAutomation,
    ]).toStrictEqual([undefined, "repeated", true, null, undefined]);

    await recordEvents(
      env,
      eachTook(
        people,
        { ...read, step: "missing.action" },
        { ...get, step: "another.missing" },
        0
      )
    );
    const unavailable = await cards();
    await admin.api.connections.disconnect(connectionId);
    await erasedBy(admin, people[0] ?? "");
    expect({ unavailable, erased: await cards() }).toMatchObject({
      unavailable: [{ form: null, setup: [] }],
      erased: [],
    });
  });

  it("suggests checking a published App only for available tools and shared grants", async () => {
    const { admin, people, read, get, cards } = await observedMail();
    const connectionId = await connectedAccount(
      admin,
      "google",
      `mail-${crypto.randomUUID()}`
    );
    const { id: appId } = await admin.api.apps.create({ name: "Mail review" });
    await publishApp(admin.api, appId, notesFiles);
    const appGrant = await requestGranted(idp, admin, {
      subject: { type: "app", appId },
      object: { type: "connection", connectionId },
      actions: [read.step, get.step],
      binding: "MAIL",
    });
    await expect(cards()).resolves.toMatchObject([
      { form: "workflow", relatedAutomation: true },
    ]);
    const staff = await intakesWith(idp).asStaff();
    const suggestion = async (
      api: typeof staff | typeof admin.api = admin.api
    ) => {
      const listed = await cards(api);
      return listed.map(({ form, relatedAutomation }) => [
        form,
        relatedAutomation,
      ]);
    };
    const none = [[null, undefined]];
    await expect(suggestion(staff)).resolves.toStrictEqual(none);
    const block = async (blocked: boolean) => {
      await admin.api.connections.blockSuiteTools({
        provider: "google",
        changes: [{ tool: read.step, blocked }],
      });
    };
    try {
      await block(true);
      await expect(suggestion()).resolves.toStrictEqual(none);
    } finally {
      await block(false);
    }
    try {
      await admin.api.connections.setToolClass("read-own", { who: "nobody" });
      await expect(suggestion()).resolves.toStrictEqual(none);
    } finally {
      await admin.api.connections.setToolClass("read-own", { who: "everyone" });
    }
    // Even if stored against a shared connection, a private grant cannot imply coverage.
    await env.DB.prepare("UPDATE permissions SET personal = 1 WHERE id = ?")
      .bind(appGrant)
      .run();
    const shared = await suggestion();
    const [subject = ""] = String(admin.person.email).split("@");
    const personal = await connectedAccount(
      admin,
      "google",
      subject,
      "personal"
    );
    await env.DB.prepare("UPDATE permissions SET object_id = ? WHERE id = ?")
      .bind(personal, appGrant)
      .run();
    await admin.api.connections.disconnect(connectionId);
    expect({ shared, personal: await suggestion() }).toStrictEqual({
      shared: [["workflow", undefined]],
      personal: none,
    });
    await admin.api.connections.disconnect(personal);
    await erasedBy(admin, people[0] ?? "");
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
    await connectedAccount(admin, "google", `team-${crypto.randomUUID()}`);
    const google = await ticketsOf(admin.api, ids);
    await connectedAccount(admin, "microsoft", `team-${crypto.randomUUID()}`);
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

  it("breaks equal activity ties by routine and puts repeat evidence ahead until dismissed", async () => {
    const admin = await signedInApi(idp, "admin");
    const east = await membersOf(5);
    const west = await membersOf(5);
    const teams = [
      await teamAs("orders-west", "West", ...west),
      await teamAs("orders-east", "East", ...east),
    ];
    const first = { system: "orders", step: "orders.read", writes: false };
    const last = { system: "stock", step: "stock.check", writes: false };
    const cards = async () => {
      const listed = await admin.api.opportunities.list();
      return listed.filter((card) => teams.includes(card.team));
    };
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    await recordEvents(
      env,
      eachTook([...west, ...east], first, last, 0).map((event) => ({
        ...event,
        at: yesterday,
      }))
    );
    const tied = await cards();
    await recordEvents(env, eachTook(west, first, last, 0));
    const repeated = await cards();
    const [top] = repeated;
    if (top === undefined) {
      throw new Error("Missing repeated routine");
    }
    const at = { routine: top.routine, evidence: top.evidence };
    const decision = await admin.api.opportunities.dismiss(at);
    const hidden = await cards();
    await admin.api.opportunities.restore({ ...at, ...decision });
    const restored = await cards();
    expect(
      [tied, repeated, hidden, restored].map((list) =>
        list.map((card) => card.team)
      )
    ).toStrictEqual([teams.toReversed(), teams, teams.toReversed(), teams]);
    expect(top.seen?.repeated).toBeTruthy();
    expect(tied.find((card) => card.team === top.team)?.evidence).toBe(
      top.evidence
    );
    await erasedBy(admin, east[0] ?? "");
    await erasedBy(admin, west[0] ?? "");
  });

  it("ranks current assessments above old dismissal history and starts an improvement unassessed", async () => {
    const { ids } = await drawnTeam();
    const drawings = await onboardingStore(env).standingDrawings();
    const ticketsDrawing = drawings.find(
      (card) => card.team === ids.team && card.name === "handling new tickets"
    );
    if (ticketsDrawing === undefined) {
      throw new Error("Missing ticket drawing.");
    }
    const workflow = `onb-wf-${unique()}`;
    await drawingHeld({
      workflow,
      team: ids.team,
      name: "planning the rota",
      drawing: {
        ...ticketsDrawing.drawing,
        workflowId: workflow,
        id: `onb-wv-${unique()}`,
        starts: "",
        steps: ["Check availability.", "Assign shifts.", "Send the rota."].map(
          (text) => ({
            text,
            who: "",
            tool: "",
            minutes: null,
            documented: true,
          })
        ),
        volumes: [],
        takes: null,
      },
    });
    await proposed([
      proposing({ form: "workflow" }),
      proposing({ form: "workflow" }),
    ]);
    const admin = await signedInApi(idp, "admin");
    const { api } = admin;
    const people = await membersOf(10);
    await teamAs(ids.team, "Ops", ...people);
    const first = { step: "tickets.read", system: "zendesk", writes: false };
    const last = { step: "mail.send", system: "microsoft", writes: false };
    await recordEvents(env, eachTook(people.slice(0, 5), first, last));
    const { tickets } = await ticketsOf(api, ids);
    if (tickets?.basis !== "both") {
      throw new Error("Expected tickets paired with observed activity.");
    }
    const { routine, evidence } = tickets;
    await api.opportunities.dismiss({ routine, evidence, reason: "solved" });
    await recordEvents(
      env,
      eachTook(people.slice(5), first, { ...last, writes: true })
    );
    const listed = await api.opportunities.list();
    const current = listed.find((card) => card.routine === routine);
    expect(current).toMatchObject({
      basis: "both",
      dismissed: false,
      drawingSource: tickets.drawingSource,
    });
    const adopted = await linkProposal(admin, current);
    const rota = await linkProposal(
      admin,
      listed.find((card) => card.routine === workflow)
    );
    const order = async () => {
      const cards = await api.opportunities.list();
      return cards
        .filter((card) => card.team === ids.team)
        .map((card) => card.routine);
    };
    const ticketsFirst = [routine, rota.proposal.routine];
    await expect(order()).resolves.toStrictEqual(ticketsFirst);
    const assessRota = assessing(api, rota.proposal);
    const assessTickets = assessing(api, adopted.proposal);
    // A tie still needs attention. Two useful reports out of three do not.
    expect([
      await assessRota(await rota.run("completed"), false),
      await assessRota(await rota.run("completed"), true),
      await assessTickets(await adopted.run("completed"), true),
      await assessTickets(await adopted.run("completed"), true),
      await assessTickets(await adopted.run("completed"), false),
    ]).toStrictEqual(["ok", "ok", "ok", "ok", "ok"]);
    await expect(order()).resolves.toStrictEqual([
      rota.proposal.routine,
      routine,
    ]);
    await publishAs(
      admin,
      adopted.workflow.id,
      greetingOf(undefined, "Improved")
    );
    await api.opportunities.trackVersion({ ...adopted.proposal, version: 2 });
    await expect(order()).resolves.toStrictEqual(ticketsFirst);
    for (const person of people.slice(0, 6)) {
      // oxlint-disable-next-line no-await-in-loop -- one member erasure at a time
      await erasedBy(admin, person);
    }
  });

  it("prioritizes unaddressed work and applies only current admins’ verified feedback to the ranking", async () => {
    const { ids, admin, proposal, run, read, workflow } = await linkedTickets();
    const staff = await intakesWith(idp).asStaff();
    const people = await membersOf(10);
    const group = await namedTeam("Orders", ...people);
    const first = { system: "orders", step: "orders.read", writes: false };
    const last = { system: "stock", step: "stock.check", writes: false };
    await recordEvents(env, eachTook(people.slice(0, 5), first, last));
    const cards = async (api: typeof staff | typeof admin.api = admin.api) => {
      const listed = await api.opportunities.list();
      return listed.filter(
        (card) => card.team === group || card.team === ids.team
      );
    };
    const order = async (api: typeof staff | typeof admin.api = admin.api) => {
      const listed = await cards(api);
      return listed.map((card) => card.team);
    };
    const adopted = [group, ids.team];
    const original = [ids.team, group];
    const before = { admin: await order(), staff: await order(staff) };
    const [card] = await cards();
    if (card === undefined) {
      throw new Error("Missing observed routine");
    }
    const { routine, evidence } = card;
    await expect(
      outcome(
        admin.api.opportunities.dismiss({ routine, evidence: "invented" })
      )
    ).resolves.toBe("brain.opportunity_changed");
    const decision = await admin.api.opportunities.dismiss({
      routine,
      evidence,
      reason: "solved",
    });
    const events = await allEvents();
    expect(
      events.find(
        (event) =>
          event.action === "opportunity.dismissed" &&
          event.target?.id === routine
      )?.detail
    ).toStrictEqual({ evidence, id: decision.id, reason: "solved" });
    const hidden = await order();
    await recordEvents(
      env,
      eachTook(people.slice(5), first, { ...last, writes: true })
    );
    await expect(cards()).resolves.toMatchObject([
      { team: ids.team, hoursPerWeek: 16.8 },
      { team: group, dismissed: false },
    ]);
    const runId = await run("completed");
    const executed = await order();
    const assess = assessing(admin.api, proposal);
    await assess(runId, false);
    const unhelpful = await order();
    const { linked } = await read();
    const tokens = await tokensOf(admin.api, proposal);
    const revision = tokens.get(runId);
    if (revision === null || revision === undefined) {
      throw new Error("Missing assessment");
    }
    await admin.api.opportunities.withdrawAssessment({
      ...proposal,
      runId,
      revision,
    });
    const withdrawn = await order();
    await assess(runId, true);
    const useful = { admin: await order(), staff: await order(staff) };
    await admin.api.workflowResources.delete(workflow.id);
    expect({
      before,
      hidden,
      executed,
      unhelpful,
      saved: linked.savedMinutes,
      withdrawn,
      useful,
      deleted: await order(),
    }).toStrictEqual({
      before: { admin: adopted, staff: original },
      hidden: original,
      executed: original,
      unhelpful: adopted,
      saved: null,
      withdrawn: original,
      useful: { admin: adopted, staff: original },
      deleted: original,
    });
    for (const person of people.slice(0, 6)) {
      // oxlint-disable-next-line no-await-in-loop -- one member erasure at a time
      await erasedBy(admin, person);
    }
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
    // A routine described without counts can qualify on a shared system
    // alone. Do not invent a time estimate or infer repeated activity.
    const reply = fiveToldReply(ids);
    const details = drawnSchema.parse(
      JSON.parse("text" in reply ? reply.text : "{}")
    );
    await answering(
      [proposing({ ...details, numbers: [] })],
      async () => await store.drawNext()
    );
    await intake(ids, [zendeskClaim]);
    await proposed([proposing({ form: "workflow" })]);
    const paired = await listed();
    await expect(
      admin.api.opportunities.discovery("highlight")
    ).resolves.toMatchObject({
      highlight: { routine: paired[0]?.routine, reason: "shared-system" },
    });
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
    // Synced files belong to each owner, but the actor is unknown.
    await recordEvents(
      env,
      eachTook(
        finance,
        { step: "file.added", system: "microsoft", writes: false },
        { step: "file.changed", system: "microsoft", writes: false }
      ).map((event) => ({ ...event, item: "invoice" }))
    );
    const passive = await admin.api.opportunities.list();
    expect(passive.filter((card) => card.team === financeTeam)).toStrictEqual(
      []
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
            repeated: false,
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
            repeated: false,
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

  it("count a system seen as described where the text names it or a product it reaches whole, before any proposal", async () => {
    const named = { basis: "both", differs: { seenOnly: [], toldOnly: null } };
    const unnamed = {
      basis: "both",
      differs: { seenOnly: ["Microsoft 365"], toldOnly: null },
    };

    expect({
      outlook: await differsOf("Send the answer by Outlook."),
      microsoftTeams: await differsOf("Send the answer in Microsoft Teams."),
      // A word of a product's name, or the connector's id alone, is not it.
      teams: await differsOf("Send the answer across the teams."),
      microsoft: await differsOf("Send the answer by Microsoft."),
    }).toStrictEqual({
      outlook: named,
      microsoftTeams: named,
      teams: unnamed,
      microsoft: unnamed,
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
    await recordEvents(env, eachTook(ops.slice(5), ticketsRead, answered, 3));
    const pairedTiming = await listedWhere(
      ({ name }) => name === "handling new tickets"
    );
    // Seen only: hidden, then a timing moves, then five write in another system.
    await recordEvents(env, eachTook(finance.slice(0, 5), invoicesRead, rows));
    const observed = await listedWhere(({ basis }) => basis === "observed");
    await hide(observed);
    await recordEvents(
      env,
      eachTook(finance.slice(5, 10), invoicesRead, rows, 3)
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
      discovery: await outcome(api.opportunities.discovery("highlight")),
      list: await outcome(api.opportunities.list()),
      dismiss: await outcome(api.opportunities.dismiss(at)),
      restore: await outcome(
        api.opportunities.restore({ ...at, id: "absent", reason: null })
      ),
    }).toStrictEqual({
      discovery: "role.forbidden",
      list: "role.forbidden",
      dismiss: "role.forbidden",
      restore: "role.forbidden",
    });
  });
});
