import type {
  InterviewFact,
  InterviewLine,
  InterviewProgress,
  InterviewSaved,
} from "@grasp-os/shared/interview-links";
import { interviewVoicePath } from "@grasp-os/shared/interview-voice";
import type {
  VoiceAnswered,
  VoiceSessionJoin,
} from "@grasp-os/shared/interview-voice";
import type { Roster } from "@grasp-os/shared/onboarding";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { Onboarding, onboardingStore } from "../src/onboarding/store.ts";
import {
  answering,
  approveAgreed,
  onLink,
  openedFor,
  openLinkAs,
  participate,
  postedOnLink,
  signedInAs,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";
import { unique } from "./sign-in.ts";

// The onboarding's durability (GRA-339): its Worker restarted while what
// someone just said in their interview is being written down, and in the
// middle of a team's drawing, as a deploy restarts it. Everything kept
// lives in the Onboarding object, so that is what restarts here, with the
// notes' request under way; the model provider, the outside system, is
// faked behind connect. The
// end-to-end journeys (e2e/*-journey.e2e.ts) can't do this: one local
// server serves every Playwright test, and it can't be restarted under
// them. What must not happen:
//
// - What was said before the restart lost, or kept twice once the page
//   asks again and saves again.
// - The notes the restart cut across going uncounted: their model was
//   asked, and what it took is on the bill.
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

/** What the notes' model answers: the one thing they said. */
const checked = {
  tag: "step",
  text: "You check it in Exact.",
  record: "Check it in Exact.",
  quote: "I check it in Exact",
};
const notes: ProviderReply = {
  text: JSON.stringify({ facts: [checked], changes: [] }),
  inputTokens: 1600,
  outputTokens: 60,
};

/** Saves the page's progress on the link, from the version it holds. */
const save = async (
  link: Device,
  version: number,
  progress: InterviewProgress
): Promise<InterviewSaved> => {
  // They take part before anything they say is kept, as their page has them.
  await participate(link);
  const response = await onLink({ action: "save", ...link, version, progress });
  return await response.json();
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

/** Has core write down what was said in the conversation `pass` opened, as the page asks after an answer. */
const askNotes = async (
  link: Device,
  pass: string,
  said: InterviewLine[]
): Promise<Response> =>
  await postedOnLink(interviewVoicePath, {
    ...link,
    action: "answer",
    locale: "en",
    facts: [],
    phase: "steps",
    minutes: 4,
    pass,
    noted: 0,
    said: said.map(({ from, text }) => ({ from, text })),
  });

/**
 * Calls the onboarding counted for `purpose`, on whichever model: an
 * interview's notes run on Grasp's own (src/platform-ai.ts), a team's map
 * on the organization's.
 */
const callsFor = async (purpose: string): Promise<number> => {
  const rows = await onboardingStore(env).usage();
  return rows
    .filter((row) => row.purpose === purpose)
    .reduce((sum, { calls }) => sum + calls, 0);
};

describe("the onboarding after a restart", { timeout: 60_000 }, () => {
  it("loses nothing of an interview whose notes a restart cut across, and keeps nothing twice once the page asks again", async () => {
    const { link } = await openedFor();
    const asked: InterviewLine = {
      from: "stephen",
      text: "What do you do first with an invoice?",
    };
    const answer: InterviewLine = {
      from: "person",
      text: "I check it in Exact.",
    };
    const before = await save(link, 0, progressOf([asked, answer]));
    const opening = await postedOnLink(interviewVoicePath, {
      ...link,
      action: "open",
      event: "resume",
      locale: "en",
      facts: [],
      phase: "steps",
      minutes: 4,
    });
    const { pass }: VoiceSessionJoin = await opening.json();
    // Counted from here: after the conversation itself, which is counted as it opens.
    const counted = await callsFor("interviews");

    // What they said is being written down, the notes half written, when the object restarts.
    const reached = Promise.withResolvers<null>();
    const held = Promise.withResolvers<null>();
    await answering(
      [
        {
          ...notes,
          pause: {
            at: 12,
            until: held.promise,
            reached: () => {
              reached.resolve(null);
            },
          },
        },
      ],
      async () => {
        const cut = askNotes(link, pass, [asked, answer]);
        await reached.promise;
        await restart();
        held.resolve(null);
        // The page never keeps what this one answers: it left the request for lost.
        const lost = await cut;
        await lost.body?.cancel();
        return null;
      }
    );

    // The page asks for the same notes again, and saves what came of them.
    const { result: again } = await answering([notes], async () => {
      const answered = await askNotes(link, pass, [asked, answer]);
      const written: VoiceAnswered = await answered.json();
      return written;
    });
    const fact: InterviewFact = {
      id: "f1",
      tag: "step",
      text: checked.text,
      record: checked.record,
    };
    const after = await save(
      link,
      before.version,
      progressOf([asked, answer], [fact])
    );
    // A page that never heard back saves it once more: refused, as stale.
    const twice = await save(
      link,
      before.version,
      progressOf([asked, answer], [fact])
    );
    // What the page reads back when it opens their link again.
    const { response: reopened } = await openLinkAs(link.secret, link.cookie);
    const kept: { progress: InterviewProgress | null } = await reopened.json();
    // The notes the restart cut across are counted for what they took, once their model answered.
    await vi.waitFor(
      async () => {
        if ((await callsFor("interviews")) - counted < 2) {
          throw new Error("Not counted yet");
        }
      },
      { timeout: 10_000, interval: 100 }
    );
    expect({
      again: { noted: again.noted, facts: again.turn?.facts },
      saved: [before.saved, after.saved, twice.saved],
      lines: kept.progress?.lines.map(({ text }) => text),
      facts: kept.progress?.facts.map(({ text }) => text),
      calls: (await callsFor("interviews")) - counted,
    }).toStrictEqual({
      again: { noted: 1, facts: [checked] },
      saved: [true, true, false],
      lines: [asked.text, answer.text],
      facts: [checked.text],
      calls: 2,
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
    const leasLink = await store.linkOf(ids.lea);
    const secret = leasLink?.split("#")[1] ?? "";
    const { link: lea } = await openLinkAs(
      secret,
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
