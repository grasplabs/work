// @vitest-environment happy-dom
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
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
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import type { OpenSession } from "./api.ts";
import { secondsLeft } from "./countdown.tsx";
import { holdInterview, progressNow, releaseInterview } from "./kept.ts";
import { goOn, sendTyped, stopLoop } from "./loop.ts";
import { InterviewPage } from "./page.tsx";

// The interview page in its live conversation: core faked as `fetch`
// answers it, and ElevenLabs faked at its conversation's socket, an outside
// system. The page joins with ElevenLabs's own SDK, and this answers as its
// protocol does (as e2e/interview-agent.ts plays it). Someone types.
//
// The interview's clock (progress.ts `ticked`, `minutesAt`): its 20 minutes
// count while a conversation is open and goes on, and a gap of more than
// five minutes between turns is time away. The ways it can fail, tried
// here:
//
// - Turns that don't count as being there: the clock moved only as a
//   conversation opened, so five minutes into one that never paused every
//   further second was time away, the minutes stood still and he was
//   never told the time is up.
// - Time away counted twice: an outage both as time held and as a gap
//   between turns, so coming back rewound the minutes; what they typed
//   meanwhile counting as a turn the same way.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A message the page sent the agent, as its JSON. */
const sentSchema = z.looseObject({ type: z.string() });

/** The conversations the page joined, in turn. */
const sockets: AgentSocket[] = [];

/** One conversation's socket, as ElevenLabs answers it: what the page sent on it. */
class AgentSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = AgentSocket.CONNECTING;
  binaryType = "blob";
  protocol = "convai";
  readonly url: string;
  readonly sent: z.output<typeof sentSchema>[] = [];

  constructor(url: string) {
    super();
    this.url = url;
    sockets.push(this);
    queueMicrotask(() => {
      this.readyState = AgentSocket.OPEN;
      this.dispatchEvent(new Event("open"));
    });
  }

  send(data: string): void {
    const sent = sentSchema.parse(JSON.parse(data));
    if (sent.type === "conversation_initiation_client_data") {
      this.answer({
        type: "conversation_initiation_metadata",
        conversation_initiation_metadata_event: {
          conversation_id: `conv_${sockets.length}`,
          agent_output_audio_format: "pcm_16000",
          user_input_audio_format: "pcm_16000",
        },
      });
      return;
    }
    this.sent.push(sent);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === AgentSocket.CLOSED) {
      return;
    }
    this.readyState = AgentSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event("close"), { code, reason }));
  }

  /** ElevenLabs sends `event` on it. */
  answer(event: object): void {
    queueMicrotask(() => {
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify(event) })
      );
    });
  }

  /** The agent says `text`, whole, as it does without sound. */
  says(text: string): void {
    this.answer({
      type: "agent_response",
      agent_response_event: { agent_response: text, event_id: 1 },
    });
  }

  /** What the page told the agent as context on it. */
  updates(): string[] {
    return this.sent.flatMap((sent) =>
      sent.type === "contextual_update" && typeof sent.text === "string"
        ? [sent.text]
        : []
    );
  }
}

const minute = 60_000;

/** The page's clock as it opens. */
const now = Date.parse("2026-12-06T10:00:00Z");

/** Someone typing, a moment into their interview. */
const underWay: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What does your week look like?" },
    { from: "person", text: "I check the invoices in Exact.", typed: true },
  ],
  facts: [],
  phase: "week",
  wants: "answer",
  startedAt: now,
  seenAt: now,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const session: OpenSession = {
  state: "open",
  name: "Oli",
  team: "Finance",
  lead: null,
  kind: "own",
  closes: "2026-12-31",
  closed: false,
  reminds: true,
  readOnly: false,
  progress: underWay,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
};

/** Core as faked: whether it opens conversations, and the minutes each open told it. */
const core: { down: boolean; minutesTold: number[] } = {
  down: false,
  minutesTold: [],
};

const openSchema = z.looseObject({
  action: z.literal("open"),
  minutes: z.number(),
});

let root: Root | undefined;

/** Moves the page's clock on `ms`, with React's updates and whatever waits on a promise flushed. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** The conversation open now. */
const open = (): AgentSocket => {
  const last = sockets.at(-1);
  if (last === undefined) {
    throw new Error("no conversation");
  }
  return last;
};

