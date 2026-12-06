// @vitest-environment happy-dom
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { partFunction } from "@grasp-os/shared/interview-voice";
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
import { holdInterview, progressNow, releaseInterview } from "./kept.ts";
import { noteFunction } from "./live.ts";
import { sendTyped, stopLoop } from "./loop.ts";
import { InterviewPage } from "./page.tsx";

// Stephen's check-ins (loop.ts `checkInAfterTurn`,
// @grasp-os/shared/interview-check-in): the interview page with core faked
// as `fetch` answers it, and ElevenLabs faked at its conversation's socket,
// an outside system: the page joins with ElevenLabs's own SDK, and this
// answers as its protocol does (as e2e/interview-agent.ts plays it).
// Someone types, a turn every two minutes. The ways it can fail, tried
// here:
//
// - The clock standing still in a conversation that never pauses: their
//   turns not counted as being there, so after five minutes every second
//   counts as time away, and no later check-in, nor the time being up,
//   ever comes.
// - A check-in told twice: on a render, or when the conversation drops
//   and opens again.
// - A check-in saying the mark it is for, not the minutes used.
// - The check-in as he leaves for the last part read from the part he goes
//   to, so what he passed by is never named.
// - His pass over the other areas of their work, or the area he named
//   with a fact, kept with the interview, which the release before reads
//   strictly.
// - A check-in once the minutes are over, while he sums up, or when they
//   came back to add something to an interview they agreed to.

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
  #calls = 0;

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

  /** The agent calls the page's client tool `tool`. */
  calls(tool: string, parameters: object): void {
    this.#calls += 1;
    this.answer({
      type: "client_tool_call",
      client_tool_call: {
        tool_name: tool,
        tool_call_id: `toolu_${this.#calls}`,
        parameters,
        expects_response: true,
      },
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

/** Someone typing, a few seconds into their interview. */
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

/** They type `text`, and he answers. */
const turn = async (text: string): Promise<void> => {
  await act(async () => {
    sendTyped(text);
    await vi.advanceTimersByTimeAsync(0);
  });
  await says("And then?");
};

/** He calls one of his tools with `parameters`. */
const calls = async (tool: string, parameters: object): Promise<void> => {
  await act(async () => {
    open().calls(tool, parameters);
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Every check-in he was told, in every conversation, in turn. */
const checkIns = (): string[] =>
  sockets.flatMap((socket) =>
    socket.updates().filter((update) => update.startsWith("Check-in:"))
  );

/** The first line of each check-in: the minutes used. */
const minutesTold = (): string[] =>
  checkIns().map((each) => each.split("\n")[0] ?? "");

/** Whether he was told, in the conversation open now, that the time is up. */
const toldTimeUp = (): boolean =>
  open()
    .updates()
    .some((update) => update.startsWith("The time for this interview is up."));

/** The interview page on `progress`, its conversation open and his first line said. */
const opened = async (progress: InterviewProgress): Promise<void> => {
  let version = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async (input, init) => {
        await Promise.resolve();
        const body = typeof init?.body === "string" ? init.body : "";
        if (input.includes("/voice")) {
          return Response.json(
            body.includes('"open"')
              ? {
                  location: "eu-residency",
                  context: "You are talking with Oli.",
                  pass: "pass",
                  signedUrl:
                    "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation",
                }
              : {}
          );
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

/** Two minutes of their interview: a turn of theirs, his answer, and the time it took. */
const twoMinutes = async (text = "Then I send them on."): Promise<void> => {
  await after(2 * minute);
  await turn(text);
};

/** `times` two minutes of their interview, one after the other. */
const twoMinutesTimes = async (times: number): Promise<void> => {
  if (times > 0) {
    await twoMinutes();
    await twoMinutesTimes(times - 1);
  }
};

describe("Stephen's check-ins", () => {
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
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("tells him where it stands as he leaves for the last part, from the part he leaves, and keeps neither that pass nor the areas", async () => {
    await opened(underWay);
    await turn("I check the invoices in Exact.");
    await calls(noteFunction, {
      facts: [
        {
          tag: "task",
          text: "You check the invoices in Exact.",
          record: "Check the invoices in Exact.",
          quote: "check the invoices in Exact",
          area: "Invoices",
        },
      ],
      changes: [],
    });
    await twoMinutes();
    await twoMinutes();
    await twoMinutes("And I plan the week on Mondays.");
    // Another area of their work, only named.
    await calls(noteFunction, {
      facts: [
        {
          tag: "task",
          text: "You plan the week on Mondays.",
          record: "Plan the week on Mondays.",
          quote: "plan the week on Mondays",
          area: "Planning",
        },
      ],
      changes: [],
    });
    await calls(partFunction, { part: "others" });
    await after(minute);
    await calls(partFunction, { part: "you" });
    await calls(partFunction, { part: "you" });
    const [, last] = checkIns();
    expect({
      told: minutesTold(),
      areas: last?.split("\n")[1],
      // His pass over the other areas was open as he left it: still named.
      otherAreasNamed: last?.includes("the other areas of their work") ?? false,
      phase: progressNow().phase,
      kept: progressNow().facts.map((fact) => Object.keys(fact).toSorted()),
    }).toStrictEqual({
      told: [
        "Check-in: 6 of 20 minutes used.",
        "Check-in: 7 of 20 minutes used.",
      ],
      areas:
        'Work areas written down so far: "Invoices" (1 fact), "Planning" (1 fact).',
      otherAreasNamed: true,
      phase: "you",
      kept: [
        ["id", "record", "share", "tag", "text"],
        ["id", "record", "share", "tag", "text"],
      ],
    });
  });

  it("tells him nothing while he sums up", async () => {
    await opened(underWay);
    await twoMinutes();
    await calls(partFunction, { part: "readback" });
    await twoMinutes();
    await twoMinutes();
    expect(checkIns()).toStrictEqual([]);
  });

  it("tells him nothing when they came back to add something to an interview they agreed to", async () => {
    await opened({ ...underWay, adding: true, addedAt: now });
    await twoMinutesTimes(3);
    await calls(partFunction, { part: "you" });
    expect(checkIns()).toStrictEqual([]);
  });

  // Last: the page holds that he was told the time is up for as long as it is open.
  it("tells him once past 5, 10 and 15 minutes, at the next turn, with the minutes really used, through a dropped conversation, and that the time is up, and nothing after", async () => {
    await opened(underWay);
    await twoMinutesTimes(5);
    // The conversation drops at 10 minutes and opens again.
    await act(async () => {
      open().close(1006, "gone");
      await vi.advanceTimersByTimeAsync(5000);
    });
    await says("Sorry, we were cut off. Where were we?");
    await twoMinutesTimes(6);
    await calls(partFunction, { part: "you" });
    expect({
      told: minutesTold(),
      rejoined: sockets.length > 1,
      timeUp: toldTimeUp(),
    }).toStrictEqual({
      told: [
        "Check-in: 6 of 20 minutes used.",
        "Check-in: 10 of 20 minutes used.",
        "Check-in: 16 of 20 minutes used.",
      ],
      rejoined: true,
      timeUp: true,
    });
  });
});
