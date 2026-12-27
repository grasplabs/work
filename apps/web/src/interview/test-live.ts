import type { LiveHandlers, LiveSegment, StartAgent } from "./live.ts";

// The live interview's tests (live.test.ts, and the research site's of a
// recorded one): the SDK's start faked, and what the page is told.

export type Options = Parameters<StartAgent>[0];

/** A conversation as the SDK would start it: what it was started with, and what it was told. */
export const faked = () => {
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
export const handlers = () => {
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

/** A line of the conversation, as the SDK tells one. */
export const lineOf = (role: "agent" | "user", message: string) => ({
  role,
  message,
  source: role === "agent" ? ("ai" as const) : ("user" as const),
  event_id: 1,
});
