// @vitest-environment happy-dom
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { i18n } from "@lingui/core";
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

import { agentSockets } from "./agent-socket.ts";
import {
  holdInterview,
  progressNow,
  releaseInterview,
  update,
} from "./kept.ts";
import {
  agreeToSummary,
  goOn,
  setLoopWords,
  startLoop,
  stopLoop,
  useLoop,
} from "./loop.ts";
import type { LoopState } from "./loop.ts";
import type { LoopWords } from "./words.ts";

// The interview as it runs (loop.ts), against core faked as `fetch`
// answers it. No conversation with the agent is joined here: what is
// tried is what the page does around one. When core opens none, the page
// says why, as core said it, offers to try again only where that can
// help, and asks for nothing else in its place. One kept at the old
// read-back, from before there was one summary only, opens the
// conversation again, where he sums it up. A refusal that passes within
// seconds (the conversation before still closing) is asked again quietly
// first; a save core refuses for good stops the conversation, and says why.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// ElevenLabs's SDK and its audio worklets, which the page loads as a
// conversation opens (live.ts): fetched while this file loads, before any hook
// or test runs or any test's clock is faked, so none of the time one is given
// goes to it, however busy the machine is.
await Promise.all([
  import("@elevenlabs/client"),
  import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
  import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
]);

const words: LoopWords = {
  locale: "en",
  yes: "Yes, that’s correct.",
  opening: (name) => `${name}, what do you do here?`,
  welcomeBack: "Welcome back. Ready to continue?",
  welcomeBackTo: (question) => `Welcome back. ${question}`,
  languageSwitched: "Sure, let’s go on in English.",
  minutesNote: (minutes) => `Ran ${minutes} minutes.`,
  backNote: "Back.",
  openQuestionNote: (question) => `Open: ${question}`,
  askedAgainNote: "Asked it again.",
  languageNote: "Switched language.",
  typedNote: "Typing now.",
  timeUpNote: "Time is up.",
  notStarted: "The interview could not start. Try again.",
  dropped: "The conversation with Stephen was cut off.",
  offline: "No connection.",
  elsewhere: "Open in another tab.",
};

/** Someone who types, about to start. */
const starting: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "type",
  lines: [],
  facts: [],
  phase: "open",
  wants: "answer",
  startedAt: 1,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

/** Someone who types, kept at the old read-back of two lines. */
const reading: InterviewProgress = {
  ...starting,
  lines: [
    { from: "stephen", text: "What do you do with an invoice?" },
    { from: "person", text: "I check it, then it waits two days." },
  ],
  facts: [
    {
      id: "f1",
      tag: "step",
      text: "You check the invoice.",
      record: "Check the invoice.",
    },
    {
      id: "f2",
      tag: "wait",
      text: "It waits two days.",
      record: "The invoice waits 2 days.",
    },
  ],
  phase: "readback",
  wants: "readback",
};

/** What the page asked of the live conversation's endpoint, as far as it is read here. */
const voiceAsked = z.looseObject({ action: z.string() });
type VoiceAsked = z.output<typeof voiceAsked>;

let root: Root | undefined;

/** What the page would show of the conversation: what he does, and what stands in the bar at the top. */
const Probe = () => {
  const loop = useLoop();
  return (
    <output data-doing={loop.doing}>{JSON.stringify(loop.trouble)}</output>
  );
};

const troubleSchema = z
  .object({ message: z.string(), again: z.boolean() })
  .nullable();

/** What the probe shows now. */
const seen = (): Pick<LoopState, "doing" | "trouble"> => {
  const shown = document.querySelector("output");
  return {
    doing: z
      .enum(["idle", "speaking", "listening", "thinking"])
      .parse(shown?.dataset.doing),
    trouble: troubleSchema.parse(JSON.parse(shown?.textContent ?? "null")),
  };
};

