// @vitest-environment happy-dom
import type {
  InterviewProgress,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { participationNotice } from "@grasp-os/shared/interview-links";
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

import type { StartAgent } from "./live.ts";
import { piecesOf } from "./speech.ts";
import { agentSdkLoaded } from "./test-agent-sdk.ts";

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

/**
 * The page's modules, loaded afresh for each test: a page that let go of
 * a conversation asked ahead never asks one ahead again (live.ts
 * `letGoOnce`), as a page opened anew does.
 */
const pageModules = async () => {
  const [api, guide, kept, loop, mic, page, speech, testing] =
    await Promise.all([
      import("./api.ts"),
      import("./guide.tsx"),
      import("./kept.ts"),
      import("./loop.ts"),
      import("./mic.ts"),
      import("./page.tsx"),
      import("./speech.ts"),
      import("./test-interview.ts"),
    ]);
  return {
    leaveInterview: api.leaveInterview,
    forgetGuided: guide.forgetGuided,
    holdInterview: kept.holdInterview,
    progressNow: kept.progressNow,
    releaseInterview: kept.releaseInterview,
    stopLoop: loop.stopLoop,
    micProblem: mic.micProblem,
    InterviewPage: page.InterviewPage,
    useSaying: speech.useSaying,
    setSound: speech.setSound,
    stopSpeaking: speech.stopSpeaking,
    reachFakeInterview: testing.reachFakeInterview,
  };
};

// The page itself, ElevenLabs's SDK and its audio worklets, loaded as a
// conversation opens (live.ts), and the English catalog, which it loads as
// they pick English (i18n.ts `chooseLocale`): fetched while this file loads,
// before any hook or test runs or any test's clock is faked, so none of the
// time one is given goes to it, however busy the machine is.
await Promise.all([
  import("../locales/en/messages.po"),
  agentSdkLoaded(),
  pageModules(),
]);

let m: Awaited<ReturnType<typeof pageModules>>;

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

const session: InterviewSession = {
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
let playClips = false;
const playing: EventTarget[] = [];
class FakeAudioContext {
  readonly currentTime = 0;

  readonly decodeAudioData = vi
    .fn<() => Promise<{ duration: number }>>()
    .mockResolvedValue({ duration: 1 });

  createBufferSource() {
    const source = new EventTarget();
    return Object.assign(source, {
      connect: (to: object) => {
        this.wired.push(to);
      },
      start: () => {
        playing.push(source);
      },
      stop: vi.fn<() => void>(),
    });
  }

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

/** Core's routes as faked: lines it says come back as nothing to play (read at the pace of speech). */
const core = () =>
  vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
    async (input, init) => {
      const body = typeof init?.body === "string" ? init.body : "{}";
      await Promise.resolve();
      if (input === "/api/speech") {
        const asked = spokenSchema.parse(JSON.parse(body));
        spoken.push({ text: asked.text, tone: asked.tone });
        if (asked.text === bridge) {
          await bridgeComes?.promise;
        }
        return new Response(
          playClips ? '{"audio":"AA=="}\n{"words":[]}' : "{}"
        );
      }
      throw new TypeError("Failed to fetch");
    }
  );

/** Core's interview as faked: their yes and saves kept, the conversation opened and closed. */
const reachCore = (): void => {
  m.reachFakeInterview({
    participate: async () => {
      order.push("participate");
      await Promise.resolve();
      return {
        notice: participationNotice.version,
        at: "2026-12-07T10:00:00Z",
      };
    },
    save: async () => await Promise.resolve({ saved: true, version: 2 }),
    openVoice: async ({ textOnly }) => {
      voiceAsked.push("open");
      opened.push(textOnly === true);
      await Promise.resolve();
      return {
        conversationToken: "token",
        location: "eu-residency",
        context: "You are talking with Oli.",
        pass: "pass",
      };
    },
    closeVoice: async () => {
      voiceAsked.push("close");
      await Promise.resolve();
    },
  });
};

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

/** The page at `progress`. */
const mounted = async (
  progress: InterviewProgress,
  { mic = "refused", permission = "prompt" }: Browser = {}
): Promise<void> => {
  vi.stubGlobal("fetch", core());
  reachCore();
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
  m.holdInterview({ kind: "own", version: 1, progress });
  m.forgetGuided();
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <m.InterviewPage session={{ ...session, progress }} />,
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

/** The start, language picked, waiting for their yes. */
const atTheStart = async (
  progress: InterviewProgress = invited,
  browser: Browser = {}
): Promise<void> => {
  await mounted(progress, browser);
  await act(async () => {
    button("English")?.click();
    await vi.advanceTimersByTimeAsync(1000);
  });
  // The language's messages load on their own time, then the start shows.
  await vi.waitFor(async () => {
    await after(100);
    if (button("Let’s begin") === undefined) {
      throw new Error("Not at the start yet");
    }
  });
  await after(1000);
};

/** The line the page says, as it says it. */
const Saying = () => <output>{m.useSaying()?.text}</output>;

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

const endClip = async () => {
  const current = playing.shift();
  if (!current) {
    throw new Error("Missing speech clip");
  }
  await act(async () => {
    current.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(0);
  });
};

const reply = () =>
  document.querySelector('aside [data-line-from="person"] [data-align="end"]');

describe("the voice as the interview starts", () => {
  beforeEach(async () => {
    vi.resetModules();
    m = await pageModules();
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
      m.stopLoop({ keep: false });
      await vi.runOnlyPendingTimersAsync();
    });
    root = undefined;
    m.releaseInterview();
    m.leaveInterview();
    playClips = false;
    playing.length = 0;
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

  it("keeps the whole greeting readable, the privacy link below the tray and the controls available at once", async () => {
    await atTheStart();
    expect(document.querySelector("main h1")?.textContent).toBe(
      "Hi Oli, got a few minutes to talk about your work?"
    );
    expect(button("Not now")).toBeDefined();
    const privacy = button("what happens to them");
    if (!privacy) {
      throw new Error("Missing privacy link");
    }
    expect(
      document.querySelector("footer")?.compareDocumentPosition(privacy)
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    act(() => {
      privacy.click();
    });
    await after(100);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "No audio kept"
    );
  });

  it("puts the voice controls and typed answer in Stephen’s card while the guide runs", async () => {
    await atTheStart();
    act(() => {
      button("Let’s begin")?.click();
    });
    await after(1000);
    const card = document.querySelector("[data-stephen-room]")?.parentElement;
    expect(card?.contains(button("Type instead") ?? null)).toBeTruthy();
    act(() => {
      button("Mute")?.click();
    });
    expect(card?.contains(button("Unmute") ?? null)).toBeTruthy();
    act(() => {
      button("Unmute")?.click();
    });
    expect(card?.contains(button("Mute") ?? null)).toBeTruthy();
    act(() => {
      button("Type instead")?.click();
    });
    await after(100);
    expect(card?.querySelector("textarea")?.getAttribute("aria-label")).toBe(
      "Your answer"
    );
    act(() => {
      button("Switch back to voice")?.click();
    });
    expect(document.activeElement).toBe(button("Mute"));
  });

  it("asks for the guide's first words while they read the start, a sentence each, in the guide's voice", async () => {
    await atTheStart();

    expect(spoken).toStrictEqual(
      piecesOf(opening).map(({ text }) => ({ text, tone: "warm, relaxed" }))
    );
  });

  it("lets his voice be heard on the press of Let’s begin itself, before core answered", async () => {
    await atTheStart();
    const before = resumes;
    act(() => {
      button("Let’s begin")?.click();
    });
    const onThePress = resumes - before;
    await after(1000);

    expect(onThePress).toBe(1);
  });

  it("says the guide's steps a sentence at a time, each fetched ahead the same way, never a whole line as one", async () => {
    await atTheStart();
    // Every control the guide tells about stands on screen with a size, as in a browser.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 40 })
    );
    await act(async () => {
      button("Let’s begin")?.click();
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

  it("offers the orb only when the last sentence finishes playing", async () => {
    // With no controls measured in this window only the final step plays.
    playClips = true;
    await atTheStart();
    act(() => {
      button("Let’s begin")?.click();
    });
    await after(1000);
    expect(document.querySelector("h1[aria-live]")?.textContent).toBe(
      "That’s it. No wrong answers."
    );
    await endClip();
    await endClip();
    // Even a slow final clip must not expose the button on a reading timer.
    await after(30_000);
    expect(button("I’m ready")).toBeUndefined();
    await endClip();
    expect(button("I’m ready")).toBeDefined();
    expect(micAsks).toBe(0);
  });

  it("offers the orb when switching to typing during the final line", async () => {
    playClips = true;
    await atTheStart();
    act(() => {
      button("Let’s begin")?.click();
    });
    await after(1000);
    expect(playing).toHaveLength(1);
    act(() => {
      button("Type instead")?.click();
    });
    await after(0);
    expect(button("I’m ready")).toBeDefined();
    expect(button("Transcript")?.getAttribute("aria-expanded")).toBe("false");
  });

  it.each(["type", "silent", "unavailable"])(
    "offers the orb immediately without playback (%s)",
    async (mode) => {
      await atTheStart();
      playClips = mode !== "unavailable";
      // Leave one step before ready to choose how to answer.
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function measurePause(this: Element) {
          return this.matches('[data-guide="pause"]')
            ? new DOMRect(0, 0, 120, 120)
            : new DOMRect();
        }
      );
      act(() => {
        button("Let’s begin")?.click();
      });
      await after(1000);
      if (mode === "silent") {
        m.setSound(false);
      } else if (mode === "type") {
        act(() => {
          button("Type instead")?.click();
        });
      }
      // Skip the pause explanation. Only the gap between steps elapses.
      act(() => {
        m.stopSpeaking();
      });
      playing.length = 0;
      await after(500);
      expect(document.querySelector("h1[aria-live]")?.textContent).toBe(
        "That’s it. No wrong answers."
      );
      expect(button("I’m ready")).toBeDefined();
      expect(playing).toHaveLength(0);
    }
  );

  it("keeps a single live reply in the transcript as the agent corrects and saves it", async () => {
    const { Conversation } = await import("@elevenlabs/client");
    const sdk: { startSession: StartAgent } = Conversation;
    const start = vi.spyOn(sdk, "startSession").mockResolvedValue({
      sendContextualUpdate: vi.fn<() => void>(),
      sendUserMessage: vi.fn<() => void>(),
      sendUserActivity: vi.fn<() => void>(),
      setMicMuted: vi.fn<() => void>(),
      setVolume: vi.fn<() => void>(),
      getOutputVolume: () => 0,
      endSession: async () => {
        await Promise.resolve();
      },
    });
    await atTheStart(returning, { mic: "given" });
    act(() => {
      button("Let’s begin")?.click();
    });
    await vi.waitFor(async () => {
      await after(100);
      if (start.mock.calls.length === 0) {
        throw new Error("Waiting for the agent");
      }
    });
    const options = start.mock.calls[0]?.[0];
    const hear = (text: string) => {
      act(() => {
        options?.onIncomingEvent?.({
          type: "tentative_user_transcript",
          tentative_user_transcription_event: { user_transcript: text },
        });
      });
    };
    hear("I check");
    const bubble = reply();
    expect(bubble?.textContent).toBe("I check");
    hear("I check the invoice");
    expect(bubble?.textContent).toBe("I check the invoice");
    expect(
      document.querySelector("[data-stephen-room]")?.parentElement?.textContent
    ).not.toContain("I check");
    act(() => {
      const message = {
        role: "user" as const,
        source: "user" as const,
        message: "I check the invoices.",
        event_id: 1,
      };
      options?.onMessage?.(message);
    });
    await after(1000);
    expect(reply()).toBe(bubble);
    expect({
      visible: bubble?.textContent,
      saved: m.progressNow().lines.at(-1)?.text,
      count: document.querySelectorAll('aside [data-line-from="person"]')
        .length,
    }).toStrictEqual({
      visible: "I check the invoices.",
      saved: "I check the invoices.",
      count: 1,
    });
  });

  it("asks whether his summary and his answer to a change are right though their words come once his voice is over", async () => {
    const { Conversation } = await import("@elevenlabs/client");
    const sdk: { startSession: StartAgent } = Conversation;
    const setMicMuted = vi.fn<(muted: boolean) => void>();
    const start = vi.spyOn(sdk, "startSession").mockResolvedValue({
      sendContextualUpdate: vi.fn<() => void>(),
      sendUserMessage: vi.fn<() => void>(),
      sendUserActivity: vi.fn<() => void>(),
      setMicMuted,
      setVolume: vi.fn<() => void>(),
      getOutputVolume: () => 0,
      endSession: async () => {
        await Promise.resolve();
      },
    });
    await atTheStart(returning, { mic: "given" });
    act(() => {
      button("Let’s begin")?.click();
    });
    await vi.waitFor(async () => {
      await after(100);
      if (start.mock.calls.length === 0) {
        throw new Error("Waiting for the agent");
      }
    });
    const options = start.mock.calls[0]?.[0];
    /** His voice, begun and over, and only then the words of it. */
    const saysLate = async (message: string) => {
      act(() => {
        options?.onModeChange?.({ mode: "speaking" });
      });
      await after(5000);
      act(() => {
        options?.onModeChange?.({ mode: "listening" });
      });
      await after(2000);
      const told = {
        role: "agent" as const,
        source: "ai" as const,
        message,
        event_id: 1,
      };
      act(() => {
        options?.onMessage?.(told);
      });
      await after(2000);
    };
    await saysLate("Welcome back. Ready to continue?");
    await act(async () => {
      await options?.clientTools?.part?.({ part: "readback" });
    });
    await saysLate(
      "Thank you, here is my summary. Every morning you check each new invoice against its order in Exact, line by line. When it is right, you send it to Sam for approval. Is that right, or would you like to change something?"
    );
    // He comes to his corner, and introduces the two.
    await after(3000);
    act(() => {
      button("Next")?.click();
    });
    act(() => {
      button("See overview")?.click();
    });
    await after(1000);
    const summed = {
      answers: button("Looks good") !== undefined,
      edits: button("Edit point 2") !== undefined,
    };
    act(() => {
      button("Change something")?.click();
    });
    // They type it: their microphone rests on.
    const muted = setMicMuted.mock.lastCall;
    await saysLate("Sure, what would you like to change?");
    expect({
      summed,
      muted,
      answers: button("Looks good") !== undefined,
      back: button("Back") !== undefined,
      answer: document.body.textContent.includes(
        "Sure, what would you like to change?"
      ),
    }).toStrictEqual({
      summed: { answers: true, edits: true },
      muted: [true],
      answers: true,
      back: true,
      answer: true,
    });
  });

  it("keeps the keyboard on his orb as the press that pauses becomes I’m ready, and once it is pressed", async () => {
    playClips = true;
    await atTheStart();
    act(() => {
      button("Let’s begin")?.click();
    });
    await after(1000);
    act(() => {
      button("Pause")?.focus();
    });
    await endClip();
    await endClip();
    await endClip();
    const offered = document.activeElement;
    bridgeComes = Promise.withResolvers();
    act(() => {
      button("I’m ready")?.click();
    });
    expect({
      offered: offered?.getAttribute("aria-label"),
      pressed: document.activeElement === offered,
      stands: document.activeElement?.getAttribute("aria-disabled"),
    }).toStrictEqual({ offered: "I’m ready", pressed: true, stands: "true" });
  });

  it("asks core for the conversation and the microphone only on I’m ready, never while waiting for it, and lets go of it when the guide is left", async () => {
    await atTheStart();
    await act(async () => {
      button("Let’s begin")?.click();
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
    await atTheStart();
    await act(async () => {
      button("Let’s begin")?.click();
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
      m.stopLoop();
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
    await atTheStart();
    await act(async () => {
      button("Let’s begin")?.click();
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
    await atTheStart(returning, { mic: "given" });
    act(() => {
      button("Let’s begin")?.click();
    });
    const onThePress = [...order];
    await after(1000);

    expect({
      onThePress,
      order,
      micAsks,
      guide: button("I’m ready") !== undefined,
      // Out loud, not put to typing (here it can't join the voice, so it types after that).
      out: opened[0],
    }).toStrictEqual({
      // Asked on the press itself, then their yes goes to core.
      onThePress: ["mic"],
      order: ["mic", "participate"],
      // The conversation that opens takes the microphone given on the press.
      micAsks: 1,
      guide: false,
      out: false,
    });
  });

  it("asks for the microphone where the browser can't tell its permission, and says why when it is refused, never typing without a word", async () => {
    await atTheStart(returning, { permission: "unknown" });
    act(() => {
      button("Let’s begin")?.click();
    });
    const onThePress = micAsks;
    await after(1000);

    expect({
      onThePress,
      mode: m.progressNow().mode,
      // What the bar at the top says (composer.tsx): the browser blocked it.
      problem: m.micProblem(),
    }).toStrictEqual({ onThePress: 1, mode: "type", problem: "blocked" });
  });

  it("lets his voice and the microphone be had on the press that adds something once it is all done", async () => {
    await mounted(completed, { mic: "given" });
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
