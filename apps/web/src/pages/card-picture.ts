import type { PreviewCapture } from "@grasp-os/shared/app-review";

import type { CoreConnection } from "../core-connection.ts";
import { unlessAborted } from "../core.ts";
import type { WriteSamples } from "./page-picture.ts";

// When a builder has the App's workspace open, asks core for its card
// picture (`AppPreviewApi.capture`, null when there is none to take) and
// takes it in the background, once the browser is idle, only while the
// tab shows and never when saving data. The picture belongs to the
// workspace that asked: leaving it stops the picture, started or not, and
// nothing of it runs on. A tab shows one workspace at a time; one asked
// for while another's picture still runs stops that one. A version whose
// picture was saved, or that had none to take, isn't asked about again in
// this tab; one stopped or failed is, at the next open.

/** How long a browser without idle callbacks (Safari) waits instead. */
const idleFallbackMs = 3000;

/** The whole run, from asking core to handing it the picture: past it, no picture. */
const pictureMs = 60_000;

type Core = Pick<CoreConnection, "withSession">;

/** Takes the picture of a capture, its reads answered by `write`, until `signal` stops it. */
export type TakePicture = (
  capture: PreviewCapture,
  write: WriteSamples,
  signal: AbortSignal
) => Promise<Uint8Array | undefined>;

/** page-picture.ts's, loaded only when a picture is taken. */
const takeLoaded: TakePicture = async (capture, write, signal) => {
  const { takePicture } = await import("./page-picture.ts");
  // Left while it loaded: it makes no frame, and answers at once.
  return await takePicture(capture, write, signal);
};

/** Runs `run` once the browser is idle; what it returns stops the wait. */
const whenIdle = (run: () => void): (() => void) => {
  if (typeof window.requestIdleCallback === "function") {
    const idle = window.requestIdleCallback(run);
    return () => {
      window.cancelIdleCallback(idle);
    };
  }
  const timer = setTimeout(run, idleFallbackMs);
  return () => {
    clearTimeout(timer);
  };
};

const savesData = (): boolean => {
  const connection: unknown = Reflect.get(navigator, "connection");
  return (
    typeof connection === "object" &&
    connection !== null &&
    Reflect.get(connection, "saveData") === true
  );
};

/** Whether a picture may be taken now: the tab shows, and doesn't save data. */
const mayTake = (): boolean =>
  document.visibilityState === "visible" && !savesData();

/** A picture asked for. */
interface Asked {
  readonly core: Core;
  readonly app: string;
  readonly version: number;
  readonly take: TakePicture;
}

/** Each App's version whose picture was saved, or had none to take, in this tab. */
const done = new Set<string>();

/** Stops the picture asked for last, while it runs. */
let active: (() => void) | undefined;

const keyOf = ({ app, version }: Asked): string => `${app}:${String(version)}`;

/**
 * Asks core for `app`'s capture, takes its picture and hands it over,
 * each step only while `signal` allows: whether its version now has its
 * picture, or had none to take. A save already sent can't be called back
 * once the signal stops; core keeps a version's first picture only
 * (written while it has none), so a late one is still right.
 */
const cardPicture = async (
  { core, app, take }: Asked,
  signal: AbortSignal
): Promise<boolean> => {
  const capture = await core.withSession(
    async (session) => await session.apps.preview.capture(app),
    signal
  );
  if (capture === null) {
    return true;
  }
  signal.throwIfAborted();
  const { version } = capture;
  const language = document.documentElement.lang;
  const bytes = await take(
    capture,
    async (names) =>
      await core.withSession(
        async (session) =>
          await session.apps.preview.pictureSamples(
            app,
            version,
            names,
            language
          ),
        signal
      ),
    signal
  );
  signal.throwIfAborted();
  if (bytes === undefined) {
    return false;
  }
  await core.withSession(
    async (session) => await session.apps.setPicture(app, version, bytes),
    signal
  );
  return true;
};

/** Takes `picture` until `signal` stops it or its deadline passes. */
const taken = async (picture: Asked, signal: AbortSignal): Promise<void> => {
  const stopped = new AbortController();
  const timer = setTimeout(() => {
    stopped.abort();
  }, pictureMs);
  const either = AbortSignal.any([signal, stopped.signal]);
  try {
    if (
      !either.aborted &&
      mayTake() &&
      (await unlessAborted(cardPicture(picture, either), either))
    ) {
      done.add(keyOf(picture));
    }
  } catch {
    // The card keeps what it shows; a later open tries again.
  } finally {
    clearTimeout(timer);
    stopped.abort();
  }
};

/**
 * Asks for `app`'s card picture of `version`; call what it returns when
 * the workspace goes away, to stop the picture, started or not.
 */
export const takeCardPicture = (
  core: Core,
  app: string,
  version: number,
  take: TakePicture = takeLoaded
): (() => void) => {
  active?.();
  const picture: Asked = { core, app, version, take };
  if (done.has(keyOf(picture)) || !mayTake()) {
    return () => {
      // Nothing was asked for.
    };
  }
  const left = new AbortController();
  const stop = (): void => {
    left.abort();
    if (active === stop) {
      active = undefined;
    }
  };
  const stopIdle = whenIdle(() => {
    void (async () => {
      await taken(picture, left.signal);
      if (active === stop) {
        active = undefined;
      }
    })();
  });
  left.signal.addEventListener("abort", stopIdle, { once: true });
  active = stop;
  return stop;
};
