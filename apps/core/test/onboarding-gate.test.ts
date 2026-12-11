import type { AuditEvent } from "@grasp-os/shared/audit";
import type { OnboardingView, Roster } from "@grasp-os/shared/onboarding";
import { noContext } from "@grasp-os/shared/onboarding-context";
import {
  defaultFlow,
  flowPresets,
  flowScreens,
} from "@grasp-os/shared/onboarding-flow";
import type { OnboardingFlow } from "@grasp-os/shared/onboarding-flow";
import type { GateThreshold } from "@grasp-os/shared/onboarding-gate";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { signInConfig } from "../src/auth/config.ts";
import { memberFromDirectory } from "../src/auth/directory-members.ts";
import {
  closeGate,
  gateView,
  mayComeIn,
  memberMayBeIn,
} from "../src/onboarding/gate.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import type { Onboarding } from "../src/onboarding/store.ts";
import { adminCommands, adminSnapshot } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { racingDb, steppedDb } from "./racing-db.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  entraPerson,
  openRpc,
  outcome,
  refusal,
  signIn,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
  whoami,
} from "./sign-in.ts";

// The gate of a deployment that is onboarding (src/onboarding/gate.ts):
// while it is closed, only the company's admins and Grasp's staff come in. From the threat model (GRA-307, W10), the ways it can fail,
// tried here:
//
// - Someone in the company signing in while it is closed, or keeping a
//   session from before it closed.
// - Closing or opening it without a trace of the staff member, from
//   Grasp's admin (admin-command.ts tries who may give a command).

const idp = mockIdp();

/** The admin `SIGN_IN` names in the tests' config: one account, every time. */
const theAdmin = entraPerson(acmeTenant, "acme.test", {
  email: "ada@acme.test",
});
const configuredAdmin = () => theAdmin;

/** The ISO day `offset` days from today. */
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Grasp's staff, on a connection of their own. */
const asStaff = async () => {
  const session = await signedIn(idp, "grasp-staff", staffPerson());
  const { core } = await openRpc(session);
  return await core.authenticate();
};

/** Whether `cookie`'s session still opens the platform. */
const signedInStill = async (cookie: string): Promise<boolean> =>
  (await refusal(whoami(cookie))) === "ok";

const actionsOf = (events: AuditEvent[]) => events.map(({ action }) => action);

/**
 * A member the directory made before they ever signed in, with `role`:
 * their user still holds the directory's placeholder address, so only
 * their Entra object id says who they are.
 */
const fromDirectory = async (role: "admin" | "user") => {
  const person = entraPerson(acmeTenant);
  const oid = String(person.oid);
  const member = await memberFromDirectory(env, oid, {
    id: oid,
    name: String(person.name),
    email: String(person.email),
    department: "",
    title: "",
    manager: null,
  });
  await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
    .bind(role, member)
    .run();
  return { person, member };
};

/** Every test leaves the deployment open, as it found it. */
const reopen = async () => {
  await adminCommands().open();
};

/**
 * Every screen of the default flow kept as finished, as the last screen
 * does, without the opening it then makes: as where that failed.
 */
const finishedWithoutOpening = async () => {
  await runInDurableObject(onboardingStore(env), async (store: Onboarding) => {
    await store.finishSteps(flowScreens(defaultFlow), {
      type: "person",
      userId: "admin",
    });
  });
};

/** Every screen unfinished again: a later flow's screens start undone. */
const unfinished = async () => {
  await runInDurableObject(onboardingStore(env), (_instance, state) => {
    state.storage.sql.exec("UPDATE onboarding SET place = NULL");
  });
};

/** The gate as Grasp's admin reads it, in the snapshot. */
const gateNow = async () => {
  const { gate } = await adminSnapshot();
  return gate;
};