/** Does `what`, then moves the page's clock on `ms`: React's updates and whatever waits on a promise are flushed. */
const doing = async (what: () => void, ms = 0): Promise<void> => {
  await act(async () => {
    what();
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** Core keeping each save. */
const keeping = (version: number): Response =>
  Response.json({ saved: true, version });

/**
 * The interview running from `progress`, on a core whose live
 * conversation endpoint answers each request as `voice` says, and that
 * answers each save as `saved` does: every request it got, and every
 * other address asked.
 */
const running = async (
  progress: InterviewProgress,
  voice: (asked: VoiceAsked) => Response,
  saved: (version: number) => Response = keeping
) => {
  const asked: VoiceAsked[] = [];
  const others: string[] = [];
  let version = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(
        input instanceof Request ? input.url : input,
        "https://acme.test"
      );
      const body: unknown = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}"
      );
      if (url.pathname === "/api/interview/voice") {
        const request = voiceAsked.parse(body);
        asked.push(request);
        return await Promise.resolve(voice(request));
      }
      if (url.pathname === "/api/interview") {
        const { action } = voiceAsked.parse(body);
        version += 1;
        return action === "approve"
          ? Response.json({
              approved: true,
              receipt: "receipt",
              at: "2026-11-26T10:00:00Z",
            })
          : saved(version);
      }
      others.push(url.pathname);
      return new Response(null, { status: 404 });
    })
  );
  holdInterview({ secret: "s".repeat(43), kind: "own", version: 1, progress });
  const mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
  await act(async () => {
    root?.render(<Probe />);
    await Promise.resolve();
  });
  await doing(() => {
    setLoopWords(words);
    startLoop();
  });
  return { asked, others };
};

/** Core opening a typed conversation with the agent, and taking its close. */
const opening = (asked: VoiceAsked): Response =>
  asked.action === "open"
    ? Response.json({
        signedUrl:
          "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation?token=x",
        location: "eu-residency",
        context: "You are talking with Tim.",
        pass: "pass",
      })
    : new Response(null, { status: 204 });

/** His summary, as he says it without going to it first: long, naming itself one, asking whether it is right. */
const summaryLine = `Based on our conversation, I made a summary. ${"You check every invoice, then it waits two days for approval. ".repeat(5)}Does that sound right?`;

/**
 * Waits until the page joined the agent's conversation and told it where
 * the interview stands, as it does once joined: the SDK's own code loads
 * first, on its own time.
 */
const joinedTo = async (
  agents: ReturnType<typeof agentSockets>
): Promise<void> => {
  await vi.waitFor(async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    if (!(
      agents[0]?.heard.some(({ type }) => type === "contextual_update") ?? false
    )) {
      throw new Error("Not joined yet");
    }
  });
};

/** What they typed to him in a conversation, in order. */
const typedTo = (heard: readonly { type: string }[]): string[] =>
  heard.flatMap((sent) => {
    const typed = z
      .object({ type: z.literal("user_message"), text: z.string() })
      .safeParse(sent);
    return typed.success ? [typed.data.text] : [];
  });

/** Why core opened no conversation, as its voice endpoint says it. */
const refusal = (error: string, status: number, code?: string): Response =>
  Response.json({ error, status, code }, { status });

