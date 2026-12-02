import { pageFrameMessage, pageFramePath } from "@grasp-os/shared/pages";

import { isMounted, readyOf, stage } from "./frame-stages.ts";
import type { ExpectedStart } from "./frame-stages.ts";

// How the page starts a frame on a build core opened, the same for an App's
// page (page-host.ts) as for its card's picture (page-picture.ts): it loads
// the build's document with a load of its own, waits for the frame to say
// it listens, hands it the start and its ports, and waits for the page to
// say it mounted, each stage within its time (frame-stages.ts).

/** The build a frame loads: core's word for it, and the token that lets it. */
export interface FrameBuild {
  artifact: string;
  frameToken: string;
}

/** What the start tells its caller along the way. */
export interface FrameStartSteps {
  /** The frame's ports, made once it said it listens: handed with the start. */
  ports: (expected: ExpectedStart) => MessagePort[];
  /** The frame said it listens. */
  ready?: () => void;
  /** The start was handed to the frame. */
  posted?: () => void;
}

/**
 * Starts `frame` on `build`: `mounted` once its page has rendered,
 * `unsupported` where its browser can't run a page (core's page-frame.ts),
 * `stopped` once `signal` stopped it on the way. A stage past its time
 * rejects with `StageTimeoutError`.
 */
export const startFrame = async (
  frame: HTMLIFrameElement,
  build: FrameBuild,
  signal: AbortSignal,
  { ports, ready, posted }: FrameStartSteps
): Promise<"mounted" | "unsupported" | "stopped"> => {
  // Made up here for this start, and read back from the frame only to
  // compare: which load of the frame, and which start of it.
  const load = crypto.randomUUID();
  const generation = crypto.randomUUID();
  const frameWindow = (): unknown => frame.contentWindow;
  // Whether the frame's browser enforces what keeps a page from making a
  // document of its own (core's page-frame.ts).
  let supported = true;
  const listening = stage(
    "ready",
    (message) => {
      const said = readyOf(message, frameWindow, load);
      supported = said?.supported ?? supported;
      return said !== undefined;
    },
    window,
    signal
  );
  // Only now: the page listens before the frame can say it's ready.
  frame.src = `${pageFramePath}?${new URLSearchParams({
    load,
    artifact: build.artifact,
    token: build.frameToken,
    // The page's language, which the kit's helpers in the frame speak.
    lang: document.documentElement.lang,
  })}`;
  await listening;
  ready?.();
  if (signal.aborted) {
    return "stopped";
  }
  if (!supported) {
    return "unsupported";
  }
  const expected: ExpectedStart = {
    load,
    artifact: build.artifact,
    generation,
  };
  const handed = ports(expected);
  const mounted = stage(
    "mounted",
    (message) => isMounted(message, frameWindow, expected),
    window,
    signal
  );
  frame.contentWindow?.postMessage(
    { type: pageFrameMessage, ...expected },
    "*",
    handed
  );
  posted?.();
  // Running only once the page has rendered, never because its frame was
  // started.
  await mounted;
  return signal.aborted ? "stopped" : "mounted";
};
