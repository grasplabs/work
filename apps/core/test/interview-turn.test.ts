import { interviewTurnPath, turnEvents } from "@grasp-os/shared/interview-turn";
import type {
  InterviewTurnRequest,
  StephenTurn,
  TurnEvent,
} from "@grasp-os/shared/interview-turn";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  answering,
  codeOf,
  countedFor,
  holdAlarm,
  modelOf,
  onLink,
  opened,
  openedFor,
  participate,
  postedOnLink,
  quick,
  signedInAs,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import type { ProviderReply } from "./model-provider.ts";
import { unique } from "./sign-in.ts";

// One turn of someone's interview (src/onboarding/interview.ts), over the
// endpoint, as the page asks for it. The model provider is the outside
// system: a fake behind connect, answering for the organization's model:
// his line (the quick role) and what he writes down (the careful one). The
// ways it can fail, tried here:
//
// - The page saying who it is or what Stephen knows: the request takes no
//   such field, and the brief holds what the store knows.
// - Him asking again for what their answers covered, or never for what
//   they didn't: the brief says what is still open, from what he marked.
// - Notes that lag, or hold up or fail a turn: what was said is written
//   down a part at a time, from where the last notes stopped, and notes
//   that fail leave the turn as it is.
// - A line out that breaks his rules, or a fact whose words weren't said.
// - A turn given up halfway going uncounted, or still running.
// - A page that names another interviewer getting one: another text, or
//   another name on record for who held it.
// - A link that isn't open, nobody signed in, or someone else signed in,
//   getting a turn.

type Optional = "interviewer" | "adding" | "since" | "covered";
type Turn = Omit<InterviewTurnRequest, "secret" | Optional> &
  Partial<Pick<InterviewTurnRequest, Optional>>;

const ask = async (link: Device, turn: Turn): Promise<Response> =>
  await postedOnLink(interviewTurnPath, { ...link, ...turn });

/** Every event a turn's answer holds, once it is whole. */
const eventsOf = async (response: Response): Promise<TurnEvent[]> =>
  turnEvents(`${await response.text()}\n`).events;

const turnOf = (events: TurnEvent[]): StephenTurn | undefined =>
  events.flatMap((event) => ("turn" in event ? [event.turn] : []))[0];

/** What his line's model answers: seven named lines. */
const line = (
  say: string,
  more = "no",
  part = "week",
  covered = "none"
): ProviderReply => ({
  text: `COVERED: ${covered}\nTONE: none\nSAY: ${say}\nPART: ${part}\nWANTS: answer\nMORE: ${more}\nAGREED: no\n`,
  inputTokens: 1500,
  outputTokens: 40,
});

/** What the notes' model answers. */
const notes = (body: unknown): ProviderReply => ({
  text: JSON.stringify(body),
  inputTokens: 1600,
  outputTokens: 120,
});