describe("while the company is onboarding", () => {
  afterEach(reopen);

  it("lets in only the configured admins and staff: anyone else gets no user, no session, and the waiting page", async () => {
    await adminCommands().close();
    const member = entraPerson(acmeTenant);
    const refused = await signIn(idp, "microsoft", member);
    const admin = await signIn(idp, "microsoft", configuredAdmin());
    const { results } = await env.DB.prepare(
      "SELECT id FROM users WHERE email = ?"
    )
      .bind(member.email)
      .all();
    expect({
      session: refused.session,
      error: new URL(refused.location ?? "", "https://x.test").searchParams.get(
        "error"
      ),
      users: results.length,
      admin: admin.session !== undefined,
      staff: (await asStaff()) !== undefined,
    }).toStrictEqual({
      session: undefined,
      error: "not_open_yet",
      users: 0,
      admin: true,
      staff: true,
    });
  });

  it("is every admin's to come in for, whoever made them one or invited them as one, and no other member's", async () => {
    // Admins the deployment's config doesn't name: one a member already,
    // one an admin's invitation makes one as they join.
    const second = await signedInWithRole(idp, "admin");
    const inviter = await signedInApi(idp, "admin");
    const invited = entraPerson(acmeTenant);
    await inviter.api.members.invite(String(invited.email), "admin");
    const member = await signedInWithRole(idp, "user");
    await adminCommands().close();

    const again = await signIn(idp, "microsoft", second.person);
    const joined = await signIn(idp, "microsoft", invited);
    const waiting = await signIn(idp, "microsoft", member.person);
    const joinedAs =
      joined.session === undefined ? undefined : await whoami(joined.session);
    expect({
      kept: await signedInStill(second.session),
      again: again.session !== undefined,
      joinedAs: joinedAs?.role,
      member: await signedInStill(member.session),
      waiting: new URL(
        waiting.location ?? "",
        "https://x.test"
      ).searchParams.get("error"),
    }).toStrictEqual({
      kept: true,
      again: true,
      joinedAs: "admin",
      member: false,
      waiting: "not_open_yet",
    });
  });

  it("tells anyone signed in whether the onboarding is behind the company: not while its screens are unfinished and the gate closed", async () => {
    const admin = await signedInApi(idp, "admin");
    await adminCommands().close();
    const waiting = await admin.api.onboarding.behind();
    await adminCommands().open();
    // A member, who reads nothing else of the onboarding, reads this.
    const member = await signedInApi(idp, "user");

    expect({
      waiting,
      afterTheGo: await member.api.onboarding.behind(),
      nothingElse: await outcome(member.api.onboarding.place()),
    }).toStrictEqual({
      waiting: false,
      afterTheGo: true,
      nothingElse: "role.forbidden",
    });
  });

  it("tells an admin who finished every screen that it is behind the company, though its people are interviewed", async () => {
    const admin = await signedInApi(idp, "admin");
    await adminCommands().close();
    const halfWay = await admin.api.onboarding.behind();
    await admin.api.onboarding.finishSteps(flowScreens(defaultFlow));
    const finished = await admin.api.onboarding.behind();
    await unfinished();
    expect({ halfWay, finished }).toStrictEqual({
      halfWay: false,
      finished: true,
    });
  });

  it("lets in an admin the directory made a member before they ever signed in, by their object id, and no other member it made", async () => {
    const promoted = await fromDirectory("admin");
    const plain = await fromDirectory("user");
    await adminCommands().close();

    const admin = await signIn(idp, "microsoft", promoted.person);
    const other = await signIn(idp, "microsoft", plain.person);
    const who =
      admin.session === undefined ? undefined : await whoami(admin.session);
    expect({
      asTheMember: who?.userId === promoted.member,
      role: who?.role,
      other: other.session,
    }).toStrictEqual({ asTheMember: true, role: "admin", other: undefined });
  });

  it("holds a session, once someone joined, only for who they joined as: an admin while it is closed, anyone once it opens", async () => {
    // What is asked again after a membership is made: an invitation that
    // let someone in as an admin, withdrawn before they joined, leaves a
    // user, whom the closed gate keeps out.
    const config = signInConfig(env);
    if (config === undefined) {
      throw new Error("The tests' deployment has sign-in");
    }
    const joinedAsUser = await signedInWithRole(idp, "user");
    const joinedAsAdmin = await signedInWithRole(idp, "admin");
    await adminCommands().close();
    const closed = [
      await memberMayBeIn(env, config, joinedAsUser.userId),
      await memberMayBeIn(env, config, joinedAsAdmin.userId),
    ];
    await adminCommands().open();

    expect({
      closed,
      open: await memberMayBeIn(env, config, joinedAsUser.userId),
    }).toStrictEqual({ closed: [false, true], open: true });
  });

  it("ends the sessions from before it closed, but staff's and the admins'", async () => {
    const member = await signedIn(idp, "microsoft", entraPerson(acmeTenant));
    const admin = await signedIn(idp, "microsoft", configuredAdmin());
    const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
    await adminCommands().close();
    expect({
      member: await signedInStill(member),
      admin: await signedInStill(admin),
      staff: await signedInStill(staffSession),
    }).toStrictEqual({ member: false, admin: true, staff: true });
  });
});

