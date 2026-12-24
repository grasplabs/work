// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { leaveInterview } from "./api.ts";
import { holdInterview, releaseInterview } from "./kept.ts";
import { sayInPieces, setSound, stopSpeaking } from "./speech.ts";
import { reachFakeInterview } from "./test-interview.ts";

// A line said a sentence at a time (speech.ts `sayInPieces`) asks the
// voice for its pieces in turn, as lines fetched ahead are: the piece about
// to be heard at once, the rest no more than a few at a time. The way it
// can fail, tried here:
//
// - Every sentence of a long line asked for at once, so the voice refuses
//   the ones past what it takes at a time, and they are read, not heard.
// - A piece begun before the one it follows is over, or never: after one
//   whose sound broke off, or once the line was stopped.

const bodySchema = z.looseObject({ text: z.string() });

/** What the page asked the voice to say, in turn, each answered once the test lets it. */
let asked: {
  text: string;
  inviteId: string | null;
  answer: PromiseWithResolvers<Response>;
}[] = [];

/** The pieces played, in turn: how many so far, whether each was stopped, and `ends`, which ends the last. */
let played: { stopped: boolean; ends: () => void }[] = [];

class FakeAudioContext {
  state = "suspended";
  readonly destination = {};

  // oxlint-disable-next-line class-methods-use-this -- as the browser's own has it
  async decodeAudioData() {
    return await Promise.resolve({ duration: 1 });
  }

  // oxlint-disable-next-line class-methods-use-this -- as the browser's own has it
  createBufferSource() {
    const events = new EventTarget();
    const sound = {
      stopped: false,
      ends: () => {
        events.dispatchEvent(new Event("ended"));
      },
    };
    return {
      buffer: null,
      connect: () => {
        // Nothing is heard here.
      },
      addEventListener: events.addEventListener.bind(events),
      start: () => {
        played.push(sound);
      },
      stop: () => {
        sound.stopped = true;
        sound.ends();
      },
    };
  }

  createAnalyser() {
    return {
      fftSize: 1024,
      context: this,
      connect: () => {
        // Nothing is measured here.
      },
    };
  }

  async resume(): Promise<void> {
    this.state = "running";
    await Promise.resolve();
  }
}

/** Lets what was started go on until it waits on nothing. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after the other
    await Promise.resolve();
  }
};

/** A piece as core's stream answers it: its sound, then its words, unless it breaks off before them. */
const said = (word: string, { breaksOff = false } = {}): Response => {
  const lines = [
    { audio: btoa("sound") },
    { words: [{ text: word, startMs: 0, endMs: 100 }] },
  ].map((event) => new TextEncoder().encode(`${JSON.stringify(event)}\n`));
  return new Response(
    new ReadableStream({
      pull: (controller) => {
        const line = lines.shift();
        if (line === undefined) {
          controller.close();
        } else if (breaksOff && lines.length === 0) {
          controller.error(new Error("The connection is gone."));
        } else {
          controller.enqueue(line);
        }
      },
    })
  );
};

describe("a line said in pieces", () => {
  beforeEach(() => {
    asked = [];
    played = [];
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (_input, init) => {
        const { text } = bodySchema.parse(
          JSON.parse(typeof init?.body === "string" ? init.body : "{}")
        );
        const answer = Promise.withResolvers<Response>();
        asked.push({
          text,
          inviteId: new Headers(init?.headers).get("x-interview-id"),
          answer,
        });
        return await answer.promise;
      })
    );
    // The voice speaks only for an interview the page reaches.
    reachFakeInterview({});
    holdInterview({
      kind: "own",
      version: 1,
      progress: {
        person: "progress",
        told: true,
        mode: "talk",
        lines: [],
        facts: [],
        phase: "week",
        wants: "answer",
        startedAt: null,
        confirmed: 0,
        adding: false,
        addedAt: 0,
      },
    });
    setSound(true);
  });

  afterEach(async () => {
    vi.useRealTimers();
    stopSpeaking();
    // Each one answered lets the next waiting its turn be asked, until none is left for the test after.
    for (const { answer } of asked) {
      answer.resolve(new Response(null, { status: 503 }));
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await settled();
    }
    setSound(false);
    releaseInterview();
    leaveInterview();
    vi.unstubAllGlobals();
  });

  it("asks for its first piece at once and the rest in turn, never all its sentences at the same time", async () => {
    const line = "One. Two. Three. Four. Five.";
    sayInPieces(line, { tone: null }, { done: true });
    await settled();
    const atOnce = asked.map(({ text }) => text);
    // The first one comes: the next waiting its turn goes.
    asked[0]?.answer.resolve(new Response(null, { status: 503 }));
    await settled();
    const thenAsked = asked.map(({ text }) => text);

    for (const { inviteId } of asked) {
      expect(inviteId).toBeNull();
    }
    expect({ atOnce, thenAsked }).toStrictEqual({
      atOnce: ["One.", "Two."],
      thenAsked: ["One.", "Two.", "Three."],
    });
  });

  it("is heard a piece at a time, each once the one before is over, also after one whose sound broke off", async () => {
    vi.useFakeTimers();
    const { over } = sayInPieces(
      "First. Second.",
      { tone: null },
      { done: true }
    );
    await vi.advanceTimersByTimeAsync(0);
    asked[0]?.answer.resolve(said("First.", { breaksOff: true }));
    asked[1]?.answer.resolve(said("Second."));
    await vi.advanceTimersByTimeAsync(10_000);
    const before = played.length;
    played[0]?.ends();
    await vi.advanceTimersByTimeAsync(10_000);
    const after = played.length;
    played[1]?.ends();
    await over;

    expect({ before, after }).toStrictEqual({ before: 1, after: 2 });
  });

  it("falls silent once stopped, and goes no further", async () => {
    vi.useFakeTimers();
    const { over } = sayInPieces(
      "Third. Fourth.",
      { tone: null },
      { done: true }
    );
    await vi.advanceTimersByTimeAsync(0);
    asked[0]?.answer.resolve(said("Third."));
    asked[1]?.answer.resolve(said("Fourth."));
    await vi.advanceTimersByTimeAsync(0);
    stopSpeaking();
    await over;
    await vi.advanceTimersByTimeAsync(10_000);

    expect(played.map(({ stopped }) => stopped)).toStrictEqual([true]);
  });
});
