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

const bodySchema = z.looseObject({ text: z.string() });

/** What the page asked the voice to say, in turn, each answered once the test lets it. */
let asked: {
  text: string;
  inviteId: string | null;
  answer: PromiseWithResolvers<Response>;
}[] = [];

class FakeAudioContext {
  state = "suspended";
  readonly destination = {};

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

describe("a line said in pieces", () => {
  beforeEach(() => {
    asked = [];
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
    stopSpeaking();
    for (const { answer } of asked) {
      answer.resolve(new Response(null, { status: 503 }));
    }
    await settled();
    setSound(false);
    releaseInterview();
    leaveInterview();
    vi.unstubAllGlobals();
  });

  it("asks for its first piece at once and the rest in turn, never all its sentences at the same time", async () => {
    const line = "One. Two. Three. Four. Five.";
    sayInPieces(line, { speaker: "stephen", tone: null }, { done: true });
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
});
