// @vitest-environment happy-dom
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { participationNotice } from "@grasp-os/shared/interview-links";
import { interviewVoicePath } from "@grasp-os/shared/interview-voice";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import type { OpenSession } from "./api.ts";
import { forgetGuided } from "./guide.tsx";
import { holdInterview, progressNow, releaseInterview } from "./kept.ts";
import { stopLoop } from "./loop.ts";
import { micProblem } from "./mic.ts";
import { InterviewPage } from "./page.tsx";
import { piecesOf, useSaying } from "./speech.ts";

// How soon Stephen is heard as the interview starts: from their yes to the
// guide's first words (guide.tsx), and from "I'm ready" to the
// conversation. The browser's audio and core are faked; the page, the
// guide and the voice's own fetching are real. The ways it can fail,
// tried here:
//
// - The guide's first words asked for only once they agreed, so he is
//   silent for as long as the voice takes to make them.
// - The page's audio let be heard only once a line came back, when the
//   browser no longer counts it an answer to their press, so it stays
//   held back.
// - A step said as one clip, the whole line made before a word of it is
//   heard.
// - The conversation asked of core before they pressed "I'm ready", held
//   for whoever never presses; or not let go of when the loop stops.
// - The microphone asked for once the conversation opens, the browser's
//   question popping up by itself, not on their press.
// - Someone back with lines said already (no guide) asked for the
//   microphone only once core answered their yes, or not at all, and put to
//   typing without a word of why.
// - Their press to add something once it is all done not letting his voice
//   or the microphone be had.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// ElevenLabs's SDK and its audio worklets, which the page loads as a
// conversation opens (live.ts), and the English catalog, which it loads as
// they pick English (i18n.ts `chooseLocale`): fetched while this file loads,
// before any hook or test runs or any test's clock is faked, so none of the
// time one is given goes to it, however busy the machine is.
await Promise.all([
  import("../locales/en/messages.po"),
  import("@elevenlabs/client"),
  import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
  import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
]);

let root: Root | undefined;

const now = Date.parse("2026-12-07T10:00:00Z");

/** Invited, before they agreed to anything. */
const invited: InterviewProgress = {
  person: "progress",
  told: false,
  mode: "talk",
  lines: [],
  facts: [],
  phase: "week",
  wants: "answer",
  startedAt: null,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const session: OpenSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2026-12-31",
  closed: false,
  reminds: true,
  readOnly: false,
  progress: invited,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
};

/** Back with lines said already, before they agreed again (the notice changed): no guide. */
const returning: InterviewProgress = {
  ...invited,
  lines: [{ from: "stephen", text: "What does a normal week look like?" }],
};

/** All of it said and agreed, his thanks on screen. */
const completed: InterviewProgress = {
  ...invited,
  person: "completed",
  told: true,
  startedAt: now - 20 * 60_000,
  lines: returning.lines,
};

/** His first words in the guide, as the page greets Oli of a company it has no name for. */
const opening =
  "Hey Oli, great to have you here. I'm Stephen, an AI interviewer working for Grasp. I'm here to look at how work gets done at your company, together with you. First, let me quickly show you how everything works. You can just talk to me like you would to a colleague.";
/** The guide's second step, said as the first is. */
const typeLine =
  "Rather type? Click the button marked at the bottom of your screen, and you can write your answers instead. Both work just as well.";

const spokenSchema = z.looseObject({
  text: z.string(),
  speaker: z.string(),
  tone: z.string().optional(),
});
const voiceSchema = z.looseObject({
  action: z.string(),
  textOnly: z.boolean().optional(),
});

/** His line as they press "I'm ready", before the conversation takes over. */
const bridge = "Great, let’s get started.";
/** When set, the voice answers for his line on "I'm ready" only once it settles. */
let bridgeComes: PromiseWithResolvers<null> | null = null;