describe("a deployment staff added with an onboarding", () => {
  afterEach(reopen);

  it("starts closed without anyone closing it, until the gate is opened, and stays as it was left from then on", async () => {
    const config = signInConfig(env);
    if (config === undefined) {
      throw new Error("The tests' deployment has sign-in");
    }
    const member = "someone@acme.test";
    // A deployment whose gate was never moved.
    await env.DB.prepare("DELETE FROM onboarding_gate").run();
    const made = new Date(Date.now() - 86_400_000).toISOString();
    const startsClosed = { ...env, ONBOARDING_CLOSED_FROM: made };

    const untouched = await mayComeIn(env, config, member);
    await env.DB.prepare("DELETE FROM onboarding_gate").run();
    const comesIn = {
      member: await mayComeIn(startsClosed, config, member),
      admin: await mayComeIn(startsClosed, config, String(theAdmin.email)),
    };
    const { closedSince } = await gateNow();
    const atStart = { ...comesIn, since: closedSince };
    await adminCommands().open();

    expect({
      untouched,
      atStart,
      // Opened, it is open, whatever the deployment started as.
      opened: await mayComeIn(startsClosed, config, member),
    }).toStrictEqual({
      untouched: true,
      atStart: { member: false, admin: true, since: made },
      opened: true,
    });
  });
});

