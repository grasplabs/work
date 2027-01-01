// @vitest-environment happy-dom
import type {
  InterviewProgress,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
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

import { leaveInterview } from "./api.ts";
import {
  draftNow,
  holdDraft,
  holdInterview,
  progressNow,
  releaseInterview,
} from "./kept.ts";
import { noteFunction, notThemFunction, stopFunction } from "./live.ts";
import { changeSummary, goOn, sendTyped, stopLoop } from "./loop.ts";
import { InterviewPage } from "./page.tsx";
import { agentSdkLoaded } from "./test-agent-sdk.ts";
import { coreFailing, reachFakeInterview } from "./test-interview.ts";

// The interview page in its live conversation: core's interview faked as
// it answers the page, and ElevenLabs faked at its conversation's socket, an outside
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
//
// Stephen's check-ins (loop.ts `checkInAfterTurn`,
// check-in.ts), where the interview stands against
// his checklist, told as a turn lands. The ways they can fail, tried here:
//
// - A check-in told twice, on a render or when the conversation drops and
//   opens again, or saying the mark it is for, not the minutes used.
// - One that waits for their next turn when his own line passed the mark.
// - The one as he leaves for the last part read from the part he goes to,
//   so what he passed by is never named.
// - His pass over the other areas of their work, or the area he named
//   with a fact, kept with the interview, which the release before reads
//   strictly.
// - One told once the minutes are over (also before the page said so),
//   while he sums up (also back after a drop in his summary), or when they
//   came back to add something to an interview they agreed to.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// ElevenLabs's SDK and its audio worklets, which the page loads as a
// conversation opens: fetched while this file loads, outside any test's or
// hook's time (test-agent-sdk.ts).
await agentSdkLoaded();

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

  /** The agent calls the page's client tool `tool`. */
  calls(tool: string, parameters: object): void {
    this.answer({
      type: "client_tool_call",
      client_tool_call: {
        tool_name: tool,
        tool_call_id: `toolu_${crypto.randomUUID()}`,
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

const session: InterviewSession = {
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

/** Whether what they said lies before them on cards. */
const cards = (): boolean =>
  document.querySelector('[aria-labelledby="cards"]') !== null;

/** How many Pause buttons stand on the page right now. */
const pauseButtons = (): number =>
  [...document.querySelectorAll("button")].filter(
    (button) => button.getAttribute("aria-label") === "Pause"
  ).length;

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

/** They type `text`, and he answers. */
const turn = async (text: string): Promise<void> => {
  await types(text);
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

/** The conversation drops, and opens again by itself a few seconds on. */
const dropsAndOpensAgain = async (): Promise<void> => {
  await act(async () => {
    open().close(1006, "gone");
    await vi.advanceTimersByTimeAsync(5000);
  });
  await says("Sorry, we were cut off. Where were we?");
};

/** How often he was told, in every conversation, that the time is up: on its own, or as one opened. */
const toldTimeUp = (): number =>
  sockets
    .flatMap((socket) => socket.updates())
    .filter((update) => update.includes("The time for this interview is up."))
    .length;

/** The time left as the countdown on the page shows it. */
const countdown = (): string | undefined =>
  /Time left: (?<left>\d+:\d\d)/u.exec(document.body.textContent)?.groups?.left;

/** The minutes he was told ran before the conversation open now, as it opened. */
const ranBefore = (): number | undefined => {
  const told = /ran before this conversation: (?<minutes>\d+)\./u.exec(
    open().updates().join("\n")
  )?.groups?.minutes;
  return told === undefined ? undefined : Number(told);
};

/** Presses the button named `name`, and lets what it starts settle. */
const press = async (name: string): Promise<void> => {
  const found = [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) =>
      each.textContent === name || each.getAttribute("aria-label") === name
  );
  if (found === undefined) {
    throw new Error(`No button "${name}"`);
  }
  await act(async () => {
    found.click();
    await vi.advanceTimersByTimeAsync(1000);
  });
};

/** The conversation drops, and core opens none until it is up again. */
const dropsWithCoreDown = async (): Promise<void> => {
  core.down = true;
  await act(async () => {
    open().close(1006, "gone");
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Whether the browser is online, as the page reads it (`navigator.onLine`) and is told. */
const goes = async (online: boolean): Promise<void> => {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: online,
  });
  await act(async () => {
    window.dispatchEvent(new Event(online ? "online" : "offline"));
    await vi.advanceTimersByTimeAsync(online ? 1000 : 0);
  });
};

/** The interview page on `progress`, its conversation open and his first line said, unless it opens paused. */
const opened = async (
  progress: InterviewProgress,
  { paused = false }: { paused?: boolean } = {}
): Promise<void> => {
  let version = 1;
  // Nothing else the page asks for reaches a network.
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      await Promise.resolve();
      throw new TypeError("Failed to fetch");
    })
  );
  reachFakeInterview({
    openVoice: async ({ minutes }) => {
      await Promise.resolve();
      if (core.down) {
        throw coreFailing();
      }
      core.minutesTold.push(minutes);
      return {
        location: "eu-residency",
        context: "You are talking with Oli.",
        pass: "pass",
        signedUrl:
          "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation",
      };
    },
    closeVoice: async () => {
      await Promise.resolve();
    },
    approve: async () =>
      await Promise.resolve({
        approved: true,
        receipt: "receipt",
        at: new Date(now).toISOString(),
      }),
    save: async () => {
      await Promise.resolve();
      version += 1;
      return { saved: true, version };
    },
  });
  vi.stubGlobal("WebSocket", AgentSocket);
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { hasBeenActive: true, isActive: false },
  });
  holdInterview({ kind: "own", version: 1, progress });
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
  if (paused) {
    return;
  }
  // The conversation opens a moment after the page (page.tsx `runLoop`).
  await after(1000);
  await says("Welcome back. Ready to continue?");
};

/** The phone transcript toggle button's aria-expanded state. */
const transcriptExpanded = (): string | null | undefined =>
  document
    .querySelector<HTMLElement>('[aria-controls="interview-transcript"]')
    ?.getAttribute("aria-expanded");

/** Dispatches a cancelable bubbling Escape keydown on `target`. */
const escapeOn = async (target: EventTarget): Promise<void> => {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Where what he says is read out, and what it holds. */
const region = () => {
  const line = document.querySelector('main [aria-live="polite"]');
  return { line, words: line?.textContent };
};

describe("the interview page in its live conversation", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  beforeEach(() => {
    vi.useFakeTimers({ now });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      stopLoop({ keep: false });
      // What leaving starts (telling core it closed) settles before the fakes go.
      await vi.runOnlyPendingTimersAsync();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    sockets.length = 0;
    core.down = false;
    core.minutesTold = [];
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
    Reflect.deleteProperty(navigator, "onLine");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("pauses on a refusal and opens the same interview again without approving it", async () => {
    await opened({ ...underWay, lines: underWay.lines.slice(0, 1) });
    await types("I'd rather not.");
    await calls(stopFunction, {});
    await calls(stopFunction, {});
    await says("Come back later.");
    await after(10_000);
    expect(progressNow().confirmed).toBe(0);
    await press("Continue");
    await after(1000);
    expect(sockets).toHaveLength(2);
    expect(progressNow().person).toBe("progress");
  });

  it("reads each line of his out where they type: it comes into the region that is there already", async () => {
    await opened({ ...underWay, lines: underWay.lines.slice(0, 1) });
    await says("What do you do first?");
    const first = region();
    await types("I open the invoices.");
    await says("And what comes after that?");
    const second = region();

    expect(first.words).toContain("What do you do first?");
    expect(second.words).toContain("And what comes after that?");
    expect(second.line).toBe(first.line);
  });

  it("reads out his answer to each change of his summary, also when he says the same twice", async () => {
    await opened(underWay);
    await calls(partFunction, { part: "readback" });
    await says(
      "Thank you, here is my summary. You check each invoice against the original order in the morning. You then reconcile the accounts and follow up on any differences. Is that right?"
    );
    // Only what comes into the live region counts: a redraw beside it says nothing.
    const heard: string[] = [];
    const seen = new MutationObserver((changes) => {
      for (const { target, addedNodes } of changes) {
        const words = addedNodes[0]?.textContent;
        if (
          target instanceof HTMLElement &&
          target === region().line &&
          words === "I changed that. Is it right now?"
        ) {
          heard.push(words);
        }
      }
    });
    seen.observe(document.body, { subtree: true, childList: true });
    for (const change of ["It is in the evening.", "And I call the shop."]) {
      act(() => {
        changeSummary();
      });
      // oxlint-disable-next-line no-await-in-loop -- one change after the other
      await types(change);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await says("I changed that. Is it right now?");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await after(5000);
    }
    seen.disconnect();

    expect(heard).toHaveLength(2);
  });

  it("brings the cards back over his answer to a change once there was time to read it", async () => {
    await opened(underWay);
    await calls(partFunction, { part: "readback" });
    await says(
      "Thank you, here is my summary. You check each invoice against the original order in the morning. You then reconcile the accounts and follow up on any differences. Is that right?"
    );
    await after(3000);
    const summedUp = cards();
    const pausesAtCards = pauseButtons();
    // Escape while cards cover the transcript must not collapse it underneath.
    await escapeOn(document);
    await press("Something’s missing");
    const telling = cards();
    const pausesWhileTelling = pauseButtons();
    const transcriptState = transcriptExpanded();
    await types("It is in the evening.");
    await says("I changed that. Is it right now?");
    await after(500);
    const answered = cards();
    await after(8000);

    expect({
      summedUp,
      pausesAtCards,
      telling,
      pausesWhileTelling,
      transcriptExpanded: transcriptState,
      answered,
      read: cards(),
      pausesBackAtCards: pauseButtons(),
    }).toStrictEqual({
      summedUp: true,
      pausesAtCards: 1,
      telling: false,
      pausesWhileTelling: 1,
      transcriptExpanded: "true",
      answered: false,
      read: true,
      pausesBackAtCards: 1,
    });
  });

  it("lets a focused message editor, dialog and menu handle Escape before closing the transcript", async () => {
    await opened(underWay);

    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label^="Edit your message"]')
        ?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    const editor = document.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Your message"]'
    );
    expect(editor).not.toBeNull();
    if (editor !== null) {
      await escapeOn(editor);
    }
    const afterEditorEscape = {
      editorClosed:
        document.querySelector('textarea[aria-label="Your message"]') === null,
      expanded: transcriptExpanded(),
    };

    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label^="Remove Stephen"]')
        ?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    const dialogOpen = document.querySelector('[role="alertdialog"]') !== null;
    await escapeOn(document);
    const afterDialogEscape = {
      dialogOpen,
      dialogClosed: document.querySelector('[role="alertdialog"]') === null,
      expanded: transcriptExpanded(),
    };

    await act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label^="Language:"]')
        ?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    const menuOpen = document.querySelector('[role="menu"]') !== null;
    await escapeOn(document);
    const afterMenuEscape = {
      menuOpen,
      menuClosed: document.querySelector('[role="menu"]') === null,
      expanded: transcriptExpanded(),
    };

    await escapeOn(document);

    expect({
      afterEditorEscape,
      afterDialogEscape,
      afterMenuEscape,
      afterSheetEscape: transcriptExpanded(),
    }).toStrictEqual({
      afterEditorEscape: { editorClosed: true, expanded: "true" },
      afterDialogEscape: {
        dialogOpen: true,
        dialogClosed: true,
        expanded: "true",
      },
      afterMenuEscape: { menuOpen: true, menuClosed: true, expanded: "true" },
      afterSheetEscape: "false",
    });
  });

  it.each(["a pause", "approval"])(
    "removes a stranger's words after %s before the goodbye finishes",
    async (visit) => {
      await opened(underWay);
      const answer = async (text: string) => {
        await types(text);
        await calls(noteFunction, {
          facts: [{ tag: "step", text, record: text, quote: text }],
        });
      };
      await answer("I reconcile the accounts.");
      if (visit === "approval") {
        await calls(partFunction, { part: "readback" });
        await says(
          "Thank you, here is my summary. You check each invoice against the original order in the morning. You then reconcile the accounts and follow up on any differences. Is that right?"
        );
        await types("Yes, that's right.");
        await act(async () => {
          open().close();
          await vi.advanceTimersByTimeAsync(1000);
        });
      } else {
        await calls(stopFunction, {});
        await says("Come back later.");
        await after(10_000);
      }
      const earlier = progressNow();
      await press(
        visit === "approval" ? "Forgot something? Add it" : "Continue"
      );
      await says("Welcome back. Ready to continue?");
      await answer("I run the weekly reports.");
      await dropsAndOpensAgain();
      await answer("I also send the invoices.");
      expect({
        earlierAgreed: earlier.facts[0]?.agreed === true,
        joins: sockets.length,
        notes: progressNow().facts.length,
      }).toStrictEqual({
        earlierAgreed: visit === "approval",
        joins: 3,
        notes: 3,
      });
      holdDraft(["And on Fri"]);
      await calls(notThemFunction, {});
      // The page can leave before the goodbye. Both connections belong
      // to the stranger, but the earlier visit belongs to the recipient.
      expect(progressNow().facts).toStrictEqual([
        ...earlier.facts,
        { id: "f2", tag: "step", text: "", record: "", out: true },
        { id: "f3", tag: "step", text: "", record: "", out: true },
      ]);
      expect({ lines: progressNow().lines, draft: draftNow() }).toStrictEqual({
        lines: [
          ...earlier.lines,
          { from: "stephen", text: "", removed: true },
          { from: "person", text: "", removed: true },
          { from: "stephen", text: "", removed: true },
          { from: "person", text: "", removed: true },
        ],
        draft: [],
      });
      await after(21_000);
      const kept = progressNow();
      expect(kept.confirmed).toBe(0);
      // The right person opens the same link later in this tab.
      await act(async () => {
        root?.unmount();
        stopLoop({ keep: false });
        releaseInterview();
        leaveInterview();
        await vi.advanceTimersByTimeAsync(0);
      });
      await opened(kept);
      expect(sockets).toHaveLength(4);
    }
  );

  describe("its clock", () => {
    it("counts a conversation that never pauses all the way, and tells him once that the time is up, with the minutes his summary takes still left", async () => {
      await opened(underWay);
      await twoMinutesTimes(6);
      const atTwelve = countdown();
      await twoMinutesTimes(3);
      const atEighteen = { left: countdown(), timeUp: toldTimeUp() };
      await twoMinutesTimes(2);
      expect({ atTwelve, atEighteen, timeUp: toldTimeUp() }).toStrictEqual({
        atTwelve: "7:58",
        atEighteen: { left: "1:58", timeUp: 1 },
        timeUp: 1,
      });
    });

    it("counts an outage once, and its countdown never goes back: ten minutes talking, ten minutes core opened none while they typed, and back at ten", async () => {
      await opened(underWay);
      await twoMinutesTimes(5);
      const beforeDrop = countdown();
      await dropsWithCoreDown();
      await after(6 * minute);
      await types("Are you still there?");
      await after(4 * minute);
      const held = countdown();
      core.down = false;
      // They press to go on.
      await act(async () => {
        goOn();
        await vi.advanceTimersByTimeAsync(0);
      });
      const back = countdown();
      await says("Sorry, we were cut off. Where were we?");
      await after(1000);
      expect({
        shown: [beforeDrop, held, back, countdown()],
        told: core.minutesTold.map(Math.round),
        ran: ranBefore(),
      }).toStrictEqual({
        shown: ["9:58", "9:58", "9:58", "9:57"],
        told: [0, 10],
        ran: 10,
      });
    });

    it("tells him the minutes that ran before when it opens again by itself, after it dropped and the browser was offline ten minutes", async () => {
      await opened(underWay);
      await twoMinutesTimes(5);
      await act(async () => {
        open().close(1006, "gone");
        await vi.advanceTimersByTimeAsync(0);
      });
      await goes(false);
      await after(10 * minute);
      await goes(true);
      await says("Sorry, we were cut off. Where were we?");
      expect({ rejoined: sockets.length, ran: ranBefore() }).toStrictEqual({
        rejoined: 2,
        ran: 10,
      });
    });

    it("counts an outage once when they pause in it: ten minutes talking, eight down, a pause, and back at ten", async () => {
      await opened(underWay);
      await twoMinutesTimes(5);
      await dropsWithCoreDown();
      await after(8 * minute);
      await press("Pause");
      await after(minute);
      core.down = false;
      await press("Continue");
      await says("Welcome back. Ready to continue?");
      expect({
        told: core.minutesTold.map(Math.round),
        shown: countdown(),
      }).toStrictEqual({ told: [0, 10], shown: "9:57" });
    });

    it("tells him once that the time is up when it opens again on one over its minutes", async () => {
      await opened(
        {
          ...underWay,
          phase: "readback",
          wants: "readback",
          startedAt: now - 21 * minute,
        },
        { paused: true }
      );
      await press("Continue");
      await says("Welcome back. Here is what I have.");
      await after(3000);
      expect(toldTimeUp()).toBe(1);
    });
  });

  describe("Stephen's check-ins", () => {
    it("tells him once past 5, 10 and 15 minutes, as a turn lands, with the minutes really used, through a dropped conversation, and nothing once the time is up", async () => {
      await opened(underWay);
      await twoMinutesTimes(5);
      await dropsAndOpensAgain();
      await twoMinutesTimes(6);
      await calls(partFunction, { part: "you" });
      expect({
        told: minutesTold(),
        rejoined: sockets.length > 1,
        timeUp: toldTimeUp(),
      }).toStrictEqual({
        told: [
          "Check-in: 6 of 20 minutes used (14 minutes left).",
          "Check-in: 10 of 20 minutes used (10 minutes left).",
          "Check-in: 16 of 20 minutes used (4 minutes left).",
        ],
        rejoined: true,
        timeUp: 1,
      });
    });

    it("tells him plainly that nothing is written down once three answers went by without a note, and not once he wrote one down", async () => {
      await opened(underWay);
      await twoMinutesTimes(3);
      await turn("I check the invoices in Exact.");
      await calls(noteFunction, {
        facts: [
          {
            tag: "task",
            text: "You check the invoices in Exact.",
            record: "Check the invoices in Exact.",
            quote: "check the invoices in Exact",
          },
        ],
        changes: [],
      });
      await twoMinutesTimes(2);
      const [atSix, atTen] = checkIns();
      expect({
        told: minutesTold(),
        atSix: atSix?.split("\n")[1],
        atTen: atTen?.includes("Nothing is written down"),
      }).toStrictEqual({
        told: [
          "Check-in: 6 of 20 minutes used (14 minutes left).",
          "Check-in: 10 of 20 minutes used (10 minutes left).",
        ],
        atSix:
          "Nothing is written down from their last 3 answers. Write down what they told you with the note tool now, then go on.",
        atTen: false,
      });
    });

    it("tells him on his own line once it passed a mark, not an exchange later", async () => {
      await opened(underWay);
      await twoMinutesTimes(2);
      await after(1.2 * minute);
      await says("Take your time.");
      expect(minutesTold()).toStrictEqual([
        "Check-in: 5 of 20 minutes used (15 minutes left).",
      ]);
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
      await after(2 * minute);
      await turn("And I plan the week on Mondays.");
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
        otherAreasNamed:
          last?.includes("the other areas of their work") ?? false,
        phase: progressNow().phase,
        kept: progressNow().facts.map((fact) => Object.keys(fact).toSorted()),
      }).toStrictEqual({
        told: [
          "Check-in: 6 of 20 minutes used (14 minutes left).",
          "Check-in: 7 of 20 minutes used (13 minutes left).",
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

    it("tells him nothing while he sums up, also back after the conversation dropped in his summary", async () => {
      await opened(underWay);
      await twoMinutes();
      await calls(partFunction, { part: "readback" });
      await twoMinutes();
      await dropsAndOpensAgain();
      await twoMinutesTimes(3);
      expect(checkIns()).toStrictEqual([]);
    });

    it("tells him nothing when they came back to add something to an interview they agreed to", async () => {
      await opened({
        ...underWay,
        adding: true,
        addedAt: underWay.lines.length,
      });
      await twoMinutesTimes(3);
      await calls(partFunction, { part: "you" });
      expect(checkIns()).toStrictEqual([]);
    });

    it("stops check-ins when the time reserved for the summary starts, even before the next tick", async () => {
      // Just before the last two and a half minutes, his first line is due a check-in.
      // The countdown ticks a whole second after the conversation opened: at his line it still has
      // most of a second left.
      await opened({ ...underWay, startedAt: now - 17.5 * minute + 2700 });
      const before = checkIns().length;
      // Eight tenths of a second later, the time for his summary has started.
      await after(800);
      await calls(partFunction, { part: "you" });
      expect({ before, after: checkIns().length }).toStrictEqual({
        before: 1,
        after: 1,
      });
    });
  });

  it("tells him once that the time is up when it opens again on one over its minutes, also when the first try to open failed", async () => {
    await opened(
      {
        ...underWay,
        phase: "readback",
        wants: "readback",
        startedAt: now - 21 * minute,
      },
      { paused: true }
    );
    core.down = true;
    await press("Continue");
    core.down = false;
    // They try again, from the bar at the top.
    await act(async () => {
      goOn();
      await vi.advanceTimersByTimeAsync(1000);
    });
    await says("Welcome back. Here is what I have.");
    await after(3000);
    expect({ opened: sockets.length, timeUp: toldTimeUp() }).toStrictEqual({
      opened: 1,
      timeUp: 1,
    });
  });
});