describe("an interview turn", { timeout: 60_000 }, () => {
  // The onboarding store's own alarm, set half a second on by every save
  // of the staff list, agreement or drawing, would otherwise draw or
  // arrange what a test saved, outside its fake provider or with a reply
  // queued for the test's own call (`holdAlarm`).
  beforeEach(holdAlarm);

  it("holds an interview over the endpoint: his line from the organization's model, what is still open from what he marked, and who he talks with from the store", async () => {
    const link = await opened();
    const { requests, result } = await answering(
      [
        line(
          "First your work as a whole, then one part of it up close. What do you do here?"
        ),
        line(
          "Okay. And which of it would you hand off first?",
          "no",
          "week",
          "tasks"
        ),
      ],
      async () => {
        const start = await eventsOf(
          await ask(link, {
            event: "start",
            locale: "en",
            lines: [],
            facts: [],
            phase: "open",
            minutes: 0,
          })
        );
        const answer = await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [
              { from: "stephen", text: "What do you do here?" },
              { from: "person", text: "Invoices, every day.", typed: true },
            ],
            facts: [],
            covered: ["tasks"],
            phase: "week",
            minutes: 2,
          })
        );
        return { start, answer };
      }
    );
    const brief = JSON.stringify(requests[0]?.body);
    const later = JSON.stringify(requests[1]?.body);
    expect({
      // Nothing covered yet: the first thing the interview misses.
      openAtStart: brief.includes(
        String.raw`What is still open, most important first, as it stood before their last answer:\n- [tasks] which work comes back every day or week, and how often\n- [wish] which of it they would hand off first\n`
      ),
      // What comes back covered: what comes after it.
      openLater: later.includes(
        String.raw`What is still open, most important first, as it stood before their last answer:\n- [wish] which of it they would hand off first\n- [story] the story of the last one, step by step\n`
      ),
      started: turnOf(result.start)?.say,
      startedEarly: result.start.some((event) => "line" in event),
      answered: turnOf(result.answer),
      // Within a part, nothing is written down: one call a turn.
      models: requests.map(modelOf),
      toldName: brief.includes("You talk with: Oli, Ops."),
      noLead: brief.includes('say \\"I was told\\" instead'),
    }).toStrictEqual({
      openAtStart: true,
      openLater: true,
      started:
        "First your work as a whole, then one part of it up close. What do you do here?",
      startedEarly: true,
      answered: {
        say: "Okay. And which of it would you hand off first?",
        tone: null,
        phase: "week",
        facts: [],
        changes: [],
        wants: "answer",
        more: false,
        approved: false,
        noted: false,
        covered: ["tasks"],
      },
      models: ["claude-sonnet-4-5", "claude-sonnet-4-5"],
      toldName: true,
      noLead: true,
    });
  });

  it("writes a part down once he goes on to the next: the answers since the last notes, each fact at the line it quotes", async () => {
    const link = await opened();
    const said = "I check the invoice in Exact and then I send it on.";
    const { requests, result } = await answering(
      [
        line(
          "Good. Now one piece up close. Which system do you open first?",
          "no",
          "steps",
          "wish"
        ),
        notes({
          facts: [
            {
              tag: "step",
              text: "You check the invoice in Exact.",
              record: "Check the invoice in Exact.",
              quote: "I check the invoice in Exact",
            },
            {
              tag: "task",
              text: "You handle invoices daily.",
              record: "Handles invoices daily.",
              // Said before the last notes: written down already.
              quote: "Invoices, every day",
            },
          ],
          changes: [],
        }),
      ],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [
              { from: "stephen", text: "What do you do here?" },
              { from: "person", text: "Invoices, every day.", typed: true },
              { from: "stephen", text: "Which of it would you hand off?" },
              { from: "person", text: said, typed: true },
            ],
            facts: [
              { id: "f1", tag: "task", text: "You handle invoices daily." },
            ],
            since: 2,
            covered: ["tasks"],
            phase: "week",
            minutes: 4,
          })
        )
    );
    const told = JSON.stringify(requests[1]?.body);
    expect({
      noting: result.some((event) => "noting" in event),
      turn: turnOf(result),
      // Its own short text, and only the answers since the last notes marked.
      ownText: told.includes("You write the notes of an interview"),
      notStephen: told.includes("You are Stephen"),
      marked: told.includes(`» Oli: ${said}`),
      earlierUnmarked: told.includes("\\nOli: Invoices, every day."),
      written: told.includes("- [f1] task: You handle invoices daily."),
    }).toStrictEqual({
      noting: true,
      turn: {
        say: "Good. Now one piece up close. Which system do you open first?",
        tone: null,
        phase: "steps",
        facts: [
          {
            tag: "step",
            text: "You check the invoice in Exact.",
            record: "Check the invoice in Exact.",
            quote: "I check the invoice in Exact",
            at: 3,
          },
        ],
        changes: [],
        wants: "answer",
        more: false,
        approved: false,
        noted: true,
        covered: ["wish"],
      },
      ownText: true,
      notStephen: false,
      marked: true,
      earlierUnmarked: true,
      written: true,
    });
  });

  it("gives his line as it is when the notes of a part fail: they are written down with the next", async () => {
    const link = await opened();
    const { requests, result } = await answering(
      [
        line(
          "Good. Now one piece up close. Which system do you open first?",
          "no",
          "steps"
        ),
        { text: "", inputTokens: 1600, outputTokens: 1, refused: true },
      ],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [
              { from: "person", text: "Invoices, every day.", typed: true },
            ],
            facts: [],
            phase: "week",
            minutes: 4,
          })
        )
    );
    expect({
      failed: result.some((event) => "error" in event),
      turn: turnOf(result),
      sent: requests.length,
    }).toMatchObject({
      failed: false,
      turn: {
        say: "Good. Now one piece up close. Which system do you open first?",
        facts: [],
        noted: false,
      },
      sent: 2,
    });
  });

  it("fails the turn when the notes of the last part fail on the way to the read-back: no later part writes them down", async () => {
    const link = await opened();
    const { result } = await answering(
      [
        {
          text: "COVERED: none\nTONE: none\nSAY: Good. I will now read back what I wrote down.\nPART: readback\nWANTS: readback\nMORE: no\nAGREED: no\n",
          inputTokens: 1500,
          outputTokens: 40,
        },
        { text: "", inputTokens: 1600, outputTokens: 1, refused: true },
      ],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [
              {
                from: "person",
                text: "I use it to draft emails.",
                typed: true,
              },
            ],
            facts: [],
            phase: "you",
            minutes: 12,
          })
        )
    );
    expect({
      spoke: result.some((event) => "line" in event),
      failed: result.some((event) => "error" in event),
      turn: turnOf(result),
    }).toStrictEqual({ spoke: true, failed: true, turn: undefined });
  });

  it("fails a turn of the read-back whose notes fail: the read-back is where what was said is put right", async () => {
    const link = await opened();
    const { result } = await answering(
      [
        {
          text: "COVERED: none\nTONE: none\nSAY: Changed. Is it right now?\nPART: readback\nWANTS: readback\nMORE: no\nAGREED: no\n",
          inputTokens: 1500,
          outputTokens: 40,
        },
        { text: "", inputTokens: 1600, outputTokens: 1, refused: true },
      ],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "readback",
            locale: "en",
            lines: [
              { from: "person", text: "No, it is fifty a week.", typed: true },
            ],
            facts: [{ id: "f1", tag: "number", text: "You handle 40 a week." }],
            reading: ["f1"],
            phase: "readback",
            minutes: 13,
          })
        )
    );
    expect({
      failed: result.some((event) => "error" in event),
      turn: turnOf(result),
    }).toStrictEqual({ failed: true, turn: undefined });
  });

  it("puts a line right that breaks his rules, and leaves out a fact whose words weren't said", async () => {
    const link = await opened();
    const { result } = await answering(
      [
        line(
          "Great answer! Who gets it after you, and why does it wait? Then we go on.",
          "no",
          "exceptions"
        ),
        notes({
          facts: [
            {
              tag: "number",
              text: "You handle 40 a week.",
              record: "About 40 a week.",
              quote: "forty a week",
            },
          ],
          changes: [{ id: "f9", text: "Unknown.", record: "Unknown." }],
        }),
      ],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [{ from: "person", text: "I send it on.", typed: true }],
            facts: [],
            phase: "steps",
            minutes: 5,
          })
        )
    );
    const turn = turnOf(result);
    expect({
      say: turn?.say,
      facts: turn?.facts,
      changes: turn?.changes,
    }).toStrictEqual({
      say: "Who gets it after you?",
      facts: [],
      changes: [],
    });
  });

  it("asks a line the model declines once more", async () => {
    const link = await opened();
    const { requests, result } = await answering(
      [
        { text: "", inputTokens: 1500, outputTokens: 1, refused: true },
        line("Which part of it takes longest?", "no", "exceptions"),
        notes({ facts: [], changes: [] }),
      ],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [{ from: "person", text: "It is a lot.", typed: true }],
            facts: [],
            phase: "steps",
            minutes: 5,
          })
        )
    );
    expect({
      say: turnOf(result)?.say,
      models: requests.map(modelOf),
    }).toStrictEqual({
      say: "Which part of it takes longest?",
      models: ["claude-sonnet-4-5", "claude-sonnet-4-5", "claude-sonnet-4-5"],
    });
  });

  it("holds a turn that names Claire as Stephen: his text and his name", async () => {
    const link = await opened();
    const { requests } = await answering(
      [line("", "yes", "steps")],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            interviewer: "claire",
            lines: [
              { from: "stephen", text: "Which system do you open first?" },
              { from: "person", text: "And then I", typed: true },
            ],
            facts: [],
            phase: "steps",
            minutes: 5,
          })
        )
    );
    const told = JSON.stringify(requests[0]?.body);
    expect({
      his: told.includes(
        "You are Stephen, an AI interviewer who works for Grasp."
      ),
      hisLine: told.includes("Stephen: Which system do you open first?"),
      hers: told.includes("Claire"),
    }).toStrictEqual({ his: true, hisLine: true, hers: false });
  });

  it("writes nothing down while he waits for the rest of what they say", async () => {
    const link = await opened();
    const { requests, result } = await answering(
      [line("", "yes", "steps")],
      async () =>
        await eventsOf(
          await ask(link, {
            event: "answer",
            locale: "en",
            lines: [{ from: "person", text: "And then I", typed: true }],
            facts: [],
            phase: "steps",
            minutes: 5,
          })
        )
    );
    expect({
      turn: turnOf(result),
      sent: requests.length,
    }).toMatchObject({ turn: { say: "", more: true, facts: [] }, sent: 1 });
  });

  it("cuts a turn given up halfway off at once, and counts what it took", async () => {
    const link = await opened();
    const before = await countedFor(quick);
    const reached = Promise.withResolvers<null>();
    const held = Promise.withResolvers<null>();
    const { requests } = await answering(
      [
        {
          ...line("Okay. And who checks it after you?"),
          pause: {
            // Mid-way through his line, past the line of what was covered.
            at: 32,
            until: held.promise,
            reached: () => {
              reached.resolve(null);
            },
          },
        },
      ],
      async () => {
        const response = await ask(link, {
          event: "answer",
          locale: "en",
          lines: [{ from: "person", text: "I check it.", typed: true }],
          facts: [],
          phase: "steps",
          minutes: 5,
        });
        await reached.promise;
        // They talked on: the page gives the turn up.
        await response.body?.cancel();
        await vi.waitFor(
          async () => {
            const now = await countedFor(quick);
            if (now.calls === before.calls) {
              throw new Error("Not counted yet");
            }
          },
          { timeout: 10_000, interval: 100 }
        );
        return null;
      }
    );
    const after = await countedFor(quick);
    // What it read is counted as far as the provider's count reached core
    // before the cut: through connect, the cut may come first.
    expect({
      cutOff: requests[0]?.signal.aborted,
      sent: requests.length,
      counted: after.calls > before.calls,
    }).toStrictEqual({ cutOff: true, sent: 1, counted: true });
  });

  it("gives no turn to a link that opens nothing, to nobody signed in, or to anyone else signed in", async () => {
    const link = await opened();
    const someoneElse = await signedInAs(`someone-${unique()}@acme.test`);
    const turn: Turn = {
      event: "start",
      locale: "en",
      lines: [],
      facts: [],
      phase: "open",
      minutes: 0,
    };
    const { requests, result } = await answering([], async () => ({
      unknown: await codeOf(
        await ask({ ...link, secret: "a".repeat(43) }, turn)
      ),
      signedOut: await codeOf(await ask({ ...link, cookie: "" }, turn)),
      someoneElse: await codeOf(
        await ask({ ...link, cookie: someoneElse }, turn)
      ),
      // The page can't say who it is with.
      named: await codeOf(
        await postedOnLink(interviewTurnPath, {
          ...link,
          ...turn,
          name: "Someone else",
        })
      ),
    }));
    expect({ ...result, sent: requests.length }).toStrictEqual({
      unknown: [404, "interview.link_invalid"],
      signedOut: [401, "interview.sign_in"],
      someoneElse: [404, "interview.link_invalid"],
      named: [400, "interview.invalid"],
      sent: 0,
    });
  });

  it("gives no turn to someone who didn't agree to take part, or withdrew (GRA-329, T1, T5)", async () => {
    const { link } = await openedFor({ participating: false });
    const turn: Turn = {
      event: "start",
      locale: "en",
      lines: [],
      facts: [],
      phase: "open",
      minutes: 0,
    };
    const { requests, result } = await answering([], async () => {
      const unagreed = await codeOf(await ask(link, turn));
      await participate(link);
      await onLink({ action: "withdraw", ...link });
      return { unagreed, withdrawn: await codeOf(await ask(link, turn)) };
    });
    expect({ ...result, sent: requests.length }).toStrictEqual({
      unagreed: [403, "interview.not_participating"],
      withdrawn: [410, "interview.withdrawn"],
      sent: 0,
    });
  });
});