/** What the page asked core to say, in turn, with the moment it asked. */
const spoken: { text: string; tone: string | undefined }[] = [];
/** What the page asked of the conversation at core, in turn. */
const voiceAsked: string[] = [];
/** Each conversation the page opened: whether it was without sound. */
const opened: boolean[] = [];
/** The microphone asked for and their yes sent to core, in the order the page did them. */
const order: string[] = [];

/** The page's audio as the browser holds it: sound let through only once resumed. */
const contexts: { state: string }[] = [];
let resumes = 0;
class FakeAudioContext {
  state = "suspended";
  readonly destination = {};
  constructor() {
    contexts.push(this);
  }

  /** What the level meter the voice goes through is wired to: nothing is measured. */
  readonly wired: object[] = [];

  createAnalyser() {
    const { wired } = this;
    return {
      fftSize: 1024,
      connect: (to: object) => {
        wired.push(to);
      },
      getByteTimeDomainData: (into: Uint8Array) => {
        into.fill(128);
      },
    };
  }

  createMediaStreamSource() {
    const { wired } = this;
    return {
      connect: (to: object) => {
        wired.push(to);
      },
    };
  }

  async resume(): Promise<void> {
    resumes += 1;
    this.state = "running";
    await Promise.resolve();
  }

  async close(): Promise<void> {
    this.state = "closed";
    await Promise.resolve();
  }
}

/** The microphone, asked for: how often, and when. */
let micAsks = 0;

const button = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) =>
      each.textContent === name || each.getAttribute("aria-label") === name
  );

/** Moves the page's clock on `ms`, with React's updates flushed. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** Core as faked: lines it says come back as nothing to play (read at the pace of speech). */
const core = () =>
  vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
    async (input, init) => {
      const body = typeof init?.body === "string" ? init.body : "{}";
      if (body.includes('"participate"')) {
        order.push("participate");
      }
      await Promise.resolve();
      if (input === "/api/speech") {
        const asked = spokenSchema.parse(JSON.parse(body));
        spoken.push({ text: asked.text, tone: asked.tone });
        if (asked.text === bridge) {
          await bridgeComes?.promise;
        }
        return new Response("{}", { status: 200 });
      }
      if (input === interviewVoicePath) {
        const { action, textOnly } = voiceSchema.parse(JSON.parse(body));
        voiceAsked.push(action);
        if (action === "open") {
          opened.push(textOnly === true);
        }
        return action === "open"
          ? Response.json({
              conversationToken: "token",
              location: "eu-residency",
              context: "You are talking with Oli.",
              pass: "pass",
            })
          : new Response(null, { status: 204 });
      }
      return Response.json(
        body.includes('"participate"')
          ? { notice: participationNotice.version, at: "2026-12-07T10:00:00Z" }
          : { saved: true, version: 2 }
      );
    }
  );

/** How the browser stands with the microphone, as a test sets it. */
interface Browser {
  /** What the person answers when asked for it. */
  mic?: "given" | "refused";
  /** What the browser tells of the site's permission, if it can tell. */
  permission?: "prompt" | "unknown";
}

/** A microphone the browser gives: one track. */
const givenStream = () => {
  const tracks = [{ enabled: true, stop: vi.fn<() => void>() }];
  return { getTracks: () => tracks, getAudioTracks: () => tracks };
};

/** The page on a link of its own (`mark`), at `progress`. */
const mounted = async (
  mark: string,
  progress: InterviewProgress,
  { mic = "refused", permission = "prompt" }: Browser = {}
): Promise<void> => {
  const secret = mark.repeat(43);
  vi.stubGlobal("fetch", core());
  vi.stubGlobal("AudioContext", FakeAudioContext);
  // Where the browser could join a spoken conversation (none is joined here).
  vi.stubGlobal("RTCPeerConnection", vi.fn());
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        micAsks += 1;
        order.push("mic");
        return mic === "given"
          ? await Promise.resolve(givenStream())
          : await Promise.reject(new DOMException("No", "NotAllowedError"));
      },
    },
  });
  Object.defineProperty(navigator, "permissions", {
    configurable: true,
    value: {
      query: async () =>
        permission === "prompt"
          ? await Promise.resolve({ state: "prompt" })
          : await Promise.reject(new TypeError("microphone")),
    },
  });
  holdInterview({ secret, kind: "own", version: 1, progress });
  forgetGuided(secret);
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <InterviewPage session={{ ...session, progress }} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await vi.advanceTimersByTimeAsync(1000);
  });
};

