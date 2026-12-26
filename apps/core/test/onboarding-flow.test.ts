import type { AuditEvent } from "@grasp-os/shared/audit";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { defaultFlow, flowSteps } from "@grasp-os/shared/onboarding-flow";
import type {
  FlowStep,
  OnboardingFlow,
  SetupStepId,
} from "@grasp-os/shared/onboarding-flow";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { emailHashOf } from "../src/auth/erased-people.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  adminCommands,
  adminSnapshot,
  commandSignature,
  commandStaff,
  envelopeOf,
  postCommand,
} from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import { interviewOf } from "./interview-link.ts";
import { openLink, team } from "./onboarding-team.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

// How much onboarding a company goes through (`onboarding.flow`, a
// command from Grasp's admin; src/admin-command.ts tries who may give a
// command at all). The ways the flow itself can go wrong, tried first:
//
// - A flow that can't work kept anyway: team leads or the interviews
//   before who's who, or without it, or a step left out.
// - The interviews taken out once the team is told, by switching them
//   off or the whole onboarding: people were told they'd be heard.
// - An interview link going out before an agreement the company is asked
//   for is in; or waiting for one it isn't asked for.
// - An interview link going out, or the interviews open, while the flow
//   has no interviews: a flow without them asks for no agreement.
// - A flow kept that can't be read (one kept before a step was added)
//   read as all of it: links going out that staff switched off, and the
//   team then told, so staff can't put it right. Or, refused, keeping
//   staff from setting it again, or erasure and the alarm from running.
// - A plan still to come never sent once the flow has its interviews
//   again: the alarm that ran while it had none set nothing after it.
// - What the admin gave on a step lost when the step is switched off.
//
// Then that a flow is kept as given and taken back, on record by the
// staff member the admin names.
//
// The tests run in order: the last one sends a link, which tells the team.

const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const staffActor = { type: "staff", userId: commandStaff, via: "console" };
const system = { type: "system" } as const;

/** The flow's steps in order, with those in `off` switched off. */
const stepsOf = (off: readonly FlowStep[] = []) =>
  flowSteps.map((id) => ({ id, on: !off.includes(id) }));

/** When the onboarding's alarm is set for, if it is. */
const alarmAt = async () =>
  await runInDurableObject(
    onboardingStore(env),
    async (_instance, state) => await state.storage.getAlarm()
  );