describe("Grasp's go", () => {
  afterEach(reopen);

  it("lets everyone in, and closing and opening are on record as the staff member", async () => {
    const commands = adminCommands();
    const events = await auditedDuring(async () => {
      await commands.close();
      // Closed twice is closed once.
      await commands.close();
      await commands.open();
    });
    const member = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    expect(member.session).toBeDefined();
    // Every command is on record as given, the one that changed nothing too.
    expect(actionsOf(events)).toStrictEqual([
      "admin.command",
      "onboarding.gate.closed",
      "admin.command",
      "admin.command",
      "onboarding.gate.opened",
    ]);
    expect(new Set(events.map(({ actor }) => actor.type))).toStrictEqual(
      new Set(["staff"])
    );
  });

  it("keeps when it was first given, through taking it back and giving it again", async () => {
    const commands = adminCommands();
    await commands.close();
    await commands.open();
    const given = await gateNow();
    await commands.close();
    const takenBack = await gateNow();
    await commands.open();
    const again = await gateNow();
    expect({
      given: given.openedAt !== null,
      takenBack: [takenBack.open, takenBack.openedAt === given.openedAt],
      again: again.openedAt === given.openedAt,
    }).toStrictEqual({ given: true, takenBack: [false, true], again: true });
  });

  it("is read by the company's admin, never by a member", async () => {
    const { api } = await signedInApi(idp, "admin");
    const view = await api.onboardingGate.view();
    expect({ open: view.open, threshold: view.threshold }).toStrictEqual({
      open: true,
      threshold: 80,
    });
    const { api: user } = await signedInApi(idp, "user");
    await expect(outcome(user.onboardingGate.view())).resolves.toBe(
      "role.forbidden"
    );
  });

  it("is ready once Grasp knows as much as staff set, or once the interviews are over, and not on their last day", async () => {
    const now = new Date().toISOString();
    const roster: Roster = {
      teams: [
        { id: "sales", name: "Sales", lead: "lea", does: "", off: false },
        { id: "ops", name: "Ops", lead: "oli", does: "", off: false },
      ],
      people: [],
    };
    const view = (plan: OnboardingView["plan"]): OnboardingView => ({
      roster,
      plan,
      agreed: true,
      paused: false,
      kickoff: null,
      teamsInBrain: null,
      sponsor: null,
      context: noContext,
      waiting: 0,
      mailSends: true,
      mailDomain: null,
      mailHeld: null,
      progress: {
        teams: [],
        // Both leads talked; half of the others did.
        leadsTalked: 2,
        leads: 2,
        talked: 5,
        asked: 10,
        asOf: day(0),
      },
    });
    // The people list (15), every team led (10), the conversations: the
    // leads' half whole and the others' half at a half (30 × 0.75).
    const lastDay = await gateView(
      env,
      view({ start: day(-13), days: 14 }),
      now
    );
    const over = await gateView(env, view({ start: day(-14), days: 14 }), now);
    expect({
      known: lastDay.known,
      parts: lastDay.parts.map(({ source, known }) => [source, known]),
      lastDay: [lastDay.ready, lastDay.over],
      over: [over.ready, over.over],
    }).toStrictEqual({
      known: 50,
      parts: [
        ["kickoff", 0],
        ["people", 1],
        ["sources", 0],
        ["documents", 0],
        ["leads", 1],
        ["conversations", 0.75],
        ["review", 0],
      ],
      lastDay: [false, false],
      over: [true, true],
    });
  });

  it("counts what Grasp knows against what the company's flow asks it for, so a step that is off can't hold it down", async () => {
    const now = new Date().toISOString();
    const roster: Roster = {
      teams: [{ id: "ops", name: "Ops", lead: "oli", does: "", off: false }],
      people: [],
    };
    const view: OnboardingView = {
      roster,
      plan: { start: day(-3), days: 14 },
      agreed: true,
      paused: false,
      kickoff: null,
      teamsInBrain: null,
      sponsor: null,
      context: noContext,
      waiting: 0,
      mailSends: true,
      mailDomain: null,
      mailHeld: null,
      progress: {
        teams: [],
        leadsTalked: 1,
        leads: 1,
        talked: 5,
        asked: 10,
        asOf: day(0),
      },
    };
    const whole = await gateView(env, view, now);
    // No kickoff and no documents asked of this company.
    await adminCommands().setFlow({
      ...defaultFlow,
      steps: defaultFlow.steps.map((step) =>
        step.id === "documents" ? { ...step, on: false } : step
      ),
      grasp: { ...defaultFlow.grasp, kickoff: false },
    });
    const asked = await gateView(env, view, now);
    // Nothing asked at all: nothing is left to know.
    await adminCommands().setFlow({ ...defaultFlow, on: false });
    const none = await gateView(env, view, now);
    await adminCommands().setFlow(null);
    const back = await gateView(env, view, now);
    expect({
      // The people (15), every team led (10) and three quarters of the conversations (22.5), of the 95 there is to know.
      whole: whole.known,
      // The same 47.5, of the 70 its flow asks for.
      asked: asked.known,
      sources: asked.parts.map(({ source }) => source),
      none: [none.known, none.parts],
      back: back.known,
    }).toStrictEqual({
      whole: 50,
      asked: 68,
      sources: ["people", "sources", "leads", "conversations", "review"],
      none: [100, []],
      back: 50,
    });
  });

  it("takes only the thresholds there are, from Grasp's admin", async () => {
    await adminCommands().setThreshold(70);
    const set = await gateNow();
    // Only the thresholds there are.
    // SAFETY: a threshold the type refuses, as a client could still send it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const unknownThreshold = 75 as GateThreshold;
    const refused = await outcome(
      adminCommands().setThreshold(unknownThreshold)
    );
    await adminCommands().setThreshold(80);
    expect({ threshold: set.threshold, refused }).toStrictEqual({
      threshold: 70,
      // A command the admin couldn't have made is refused whole.
      refused: "request.forbidden",
    });
  });
});

/** Why the gate opened, and as whom, from what was on record meanwhile. */
const openings = (events: AuditEvent[]) =>
  events
    .filter(({ action }) => action === "onboarding.gate.opened")
    .map(({ actor, detail }) => [actor.type, detail.reason]);

/** The configured admin, on a connection of their own. */
const asAdmin = async () => {
  const session = await signedIn(idp, "microsoft", configuredAdmin());
  const { core } = await openRpc(session);
  return await core.authenticate();
};

