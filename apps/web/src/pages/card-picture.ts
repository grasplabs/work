import type { PreviewCapture } from "@grasp-os/shared/app-review";

import type { CoreConnection } from "../core-connection.ts";
import { unlessAborted } from "../core.ts";
import type { WriteSamples } from "./page-picture.ts";

// When a builder has the App's workspace open, asks core for its card
// picture (`AppPreviewApi.capture`, null when there is none to take) and
// takes it in the background: once idle, one at a time (the latest asked
// for meanwhile runs next), once per version in this tab, only while the
// tab shows and never when saving data. Leaving the workspace drops its
// picture, started or not: nothing of it runs on once the workspace is
// gone, and the picture asked for next starts at once.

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

let taking = false;

/** The picture waiting for the browser to be idle, and how to stop the wait. */
let idling: { readonly picture: Asked; readonly stop: () => void } | undefined;

/** The picture being taken, and how to stop it. */
let current:
  | { readonly picture: Asked; readonly stop: AbortController }
  | undefined;

/** The latest picture asked for while another was being taken: run next. */
let waiting: Asked | undefined;

/** Each App's version taken in this tab. */
const asked = new Set<string>();

const keyOf = ({ app, version }: Asked): string => `${app}:${String(version)}`;

/**
 * Asks core for `app`'s capture, takes its picture and hands it over,
 * each step only while `signal` allows. A save already sent can't be
 * called back once the deadline passes; core keeps a version's first
 * picture only (written while it has none), so a late one is still right.
 */
const cardPicture = async (
  { core, app, take }: Asked,
  signal: AbortSignal
): Promise<void> => {
  const capture = await core.withSession(
    async (session) => await session.apps.preview.capture(app),
    signal
  );
  if (capture === null) {
    return;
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
  if (bytes !== undefined) {
    await core.withSession(
      async (session) => await session.apps.setPicture(app, version, bytes),
      signal
    );
  }
};

/** Under one deadline, or until its workspace is left: no picture past either. */
const withinDeadline = async (picture: Asked): Promise<void> => {
  const stopped = new AbortController();
  current = { picture, stop: stopped };
  const timer = setTimeout(() => {
    stopped.abort();
  }, pictureMs);
  try {
    await unlessAborted(cardPicture(picture, stopped.signal), stopped.signal);
  } catch {
    // The card keeps what it shows; a later open tries again.
  } finally {
    clearTimeout(timer);
    stopped.abort();
    current = undefined;
  }
};

/** Done with one picture: the one waiting, if it may be taken. */
const nextToTake = (): Asked | undefined => {
  taking = false;
  const next = waiting;
  waiting = undefined;
  return next !== undefined && mayTake() && !asked.has(keyOf(next))
    ? next
    : undefined;
};

/** Takes `picture` once the browser is idle, then the one waiting. */
const run = (picture: Asked): void => {
  taking = true;
  const stop = whenIdle(() => {
    idling = undefined;
    void (async () => {
      if (mayTake() && !asked.has(keyOf(picture))) {
        asked.add(keyOf(picture));
        await withinDeadline(picture);
      }
      const next = nextToTake();
      if (next !== undefined) {
        run(next);
      }
    })();
  });
  idling = { picture, stop };
};

/**
 * Leaves a picture: dropped while it waits its turn or for the browser to
 * be idle, and stopped while it is taken, which then goes on to the next.
 */
const left = (picture: Asked): void => {
  if (waiting === picture) {
    waiting = undefined;
    return;
  }
  if (current?.picture === picture) {
    current.stop.abort();
    return;
  }
  if (idling?.picture !== picture) {
    return;
  }
  idling.stop();
  idling = undefined;
  const next = nextToTake();
  if (next !== undefined) {
    run(next);
  }
};

/**
 * Asks for `app`'s card picture of `version`; call what it returns when
 * the workspace goes away, to drop the picture, or stop it if it started.
 */
export const takeCardPicture = (
  core: Core,
  app: string,
  version: number,
  take: TakePicture = takeLoaded
): (() => void) => {
  const picture: Asked = { core, app, version, take };
  if (!asked.has(keyOf(picture)) && mayTake()) {
    if (taking) {
      waiting = picture;
    } else {
      run(picture);
    }
  }
  return () => {
    left(picture);
  };
};
