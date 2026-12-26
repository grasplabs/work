import type {
  InterviewFact,
  InterviewLine,
  InterviewProgress,
  InterviewSaved,
} from "@grasp-os/shared/interview-links";
import type { Roster } from "@grasp-os/shared/onboarding";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { Onboarding } from "../src/onboarding/store.ts";
import { platformAi } from "../src/platform/platform-ai.ts";
import { setObjectEnv } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { platformElevenLabsKey } from "./connect-providers.ts";
import {
  accountOf,
  answering,
  approveAgreed,
  interviewOf,
  openedAs,
  openedFor,
  participate,
  signedInAs,
  testDayStartsAt,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";
import { carrying, plan, release } from "./platform-providers.ts";
import { outcome, unique } from "./sign-in.ts";

// The onboarding's durability (GRA-339): its Worker restarted while a
// conversation of someone's interview is being closed, and in the middle
// of a team's drawing, as a deploy restarts it. Everything kept lives in
// the Onboarding object, so that is what restarts here, with ElevenLabs
// being asked how the conversation ran; the providers, the outside
// systems, are faked behind connect. The end-to-end journeys
// (e2e/*-journey.e2e.ts) can't do this: one local server serves every
// Playwright test, and it can't be restarted under them. What must not
// happen:
//
// - What was said before the restart lost, or kept twice once the page
//   saves again.
// - What the conversation didn't run never given back, or given back
//   twice once the page closes it again.
// - A drawing cut off by the restart never drawn, or drawn twice: the
//   team's pieces of work doubled, or its links sent twice.

const dayMs = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Waits, from the test's own context, until `done` holds. */
const until = async (done: () => boolean): Promise<void> => {
  await vi.waitFor(
    () => {
      if (!done()) {
        throw new Error("Not yet");
      }
    },
    { timeout: 10_000, interval: 50 }
  );
};

/**
 * Restarts the onboarding's object where it is, as a deploy does. The call
 * that aborts it may never settle while the object was busy, so this waits
 * only until the abort was done.
 */
const restart = async (): Promise<void> => {
  const done = { aborted: false };
  void (async () => {
    try {
      await runInDurableObject(onboardingStore(env), (_instance, state) => {
        done.aborted = true;
        state.abort("Restarted by the test");
      });
    } catch {
      // Aborting fails the call that aborted: that is the restart.
    }
  })();
  await until(() => done.aborted);
};

const alarmAt = async () =>
  await runInDurableObject(
    onboardingStore(env),
    async (_instance, state) => await state.storage.getAlarm()
  );

/** Saves the page's progress in the interview, from the version it holds. */
const save = async (
  link: Device,
  version: number,
  progress: InterviewProgress
): Promise<InterviewSaved> => {
  // They take part before anything they say is kept, as their page has them.
  await participate(link);
  return await interviewOf(link).save({ version, progress });
};

/** The page's progress with `lines` said so far, and `facts` agreed or not. */
const progressOf = (
  lines: InterviewLine[],
  facts: InterviewFact[] = [],
  person: InterviewProgress["person"] = "incomplete"
): InterviewProgress => ({
  person,
  told: true,
  mode: "type",
  lines,
  facts,
  phase: "steps",
  wants: "answer",
  startedAt: Date.now(),
  confirmed: facts.length,
  adding: false,
  addedAt: 0,
});

/** Calls the onboarding counted for `purpose`: a team's map, on the organization's model. */
const callsFor = async (purpose: string): Promise<number> => {
  const rows = await onboardingStore(env).usage();
  return rows
    .filter((row) => row.purpose === purpose)
    .reduce((sum, { calls }) => sum + calls, 0);
};

describe("the onboarding after a restart", { timeout: 60_000 }, () => {
  it("delivers a change's audit event from its alarm when it restarts before it did", async () => {
    // The log answers nothing: every delivery is under way as it restarts.
    const silent = {
      getByName: () => ({
        append: async () => await Promise.withResolvers<never>().promise,
      }),
      jurisdiction: () => silent,
    };
    const store = onboardingStore(env);
    const putBack = await setObjectEnv(store, { AUDIT_LOG: silent });
    let wakesIn = Number.POSITIVE_INFINITY;
    const userId = `staff-${unique()}`;
    try {
      await store.setFlow(null, { type: "person", userId });
      wakesIn = ((await alarmAt()) ?? wakesIn) - Date.now();
    } finally {
      await putBack();
    }
    await restart();
    await runDurableObjectAlarm(onboardingStore(env));

    const events = await allEvents();
    expect({
      wakesSoon: wakesIn <= 5000,
      recorded: events.filter(
        ({ actor }) => actor.type === "person" && actor.userId === userId
      ).length,
    }).toStrictEqual({ wakesSoon: true, recorded: 1 });
  });

  it("loses nothing of an interview whose conversation's close a restart cut across, gives back what it didn't run once, and keeps nothing twice once the page saves again", async () => {
    const { link, person } = await openedFor();
    const who = `link:${person}:heard`;
    const asked: InterviewLine = {
      from: "stephen",
      text: "What do you do first with an invoice?",
    };
    const answer: InterviewLine = {
      from: "person",
      text: "I check it in Exact.",
    };
    // What the agent wrote down as they talked, kept by the page.
    const fact: InterviewFact = {
      id: "f1",
      tag: "step",
      text: "You check it in Exact.",
      record: "Check it in Exact.",
    };
    const before = await save(link, 0, progressOf([asked, answer], [fact]));
    const talk = `conv_${unique()}`;
    await plan(platformElevenLabsKey, [
      {
        status: 200,
        body: { token: "conversation-token", conversation_id: talk },
      },
      // How it ran, held half answered until the object restarted.
      {
        hold: `{"agent_id":"${platformAi.agent.id}","conversation_id":"${talk}","status":"processing",`,
        resume: {
          release: talk,
          rest: '"metadata":{"call_duration_secs":120}}',
        },
      },
    ]);
    const open = async () =>
      await interviewOf(link).openVoice({
        event: "resume",
        locale: "en",
        facts: [{ id: fact.id, tag: fact.tag, text: fact.text }],
        phase: "steps",
        minutes: 4,
        before: [asked, answer],
      });
    const { pass } = await open();
    const held = await onboardingStore(env).voiceSaid(who);

    // The page closes it; ElevenLabs is asked how it ran, and the object restarts meanwhile.
    const closing = outcome(interviewOf(link).closeVoice(pass));
    await vi.waitFor(
      async () => {
        const read = await carrying(`/v1/convai/conversations/${talk}`);
        if (read.length === 0) {
          throw new Error("Not asked yet");
        }
      },
      { timeout: 10_000, interval: 50 }
    );
    await restart();
    await release(talk);
    const closed = await closing;
    // The provider had no final duration when the page left. Even a
    // second eviction must not require them to return to settle the hold.
    await restart();
    await plan(platformElevenLabsKey, [
      {
        status: 200,
        body: {
          conversation_id: talk,
          agent_id: platformAi.agent.id,
          status: "done",
          metadata: { call_duration_secs: 120 },
        },
      },
    ]);
    const retry = await alarmAt();
    if (retry === null) {
      throw new Error("No alarm after closing the conversation.");
    }
    await onboardingStore(env).settleNextClose(retry + 60_000);
    const settled = await onboardingStore(env).voiceSaid(who);
    // Closed once more: nothing more comes back.
    await interviewOf(link).closeVoice(pass);

    const again = await onboardingStore(env).voiceSaid(who);

    // Another conversation opens, but this time the page disappears
    // without closing it. No leave beacon and no new join to settle it.
    const lost = `conv_${unique()}`;
    await plan(platformElevenLabsKey, [
      {
        status: 200,
        body: {
          conversation_id: lost,
          agent_id: platformAi.agent.id,
          status: "done",
          metadata: { call_duration_secs: 180 },
        },
      },
    ]);
    // The previous close's alarm cannot stand in for the new call's.
    await runInDurableObject(onboardingStore(env), async (_instance, state) => {
      await state.storage.deleteAlarm();
    });
    // Open through the object with an explicit clock for the reservation
    // and the provider reply. The gateway keeps its own clock for grants.
    const now = new Date(testDayStartsAt).toISOString();
    const account = await accountOf(link);
    const store = onboardingStore(env);
    const gate = await store.listeningOnLink(account, now);
    if (!gate.ok) {
      throw new Error(gate.code);
    }
    const seconds = platformAi.agent.maxConversationSeconds;
    const hold = unique();
    await store.reserveListening(who, { hold, seconds, budget: seconds }, now);
    const named = await store.turnContext(account, now, {
      person,
      participatedAt: gate.value.participatedAt,
      hold,
      conversation: lost,
    });
    if (!named.ok) {
      throw new Error(named.code);
    }
    await restart();
    // Even the last possible join has ended after 40 minutes.
    const deadline = testDayStartsAt + 40 * 60_000;
    await expect(alarmAt()).resolves.toBe(deadline);
    await onboardingStore(env).settleNextClose(deadline);
    await restart();
    await onboardingStore(env).settleNextClose(deadline + 60_000);
    const reads = await carrying(`/v1/convai/conversations/${lost}`);
    expect({
      seconds: await onboardingStore(env).voiceSaid(who, now),
      reads: reads.length,
    }).toStrictEqual({ seconds: 180, reads: 1 });

    // A page that never heard back saves once more: refused, as stale.
    const twice = await save(link, 0, progressOf([asked, answer], [fact]));
    // What the page reads back when it opens their interview again.
    const kept = await interviewOf(link).open();
    expect({
      held,
      closed,
      settled,
      again,
      saved: [before.saved, twice.saved],
      lines: kept.progress?.lines.map(({ text }) => text),
      facts: kept.progress?.facts.map(({ text }) => text),
    }).toStrictEqual({
      held: platformAi.agent.maxConversationSeconds,
      closed: "ok",
      settled: 120,
      again: 120,
      saved: [true, false],
      lines: [asked.text, answer.text],
      facts: [fact.text],
    });
  });

  it("draws a team's map a restart cut off once it is back, once: its pieces of work and its links not doubled", async () => {
    // The test draws and opens the links itself, as the store's alarm
    // would. The alarm, which saving the staff list, agreeing and drawing
    // set half a second on, got there first on a slow runner: it drew with
    // no reply queued, so the drawing failed and waited a minute (`drew:
    // null`), or it opened the links the test then found open (`opened:
    // []`). Held on the class, not the object (`holdAlarm`): the restart
    // makes a new one.
    const alarm = vi.spyOn(Onboarding.prototype, "alarm").mockResolvedValue();
    onTestFinished(() => {
      alarm.mockRestore();
    });
    const store = onboardingStore(env);
    const id = unique();
    const ids = {
      team: `ops-${id}`,
      lea: `lea-${id}`,
      max: `max-${id}`,
      mia: `mia-${id}`,
    };
    const member = (person: string, name: string) => ({
      id: person,
      name,
      team: ids.team,
      email: `${person}@acme.test`,
      title: "",
      away: false,
    });
    const roster: Roster = {
      teams: [
        { id: ids.team, name: "Ops", lead: ids.lea, does: "", off: false },
      ],
      people: [
        member(ids.lea, "Lea Lind"),
        member(ids.max, "Max Mol"),
        member(ids.mia, "Mia Moor"),
      ],
    };
    const by = { type: "system" } as const;
    await store.setPaused(false, by);
    await store.saveRoster(roster, by);
    await store.savePlan({ start: isoDay(Date.now() - dayMs), days: 14 }, by);
    await store.setAgreements(
      { processing: true, assessment: true, council: "none" },
      by
    );
    const first = await store.releaseDue();

    // Lea agrees to her interview.
    const { link: lea } = await openedAs(
      await signedInAs(`${ids.lea}@acme.test`)
    );
    const agreed = progressOf(
      [{ from: "stephen", text: "What does your team do?" }],
      [
        {
          id: "f1",
          tag: "work",
          text: "Max and Mia handle new tickets.",
          record: "Max and Mia handle new tickets.",
          agreed: true,
          share: "team",
        },
      ],
      "completed"
    );
    await save(lea, 0, agreed);
    await approveAgreed(lea, agreed.facts);
    const map: ProviderReply = {
      text: JSON.stringify({
        does: "Answers customers' questions",
        works: [
          {
            name: "Handling new tickets",
            local: "Handling new tickets",
            one: "ticket",
            many: "tickets",
            doers: [ids.max, ids.mia],
            share: 1,
          },
        ],
      }),
      inputTokens: 2000,
      outputTokens: 300,
    };
    const counted = await callsFor("drawing");

    // The map is half written when the object restarts.
    // Noted as a flag, not a promise: what the object resolves goes on in
    // the object, and dies with it.
    const drawing = { reached: false };
    const held = Promise.withResolvers<null>();
    await answering(
      [
        {
          ...map,
          pause: {
            at: 20,
            until: held.promise,
            reached: () => {
              drawing.reached = true;
            },
          },
        },
      ],
      async () => {
        // The call that was drawing is lost with the object: nobody waits for it.
        void (async () => {
          try {
            await store.drawNext();
          } catch {
            // Cut off by the restart.
          }
        })();
        await until(() => drawing.reached);
        await restart();
        held.resolve(null);
        return null;
      }
    );

    // Back, it is still due, and drawn the next time the alarm draws.
    const back = onboardingStore(env);
    const due = await back.drawsDue();
    const { result: drew } = await answering(
      [map],
      async () => await back.drawNext()
    );
    const opened = await back.releaseDue();
    const openedAgain = await back.releaseDue();
    const works = await back.teamWorks(ids.team);
    const dueAfter = await back.drawsDue();
    expect({
      first,
      dueAfterRestart: due.includes(ids.lea),
      drew,
      dueAfterDrawing: dueAfter.includes(ids.lea),
      works: works.map(({ name }) => name),
      opened,
      openedAgain,
      calls: (await callsFor("drawing")) - counted,
    }).toStrictEqual({
      first: [ids.lea],
      dueAfterRestart: true,
      drew: `team:${ids.team}`,
      dueAfterDrawing: false,
      works: ["handling new tickets"],
      opened: [ids.max, ids.mia],
      openedAgain: [],
      calls: 1,
    });
  });
});
