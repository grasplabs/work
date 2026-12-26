// @vitest-environment happy-dom
import { WebRTCConnection } from "@elevenlabs/client";
import { partFunction } from "@grasp-os/shared/interview-voice";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { agentSockets } from "./agent-socket.ts";
import { leaveInterview, reachLab } from "./api.ts";
import { holdInterview, releaseInterview, update } from "./kept.ts";
import {
  asksToType,
  joinAgent,
  joinLive,
  noteFunction,
  notThemFunction,
  stopFunction,
  typeFunction,
  voiceConnecting,
  voiceLost,
} from "./live.ts";
import type {
  AgentOpening,
  LiveHandlers,
  LiveSegment,
  StartAgent,
} from "./live.ts";
import { hangUp, muteMic, reachMic } from "./mic.ts";
import { freshProgress } from "./progress.ts";
import { configureRecording, stopCapture } from "./research-audio.ts";
import { ClipRefusedError } from "./research-clip.ts";
import { agentSdkLoaded } from "./test-agent-sdk.ts";
import {
  askedNames,
  fakeInterview,
  reachFakeInterview,
} from "./test-interview.ts";

// The live interview with the ElevenLabs agent (live.ts, `joinAgent`),
// with the SDK's start faked: the agent's guess at their words stands over
// the box while they talk, and its words for their turn take its place.
// The agent hanging up after his goodbye ends the interview; a drop does not.
// Without sound, the conversation is started as text only, what they type
// goes to him marked as typed, and nothing is muted or hushed. What the
// agent writes down with its `note` tool goes to the loop as it sent it,
// and its answer back to the agent. Joined through core (`joinLive`) with
// ElevenLabs's own SDK, typed, over a WebSocket that answers as
// ElevenLabs's conversation protocol opens: the page going (a reload, a
// closed tab) ends the conversation and tells core as it goes; one the
// page ended itself leaves nothing for the page's going.

// ElevenLabs's SDK and its audio worklets, which the page loads as a
// conversation opens: fetched while this file loads, outside any test's or
// hook's time (test-agent-sdk.ts).
await agentSdkLoaded();

type Options = Parameters<StartAgent>[0];

/** A conversation as the SDK would start it: what it was started with, and what it was told. */
const faked = () => {
  const started: {
    options: Options | null;
    updates: string[];
    typed: string[];
    sound: string[];
  } = { options: null, updates: [], typed: [], sound: [] };
  const start: StartAgent = async (options) => {
    started.options = options;
    return await Promise.resolve({
      sendContextualUpdate: (text: string) => {
        started.updates.push(text);
      },
      sendUserMessage: (text: string) => {
        started.typed.push(text);
      },
      sendUserActivity: () => {
        // Nobody is told they type here.
      },
      setMicMuted: (muted: boolean) => {
        started.sound.push(muted ? "muted" : "unmuted");
      },
      setVolume: ({ volume }: { volume: number }) => {
        started.sound.push(`volume ${volume}`);
      },
      getOutputVolume: () => 0.25,
      endSession: async () => {
        await Promise.resolve();
      },
    });
  };
  return { started, start };
};

/** What the page is told of a conversation, and the callbacks it is told through. */
const handlers = () => {
  const segments: LiveSegment[] = [];
  const ends: string[] = [];
  const poses: string[] = [];
  const notes: unknown[] = [];
  const parts: string[] = [];
  const page = { reading: false };
  const on: LiveHandlers = {
    reading: () => page.reading,
    segment: (segment) => {
      segments.push(segment);
    },
    doing: (doing) => {
      poses.push(doing);
    },
    part: (part) => {
      parts.push(part);
    },
    note: (noted) => {
      notes.push(noted);
      return "Written down: [f1] step: You check it.";
    },
    ended: () => {
      ends.push("ended");
    },
    finished: () => {
      ends.push("finished");
    },
    discard: () => {
      notes.length = 0;
    },
    notThem: () => {
      ends.push("notThem");
    },
    stopped: () => {
      ends.push("stopped");
    },
    typeInstead: () => {
      ends.push("typeInstead");
    },
    failed: () => {
      ends.push("failed");
    },
  };
  return { on, segments, ends, poses, notes, parts, page };
};

/**
 * Joins a faked conversation, without sound when `textOnly`, opened with
 * `opening`: what the page was told, and the conversation's callbacks.
 */
const joined = async (textOnly = false, opening?: AgentOpening) => {
  const { on, segments, ends, poses, notes, parts, page } = handlers();
  const { started, start } = faked();
  const live = await joinAgent(
    {
      // Typed, a signed address for a WebSocket; spoken, a token for WebRTC (core's voice.ts).
      ...(textOnly
        ? { signedUrl: "wss://api.eu.residency.elevenlabs.io/v1/convai/x" }
        : { conversationToken: "token" }),
      location: "eu-residency",
      context: "You are talking with Tim.",
      pass: "pass",
    },
    on,
    textOnly,
    start,
    opening
  );
  const { options } = started;
  if (live === null || options === null) {
    throw new Error("not joined");
  }
  return { live, options, started, segments, ends, poses, notes, parts, page };
};

/** The browser's audio, running from the start. */
const AudioRunning = function AudioRunning() {
  return {
    state: "running",
    get currentTime() {
      return performance.now() / 1000;
    },
    sampleRate: 48_000,
    destination: {},
    audioWorklet: {
      addModule: async () => {
        await Promise.resolve();
      },
    },
    resume: async () => {
      await Promise.resolve();
    },
    close: async () => {
      await Promise.resolve();
    },
    createAnalyser: () => ({}),
    createMediaStreamSource: () => ({
      connect: vi.fn<() => void>(),
      disconnect: vi.fn<() => void>(),
    }),
  };
};