/** Takes the onboarding's alarm away. */
const clearAlarm = async () => {
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/** The flow as the admin's snapshot says it. */
const flowNow = async () => {
  const snapshot = await adminSnapshot();
  return snapshot.flow;
};

/** What changed about the flow, and by whom. */
const flowChanges = (events: AuditEvent[]) =>
  events
    .filter(({ action }) => action.startsWith("onboarding.flow."))
    .map(({ action, actor }) => ({ action, actor }));

describe("a company's onboarding flow", { timeout: 60_000 }, () => {
  it("is all of it until staff set one, is kept as they set it, its steps in the order moved, and taken back, as the staff member", async () => {
    const commands = adminCommands();
    const before = await flowNow();
    // A short one: no story, no documents, no interviews, no kickoff,
    // opening only on Grasp's go; and the AI step moved by hand below
    // who's who.
    const off = new Set<FlowStep>(["about", "documents", "interviews"]);
    const moved: FlowStep[] = [
      "welcome",
      "company",
      "ai",
      "sources",
      "documents",
      "leads",
      "interviews",
      "about",
    ];
    const short: OnboardingFlow = {
      on: true,
      steps: moved.map((id) => ({ id, on: !off.has(id) })),
      grasp: {
        kickoff: false,
        agreements: { processing: true, assessment: false, council: false },
      },
      opens: "go",
    };
    const events = await auditedDuring(async () => {
      await commands.setFlow(short);
    });
    const set = await flowNow();
    const none = await outcome(commands.setFlow({ ...defaultFlow, on: false }));
    const switchedOff = await flowNow();
    const back = await auditedDuring(async () => {
      await commands.setFlow(null);
    });
    expect({
      before,
      set,
      order: set?.flow?.steps.map(({ id }) => id),
      none,
      switchedOff: switchedOff?.flow?.on,
      after: await flowNow(),
      events: flowChanges([...events, ...back]),
    }).toStrictEqual({
      before: { flow: defaultFlow, changed: false },
      set: { flow: short, changed: true },
      order: moved,
      none: "ok",
      switchedOff: false,
      after: { flow: defaultFlow, changed: false },
      events: [
        { action: "onboarding.flow.set", actor: staffActor },
        { action: "onboarding.flow.reset", actor: staffActor },
      ],
    });
  });

  it("refuses a flow that can't work, and keeps the one it had", async () => {
    const leadsFirst = [...stepsOf()].toSorted(
      (one, other) => Number(other.id === "leads") - Number(one.id === "leads")
    );
    const tries: unknown[] = [
      { ...defaultFlow, steps: leadsFirst },
      // The interviews without who's who.
      { ...defaultFlow, steps: stepsOf(["company"]) },
      { ...defaultFlow, steps: stepsOf().slice(1) },
      { ...defaultFlow, steps: [...stepsOf(), { id: "payroll", on: true }] },
      { on: true },
    ];
    // As raw bodies, signed as the admin signs: what its own types would never send.
    const answers = await Promise.all(
      tries.map(async (flow) => {
        const body = JSON.stringify({
          ...envelopeOf({ type: "onboarding.pause", payload: {} }),
          type: "onboarding.flow",
          payload: { flow },
        });
        const response = await postCommand(body, {
          signature: await commandSignature(body),
        });
        return response.status;
      })
    );
    expect({
      refused: answers.every((status) => status >= 400 && status < 500),
      kept: await flowNow(),
    }).toStrictEqual({
      refused: true,
      kept: { flow: defaultFlow, changed: false },
    });
  });

  it("keeps what the admin gave on a step that is switched off", async () => {
    const store = onboardingStore(env);
    const choices = { ...noChoices, sources: ["sharepoint" as const] };
    await store.saveChoices(choices, system);
    await adminCommands().setFlow({
      ...defaultFlow,
      steps: stepsOf(["sources"]),
    });
    const kept = await store.choices();
    await adminCommands().setFlow(null);
    expect(kept).toStrictEqual(choices);
  });

  it("sends no link and keeps the interviews closed while the flow has none, though it asks for no agreement", async () => {
    const store = onboardingStore(env);
    const commands = adminCommands();
    const ids = await team(["lea", "max"], (id) => `${id}@acme.test`);
    await store.setAgreements(
      { processing: false, assessment: false, council: "waiting" },
      system
    );
    await commands.setFlow(defaultFlow);
    // Max is erased before any link went out: his is closed for good, and
    // the team is still not told.
    const erased = await store.eraseEntries(
      "account",
      await emailHashOf(env, `${ids.max}@acme.test`)
    );
    const now = async () => {
      const snapshot = await adminSnapshot();
      return {
        open: await store.isOpen(),
        out: snapshot.links.some(
          ({ person, sentAt }) => person === ids.lea && sentAt !== null
        ),
      };
    };
    const waiting = await now();
    // No onboarding at all, its plan due and nobody told.
    const noOnboarding = await outcome(
      commands.setFlow({ ...defaultFlow, on: false })
    );
    const off = await now();
    // An onboarding without the interviews, asking for no agreement.
    const noInterviews = await outcome(
      commands.setFlow({
        ...defaultFlow,
        steps: stepsOf(["interviews"]),
        grasp: {
          kickoff: true,
          agreements: { processing: false, assessment: false, council: false },
        },
      })
    );
    const interviewsOff = await now();
    await commands.setFlow(null);
    expect({
      erased,
      waiting,
      noOnboarding,
      off,
      noInterviews,
      interviewsOff,
    }).toStrictEqual({
      erased: 1,
      waiting: { open: false, out: false },
      noOnboarding: "ok",
      off: { open: false, out: false },
      noInterviews: "ok",
      interviewsOff: { open: false, out: false },
    });
  });

  it("arms the links of a plan still to come once the flow has its interviews again, though its alarm ran while it had none", async () => {
    const store = onboardingStore(env);
    const commands = adminCommands();
    await team(["lea", "max"]);
    await commands.setFlow({ ...defaultFlow, on: false });
    await store.savePlan(
      { start: isoDay(Date.now() + 3 * dayMs), days: 14 },
      system
    );
    /** Whether they are open, and anything is armed once a change's own alarm ran. */
    const afterAlarm = async () => {
      await vi.waitFor(async () => {
        await runDurableObjectAlarm(onboardingStore(env));
        const at = await alarmAt();
        // The change's audit event is delivered: what is left is due later.
        expect(at === null || at > Date.now() + 5000).toBeTruthy();
      });
      return { open: await store.isOpen(), armed: (await alarmAt()) !== null };
    };
    // The alarm the plan set runs while the flow has no interviews and
    // sends nothing. Whatever else it is still owed is not this test's: as
    // if nothing else were left to do.
    await afterAlarm();
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM draw_failures");
    });
    await clearAlarm();
    // Saved again without them, nothing is armed for the links.
    await commands.setFlow({ ...defaultFlow, on: false });
    const off = await afterAlarm();
    await commands.setFlow({ ...defaultFlow, on: true });
    const on = await afterAlarm();
    // Taken back to all of it, the same.
    await commands.setFlow({ ...defaultFlow, on: false });
    await clearAlarm();
    await commands.setFlow(null);
    const reset = await afterAlarm();
    expect({ off, on, reset }).toStrictEqual({
      off: { open: false, armed: false },
      on: { open: true, armed: true },
      reset: { open: true, armed: true },
    });
  });

  it("opens nothing on a flow kept that can't be read, says so to staff, and takes the one staff set again, while erasure and the alarm run", async () => {
    const store = onboardingStore(env);
    const commands = adminCommands();
    const ids = await team(["lea", "max"], (id) => `${id}@acme.test`);
    // Staff's flow without the onboarding, kept before a step was added.
    const stale = JSON.stringify({
      ...defaultFlow,
      on: false,
      steps: stepsOf().slice(1),
    });
    await runInDurableObject(store, (_instance, state) => {
      state.storage.sql.exec("UPDATE onboarding SET flow = ?", stale);
    });
    const released = await store.releaseDue();
    const kept = {
      open: await store.isOpen(),
      flow: await outcome(store.flow()),
      // The alarm the plan set ran, and threw nothing.
      ran: await runDurableObjectAlarm(store),
      erased: await store.eraseEntries(
        "account",
        await emailHashOf(env, `${ids.max}@acme.test`)
      ),
    };
    // What staff read of it, in the snapshot, as their Flow tab does.
    const read = await flowNow();
    // Set again: kept as staff set it, the team never told.
    const set = await outcome(commands.setFlow({ ...defaultFlow, on: false }));
    const after = await flowNow();
    expect({ released, kept, read, set, after }).toStrictEqual({
      released: [],
      kept: {
        open: false,
        flow: "onboarding.flow_unreadable",
        ran: true,
        erased: 1,
      },
      read: { flow: null, changed: true },
      set: "ok",
      after: { flow: { ...defaultFlow, on: false }, changed: true },
    });
  });

  it("sends links once the agreements the flow asks for are in, and keeps the interviews once the team is told", async () => {
    const store = onboardingStore(env);
    const commands = adminCommands();
    const ids = await team(["lea", "max"]);
    await store.setAgreements(
      { processing: false, assessment: false, council: "waiting" },
      system
    );
    const leaOut = async () => {
      const snapshot = await adminSnapshot();
      return {
        agreed: snapshot.agreed,
        out:
          snapshot.links.find(({ person }) => person === ids.lea)?.sentAt !==
          null,
      };
    };
    // Only the processing agreement is asked of this company.
    const onlyProcessing: OnboardingFlow = {
      ...defaultFlow,
      grasp: {
        kickoff: true,
        agreements: { processing: true, assessment: false, council: false },
      },
    };
    await commands.setFlow(onlyProcessing);
    const waiting = await leaOut();
    await commands.setAgreements({
      processing: true,
      assessment: false,
      council: "waiting",
    });
    const sent = await leaOut();

    // Lea's link is out, so the team is told.
    const noInterviews = await outcome(
      commands.setFlow({ ...onlyProcessing, steps: stepsOf(["interviews"]) })
    );
    const noOnboarding = await outcome(
      commands.setFlow({ ...onlyProcessing, on: false })
    );
    const otherSteps = await outcome(
      commands.setFlow({ ...onlyProcessing, steps: stepsOf(["sources"]) })
    );
    const kept = await flowNow();
    expect({
      waiting,
      sent,
      noInterviews,
      noOnboarding,
      otherSteps,
      interviewsKept: kept?.flow?.steps.find(({ id }) => id === "interviews"),
    }).toStrictEqual({
      waiting: { agreed: false, out: false },
      sent: { agreed: true, out: true },
      noInterviews: "onboarding.interviews_kept",
      noOnboarding: "onboarding.interviews_kept",
      otherSteps: "ok",
      interviewsKept: { id: "interviews", on: true },
    });
  });

  it("keeps the interviews of a told team whose flow kept can't be read: staff can't take them out but can set one that keeps them, and people can still delete theirs", async () => {
    const store = onboardingStore(env);
    const commands = adminCommands();
    // The team was told in the test before, so its agreements stay as
    // they were: a flow that asks only for the one in, and Lea's link out.
    const keeps: OnboardingFlow = {
      ...defaultFlow,
      grasp: {
        kickoff: true,
        agreements: { processing: true, assessment: false, council: false },
      },
    };
    await commands.setFlow(keeps);
    const ids = await team(["lea", "max"]);
    await store.releaseDue();
    const lea = interviewOf(await openLink(ids.lea));
    // A flow kept as staff saved it before how it opens was part of it.
    const { on, steps, grasp } = defaultFlow;
    await runInDurableObject(store, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE onboarding SET flow = ?",
        JSON.stringify({ on, steps, grasp })
      );
    });
    const read = await flowNow();
    const noOnboarding = await outcome(
      commands.setFlow({ ...defaultFlow, on: false })
    );
    const noInterviews = await outcome(
      commands.setFlow({ ...defaultFlow, steps: stepsOf(["interviews"]) })
    );
    const closed = await outcome(lea.open());
    const deleted = await outcome(lea.delete());
    const set = await outcome(commands.setFlow(keeps));
    expect({
      read,
      noOnboarding,
      noInterviews,
      closed,
      deleted,
      set,
      after: await flowNow(),
      open: await store.isOpen(),
    }).toStrictEqual({
      read: { flow: null, changed: true },
      noOnboarding: "onboarding.interviews_kept",
      noInterviews: "onboarding.interviews_kept",
      closed: "interview.not_yet",
      deleted: "ok",
      set: "ok",
      after: { flow: keeps, changed: true },
      open: true,
    });
  });
});

