import {
  pageFrameNoCookie,
  pageFrameNotEntered,
  pageFrameNotLoaded,
  pageFramePong,
  pageLimits,
  pageMountedSchema,
  pageReadySchema,
} from "@grasp-os/shared/pages";
import type { PageMounted, PageReady } from "@grasp-os/shared/pages";

// The two stages a page's frame starts in, as the page waits for them
// (@grasp-os/shared/pages): `ready` from the frame's own document, then
// `mounted` from the runtime once the page has rendered. Each must come
// from this frame's window, at its App's own address, in the exact shape,
// with the values the page made up for this start; anything else is not
// an answer and is passed over, so the stage runs out of time instead.
//
// What ways there are to get this wrong, each of which must fail:
//
// - a message from another frame or window, or from the page itself;
// - one from a document the frame went to, at another address;
// - one in another shape, or with more in it than the stage has;
// - one for an earlier load of this frame, or another start of it;
// - one that names other code than the page handed over;
// - none at all: the frame never loads, or the page never renders.

/**
 * Which stage of a page's start: `opened` (core handed over the build,
 * within its source's `openMs`: `pageLimits.openMs` for an App's page,
 * `previewOpenMs` for a draft's preview's first open), then the frame's two
 * (`pageLimits.stageMs` each).
 */
export type Stage = "opened" | "ready" | "mounted";

/** A stage that didn't happen in its time. */
export class StageTimeoutError extends Error {
  readonly stage: Stage;

  constructor(stage: Stage) {
    super(`The page's frame wasn't ${stage} in time.`);
    this.name = "StageTimeoutError";
    this.stage = stage;
  }
}

/** What the page reads of a message: what it says, and where it is from. */
export interface FrameMessage {
  data: unknown;
  origin: string;
  source: unknown;
}

/** The frame's window as it is now: a frame taken off the page has none. */
export type FrameWindow = () => unknown;

/** Whether `message` came from the frame's own window, at its App's address `origin`. */
const isFromFrame = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string
): boolean => {
  const source = frame();
  return (
    source !== null &&
    source !== undefined &&
    message.source === source &&
    message.origin === origin
  );
};

/**
 * The frame saying this `load` of it listens, with whether its browser
 * can run a page at all (`supported`); undefined for any other message.
 */
export const readyOf = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): PageReady | undefined => {
  if (!isFromFrame(message, frame, origin)) {
    return undefined;
  }
  const ready = pageReadySchema.safeParse(message.data);
  return ready.success && ready.data.load === load ? ready.data : undefined;
};

/** Whether `message` is the frame saying this `load` of it listens. */
export const isReady = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): boolean => readyOf(message, frame, origin, load) !== undefined;

/** Whether `message` is the frame's own of this `load`, of kind `type`. */
const saysOfLoad = (
  type: string,
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): boolean =>
  isFromFrame(message, frame, origin) &&
  typeof message.data === "object" &&
  message.data !== null &&
  Reflect.get(message.data, "type") === type &&
  Reflect.get(message.data, "load") === load;

/**
 * Whether `message` is the frame's document of this `load` answering the
 * page's ask whether it is still there (`pageFramePing`).
 */
export const isPong = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): boolean => saysOfLoad(pageFramePong, message, frame, origin, load);

/**
 * Whether `message` is the frame of this `load` saying its App's address
 * refused its page for want of its cookie (`pageFrameNoCookie`): the
 * browser keeps none.
 */
export const isNoCookie = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): boolean => saysOfLoad(pageFrameNoCookie, message, frame, origin, load);

/**
 * Whether `message` is the frame of this `load` saying its App's address
 * didn't let it in (`pageFrameNotEntered`).
 */
export const isNotEntered = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): boolean => saysOfLoad(pageFrameNotEntered, message, frame, origin, load);

/**
 * Whether `message` is the frame of this `load` saying the browser
 * couldn't load a module of its page (`pageFrameNotLoaded`).
 */
export const isNotLoaded = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  load: string
): boolean => saysOfLoad(pageFrameNotLoaded, message, frame, origin, load);

/** Which start of the frame the page expects `mounted` for. */
export type ExpectedStart = Omit<PageMounted, "type">;

/**
 * Whether `message` is the runtime saying the page has mounted, for
 * exactly the start the page `expected`: this load, this code, this
 * start of the frame.
 */
export const isMounted = (
  message: FrameMessage,
  frame: FrameWindow,
  origin: string,
  expected: ExpectedStart
): boolean => {
  if (!isFromFrame(message, frame, origin)) {
    return false;
  }
  const mounted = pageMountedSchema.safeParse(message.data);
  return (
    mounted.success &&
    mounted.data.load === expected.load &&
    mounted.data.artifact === expected.artifact &&
    mounted.data.generation === expected.generation
  );
};

const isFrameMessage = (event: Event): event is Event & FrameMessage =>
  "data" in event &&
  "origin" in event &&
  typeof event.origin === "string" &&
  "source" in event;

/**
 * Waits for the message `accepts` takes, among those `messages` hears,
 * for at most `ms` (`pageLimits.stageMs`): then `StageTimeoutError`. However
 * it ends (the message, the time, or `signal` stopping it), it no longer
 * listens and its timer is gone.
 */
/**
 * What `work` answers, or `StageTimeoutError` for `name` once `ms` have
 * passed: so a start never waits on core longer than that, whether a
 * build stalls or the connection does.
 */
export const inTime = async <T>(
  name: Stage,
  work: Promise<T>,
  ms: number
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      // oxlint-disable-next-line promise/avoid-new -- a timer has no promise form here
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new StageTimeoutError(name));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export const stage = async (
  name: Stage,
  accepts: (message: FrameMessage) => boolean,
  messages: Pick<EventTarget, "addEventListener">,
  signal: AbortSignal,
  ms = pageLimits.stageMs
): Promise<void> => {
  // Aborted when the stage ends, which takes every listener below along.
  const ended = new AbortController();
  try {
    // oxlint-disable-next-line promise/avoid-new -- a message event has no promise form
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new StageTimeoutError(name));
      }, ms);
      ended.signal.addEventListener("abort", () => {
        clearTimeout(timer);
      });
      messages.addEventListener(
        "message",
        (event) => {
          if (isFrameMessage(event) && accepts(event)) {
            resolve();
          }
        },
        { signal: ended.signal }
      );
      const stop = (): void => {
        reject(new Error("The page was stopped."));
      };
      signal.addEventListener("abort", stop, { signal: ended.signal });
      if (signal.aborted) {
        stop();
      }
    });
  } finally {
    ended.abort();
  }
};
