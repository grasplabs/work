import { pageFrameMessage, pageOpenPath } from "@grasp-os/shared/pages";
import type { PageFrameOpen } from "@grasp-os/shared/pages";

import { rememberAppAddress } from "./app-addresses.ts";
import {
  isMounted,
  isNoCookie,
  isNotEntered,
  readyOf,
  stage,
} from "./frame-stages.ts";
import type { ExpectedStart } from "./frame-stages.ts";

// Starts a frame on a build core opened, for an App's page (page-host.ts)
// and its card picture (page-picture.ts).

/** The build a frame loads: core's word for it, and where it opens it once. */
export interface FrameBuild {
  artifact: string;
  frame: PageFrameOpen;
}

/** What the start tells its caller along the way. */
export interface FrameStartSteps {
  /** The frame's ports, made once it said it listens: handed with the start. */
  ports: (expected: ExpectedStart) => MessagePort[];
  /** The frame said it listens, for the load its document is for. */
  ready?: (load: string) => void;
  /** The start was handed to the frame. */
  posted?: () => void;
}

/** How a frame started. */
export type FrameStarted =
  | "mounted"
  | "unsupported"
  | "no-cookie"
  | "not-entered"
  | "stopped";

/**
 * Starts `frame` on `build`, at its App's own address: `mounted` once its
 * page has rendered, `unsupported` where its browser can't run a page
 * (core's apps/pages/frame/document.ts), `no-cookie` where it keeps no cookie
 * of the App's address (@grasp-os/runtime's page-runtime.ts), `not-entered`
 * where the address didn't let it in (core's apps/pages/address-route.ts),
 * `stopped` once `signal` stopped it on the way. A stage past its time
 * rejects with `StageTimeoutError`. The address is remembered for sign-out
 * (app-addresses.ts) before the frame loads it.
 */
export const startFrame = async (
  frame: HTMLIFrameElement,
  build: FrameBuild,
  signal: AbortSignal,
  { ports, ready, posted }: FrameStartSteps
): Promise<FrameStarted> => {
  // Made up here for this start, and read back from the frame only to
  // compare: which load of the frame, and which start of it.
  const load = crypto.randomUUID();
  const generation = crypto.randomUUID();
  const { address, code, key } = build.frame;
  const frameWindow = (): unknown => frame.contentWindow;
  // Whether the frame's browser enforces what keeps a page from making a
  // document of its own (core's apps/pages/frame/document.ts).
  let supported = true;
  const listening = stage(
    "ready",
    (message) => {
      const said = readyOf(message, frameWindow, address, load);
      supported = said?.supported ?? supported;
      return said !== undefined;
    },
    window,
    signal
  );
  rememberAppAddress(address);
  // Only now: the page listens before the frame can say it's ready.
  frame.src = `${address}${pageOpenPath}?${new URLSearchParams({
    code,
    load,
    // The page's language, which the kit's helpers in the frame speak.
    lang: document.documentElement.lang,
  })}`;
  await listening;
  ready?.(load);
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
  let failed: "no-cookie" | "not-entered" | undefined;
  const mounted = stage(
    "mounted",
    (message) => {
      if (isNoCookie(message, frameWindow, address, load)) {
        failed = "no-cookie";
      } else if (isNotEntered(message, frameWindow, address, load)) {
        failed = "not-entered";
      }
      return (
        failed !== undefined ||
        isMounted(message, frameWindow, address, expected)
      );
    },
    window,
    signal
  );
  // To the App's address alone: a frame sent elsewhere gets nothing, the
  // key it enters the address with least of all (core's
  // apps/pages/address-route.ts).
  frame.contentWindow?.postMessage(
    { type: pageFrameMessage, ...expected, key },
    address,
    handed
  );
  posted?.();
  // Running only once the page has rendered, never because its frame was
  // started.
  await mounted;
  if (signal.aborted) {
    return "stopped";
  }
  return failed ?? "mounted";
};