/** The start, language picked, waiting for their yes, on a link of its own (`mark`). */
const atTheStart = async (
  mark: string,
  progress: InterviewProgress = invited,
  browser: Browser = {}
): Promise<void> => {
  await mounted(mark, progress, browser);
  await act(async () => {
    button("English")?.click();
    await vi.advanceTimersByTimeAsync(1000);
  });
  // The language's messages load on their own time, then the start shows.
  await vi.waitFor(async () => {
    await after(100);
    if (button("Let’s start") === undefined) {
      throw new Error("Not at the start yet");
    }
  });
  await after(1000);
};

/** The line the page says, as it says it. */
const Saying = () => <output>{useSaying()?.text}</output>;

/** Through the guide's steps (those this window shows) to its last: "I'm ready" offered. */
const toReady = async (): Promise<void> => {
  await vi.waitFor(
    async () => {
      await after(5000);
      if (button("I’m ready") === undefined) {
        throw new Error("Not at the last step yet");
      }
    },
    { timeout: 10_000 }
  );
};

describe("the voice as the interview starts", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now });
    for (const context of contexts) {
      context.state = "suspended";
    }
    resumes = 0;
    micAsks = 0;
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      stopLoop({ keep: false });
      await vi.runOnlyPendingTimersAsync();
    });
    root = undefined;
    releaseInterview();
    spoken.length = 0;
    voiceAsked.length = 0;
    opened.length = 0;
    order.length = 0;
    bridgeComes?.resolve(null);
    bridgeComes = null;
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "mediaDevices");
    Reflect.deleteProperty(navigator, "permissions");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks for the guide's first words while they read the start, a sentence each, in the guide's voice", async () => {
    await atTheStart("a");

    expect(spoken).toStrictEqual(
      piecesOf(opening).map(({ text }) => ({ text, tone: "warm, relaxed" }))
    );
  });

  it("lets his voice be heard on the press of Let’s start itself, before core answered", async () => {
    await atTheStart("b");
    const before = resumes;
    act(() => {
      button("Let’s start")?.click();
    });
    const onThePress = resumes - before;
    await after(1000);

    expect(onThePress).toBe(1);
  });

  it("says the guide's steps a sentence at a time, each fetched ahead the same way, never a whole line as one", async () => {
    await atTheStart("c");
    // Every control the guide tells about stands on screen with a size, as in a browser.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 40 })
    );
    await act(async () => {
      button("Let’s start")?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    await toReady();
    const asked = new Set(spoken.map(({ text }) => text));

    expect({
      wholeOpening: asked.has(opening),
      wholeType: asked.has(typeLine),
      openingSentences: piecesOf(opening).every(({ text }) => asked.has(text)),
      typeSentences: piecesOf(typeLine).every(({ text }) => asked.has(text)),
    }).toStrictEqual({
      wholeOpening: false,
      wholeType: false,
      openingSentences: true,
      typeSentences: true,
    });
  });

  it("asks core for the conversation and the microphone only on I’m ready, never while waiting for it, and lets go of it when the guide is left", async () => {
    await atTheStart("d");
    await act(async () => {
      button("Let’s start")?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    await toReady();
    // However long they take to press.
    await after(60_000);
    const atLastStep = { asked: [...voiceAsked], micAsks };
    act(() => {
      button("I’m ready")?.click();
    });
    const onThePress = micAsks;
    await after(0);
    const pressed = [...voiceAsked];
    await act(async () => {
      root?.unmount();
      await vi.runOnlyPendingTimersAsync();
    });

    expect({
      atLastStep,
      onThePress,
      pressed,
      asked: voiceAsked,
    }).toStrictEqual({
      atLastStep: { asked: [], micAsks: 0 },
      onThePress: 1,
      pressed: ["open"],
      asked: ["open", "close"],
    });
  });

  it("lets go of the conversation asked on I’m ready as the loop stops: paused, withdrawn or taken over", async () => {
    await atTheStart("e");
    await act(async () => {
      button("Let’s start")?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    await toReady();
    await act(async () => {
      button("I’m ready")?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    const pressed = [...voiceAsked];
    // Core told at once, before anything else runs: nothing on the clock moves.
    await act(async () => {
      stopLoop();
      for (let turn = 0; turn < 10; turn += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one turn after the other
        await Promise.resolve();
      }
    });

    expect({ pressed, stopped: voiceAsked }).toStrictEqual({
      pressed: ["open"],
      stopped: ["open", "close"],
    });
  });

  it("never starts his line on I’m ready once the guide gave up waiting for it, though the voice sends it after all", async () => {
    bridgeComes = Promise.withResolvers<null>();
    await atTheStart("i");
    await act(async () => {
      button("Let’s start")?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    await toReady();
    // What the page says, as it says it.
    const probe = document.createElement("div");
    const probed = createRoot(probe);
    act(() => {
      probed.render(<Saying />);
    });
    act(() => {
      button("I’m ready")?.click();
    });
    // Longer than his line may take: the guide goes on without it.
    await after(10_000);
    bridgeComes.resolve(null);
    await after(0);
    const saying = probe.textContent;
    act(() => {
      probed.unmount();
    });

    expect(saying).not.toBe(bridge);
  });

  it("asks someone back with lines said already for the microphone on their press, before their yes goes to core, and talks on with it", async () => {
    await atTheStart("f", returning, { mic: "given" });
    act(() => {
      button("Let’s start")?.click();
    });
    const onThePress = [...order];
    await after(1000);

    expect({
      onThePress,
      micAsks,
      guide: button("I’m ready") !== undefined,
      // Out loud, not put to typing (here it can't join the voice, so it types after that).
      out: opened[0],
    }).toStrictEqual({
      onThePress: ["mic", "participate"],
      // The conversation that opens takes the microphone given on the press.
      micAsks: 1,
      guide: false,
      out: false,
    });
  });

  it("asks for the microphone where the browser can't tell its permission, and says why when it is refused, never typing without a word", async () => {
    await atTheStart("g", returning, { permission: "unknown" });
    act(() => {
      button("Let’s start")?.click();
    });
    const onThePress = micAsks;
    await after(1000);

    expect({
      onThePress,
      mode: progressNow().mode,
      // What the bar at the top says (composer.tsx): the browser blocked it.
      problem: micProblem(),
    }).toStrictEqual({ onThePress: 1, mode: "type", problem: "blocked" });
  });

  it("lets his voice and the microphone be had on the press that adds something once it is all done", async () => {
    await mounted("h", completed, { mic: "given" });
    await vi.waitFor(async () => {
      await after(100);
      if (button("Forgot something? Add it") === undefined) {
        throw new Error("Not at his thanks yet");
      }
    });
    const before = { resumes, micAsks };
    act(() => {
      button("Forgot something? Add it")?.click();
    });
    const onThePress = {
      resumes: resumes - before.resumes,
      micAsks: micAsks - before.micAsks,
    };
    await after(1000);

    expect({ onThePress, micAsks, out: opened[0] }).toStrictEqual({
      onThePress: { resumes: 1, micAsks: 1 },
      micAsks: 1,
      // Opened out loud, with the microphone given on the press.
      out: false,
    });
  });
});