// How a company's Grasp opens by its flow (`gateAsFlowSays`). The ways it
// can go wrong, tried here:
//
// - Opening to the whole company before its admin finished every screen
//   of its onboarding, or keeping it closed once they did, whether or not
//   its people are interviewed.
// - A flow closing a Grasp that is open, or leaving one closed that goes
//   through no onboarding.
// - An opening with no trace of who caused it, or why.
describe("a company's Grasp opening by its flow", { timeout: 60_000 }, () => {
  // A gate never opened before, as a company's is as its onboarding
  // starts: one opened once is only staff's to open again.
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM onboarding_gate").run();
  });

  afterEach(async () => {
    await adminCommands().setFlow(null);
    await reopen();
  });

  it("opens once its admin finished the last screen of an onboarding that interviews nobody, and not a screen sooner", async () => {
    const commands = adminCommands();
    await commands.close();
    await commands.setFlow(flowPresets.setup);
    const admin = await asAdmin();
    const afterFlow = await gateNow();

    const events = await auditedDuring(async () => {
      await admin.onboarding.finishSteps([
        "welcome",
        "ai",
        "company",
        "sources",
      ]);
    });
    const oneLeft = await gateNow();
    const last = await auditedDuring(async () => {
      await admin.onboarding.finishSteps(["documents"]);
    });
    const finished = await gateNow();
    const member = await signIn(idp, "microsoft", entraPerson(acmeTenant));

    expect({
      afterFlow: afterFlow.open,
      oneLeft: oneLeft.open,
      finished: finished.open,
      openings: openings([...events, ...last]),
      member: member.session !== undefined,
    }).toStrictEqual({
      afterFlow: false,
      oneLeft: false,
      finished: true,
      openings: [["person", "finished"]],
      member: true,
    });
  });

  it("stays closed once staff closed it again, whatever its admin says they finished", async () => {
    const commands = adminCommands();
    await commands.close();
    await commands.setFlow(flowPresets.setup);
    const admin = await asAdmin();
    await admin.onboarding.finishSteps(flowScreens(flowPresets.setup));
    const opened = await gateNow();
    await commands.close();

    const events = await auditedDuring(async () => {
      await admin.onboarding.finishSteps([]);
      await admin.onboarding.finishSteps(flowScreens(flowPresets.setup));
      // A screen its flow doesn't have, finished now: still staff's to open.
      await admin.onboarding.finishSteps(["team"]);
    });
    const closed = await gateNow();
    const member = await signIn(idp, "microsoft", entraPerson(acmeTenant));

    expect({
      opened: opened.open,
      closed: closed.open,
      openings: openings(events),
      member: member.session,
    }).toStrictEqual({
      opened: true,
      closed: false,
      openings: [],
      member: undefined,
    });
  });

  it("opens once its admin finished the last screen of an onboarding that interviews its people, so a member signs in straight away", async () => {
    await unfinished();
    const commands = adminCommands();
    await commands.close();
    const admin = await asAdmin();
    const screens = flowScreens(defaultFlow);
    await admin.onboarding.finishSteps(screens.slice(0, -1));
    const oneLeft = await gateNow();
    const waiting = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    const events = await auditedDuring(async () => {
      await admin.onboarding.finishSteps(screens);
    });
    const finished = await gateNow();
    const member = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    await unfinished();
    expect({
      interviews: screens.includes("team"),
      oneLeft: oneLeft.open,
      waiting: new URL(
        waiting.location ?? "",
        "https://x.test"
      ).searchParams.get("error"),
      finished: finished.open,
      openings: openings(events),
      member: member.session !== undefined,
    }).toStrictEqual({
      interviews: true,
      oneLeft: false,
      waiting: "not_open_yet",
      finished: true,
      openings: [["person", "finished"]],
      member: true,
    });
  });

  it("opens, as its admin asks whether it is behind them, where every screen was finished and the opening then failed", async () => {
    await unfinished();
    await adminCommands().close();
    await finishedWithoutOpening();
    const before = await gateNow();
    const admin = await asAdmin();
    let behind = false;
    const events = await auditedDuring(async () => {
      behind = await admin.onboarding.behind();
    });
    const after = await gateNow();
    const member = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    await unfinished();
    expect({
      before: [before.open, before.openedAt],
      behind,
      after: after.open,
      openings: openings(events),
      member: member.session !== undefined,
    }).toStrictEqual({
      before: [false, null],
      behind: true,
      after: true,
      openings: [["person", "finished"]],
      member: true,
    });
  });

  it("stays closed, as its admin asks whether it is behind them, where staff closed it again after it opened: the admin goes on, a member waits", async () => {
    await unfinished();
    const commands = adminCommands();
    await commands.close();
    await commands.open();
    const member = await signedInApi(idp, "user");
    await commands.close();
    await finishedWithoutOpening();
    const admin = await asAdmin();
    let behind = false;
    const events = await auditedDuring(async () => {
      behind = await admin.onboarding.behind();
    });
    const after = await gateNow();
    const memberAsks = await outcome(member.api.onboarding.behind());
    const signingIn = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    await unfinished();
    expect({
      behind,
      after: after.open,
      openings: openings(events),
      memberAsks,
      signingIn: new URL(
        signingIn.location ?? "",
        "https://x.test"
      ).searchParams.get("error"),
    }).toStrictEqual({
      behind: true,
      after: false,
      openings: [],
      memberAsks: "auth.unauthenticated",
      signingIn: "not_open_yet",
    });
  });

  it("opens at once where the company goes through no onboarding, and a flow never closes an open one", async () => {
    const commands = adminCommands();
    await commands.close();
    const events = await auditedDuring(async () => {
      await commands.setFlow(flowPresets.none);
    });
    const opened = await gateNow();
    // The whole onboarding again, for a company that is open: it stays open.
    await commands.setFlow(null);
    const still = await gateNow();
    expect({
      opened: opened.open,
      still: still.open,
      openings: openings(events),
    }).toStrictEqual({
      opened: true,
      still: true,
      openings: [["staff", "no_onboarding"]],
    });
  });
});