/** Stephen says `line` in the conversation open now. */
const says = async (line: string): Promise<void> => {
  await act(async () => {
    open().says(line);
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** They type `text`. */
const types = async (text: string): Promise<void> => {
  await act(async () => {
    sendTyped(text);
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Two minutes of their interview: the time it took, a turn of theirs, and his answer. */
const twoMinutes = async (): Promise<void> => {
  await after(2 * minute);
  await types("Then I send them on.");
  await says("And then?");
};

/** `times` two minutes of their interview, one after the other. */
const twoMinutesTimes = async (times: number): Promise<void> => {
  if (times > 0) {
    await twoMinutes();
    await twoMinutesTimes(times - 1);
  }
};

/** How often he was told, in every conversation, that the time is up. */
const toldTimeUp = (): number =>
  sockets
    .flatMap((socket) => socket.updates())
    .filter((update) => update.startsWith("The time for this interview is up."))
    .length;

/** The minutes of the 20 the interview has taken now, as its countdown shows them. */
const minutesUsed = (): number =>
  20 - Math.round(secondsLeft(progressNow(), Date.now()) / 60);

/** The interview page on `progress`, its conversation open and his first line said. */
const opened = async (progress: InterviewProgress): Promise<void> => {
  let version = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async (input, init) => {
        await Promise.resolve();
        const body: unknown = JSON.parse(
          typeof init?.body === "string" ? init.body : "{}"
        );
        if (input.includes("/voice")) {
          const opening = openSchema.safeParse(body);
          if (!opening.success) {
            return Response.json({});
          }
          if (core.down) {
            return Response.json(
              { error: "Grasp couldn't do this just now.", status: 503 },
              { status: 503 }
            );
          }
          core.minutesTold.push(opening.data.minutes);
          return Response.json({
            location: "eu-residency",
            context: "You are talking with Oli.",
            pass: "pass",
            signedUrl:
              "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation",
          });
        }
        version += 1;
        return Response.json({ saved: true, version });
      }
    )
  );
  vi.stubGlobal("WebSocket", AgentSocket);
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { hasBeenActive: true, isActive: false },
  });
  holdInterview({ secret: "s".repeat(43), kind: "own", version: 1, progress });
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
  // The conversation opens a moment after the page (page.tsx `runLoop`).
  await after(1000);
  await says("Welcome back. Ready to continue?");
};

describe("the interview page in its live conversation", () => {
  beforeAll(async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    // What the page loads as the conversation opens, loaded before any test's clock is faked.
    await Promise.all([
      import("@elevenlabs/client"),
      import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
      import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
    ]);
  });

  beforeEach(() => {
    vi.useFakeTimers({ now });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      stopLoop({ keep: false });
      await Promise.resolve();
    });
    root = undefined;
    releaseInterview();
    sockets.length = 0;
    core.down = false;
    core.minutesTold = [];
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("counts a conversation that never pauses all the way, and tells him once that the time is up", async () => {
    await opened(underWay);
    await twoMinutesTimes(6);
    const atTwelve = minutesUsed();
    await twoMinutesTimes(5);
    expect({ atTwelve, timeUp: toldTimeUp() }).toStrictEqual({
      atTwelve: 12,
      timeUp: 1,
    });
  });

  it("counts an outage once: ten minutes talking, ten minutes it couldn't open again while they typed, and back at ten minutes", async () => {
    await opened(underWay);
    await twoMinutesTimes(5);
    // The conversation drops, and core opens none for ten minutes.
    core.down = true;
    await act(async () => {
      open().close(1006, "gone");
      await vi.advanceTimersByTimeAsync(0);
    });
    await after(6 * minute);
    await types("Are you still there?");
    await after(4 * minute);
    core.down = false;
    // They press to go on.
    await act(async () => {
      goOn();
      await vi.advanceTimersByTimeAsync(1000);
    });
    await says("Sorry, we were cut off. Where were we?");
    expect({
      told: core.minutesTold.map(Math.round),
      used: minutesUsed(),
    }).toStrictEqual({ told: [0, 10], used: 10 });
  });
});
