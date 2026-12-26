// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { hangUp, micProblem, micStream, reachMic } from "./mic.ts";

// The microphone let go of while the browser still asks for it (mic.ts
// `hangUp` during `reachMic`): paused, the page left, or the interview
// taken over elsewhere while the permission question is open. The ways it
// can fail, tried here:
//
// - The microphone given once the question is answered, and held, its
//   browser sign on, though nothing listens any more.
// - Asked for again after it was let go of, and given the old question's
//   answer, which was let go of.
// - Asked for twice at once, two questions put up.
// - Given, and its browser sign left on, though the page can't listen to it.

/** A track of a microphone given: whether it was stopped. */
const trackOf = () => ({ enabled: true, stop: vi.fn<() => void>() });

/** A microphone the browser gives: its tracks. */
const streamOf = (tracks: ReturnType<typeof trackOf>[]) => ({
  getTracks: () => tracks,
  getAudioTracks: () => tracks,
});

/** The browser's questions for the microphone, open until answered. */
let asked: PromiseWithResolvers<ReturnType<typeof streamOf>>[] = [];

class FakeAudioContext {
  state = "suspended";

  createAnalyser() {
    return { fftSize: 1024, context: this };
  }

  createMediaStreamSource() {
    return {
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

  async close(): Promise<void> {
    this.state = "closed";
    await Promise.resolve();
  }
}

describe("the microphone let go of while it is asked for", () => {
  beforeEach(() => {
    asked = [];
    vi.stubGlobal("AudioContext", FakeAudioContext);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          const question = Promise.withResolvers<ReturnType<typeof streamOf>>();
          asked.push(question);
          return await question.promise;
        },
      },
    });
  });

  afterEach(() => {
    hangUp();
    Reflect.deleteProperty(navigator, "mediaDevices");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stops every track of a microphone given after it was let go of, and holds none", async () => {
    const reached = reachMic();
    hangUp();
    const tracks = [trackOf(), trackOf()];
    asked[0]?.resolve(streamOf(tracks));

    expect({
      reached: await reached,
      stopped: tracks.map(({ stop }) => stop.mock.calls.length),
      held: micStream(),
      problem: micProblem(),
    }).toStrictEqual({
      reached: false,
      stopped: [1, 1],
      held: null,
      problem: null,
    });
  });

  it("lets go of all of a microphone given when nothing can listen to it", async () => {
    vi.spyOn(
      FakeAudioContext.prototype,
      "createMediaStreamSource"
    ).mockImplementation(() => {
      throw new Error("Nothing to listen with.");
    });
    const closed = vi.spyOn(FakeAudioContext.prototype, "close");
    const reached = reachMic();
    const tracks = [trackOf(), trackOf()];
    asked[0]?.resolve(streamOf(tracks));

    expect({
      reached: await reached,
      stopped: tracks.map(({ stop }) => stop.mock.calls.length),
      closed: closed.mock.calls.length,
      held: micStream(),
      problem: micProblem() !== null,
    }).toStrictEqual({
      reached: false,
      stopped: [1, 1],
      closed: 1,
      held: null,
      problem: true,
    });
  });

  it("asks anew once let go of, never taking the answer to the question before", async () => {
    const first = reachMic();
    hangUp();
    const second = reachMic();
    const old = [trackOf()];
    const given = [trackOf()];
    asked[0]?.resolve(streamOf(old));
    asked[1]?.resolve(streamOf(given));

    expect({
      questions: asked.length,
      first: await first,
      second: await second,
      oldStopped: old[0]?.stop.mock.calls.length,
      givenStopped: given[0]?.stop.mock.calls.length,
      heldGiven: micStream()?.getTracks()[0] === given[0],
    }).toStrictEqual({
      questions: 2,
      first: false,
      second: true,
      oldStopped: 1,
      givenStopped: 0,
      heldGiven: true,
    });
  });

  it("puts up one question however many ask at once, as a press and the conversation it starts do", async () => {
    const onThePress = reachMic();
    const conversation = reachMic();
    asked[0]?.resolve(streamOf([trackOf()]));

    expect({
      questions: asked.length,
      answers: await Promise.all([onThePress, conversation]),
    }).toStrictEqual({ questions: 1, answers: [true, true] });
  });
});