/** Why a sign-in was refused, as the page it is sent back to reads it; none when it wasn't. */
const refusedWith = (attempt: { location: string | null }) =>
  new URL(attempt.location ?? "", "https://x.test").searchParams.get("error");

/** The flow of an onboarding with no interviews, opening only on Grasp's go. */
const onGo: OnboardingFlow = { ...flowPresets.setup, opens: "go" };

/** The admin who finishes the screens, as the onboarding's object is told of them. */
const byAdmin = { type: "person", userId: "admin" } as const;

/**
 * Every screen of `flow` kept as finished, as the last screen does, by
 * the onboarding's object alone: without the opening the admin's page
 * then asks for (rpc.ts `finishSteps`).
 */
const finishedOnly = async (flow: OnboardingFlow) => {
  await onboardingStore(env).finishSteps(flowScreens(flow), byAdmin);
};

/** The statement that ends sessions, as the hold sends it (gate.ts `holdBehindClosedGate`). */
const sessionsEnded = /^delete from "sessions"/iu;

/** A session being stored, as Better Auth stores one. */
const sessionStored = /^insert into "sessions"/iu;

/** Grasp's staff, as a command of theirs is on record. */
const staffActor = {
  type: "staff",
  userId: "staff@grasp.test",
  via: "console",
} as const;