/**
 * A browser a recording runs in (research-audio.ts): the microphone
 * reached, and a conversation whose connection holds the agent's voice.
 * `batch` is the recorder's next 20 ms of audio; `voice` the agent's track.
 */
const recordable = async () => {
  const microphone = Object.assign(new EventTarget(), {
    active: true,
    getAudioTracks: () => [],
    getTracks: () => [],
  });
  vi.stubGlobal("navigator", {
    onLine: true,
    mediaDevices: {
      getUserMedia: async () => await Promise.resolve(microphone),
    },
  });
  const port = Object.assign(new EventTarget(), {
    start: vi.fn<() => void>(),
    close: vi.fn<() => void>(),
    postMessage: vi.fn<() => void>(),
  });
  class Node extends EventTarget {
    port = port;
    connect = vi.fn<() => void>();
    disconnect = vi.fn<() => void>();
  }
  vi.stubGlobal("AudioContext", AudioRunning);
  vi.stubGlobal("AudioWorkletNode", Node);
  vi.stubGlobal("MediaStream", EventTarget);
  onTestFinished(() => {
    configureRecording(null);
    hangUp();
  });
  await expect(reachMic()).resolves.toBeTruthy();
  const voice = Object.assign(new EventTarget(), { readyState: "live" });
  const connection = {
    getRoom: () => ({
      remoteParticipants: new Map([
        [
          "agent",
          {
            identity: "agent",
            audioTrackPublications: new Map([
              ["audio", { track: { mediaStreamTrack: voice } }],
            ]),
          },
        ],
      ]),
    }),
  };
  Object.setPrototypeOf(connection, WebRTCConnection.prototype);
  const batch = (agent: number | Float32Array = 0, person = 0) => {
    port.dispatchEvent(
      new MessageEvent("message", {
        data: [
          new Float32Array(960).fill(person),
          typeof agent === "number" ? new Float32Array(960).fill(agent) : agent,
        ],
      })
    );
  };
  return { connection, voice, batch };
};

/**
 * Starts a spoken conversation with `connection` in it, and counts its hang-ups. `starting` runs
 * as the SDK connects, before it hands the conversation over.
 */
const spokenWith = (
  connection: object,
  starting?: (options: Options) => void
) => {
  const { start, started } = faked();
  const hungUp = { times: 0 };
  const withConnection: StartAgent = async (options) => {
    starting?.(options);
    return Object.assign(await start(options), {
      connection,
      endSession: async () => {
        hungUp.times += 1;
        await Promise.resolve();
      },
    });
  };
  const { on, ends, segments, poses } = handlers();
  const joining = joinAgent(
    {
      conversationToken: "token",
      location: "eu-residency",
      context: "",
      pass: "pass",
    },
    on,
    false,
    withConnection
  );
  return { joining, hungUp, ends, started, segments, poses };
};

/** A line of the conversation, as the SDK tells one. */
const lineOf = (role: "agent" | "user", message: string) => ({
  role,
  message,
  source: role === "agent" ? ("ai" as const) : ("user" as const),
  event_id: 1,
});

/** What stands over the box for their turn `id`: the last segment told for it. */
const shown = (segments: LiveSegment[], id: string) =>
  segments.findLast((segment) => segment.id === id);

/** How a conversation was joined: its connection, and the token or address it took. */
const wayOf = ({ options }: { options: object }) =>
  Object.entries(options)
    .filter(([key]) =>
      ["connectionType", "signedUrl", "conversationToken"].includes(key)
    )
    .map(([key, value]) => `${key}=${String(value)}`)
    .toSorted();

/** A summary of his, as he says it: long, well into the conversation, asking whether it is right. */
const summaryLine = `Based on our conversation, I made a summary. ${"You lead finance and handle invoices in Exact every week. ".repeat(3)}Does that sound right?`;

/**
 * Core's interview, opening each conversation typed, at a signed address,
 * and taking its close, and each save as `save` answers it: every call the
 * page made of it, in turn (`asked`), and its farewells (`farewells`).
 */
const voiceCore = (save?: (progress: unknown) => void) =>
  reachFakeInterview({
    openVoice: async () =>
      await Promise.resolve({
        signedUrl:
          "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation?token=x",
        location: "eu-residency" as const,
        context: "You are talking with Tim.",
        pass: "pass",
      }),
    closeVoice: async () => {
      await Promise.resolve();
    },
    save: async ({ progress }) => {
      save?.(progress);
      return await Promise.resolve({ saved: true as const, version: 4 });
    },
  });

/** Joins the live interview as a conversation opens; fails the test if it is refused. */
const join = async (on = handlers().on) => {
  const live = await joinLive(
    {
      event: "start",
      locale: "en",
      facts: [],
      phase: "open",
      minutes: 0,
      adding: false,
      before: [],
    },
    on,
    true
  );
  if (live === null || "refused" in live) {
    throw new Error("not joined");
  }
  return live;
};

/** A conversation whose summary they changed, his answer to that no question, still up for them to read. */
const changedSummary = async () => {
  const talk = await joined();
  talk.options.onMessage?.(lineOf("agent", "Hi Tim."));
  talk.options.onMessage?.(lineOf("user", "I lead finance."));
  await talk.options.clientTools?.[partFunction]?.({ part: "readback" });
  talk.options.onMessage?.(lineOf("agent", summaryLine));
  talk.options.onMessage?.(lineOf("user", "It's monthly, not weekly."));
  talk.options.onMessage?.(lineOf("agent", "Got it, I've added that."));
  talk.page.reading = true;
  return talk;
};

