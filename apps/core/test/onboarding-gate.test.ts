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
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { signInConfig } from "../src/auth/config.ts";
import { memberFromDirectory } from "../src/auth/directory-members.ts";
import {
  gateView,
  mayComeIn,
  memberMayBeIn,
  openAsFinished,
} from "../src/onboarding/gate.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import type { Onboarding } from "../src/onboarding/store.ts";
import { adminCommands, adminSnapshot } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import { holdAlarm } from "./interview-link.ts";
import { captureMail } from "./mail-capture.ts";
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
  unique,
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
  await runInDurableObject(onboardingStore(env), (store: Onboarding) => {
    store.finishSteps(flowScreens(defaultFlow), {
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

/** Why a sign-in was refused, as the page it is sent back to reads it; none when it wasn't. */
const refusedWith = (attempt: { location: string | null }) =>
  new URL(attempt.location ?? "", "https://x.test").searchParams.get("error");

/** Why the gate opened, and as whom, from what was on record meanwhile. */
const openings = (events: AuditEvent[]) =>
  events
    .filter(({ action }) => action === "onboarding.gate.opened")
    .map(({ actor, detail }) => [actor.type, detail.reason]);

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

  it("opens a deployment that starts closed, whose gate nobody read yet, on Grasp's go or a flow with no onboarding, on record each time", async () => {
    const made = new Date(Date.now() - 86_400_000).toISOString();
    const startsClosed = { ...env, ONBOARDING_CLOSED_FROM: made };
    const commands = adminCommands(startsClosed);

    await env.DB.prepare("DELETE FROM onboarding_gate").run();
    const go = await auditedDuring(async () => {
      await commands.open();
    });
    const afterGo = await adminSnapshot(startsClosed);
    await env.DB.prepare("DELETE FROM onboarding_gate").run();
    const none = await auditedDuring(async () => {
      await commands.setFlow(flowPresets.none);
    });
    const afterNone = await adminSnapshot(startsClosed);
    await commands.setFlow(null);
    await env.DB.prepare("DELETE FROM onboarding_gate").run();
    await commands.setThreshold(70);
    const { gate } = await adminSnapshot(startsClosed);
    await env.DB.prepare("DELETE FROM onboarding_gate").run();

    expect({
      // The threshold opens nothing.
      threshold: [gate.open, gate.closedSince, gate.threshold],
      go: [afterGo.gate.open, openings(go)],
      none: [afterNone.gate.open, openings(none)],
    }).toStrictEqual({
      threshold: [false, made, 70],
      go: [true, [["staff", "go"]]],
      none: [true, [["staff", "no_onboarding"]]],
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

/** The configured admin, on a connection of their own. */
const asAdmin = async () => {
  const session = await signedIn(idp, "microsoft", configuredAdmin());
  const { core } = await openRpc(session);
  return await core.authenticate();
};

// How a company's Grasp opens by its flow (store.ts `finishSteps` and
// `setFlow`, gate.ts `openAsFinished`). The ways it can go wrong, tried
// here:
//
// - Opening to the whole company before its admin finished every screen
//   of its onboarding, or keeping it closed once they did, whether or not
//   its people are interviewed.
// - A finish judged by a flow staff changed meanwhile, or reopening a
//   gate staff opened and closed again while the finish was on its way.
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

  it("goes by the gate alone while the flow kept can't be read: its admin and a member are held while it is closed, go on once staff open it, and nothing opens it", async () => {
    await unfinished();
    const commands = adminCommands();
    await commands.close();
    // Every screen finished, as where the opening then failed, of a flow
    // kept as staff saved it before how it opens was part of it.
    await finishedWithoutOpening();
    const { on, steps, grasp } = defaultFlow;
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE onboarding SET flow = ?",
        JSON.stringify({ on, steps, grasp })
      );
    });
    const admin = await asAdmin();
    let closed: boolean | null = null;
    const events = await auditedDuring(async () => {
      closed = await admin.onboarding.behind();
    });
    const snapshot = await adminSnapshot();
    await commands.open();
    const member = await signedInApi(idp, "user");
    const opened = {
      admin: await admin.onboarding.behind(),
      member: await member.api.onboarding.behind(),
    };
    await unfinished();
    expect({
      closed,
      openings: openings(events),
      staff: { open: snapshot.gate.open, flow: snapshot.flow },
      opened,
    }).toStrictEqual({
      closed: false,
      openings: [],
      staff: { open: false, flow: { flow: null, changed: true } },
      opened: { admin: true, member: true },
    });
  });

  it("judges a finish by the flow as it stands then: a screen staff just added keeps it closed until that one is finished too", async () => {
    await unfinished();
    const commands = adminCommands();
    await commands.close();
    await commands.setFlow(flowPresets.setup);
    const admin = await asAdmin();
    const screens = flowScreens(flowPresets.setup);
    await admin.onboarding.finishSteps(screens.slice(0, -1));
    const longer: OnboardingFlow = {
      ...flowPresets.setup,
      steps: flowPresets.setup.steps.map((step) =>
        step.id === "about" ? { ...step, on: true } : step
      ),
    };
    await commands.setFlow(longer);

    const lastOld = await auditedDuring(async () => {
      await admin.onboarding.finishSteps(screens);
    });
    const afterOld = await gateNow();
    const added = await auditedDuring(async () => {
      await admin.onboarding.finishSteps(flowScreens(longer));
    });
    const finished = await gateNow();
    await unfinished();

    expect({
      added: flowScreens(longer).filter((screen) => !screens.includes(screen)),
      afterOld: [afterOld.open, openings(lastOld)],
      finished: [finished.open, openings(added)],
    }).toStrictEqual({
      added: ["about"],
      afterOld: [false, []],
      finished: [true, [["person", "finished"]]],
    });
  });

  it("never reopens a gate staff opened and closed again after the onboarding judged that a finish opens it", async () => {
    await unfinished();
    const commands = adminCommands();
    await commands.close();
    await commands.setFlow(flowPresets.setup);
    const by = { type: "person", userId: "admin" } as const;
    // The object judges the last screen as it keeps it: this one opens.
    const judged = await runInDurableObject(
      onboardingStore(env),
      (store: Onboarding) =>
        store.finishSteps(flowScreens(flowPresets.setup), by).opens
    );
    // Staff open it and close it again before that opening reaches the gate.
    await commands.open();
    await commands.close();

    const events = await auditedDuring(async () => {
      await openAsFinished(env, by);
    });
    const after = await gateNow();
    const member = await signIn(idp, "microsoft", entraPerson(acmeTenant));
    await unfinished();

    expect({
      judged,
      after: after.open,
      openings: openings(events),
      member: refusedWith(member),
    }).toStrictEqual({
      judged: true,
      after: false,
      openings: [],
      member: "not_open_yet",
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

/** The flow of an onboarding with no interviews, opening only on Grasp's go. */
const onGo: OnboardingFlow = { ...flowPresets.setup, opens: "go" };

/** Every screen of `flow` kept as finished, as the last screen does, without the opening it then asks for. */
const finishedOnly = async (flow: OnboardingFlow) => {
  await runInDurableObject(onboardingStore(env), (store: Onboarding) => {
    store.finishSteps(flowScreens(flow), { type: "person", userId: "admin" });
  });
};

// A company whose Grasp opens only on Grasp's go (`opens: "go"`): its
// admin finishing every screen opens nothing, and its admins wait as one
// still in the onboarding does, until staff open it (gate.ts). The ways
// it can go wrong, tried here:
//
// - The last screen opening the gate, or letting anyone but the admins
//   and staff in.
// - An admin who finished reaching the platform's pages before the go,
//   or being signed out, or asked to sign in again once it is given.
// - Grasp's staff held with them.
// - Staff switching the mode under a finished onboarding: to the go, it
//   opens nothing; back, it opens to everyone, as that flow says.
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

    it("opens nothing once its admin finished the last screen, keeps its admins signed in and out of the platform, and lets them on at the go without signing in again", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      const adminSession = await signedIn(idp, "microsoft", configuredAdmin());
      const { core } = await openRpc(adminSession);
      const admin = core.authenticate();

      const events = await auditedDuring(async () => {
        await admin.onboarding.finishSteps(flowScreens(onGo));
      });
      const gate = await gateNow();
      const waiting = {
        signedIn: await signedInStill(adminSession),
        behind: await admin.onboarding.behind(),
        member: refusedWith(
          await signIn(idp, "microsoft", entraPerson(acmeTenant))
        ),
      };
      await commands.open();

      expect({
        gate: gate.open,
        openings: openings(events),
        waiting,
        behindOnGo: await admin.onboarding.behind(),
      }).toStrictEqual({
        gate: false,
        openings: [],
        waiting: { signedIn: true, behind: false, member: "not_open_yet" },
        behindOnGo: true,
      });
    });

    it("lets staff give the go whenever they decide, however little Grasp knows yet, on record as theirs", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      await finishedOnly(onGo);
      const before = await gateNow();

      const events = await auditedDuring(async () => {
        await commands.open();
      });
      const after = await gateNow();

      expect({
        before: [before.open, before.ready],
        after: after.open,
        openings: openings(events),
      }).toStrictEqual({
        before: [false, false],
        after: true,
        openings: [["staff", "go"]],
      });
    });

    it("never holds Grasp's staff: once every screen is finished the onboarding is behind them while the company waits", async () => {
      const commands = adminCommands();
      await commands.close();
      await commands.setFlow(onGo);
      const staff = await asStaff();
      const halfWay = await staff.onboarding.behind();
      await finishedOnly(onGo);

      expect({
        halfWay,
        waiting: await staff.onboarding.behind(),
      }).toStrictEqual({ halfWay: false, waiting: true });
    });

    it("opens nothing where staff set it on an onboarding its admin finished, and opens to everyone where they set it back", async () => {
      const commands = adminCommands();
      await commands.close();
      const asTheyFinish = flowPresets.setup;
      await commands.setFlow(asTheyFinish);
      await finishedOnly(asTheyFinish);

      const set = await auditedDuring(async () => {
        await commands.setFlow(onGo);
      });
      const gate = await gateNow();
      const back = await auditedDuring(async () => {
        await commands.setFlow(asTheyFinish);
      });

      expect({
        kept: set
          .filter(({ action }) => action === "onboarding.flow.set")
          .map(({ detail }) => detail.opens),
        openedBySet: openings(set),
        gate: gate.open,
        openedBack: openings(back),
      }).toStrictEqual({
        kept: ["go"],
        openedBySet: [],
        gate: false,
        openedBack: [["staff", "finished"]],
      });
    });
  }
);

// An admin going back to the setup's screens once they finished every one
// (apps/web's routes/setup.tsx), to change what they entered: each
// screen's save as core takes it then. The ways it can go wrong, tried
// here:
//
// - Going back undoing the finish: a link or a mail that went out going
//   again, an open Grasp closing, a held one opening, or a screen
//   counted as unfinished.
// - A screen's save refused only because the setup is finished.
//
// What core does refuse once a link went out is a plan whose first day
// has passed (`onboarding.past`): the team step then says the day stands,
// and saves no plan.
describe(
  "an admin back on the setup's screens once they finished every one",
  { timeout: 60_000 },
  () => {
    beforeEach(async () => {
      await holdAlarm();
      await env.DB.prepare("DELETE FROM onboarding_gate").run();
    });

    afterEach(async () => {
      await adminCommands().setFlow(null);
      await unfinished();
      await reopen();
    });

    it.each([
      { opens: "finished", how: "as they finish" },
      { opens: "go", how: "on Grasp's go" },
    ] as const)(
      "changes each screen's choices and leaves the setup finished, nothing sent again, where Grasp opens $how",
      async ({ opens }) => {
        const commands = adminCommands();
        await commands.close();
        // Asking no agreements of the company: its links go out on the day.
        const flow: OnboardingFlow = {
          ...defaultFlow,
          grasp: {
            kickoff: false,
            agreements: {
              processing: false,
              assessment: false,
              council: false,
            },
          },
          opens,
        };
        await commands.setFlow(flow);
        const store = onboardingStore(env);
        const mail = await captureMail(store);
        const admin = await asAdmin();
        const id = unique();
        const staffList = {
          teams: [{ id: `sales-${id}`, name: "Sales", lead: `lea-${id}` }],
          people: [
            {
              id: `lea-${id}`,
              name: "Lea",
              team: `sales-${id}`,
              email: `lea-${id}@acme.test`,
            },
            {
              id: `sam-${id}`,
              name: "Sam",
              team: `sales-${id}`,
              email: `sam-${id}@acme.test`,
            },
          ],
        };
        // The setup as its admin finished it: the team told, Lea's link
        // out and mailed, every screen done.
        await admin.onboarding.confirmRoster(staffList);
        await admin.onboarding.savePlan({ start: day(0) });
        await store.deliverMail(Date.now());
        await admin.onboarding.finishSteps(flowScreens(flow));
        const gateFinished = await gateNow();
        const finished = {
          gate: gateFinished.open,
          behind: await admin.onboarding.behind(),
          mails: mail.sent.length,
        };
        // A day later the plan's first day has passed.
        await runInDurableObject(store, (_instance, state) => {
          state.storage.sql.exec(
            "UPDATE onboarding SET plan = ? WHERE id = 1",
            JSON.stringify({ start: day(-1), days: 14 })
          );
        });
        const { plan } = await admin.onboarding.view();

        // Back on each screen, its save as the screen makes it.
        let saves: Record<string, string> = {};
        const events = await auditedDuring(async () => {
          saves = {
            company: await outcome(admin.onboarding.saveRoster(staffList)),
            sources: await outcome(
              admin.onboarding.saveChoices({
                sources: ["drive"],
                sourcesWanted: [],
                hr: null,
              })
            ),
            leads: await outcome(admin.onboarding.confirmRoster(staffList)),
            teamUnchanged: await outcome(
              admin.onboarding.savePlan({ start: day(-1), days: 14 })
            ),
            // Sales held back with no day, given one: the first day stays past.
            teamHeldGivenDay: await outcome(
              admin.onboarding.savePlan({
                start: day(-1),
                days: 14,
                later: { [`sales-${id}`]: `${day(1)}T07:00:00.000Z` },
              })
            ),
            // The last screen's way on, again.
            end: await outcome(admin.onboarding.finishSteps(flowScreens(flow))),
          };
          await store.releaseDue();
          await store.deliverMail(Date.now());
        });

        const gateAfter = await gateNow();
        const placeAfter = await admin.onboarding.place();
        expect({
          finished,
          plan,
          saves,
          openings: openings(events),
          after: {
            gate: gateAfter.open,
            behind: await admin.onboarding.behind(),
            mails: mail.sent.length,
            place: placeAfter.done,
          },
        }).toStrictEqual({
          finished: {
            gate: opens === "finished",
            behind: opens === "finished",
            mails: 1,
          },
          plan: { start: day(-1), days: 14 },
          // Every screen's save is taken as before the finish; the team
          // step's plan alone is refused, its first day past, even one
          // that only gives a team held back its day.
          saves: {
            company: "ok",
            sources: "ok",
            leads: "ok",
            teamUnchanged: "onboarding.past",
            teamHeldGivenDay: "onboarding.past",
            end: "ok",
          },
          openings: [],
          after: {
            gate: opens === "finished",
            behind: opens === "finished",
            mails: 1,
            place: flowScreens(flow),
          },
        });
      }
    );
  }
);