describe("where the company's admin is in their onboarding", () => {
  const idp = mockIdp();

  it("is kept by core as they finish screens, never taken back, for its admins only, and shown to Grasp's admin", async () => {
    const { api } = await signedInApi(idp, "admin");
    const { api: member } = await signedInApi(idp, "user");

    const before = await api.onboarding.place();
    const flow = await api.onboarding.flow();
    const events = await auditedDuring(async () => {
      await api.onboarding.finishSteps(["welcome", "ai"]);
      // Told again, with the next one: only the new one is new.
      await api.onboarding.finishSteps(["welcome", "ai", "about"]);
      await api.onboarding.finishSteps(["welcome"]);
    });
    // Another admin, on another device, reads the same place.
    const { api: other } = await signedInApi(idp, "admin");
    const kept = await other.onboarding.place();
    const snapshot = await adminSnapshot();
    const unknown = await outcome(
      api.onboarding.finishSteps(z.custom<SetupStepId[]>().parse(["payroll"]))
    );

    expect({
      flow,
      before,
      kept,
      shown: snapshot.place,
      finished: events
        .filter(({ action }) => action === "onboarding.place.set")
        .map(({ detail }) => detail.finished),
      unknown,
      byMember: [
        await outcome(member.onboarding.flow()),
        await outcome(member.onboarding.place()),
        await outcome(member.onboarding.finishSteps(["welcome"])),
      ],
    }).toStrictEqual({
      // Its admins read the flow their screens come from: the one staff see.
      flow: snapshot.flow?.flow,
      before: { done: [] },
      kept: { done: ["welcome", "ai", "about"] },
      shown: { done: ["welcome", "ai", "about"] },
      finished: ["welcome ai", "about"],
      unknown: "onboarding.invalid",
      byMember: ["role.forbidden", "role.forbidden", "role.forbidden"],
    });
  });
});