describe("the live interview with the ElevenLabs agent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    leaveInterview();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends no overrides, only his first line as the one dynamic variable, and tells the agent who it talks with and where it stands, once, as it starts", async () => {
    const { options, started } = await joined(false, {
      line: "Hoi Tim. Wat doe je hier?",
      note: "Minutes of the interview that ran before this conversation: 0.",
    });
    expect(options.overrides).toBeUndefined();
    // The page fills in his first line alone, in the language on screen; what is known of them is context.
    expect(options.dynamicVariables).toStrictEqual({
      opening: "Hoi Tim. Wat doe je hier?",
    });
    expect(options.stripAudioTags).toBeTruthy();
    expect(started.updates).toStrictEqual([
      "You are talking with Tim.\n\nMinutes of the interview that ran before this conversation: 0.",
    ]);
  });

  it("hands what the agent writes down to the loop as it sent it, answers the agent what the loop kept, and takes none once it is closed", async () => {
    const { live, options, notes } = await joined();
    const note = options.clientTools?.[noteFunction];
    const noted = { facts: [{ tag: "step" }], changes: "not a list" };
    const answered = await note?.(noted);
    await live.close();
    const late = await note?.({ facts: [] });
    expect({ answered, late, notes }).toStrictEqual({
      answered: "Written down: [f1] step: You check it.",
      late: "ok",
      notes: [noted],
    });
  });

  it("shows the agent's guess at what they say, and keeps it when an empty one follows", async () => {
    const { options, segments } = await joined();
    options.onMessage?.(lineOf("agent", "What do you do here?"));
    const guess = (text: string) =>
      options.onIncomingEvent?.({
        type: "tentative_user_transcript",
        tentative_user_transcription_event: { user_transcript: text },
      });
    guess("I handle the");
    expect(shown(segments, "you-0")?.text).toBe("I handle the");
    // An empty guess says nothing: what stands stays.
    guess("");
    expect(shown(segments, "you-0")?.text).toBe("I handle the");
    guess("I handle the invoices");
    expect(shown(segments, "you-0")?.text).toBe("I handle the invoices");
  });

  it("puts the agent's words for their turn in place of its guess, and starts the next turn afresh", async () => {
    const { options, segments } = await joined();
    options.onIncomingEvent?.({
      type: "tentative_user_transcript",
      tentative_user_transcription_event: {
        user_transcript: "I handle the invoice",
      },
    });
    options.onMessage?.(lineOf("user", "I handle the invoices."));
    expect(shown(segments, "you-0")).toStrictEqual({
      id: "you-0",
      from: "person",
      text: "I handle the invoices.",
      final: true,
    });
    expect(shown(segments, "you-1")?.text ?? "").toBe("");
    options.onIncomingEvent?.({
      type: "tentative_user_transcript",
      tentative_user_transcription_event: { user_transcript: "Every Monday" },
    });
    expect(shown(segments, "you-1")?.text).toBe("Every Monday");
  });

  it("says how loud he is in the session", async () => {
    const { live } = await joined();
    expect(live.levels()).toStrictEqual({ his: 0.25 });
  });

  it("starts a conversation without sound as text only, over a WebSocket, where his line stands and it is their turn", async () => {
    const spoken = await joined();
    const typing = await joined(true);
    typing.options.onMessage?.(lineOf("agent", "What do you do here?"));
    expect({
      ways: { spoken: wayOf(spoken), typing: wayOf(typing) },
      spoken: spoken.options.textOnly,
      typing: typing.options.textOnly,
      his: shown(typing.segments, "his-0"),
      pose: typing.poses.at(-1),
    }).toStrictEqual({
      ways: {
        spoken: ["connectionType=webrtc", "conversationToken=token"],
        typing: [
          "connectionType=websocket",
          "signedUrl=wss://api.eu.residency.elevenlabs.io/v1/convai/x",
        ],
      },
      spoken: false,
      typing: true,
      his: {
        id: "his-0",
        from: "stephen",
        text: "What do you do here?",
        final: true,
      },
      pose: "listening",
    });
  });

  it("hands what they type to him as their turn, kept as typed for the notes", async () => {
    const { live, options, started, poses } = await joined(true);
    options.onMessage?.(lineOf("agent", "What do you do here?"));
    live.type(" I handle the invoices. ");
    // The agent tells it back: it stands already.
    options.onMessage?.(lineOf("user", "I handle the invoices."));
    expect({
      sent: started.typed,
      said: live.said(),
      pose: poses.at(-1),
    }).toStrictEqual({
      sent: ["I handle the invoices."],
      said: [
        { from: "stephen", text: "What do you do here?" },
        { from: "person", text: "I handle the invoices.", typed: true },
      ],
      pose: "thinking",
    });
  });

  it("mutes and hushes nothing in a conversation without sound, which has neither", async () => {
    const typing = await joined(true);
    await typing.live.setMuted(true);
    typing.live.hush(true);
    const spoken = await joined();
    await spoken.live.setMuted(true);
    spoken.live.hush(true);
    expect({
      typing: typing.started.sound,
      spoken: spoken.started.sound,
    }).toStrictEqual({ typing: [], spoken: ["muted", "volume 0"] });
  });

  it("hands the loop each part he goes to, his pass over the other areas of their work included, and none it doesn't know", async () => {
    const { options, parts } = await joined();
    const goTo = options.clientTools?.[partFunction];
    await goTo?.({ part: "steps" });
    await goTo?.({ part: "others" });
    await goTo?.({ part: "elsewhere" });
    await goTo?.({ part: "you" });
    expect(parts).toStrictEqual(["steps", "others", "you"]);
  });

  it("agrees nothing for them when he hangs up on a summary they haven't answered: neither his first, nor one he said again after they put something right", async () => {
    // He went to his summary and hung up before they answered it: nothing agreed, paused.
    const unanswered = await joined();
    unanswered.options.onMessage?.(lineOf("agent", "Hi Tim."));
    unanswered.options.onMessage?.(lineOf("user", "I lead finance."));
    await unanswered.options.clientTools?.[partFunction]?.({
      part: "readback",
    });
    unanswered.options.onMessage?.(lineOf("agent", summaryLine));
    unanswered.options.onDisconnect?.({ reason: "agent" });
    // They put something right, he said the summary again, and hung up before their answer: paused.
    const corrected = await joined();
    corrected.options.onMessage?.(lineOf("agent", "Hi Tim."));
    corrected.options.onMessage?.(lineOf("user", "I lead finance."));
    await corrected.options.clientTools?.[partFunction]?.({ part: "readback" });
    corrected.options.onMessage?.(lineOf("agent", summaryLine));
    corrected.options.onMessage?.(lineOf("user", "It's monthly, not weekly."));
    corrected.options.onMessage?.(
      lineOf("agent", "Got it, monthly. Is that right now?")
    );
    corrected.options.onDisconnect?.({ reason: "agent" });
    expect({
      unanswered: unanswered.ends,
      corrected: corrected.ends,
    }).toStrictEqual({ unanswered: ["stopped"], corrected: ["stopped"] });
  });

  it("agrees nothing for them when the conversation ends on their silence over a summary they changed: paused when he hangs up, opened again when it dropped", async () => {
    const heard = await changedSummary();
    heard.options.onMessage?.(lineOf("user", "..."));
    heard.options.onDisconnect?.({ reason: "agent" });
    const unheard = await changedSummary();
    const dropped = await changedSummary();
    await vi.advanceTimersByTimeAsync(200_000);
    unheard.options.onDisconnect?.({ reason: "agent" });
    dropped.options.onDisconnect?.({
      reason: "error",
      message: "Connection lost",
      context: new CloseEvent("close"),
    });

    expect([heard.ends, unheard.ends, dropped.ends]).toStrictEqual([
      ["stopped"],
      ["stopped"],
      ["ended"],
    ]);
  });

  it("pauses when they decline his opening question or agree only to stop", async () => {
    const declines = await joined();
    declines.options.onMessage?.(lineOf("agent", "Ready to begin?"));
    await declines.options.clientTools?.[partFunction]?.({ part: "readback" });
    declines.options.onMessage?.(lineOf("user", "I would rather not."));
    declines.options.onDisconnect?.({ reason: "agent" });
    expect(declines.ends).toStrictEqual(["stopped"]);
    const asksToStop = async (marked: boolean) => {
      const asksAgain = await joined(true);
      if (marked) {
        await asksAgain.options.clientTools?.[partFunction]?.({
          part: "readback",
        });
      }
      asksAgain.options.onMessage?.(lineOf("agent", "Ready to begin?"));
      asksAgain.live.type("Not today.");
      asksAgain.options.onMessage?.(
        lineOf("agent", `${"You can come back later. ".repeat(9)}Stop here?`)
      );
      asksAgain.live.type("Yes.");
      asksAgain.options.onDisconnect?.({ reason: "agent" });
      return asksAgain.ends;
    };
    await expect(asksToStop(false)).resolves.toStrictEqual(["stopped"]);
    await expect(asksToStop(true)).resolves.toStrictEqual(["stopped"]);
  });

  it("ends the interview when he hangs up after they answered his summary, pauses it when he hangs up before one, and only drops it otherwise", async () => {
    const first = await joined();
    first.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await first.options.clientTools?.[partFunction]?.({ part: "readback" });
    first.options.onMessage?.(lineOf("agent", summaryLine));
    first.options.onMessage?.(lineOf("user", "Yes, that's right."));
    first.options.onDisconnect?.({ reason: "agent" });
    expect(first.ends).toStrictEqual(["finished"]);
    // Hung up with no summary (a timeout of the agent's): paused, nothing agreed to.
    const early = await joined();
    early.options.onMessage?.(lineOf("agent", "Hi Tim."));
    early.options.onDisconnect?.({ reason: "agent" });
    expect(early.ends).toStrictEqual(["stopped"]);
    // Summed up without the call, answered, then hung up: the end too.
    const unsaid = await joined();
    for (const answer of [
      "I lead finance.",
      "Invoices.",
      "Exact.",
      "Weekly.",
    ]) {
      unsaid.options.onMessage?.(lineOf("agent", "And then?"));
      unsaid.options.onMessage?.(lineOf("user", answer));
    }
    unsaid.options.onMessage?.(
      lineOf(
        "agent",
        `Based on our conversation, I made a summary. ${"You lead finance and handle invoices in Exact every week. ".repeat(3)}Does that sound right?`
      )
    );
    unsaid.options.onMessage?.(lineOf("user", "Yes. Good."));
    unsaid.options.onMessage?.(lineOf("agent", "Thanks, goodbye."));
    unsaid.options.onDisconnect?.({ reason: "agent" });
    expect(unsaid.ends).toStrictEqual(["finished"]);
    const second = await joined();
    second.options.onMessage?.(lineOf("agent", "Hi Tim."));
    second.options.onDisconnect?.({ reason: "user" });
    expect(second.ends).toStrictEqual(["ended"]);
  });

  it("ends as not them when he heard it isn't the person, however the call ends", async () => {
    const hungUp = await joined();
    hungUp.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await hungUp.options.clientTools?.[notThemFunction]?.({});
    hungUp.options.onDisconnect?.({ reason: "agent" });
    expect(hungUp.ends).toStrictEqual(["notThem"]);
    const kept = await joined();
    kept.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await kept.options.clientTools?.[typeFunction]?.({});
    await kept.options.clientTools?.[stopFunction]?.({});
    await kept.options.clientTools?.[notThemFunction]?.({});
    await kept.options.clientTools?.[noteFunction]?.({ facts: [] });
    expect(kept.notes).toStrictEqual([]);
    kept.options.onModeChange?.({ mode: "speaking" });
    kept.options.onModeChange?.({ mode: "listening" });
    // The agent never hangs up: once his last line is said, the page ends it.
    await vi.advanceTimersByTimeAsync(3000);
    expect(kept.ends).toStrictEqual(["notThem"]);
    // A typed goodbye can echo their words. The page never receives it.
    const typed = await joined(true);
    typed.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await typed.options.clientTools?.[notThemFunction]?.({});
    typed.options.onMessage?.(
      lineOf("agent", "Sorry, I can only talk with Tim. Goodbye.")
    );
    expect({
      ends: typed.ends,
      shown: typed.segments.map(({ text }) => text),
      kept: typed.live.said().map(({ text }) => text),
    }).toStrictEqual({
      ends: ["notThem"],
      shown: ["Hi Tim."],
      kept: ["Hi Tim."],
    });
  });

  it("erases a stranger's call in the lab once, as he knows, before it ends and whatever was recorded", async () => {
    const erased: { pass: string; ends: string[] }[] = [];
    // Spoken, with nothing ever recorded of it.
    const lab = await joined();
    reachLab(
      fakeInterview({}).api,
      "92bd154f-635d-49b0-845f-9543f09d3496",
      1,
      async (pass) => {
        erased.push({ pass, ends: [...lab.ends] });
        // Offline: the page goes on all the same.
        await Promise.reject(new TypeError("offline"));
      }
    );
    lab.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await lab.options.clientTools?.[notThemFunction]?.({});
    await lab.options.clientTools?.[notThemFunction]?.({});
    lab.options.onDisconnect?.({ reason: "agent" });
    expect({ erased, ends: lab.ends }).toStrictEqual({
      erased: [{ pass: "pass", ends: [] }],
      ends: ["notThem"],
    });
  });

  it("goes on typed once he said so, when they asked to type from now on", async () => {
    const said = await joined();
    said.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await said.options.clientTools?.[typeFunction]?.({});
    said.options.onModeChange?.({ mode: "speaking" });
    expect(said.ends).toStrictEqual([]);
    said.options.onModeChange?.({ mode: "listening" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(said.ends).toStrictEqual(["typeInstead"]);
    // His line never ends as a turn: it goes on typed all the same, a moment later.
    const quiet = await joined();
    await quiet.options.clientTools?.[typeFunction]?.({});
    await vi.advanceTimersByTimeAsync(6500);
    expect(quiet.ends).toStrictEqual(["typeInstead"]);
  });

  it("goes on typed once his answer is said, when they asked out loud to type, tool or not", async () => {
    const asked = await joined();
    asked.options.onMessage?.(lineOf("agent", "Hi Tim."));
    asked.options.onMessage?.(
      lineOf("user", "I wanna type instead, I'm tired of talking.")
    );
    asked.options.onMessage?.(lineOf("agent", "Of course, type away."));
    asked.options.onModeChange?.({ mode: "speaking" });
    asked.options.onModeChange?.({ mode: "listening" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(asked.ends).toStrictEqual(["typeInstead"]);
  });

  it.each([
    "I wanna type instead, I'm tired of talking.",
    "I, I wanna type. I'm tired.",
    "Uh, I wanna type. Please, let me type.",
    "I'm tired, can I type my answers instead?",
    "I think I’d rather type instead of talking.",
    "I actually want to type.",
    "I prefer typing.",
    "Hey Stephen, can I type instead?",
    "Can I type instead, Stephen?",
    "I'd rather type than talk.",
    "Ik wil liever typen, ik ben moe.",
    "I would prefer typing.",
    "Oké, ik wil liever typen.",
    "Ik wil toch liever typen dan praten.",
    "Mag ik ook typen, alsjeblieft?",
    "Ich möchte lieber tippen als sprechen.",
    "Kann ich stattdessen tippen?",
    "Hola, ¿puedo escribir en vez de hablar?",
    "Quiero teclear, por favor.",
    "Euh, je préfère taper au clavier.",
    "Je veux taper au lieu de parler.",
  ])("hears an ask to type in: %s", (said) => {
    expect(asksToType(said)).toBeTruthy();
  });

  it.each([
    "I want that type of report.",
    "I'd like to write better reports.",
    // Typing as a part of their work, which these interviews are about.
    "I want to type the order into SAP.",
    "When they call, I'll type it.",
    "The scanner fails, so I'd rather type it.",
    "I'd rather type, because the scanner is broken.",
    "I'd rather not keep typing.",
    "I like typing.",
    "Ik wil niet meer typen.",
    "Als het fout is, kan ik het typen.",
    "Ich will die Rechnungen nicht mehr tippen.",
    "Wenn die Mail kommt, kann ich tippen.",
    "Cuando llega el pedido, puedo teclear.",
    "Quand il appelle, je peux taper.",
    // The ask itself, in a turn long enough to tell of their work.
    "Most of my day goes to copying orders from mail into the system. I'd rather type.",
  ])("hears no ask to type in: %s", (said) => {
    expect(asksToType(said)).toBeFalsy();
  });

  it("ends as stopped for now when they said yes to stopping, however the call ends", async () => {
    const hungUp = await joined();
    hungUp.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await hungUp.options.clientTools?.[stopFunction]?.({});
    hungUp.options.onDisconnect?.({ reason: "agent" });
    expect(hungUp.ends).toStrictEqual(["stopped"]);
    const kept = await joined();
    kept.options.onMessage?.(lineOf("agent", "Hi Tim."));
    await kept.options.clientTools?.[typeFunction]?.({});
    await kept.options.clientTools?.[stopFunction]?.({});
    await kept.options.clientTools?.[partFunction]?.({ part: "readback" });
    await kept.options.clientTools?.[noteFunction]?.({ facts: [] });
    expect({ parts: kept.parts, notes: kept.notes }).toStrictEqual({
      parts: [],
      notes: [],
    });
    kept.options.onModeChange?.({ mode: "speaking" });
    kept.options.onModeChange?.({ mode: "listening" });
    // The agent never hangs up: once his goodbye is said, the page ends it.
    await vi.advanceTimersByTimeAsync(3000);
    expect(kept.ends).toStrictEqual(["stopped"]);
  });

  it("stops for now after three turns without a word, and keeps none of them as lines", async () => {
    const quiet = await joined();
    quiet.options.onMessage?.(lineOf("agent", "Hi Tim."));
    quiet.options.onMessage?.(lineOf("user", "..."));
    quiet.options.onMessage?.(lineOf("agent", "Are you there?"));
    quiet.options.onMessage?.(lineOf("user", " "));
    expect(quiet.ends).toStrictEqual([]);
    quiet.options.onMessage?.(lineOf("user", "…"));
    expect(quiet.ends).toStrictEqual(["stopped"]);
    expect(quiet.segments.some((each) => each.from === "person")).toBeFalsy();
  });

  it("waits however long they read his summary, and counts the quiet from when they are done", async () => {
    const { options, ends, page } = await joined();
    options.onMessage?.(lineOf("agent", "Hi Tim."));
    await vi.advanceTimersByTimeAsync(100_000);
    page.reading = true;
    for (let turn = 0; turn < 4; turn += 1) {
      options.onMessage?.(lineOf("user", "..."));
    }
    await vi.advanceTimersByTimeAsync(600_000);
    const read = [...ends];
    page.reading = false;
    await vi.advanceTimersByTimeAsync(140_000);
    const after = [...ends];
    await vi.advanceTimersByTimeAsync(20_000);

    expect({ read, after, ends }).toStrictEqual({
      read: [],
      after: [],
      ends: ["stopped"],
    });
  });

  it("starts counting quiet turns afresh once they say something", async () => {
    const back = await joined();
    back.options.onMessage?.(lineOf("agent", "Hi Tim."));
    back.options.onMessage?.(lineOf("user", "..."));
    back.options.onMessage?.(lineOf("user", "..."));
    back.options.onMessage?.(lineOf("user", "Sorry, I'm here."));
    back.options.onMessage?.(lineOf("user", "..."));
    back.options.onMessage?.(lineOf("user", "..."));
    expect(back.ends).toStrictEqual([]);
  });

  it("keeps him speaking through a breath mid-sentence, and listens once he stays quiet", async () => {
    const { options, poses } = await joined();
    options.onModeChange?.({ mode: "speaking" });
    options.onModeChange?.({ mode: "listening" });
    await vi.advanceTimersByTimeAsync(300);
    options.onModeChange?.({ mode: "speaking" });
    expect(poses.at(-1)).toBe("speaking");
    options.onModeChange?.({ mode: "listening" });
    await vi.advanceTimersByTimeAsync(800);
    expect(poses.filter((pose) => pose === "listening")).toStrictEqual([
      "listening",
    ]);
  });

  it("closes only the call whose renewal was refused, once, without another farewell", async () => {
    vi.useRealTimers();
    const { asked, farewells } = voiceCore();
    const sockets = agentSockets();
    const { on, ends } = handlers();
    const live = await join(on);
    voiceLost("earlier");
    expect(ends).toStrictEqual([]);
    voiceLost(live.pass);
    voiceLost(live.pass);
    window.dispatchEvent(new Event("pagehide"));
    await live.close();
    expect({
      ends,
      closes: sockets.map(({ closed }) => closed),
      calls: askedNames(asked),
      farewells,
    }).toStrictEqual({
      ends: ["ended"],
      closes: [1],
      calls: ["openVoice"],
      farewells: [],
    });
  });

  it("ends the conversation and tells core as the page goes; one the page ended itself leaves nothing to do then", async () => {
    vi.useRealTimers();
    const { asked, farewells } = voiceCore();
    const posted = (): string[] => askedNames(asked);
    const sockets = agentSockets();
    /** What the page did as it went: its sockets' closes, and what it told core. */
    const asItGoes = async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.waitFor(() => {
        if (!posted().includes("closeVoice")) {
          throw new Error("core not told yet");
        }
      });
      const did = {
        closed: sockets.map(({ closed }) => closed > 0),
        posted: posted(),
        // In the page's farewell, kept alive as the page goes.
        farewells: farewells.splice(0),
      };
      sockets.length = 0;
      asked.length = 0;
      return did;
    };
    await join();
    const gone = await asItGoes();
    const ownEnd = await join();
    await ownEnd.close();
    const own = {
      closed: sockets.map(({ closed }) => closed > 0),
      posted: posted(),
    };
    asked.length = 0;
    // The page's clock held from here: whatever its going starts runs out
    // before it is read, timers and promises alike.
    vi.useFakeTimers();
    window.dispatchEvent(new Event("pagehide"));
    await vi.runAllTimersAsync();
    expect({
      gone,
      own,
      afterOwn: {
        posted: posted(),
        closes: sockets.map(({ closed }) => closed),
      },
    }).toStrictEqual({
      gone: {
        closed: [true],
        posted: ["openVoice", "closeVoice"],
        farewells: [{ leave: { pass: "pass" }, keepalive: true }],
      },
      own: {
        closed: [true],
        posted: ["openVoice", "closeVoice"],
      },
      // Its going adds nothing to an end of the page's own.
      afterOwn: { posted: [], closes: [1] },
    });
  });

  it("tells the loop the conversation ended as the page goes, so its clock holds and a page brought back by Back opens it again", async () => {
    vi.useRealTimers();
    voiceCore();
    agentSockets();
    const { on, ends } = handlers();
    const live = await joinLive(
      {
        event: "start",
        locale: "en",
        facts: [],
        phase: "open",
        minutes: 0,
        adding: false,
        before: [],
      },
      on,
      true
    );
    if (live === null || "refused" in live) {
      throw new Error("not joined");
    }
    const before = [...ends];
    // Back: the page goes, kept in the back/forward cache.
    window.dispatchEvent(new Event("pagehide"));
    expect({ before, after: ends }).toStrictEqual({
      before: [],
      after: ["ended"],
    });
  });

  it.each([
    { what: "their last words, not written down yet", from: "person" as const },
    { what: "his line, cut off", from: "stephen" as const },
  ])(
    "sends $what in the page's farewell, though nothing else was unsaved",
    async ({ from }) => {
      vi.useRealTimers();
      const saved: unknown[] = [];
      const { farewells } = voiceCore((progress) => {
        saved.push(progress);
      });
      agentSockets();
      // What the page keeps, held before the conversation opens, and all kept.
      holdInterview({
        kind: "own",
        version: 3,
        progress: {
          ...freshProgress,
          person: "progress",
          told: true,
          mode: "type",
        },
      });
      onTestFinished(releaseInterview);
      const { on } = handlers();
      const words = `Then it waits for Ria ${crypto.randomUUID()}.`;
      const live = await joinLive(
        {
          event: "start",
          locale: "en",
          facts: [],
          phase: "open",
          minutes: 0,
          adding: false,
          before: [],
        },
        {
          ...on,
          // The loop keeps what the conversation held as it ends (loop.ts `left`).
          ended: () => {
            update((progress) => ({
              ...progress,
              lines: [...progress.lines, { from, text: words }],
            }));
          },
        },
        true
      );
      if (live === null || "refused" in live) {
        throw new Error("not joined");
      }
      window.dispatchEvent(new Event("pagehide"));
      await vi.waitFor(() => {
        if (saved.length === 0) {
          throw new Error("no farewell yet");
        }
      });
      expect({
        saved: saved.map((progress) =>
          JSON.stringify(progress).includes(words)
        ),
        // The conversation's close first, then the save: each kept alive.
        farewells: farewells.map(({ leave, keepalive }) => [
          Object.keys(leave),
          keepalive,
        ]),
      }).toStrictEqual({
        saved: [true],
        farewells: [
          [["pass"], true],
          [["save"], true],
        ],
      });
    }
  );

  it("joins a conversation whose recording is required only once it records, and ends it quietly the moment the recording fails", async () => {
    const { connection, voice, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, hungUp, ends } = spokenWith(connection);
    let live: Awaited<typeof joining> | undefined;
    void (async () => {
      live = await joining;
    })();
    await vi.advanceTimersByTimeAsync(200);
    // The agent's voice is in the recorder, but no audio came through yet.
    expect(live).toBeUndefined();
    batch();
    await vi.advanceTimersByTimeAsync(0);
    expect(live?.pass).toBe("pass");
    voice.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(0);
    // The page pauses on the recorder's own failure: the conversation tells it nothing.
    expect({ hungUp: hungUp.times, ends }).toStrictEqual({
      hungUp: 1,
      ends: [],
    });
  });

  it("shows a cancelled voice connection as pending until the SDK has released it", async () => {
    await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { start, started } = faked();
    const { on, segments } = handlers();
    const release = Promise.withResolvers<null>();
    const opened = Promise.withResolvers<null>();
    const close = vi.fn<() => Promise<void>>(async () => {
      await release.promise;
    });
    let current = true;
    const joining = joinAgent(
      {
        conversationToken: "token",
        location: "eu-residency",
        context: "",
        pass: "pass",
      },
      on,
      false,
      async (options) => {
        await opened.promise;
        return { ...(await start(options)), endSession: close };
      },
      { line: null, note: null, stillCurrent: () => current }
    );
    expect(voiceConnecting()).toBeTruthy();
    current = false;
    opened.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledOnce();
    expect(voiceConnecting()).toBeTruthy();
    release.resolve(null);
    await expect(joining).resolves.toBeNull();
    expect({
      pending: voiceConnecting(),
      sound: started.sound,
      segments,
    }).toStrictEqual({ pending: false, sound: [], segments: [] });
  });

  it("pauses before the first captured frame and resumes on a fresh connection", async () => {
    const { connection, batch } = await recordable();
    const upload = vi.fn<() => Promise<void>>(async () => {
      await Promise.resolve();
    });
    configureRecording(upload, true);
    const first = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    stopCapture();
    await expect(first.joining).resolves.toBeNull();
    expect(first.hungUp.times).toBe(1);
    expect(upload).not.toHaveBeenCalled();
    const next = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    const live = await next.joining;
    expect(live).not.toBeNull();
    await live?.close();
  });

  it("plays, hears and tells nothing of a conversation until its required recording runs, then tells what it held", async () => {
    const { connection, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, started, segments, poses } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onModeChange?.({ mode: "speaking" });
    started.options?.onMessage?.(lineOf("agent", "Hi Tim, how is your week?"));
    const held = {
      sound: [...started.sound],
      segments: segments.length,
      poses: [...poses],
    };
    batch();
    await expect(joining).resolves.not.toBeNull();
    expect({
      held,
      sound: started.sound,
      told: segments.map(({ text }) => text),
      poses,
    }).toStrictEqual({
      held: { sound: ["muted", "volume 0"], segments: 0, poses: [] },
      sound: ["muted", "volume 0", "unmuted", "volume 1"],
      told: ["Hi Tim, how is your week?"],
      poses: ["speaking"],
    });
  });

  it("does not accept a transcript when recording consent is withdrawn", async () => {
    const { connection, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, started, ends, hungUp } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    const live = await joining;
    started.options?.onMessage?.(lineOf("agent", "Hallo?"));
    configureRecording(null);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ends).toStrictEqual(["failed"]);
    expect(hungUp.times).toBe(1);
    await live?.close();
  });

  it("keeps playback muted if consent changes before the first batch", async () => {
    const { connection } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, started, hungUp } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onMessage?.(lineOf("agent", "Hallo."));
    configureRecording(null);
    await expect(joining).resolves.toBeNull();
    expect(started.sound).toStrictEqual(["muted", "volume 0"]);
    expect(hungUp.times).toBe(1);
  });

  it("keeps a resumed call muted when the previous clip fills the recording before the first batch", async () => {
    const { connection, batch } = await recordable();
    const previous = Promise.withResolvers<never>();
    configureRecording(async () => {
      await previous.promise;
    }, true);
    const first = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    const initial = await first.joining;
    await initial?.close();

    const { joining, started, ends, hungUp } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onMessage?.(lineOf("agent", "Welkom terug."));
    previous.reject(new ClipRefusedError(422));
    await vi.advanceTimersByTimeAsync(0);
    await expect(joining).resolves.toBeNull();
    expect(started.sound).toStrictEqual(["muted", "volume 0"]);
    expect(ends).toStrictEqual([]);
    expect(hungUp.times).toBe(1);
  });

  it.each(["before", "after"])(
    "closes a call that reaches the recording limit with the first line %s the upload",
    async (timing) => {
      const { connection, batch } = await recordable();
      configureRecording(async () => {
        await Promise.reject(new ClipRefusedError(429));
      }, true);
      const { joining, started, hungUp } = spokenWith(connection);
      await vi.advanceTimersByTimeAsync(200);
      if (timing === "before") {
        started.options?.onMessage?.(lineOf("agent", "Goedemorgen."));
      }
      batch();
      const live = await joining;
      expect(live).not.toBeNull();
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      visibility.mockRestore();
      await vi.advanceTimersByTimeAsync(0);
      if (timing === "after") {
        started.options?.onMessage?.(lineOf("agent", "Hallo?"));
      }
      expect(hungUp.times).toBe(1);
      await live?.close();
    }
  );

  it.each(["speech", "silence", "click"])(
    "requires agent audio after unmute even when the opening arrived during setup (audio afterwards: %s)",
    async (signal) => {
      const { connection, batch } = await recordable();
      configureRecording(async () => {
        await Promise.resolve();
      }, true);
      const { joining, started, ends, hungUp } = spokenWith(connection);
      await vi.advanceTimersByTimeAsync(200);
      started.options?.onMessage?.(lineOf("agent", "Goedemorgen."));
      started.options?.onModeChange?.({ mode: "speaking" });
      batch(0.2);
      const live = await joining;
      expect(live).not.toBeNull();
      // The remaining nine batches from the first 200 ms arrive after unmute.
      for (let queued = 0; queued < 9; queued += 1) {
        batch(0.2);
      }
      started.options?.onMessage?.(lineOf("agent", "Hallo?"));
      const speaks = signal === "speech";
      const samples = new Float32Array(960).fill(speaks ? -0.1 : 0);
      if (signal === "click") {
        samples[480] = 1;
      }
      batch(samples, 0.3);
      await vi.advanceTimersByTimeAsync(5000);
      // Keep the recorder running even when the agent track is silent.
      batch();
      expect(ends).toStrictEqual([]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(ends).toStrictEqual(speaks ? [] : ["failed"]);
      expect(hungUp.times).toBe(speaks ? 0 : 1);
      await live?.close();
      expect(hungUp.times).toBe(1);
    }
  );

  it("keeps their microphone muted once the recording runs when they joined muted", async () => {
    const { connection, batch } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    muteMic(true);
    onTestFinished(() => {
      muteMic(false);
    });
    const { joining, started } = spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    batch();
    await expect(joining).resolves.not.toBeNull();
    expect(started.sound).toStrictEqual([
      "muted",
      "volume 0",
      "muted",
      "volume 1",
    ]);
  });

  it("tells nothing of a conversation whose required recording fails as it starts", async () => {
    const { connection, voice } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, hungUp, ends, started, segments, poses } =
      spokenWith(connection);
    await vi.advanceTimersByTimeAsync(200);
    started.options?.onModeChange?.({ mode: "speaking" });
    started.options?.onMessage?.(lineOf("agent", "Hi Tim, how is your week?"));
    voice.dispatchEvent(new Event("ended"));
    await expect(joining).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect({
      hungUp: hungUp.times,
      ends,
      segments,
      poses,
    }).toStrictEqual({ hungUp: 1, ends: [], segments: [], poses: [] });
  });

  it("records nothing of a conversation that dropped as it started", async () => {
    const { connection } = await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    const { joining, ends } = spokenWith(connection, (options) => {
      options.onDisconnect?.({ reason: "agent" });
    });
    await vi.advanceTimersByTimeAsync(0);
    await expect(joining).resolves.toBeNull();
    expect(ends).toStrictEqual([]);
  });

  it("opens no conversation for a required recording that can't start here", async () => {
    await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    vi.stubGlobal("RTCPeerConnection", vi.fn<() => void>());
    // A browser without the processor a capture runs in.
    vi.stubGlobal("AudioWorkletNode", null);
    const { asked } = voiceCore();
    const live = await joinLive(
      {
        event: "start",
        locale: "en",
        facts: [],
        phase: "open",
        minutes: 0,
        adding: false,
        before: [],
      },
      handlers().on,
      false
    );
    expect({ live, asked: askedNames(asked) }).toStrictEqual({
      live: null,
      asked: [],
    });
  });

  it("never joins a conversation whose required recording can't start", async () => {
    await recordable();
    configureRecording(async () => {
      await Promise.resolve();
    }, true);
    // No connection that holds the agent's voice: nothing to record him from.
    const { joining, hungUp, ends } = spokenWith({});
    await vi.advanceTimersByTimeAsync(0);
    await expect(joining).resolves.toBeNull();
    expect({ hungUp: hungUp.times, ends }).toStrictEqual({
      hungUp: 1,
      ends: [],
    });
  });
});