describe("the interview as it runs", () => {
  beforeAll(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  beforeEach(() => {
    vi.useFakeTimers();
    // What the conversation is joined over: this page only gets as far as asking core.
    vi.stubGlobal("RTCPeerConnection", vi.fn());
  });

  afterEach(async () => {
    await act(async () => {
      stopLoop({ keep: false });
      root?.unmount();
      await Promise.resolve();
    });
    root = undefined;
    releaseInterview();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("says why core opened no conversation, as core said it, and offers no way to try again when the day's budget is spent", async () => {
    const spent =
      "That is as long as the interview can run today. Come back tomorrow to go on.";
    const { asked, others } = await running(starting, () =>
      refusal(spent, 429)
    );
    expect({
      asked: asked.map(({ action, event }) => ({ action, event })),
      trouble: seen().trouble,
      doing: seen().doing,
      // Nothing else is asked in its place.
      others,
    }).toStrictEqual({
      asked: [{ action: "open", event: "start" }],
      trouble: { message: spent, again: false },
      doing: "idle",
      others: [],
    });
  });

  it("offers to try again when the conversation could not start, and opens it again when they do", async () => {
    const { asked } = await running(starting, () =>
      refusal("The interview could not start. Try again.", 503)
    );
    const first = seen().trouble;
    await doing(goOn);
    expect({
      first,
      asked: asked.map(({ action, event }) => ({ action, event })),
      still: seen().trouble?.again,
    }).toStrictEqual({
      first: {
        message: "The interview could not start. Try again.",
        again: true,
      },
      asked: [
        { action: "open", event: "start" },
        { action: "open", event: "start" },
      ],
      still: true,
    });
  });

  it("opens the conversation again for one kept at the old read-back, to sum it up there, with no second summary of its own", async () => {
    const { asked, others } = await running(reading, () =>
      refusal("The interview could not start. Try again.", 503)
    );
    expect({
      asked: asked.map(({ action, event }) => ({ action, event })),
      wants: progressNow().wants,
      others,
    }).toStrictEqual({
      asked: [{ action: "open", event: "resume" }],
      wants: "answer",
      others: [],
    });
  });

  it("asks again quietly while core still closes the conversation before, about ten seconds, before the bar says so", async () => {
    const closing =
      "Your last conversation is still closing. Try again in a minute.";
    const { asked } = await running(starting, () =>
      refusal(closing, 503, "interview.voice_closing")
    );
    const quiet = { asked: asked.length, trouble: seen().trouble };
    await doing(() => {
      // Nothing pressed: the page asks again by itself.
    }, 4 * 2500);
    expect({
      quiet,
      asked: asked.length,
      trouble: seen().trouble,
    }).toStrictEqual({
      quiet: { asked: 1, trouble: null },
      asked: 5,
      trouble: { message: closing, again: true },
    });
  });

  it("stops the conversation and says why once core refuses for good to keep what is said", async () => {
    const agents = agentSockets();
    await running(starting, opening, () =>
      Response.json(
        {
          error: "The interviews are paused.",
          status: 403,
          code: "interview.paused",
        },
        { status: 403 }
      )
    );
    await joinedTo(agents);
    const joined = agents.length;
    await doing(() => {
      update((progress) => ({
        ...progress,
        lines: [{ from: "person", text: "I check it.", typed: true }],
      }));
    }, 400);
    expect({
      joined,
      ended: agents.map(({ closed }) => closed > 0),
      ...seen(),
    }).toStrictEqual({
      joined: 1,
      ended: [true],
      doing: "idle",
      // In the page's own words for core's code.
      trouble: {
        message: "The interviews are paused for now. Try again a little later.",
        again: false,
      },
    });
  });

  it("sends his summary one yes, however often they press it", async () => {
    const agents = agentSockets();
    await running(starting, opening);
    await joinedTo(agents);
    const [agent] = agents;
    await doing(() => {
      agent?.says(summaryLine);
    });
    await doing(() => {
      agreeToSummary();
      agreeToSummary();
    });
    expect(typedTo(agent?.heard ?? [])).toStrictEqual([words.yes]);
  });

  it("finishes the interview after they agree to the summary even when he says goodbye without hanging up", async () => {
    const agents = agentSockets();
    await running(starting, opening);
    await joinedTo(agents);
    const [agent] = agents;
    await doing(() => {
      agent?.says(summaryLine);
    });
    await doing(() => {
      agreeToSummary();
    });
    // He says goodbye, does not close the socket: the interview still finishes cleanly.
    await doing(() => {
      agent?.says("Thanks so much for your time today.");
    }, 1000);
    expect({
      confirmed: progressNow().confirmed > 0,
      closed: (agent?.closed ?? 0) > 0,
    }).toStrictEqual({ confirmed: true, closed: true });
  });

  it("finishes the interview after they agree to the summary even when he never replies", async () => {
    const agents = agentSockets();
    await running(starting, opening);
    await joinedTo(agents);
    const [agent] = agents;
    await doing(() => {
      agent?.says(summaryLine);
    });
    await doing(() => {
      agreeToSummary();
    }, 4500);
    expect({
      confirmed: progressNow().confirmed > 0,
      closed: (agent?.closed ?? 0) > 0,
    }).toStrictEqual({ confirmed: true, closed: true });
  });

  it("holds one conversation when they press Try again while it opens again by itself after a drop", async () => {
    const agents = agentSockets();
    let opens = 0;
    await running(starting, (asked) => {
      if (asked.action === "open") {
        opens += 1;
        // The one before is still closing, a moment, as it opens again by itself.
        if (opens === 2) {
          return refusal(
            "Your last conversation is still closing.",
            503,
            "interview.voice_closing"
          );
        }
      }
      return opening(asked);
    });
    await joinedTo(agents);
    await doing(() => {
      agents[0]?.drops();
    });
    // It opens again by itself, after a moment, and core says the one before still closes.
    await doing(() => {
      // Nothing pressed yet.
    }, 3000);
    // They press Try again in the bar meanwhile, then it asks core again quietly.
    await doing(goOn, 2500);
    await vi.waitFor(async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      if (agents.length < 2) {
        throw new Error("Not joined again yet");
      }
    });
    await doing(() => {
      // Whatever else would open, opens.
    }, 5000);
    expect({
      // Every conversation after the one that dropped, still held or closed by the page.
      held: agents.slice(1).filter(({ closed }) => closed === 0).length,
      opened: agents.length - 1,
    }).toStrictEqual({ held: 1, opened: 1 });
  });
});