// A company whose Grasp opens only on Grasp's go (`opens: "go"`): its
// admins finishing every screen opens nothing, and holds them out with
// everyone else until the go (gate.ts `waitsForGo`). The ways it can go
// wrong, from the threat model, tried here:
//
// - An admin who finished keeping the session they finished on, or one
//   from before; another admin keeping theirs.
// - An admin signing in again, a second admin, one the directory made
//   and an admin promoted, one invited as one: each refused, and told
//   Grasp opens soon, as everyone else then is.
// - Staff switching the mode under a finished onboarding, closing the
//   gate again after the go, or adding a screen.
// - Ending the sessions failing after the screens were kept, with no
//   page or person asking again; the company starting to wait as staff
//   close the gate, or as an admin signs in.
// - Grasp's staff, or someone's interview, held out with them
//   (interview-sign-in.test.ts tries the interview).
describe(
  "a company's Grasp that opens only on Grasp's go",
  { timeout: 60_000 },
  () => {
    beforeEach(async () => {
      await env.DB.prepare("DELETE FROM onboarding_gate").run();
    });

    afterEach(async () => {
      await adminCommands().setFlow(null);
      await unfinished();
      await reopen();
    });

    it("holds every admin out once its admin finished the last screen, opens nothing, and lets everyone in on the go", async () => {
      const commands = adminCommands();
      // Admins other than the one the config names: a member already, one
      // the directory made and an admin promoted, one invited as one.
      const second = await signedInWithRole(idp, "admin");
      const promoted = await fromDirectory("admin");
      const inviter = await signedInApi(idp, "admin");
      const invited = entraPerson(acmeTenant);
      await inviter.api.members.invite(String(invited.email), "admin");
      await commands.close();
      await commands.setFlow(onGo);
      const adminSession = await signedIn(idp, "microsoft", configuredAdmin());
      const { core } = await openRpc(adminSession);
      const admin = core.authenticate();
      const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
      const screens = flowScreens(onGo);
      await admin.onboarding.finishSteps(screens.slice(0, -1));
      const halfWay = [
        await signedInStill(adminSession),
        await signedInStill(second.session),
      ];

      const events = await auditedDuring(async () => {
        // Its own session ends with it: whether the answer gets back is the page's.
        await outcome(admin.onboarding.finishSteps(screens));
      });
      const gate = await gateNow();
      const kept = {
        admin: await signedInStill(adminSession),
        second: await signedInStill(second.session),
        inviter: await signedInStill(inviter.session),
        staff: await signedInStill(staffSession),
      };
      const refused = {
        again: refusedWith(await signIn(idp, "microsoft", configuredAdmin())),
        second: refusedWith(await signIn(idp, "microsoft", second.person)),
        promoted: refusedWith(await signIn(idp, "microsoft", promoted.person)),
        invited: refusedWith(await signIn(idp, "microsoft", invited)),
        member: refusedWith(
          await signIn(idp, "microsoft", entraPerson(acmeTenant))
        ),
      };
      const staffAgain = await signIn(idp, "grasp-staff", staffPerson());
      await commands.open();
      const afterGo = {
        admin: await signIn(idp, "microsoft", configuredAdmin()),
        member: await signIn(idp, "microsoft", entraPerson(acmeTenant)),
      };

      expect({
        halfWay,
        gate: gate.open,
        openings: openings(events),
        finished: actionsOf(events).includes("onboarding.place.set"),
        kept,
        refused,
        staffAgain: staffAgain.session !== undefined,
        afterGo: [
          afterGo.admin.session !== undefined,
          afterGo.member.session !== undefined,
        ],
      }).toStrictEqual({
        halfWay: [true, true],
        gate: false,
        openings: [],
        finished: true,
        kept: { admin: false, second: false, inviter: false, staff: true },
        refused: {
          again: "opens_soon",
          second: "opens_soon",
          promoted: "opens_soon",
          invited: "opens_soon",
          member: "opens_soon",
        },
        staffAgain: true,
        afterGo: [true, true],
      });
    });

    it("holds the admins at once where staff set it on an onboarding its admin finished, and opens to everyone where they set it back", async () => {
      const commands = adminCommands();
      await commands.close();
      const asTheyFinish = flowPresets.setup;
      await commands.setFlow(asTheyFinish);
      await finishedOnly(asTheyFinish);
      const adminSession = await signedIn(idp, "microsoft", configuredAdmin());

      const set = await auditedDuring(async () => {
        await commands.setFlow(onGo);
      });
      const gate = await gateNow();
      const held = {
        session: await signedInStill(adminSession),
        again: refusedWith(await signIn(idp, "microsoft", configuredAdmin())),
        gate: gate.open,
      };
      const back = await auditedDuring(async () => {
        await commands.setFlow(asTheyFinish);
      });
      const admin = await signIn(idp, "microsoft", configuredAdmin());

      expect({
        kept: set
          .filter(({ action }) => action === "onboarding.flow.set")
          .map(({ detail }) => detail.opens),
        held,
        openings: openings(back),
        admin: admin.session !== undefined,
      }).toStrictEqual({
        kept: ["go"],
        held: {
          session: false,
          again: "opens_soon",
          gate: false,
        },
        openings: [["staff", "finished"]],
        admin: true,
      });
    });

    it("holds the admins again where staff close it after the go, and lets them back in for a screen staff add", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      await finishedOnly(onGo);
      await commands.open();
      const adminSession = await signedIn(idp, "microsoft", configuredAdmin());
      const staffSession = await signedIn(idp, "grasp-staff", staffPerson());

      await commands.close();
      const closedAgain = {
        admin: await signedInStill(adminSession),
        staff: await signedInStill(staffSession),
        again: refusedWith(await signIn(idp, "microsoft", configuredAdmin())),
      };
      // The story of what happens next, switched on: one more screen to do.
      await commands.setFlow({
        ...onGo,
        steps: onGo.steps.map((step) =>
          step.id === "about" ? { ...step, on: true } : step
        ),
      });
      const oneMore = await signIn(idp, "microsoft", configuredAdmin());
      const oneMoreApi =
        oneMore.session === undefined
          ? undefined
          : await openRpc(oneMore.session);
      const behind = await oneMoreApi?.core.authenticate().onboarding.behind();

      expect({
        closedAgain,
        oneMore: oneMore.session !== undefined,
        behind,
      }).toStrictEqual({
        closedAgain: { admin: false, staff: true, again: "opens_soon" },
        oneMore: true,
        behind: false,
      });
    });

    it("lets Grasp's staff move through the platform while the company waits for the go", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      await finishedOnly(onGo);
      const staff = await asStaff();

      await expect(staff.onboarding.behind()).resolves.toBeTruthy();
    });

    it("holds the admins with no page asking, once the alarm comes, where ending their sessions failed as the last screen was finished", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      const adminSession = await signedIn(idp, "microsoft", configuredAdmin());
      const store = onboardingStore(env);
      // The object's own database fails the hold once, then is as it was.
      const failed = { once: false };
      await runInDurableObject(store, async (instance: Onboarding) => {
        const object = objectIn(instance);
        const objectEnv: unknown = Reflect.get(object, "env");
        if (typeof objectEnv !== "object" || objectEnv === null) {
          throw new TypeError("The onboarding's object has no env");
        }
        Reflect.set(object, "env", {
          ...objectEnv,
          DB: steppedDb([
            [
              sessionsEnded,
              async (run) => {
                if (!failed.once) {
                  failed.once = true;
                  throw new Error("The database is out of reach.");
                }
                return await run();
              },
            ],
          ]),
        });
        try {
          await instance.finishSteps(flowScreens(onGo), byAdmin);
        } finally {
          Reflect.set(object, "env", objectEnv);
        }
      });
      const before = await signedInStill(adminSession);
      const armed = await runInDurableObject(
        store,
        async (_instance, state) => (await state.storage.getAlarm()) !== null
      );

      await runDurableObjectAlarm(store);

      expect({
        failed: failed.once,
        before,
        armed,
        after: await signedInStill(adminSession),
      }).toStrictEqual({
        failed: true,
        before: true,
        armed: true,
        after: false,
      });
    });

    it("holds the admins where their last screen was finished as staff closed the gate, after closing read that they had not", async () => {
      await adminCommands().setFlow(onGo);
      const adminSession = await signedIn(idp, "microsoft", configuredAdmin());
      const config = signInConfig(env);
      if (config === undefined) {
        throw new TypeError("The tests' deployment has no sign-in config");
      }
      // The last screen finished just before the close lands: the object
      // finds the gate still open then, and closing read no waiting.
      const racing = racingDb(async () => {
        await finishedOnly(onGo);
      });

      await closeGate({ ...env, DB: racing }, config, staffActor);

      const gate = await gateNow();
      expect({
        admin: await signedInStill(adminSession),
        gate: gate.open,
      }).toStrictEqual({ admin: false, gate: false });
    });

    it("ends a sign-in's session where the company started waiting between the sign-in's checks and its session being stored", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      const finishing = steppedDb([
        [
          sessionStored,
          async (run) => {
            await finishedOnly(onGo);
            return await run();
          },
        ],
      ]);
      const asTheyFinish = flowPresets.setup;
      const setting = steppedDb([
        [
          sessionStored,
          async (run) => {
            await onboardingStore(env).setFlow(onGo, staffActor);
            return await run();
          },
        ],
      ]);

      const raced = await signIn(idp, "microsoft", configuredAdmin(), {
        coreEnv: { ...env, DB: finishing },
      });
      const lastScreen =
        raced.session !== undefined && (await signedInStill(raced.session));
      // Staff setting the go on an onboarding its admin finished, as one
      // of them signs in: set back first, which opens the gate as that
      // flow says, and closed again, so its admins come in.
      await commands.setFlow(asTheyFinish);
      await commands.close();
      const settled = await signIn(idp, "microsoft", configuredAdmin(), {
        coreEnv: { ...env, DB: setting },
      });
      const flowSet =
        settled.session !== undefined && (await signedInStill(settled.session));

      expect({ lastScreen, flowSet }).toStrictEqual({
        lastScreen: false,
        flowSet: false,
      });
    });
  }
);
