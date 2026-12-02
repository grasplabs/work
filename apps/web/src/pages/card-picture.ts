import type { PreviewCapture } from "@grasp-os/shared/app-review";

import type { CoreConnection } from "../core-connection.ts";
import { unlessAborted } from "../core.ts";
import type { WriteSamples } from "./page-picture.ts";

// When a builder has the App's workspace open, asks core for its card
// picture (`AppPreviewApi.capture`, null when there is none to take) and
// takes it in the background: once idle, one at a time (the latest asked
// for meanwhile runs next), once per version in this tab, only while the
// tab shows and never when saving data.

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

const whenIdle = (run: () => void): void => {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run);
    return;
  }
  setTimeout(run, idleFallbackMs);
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

/** Under one deadline: no picture past it. */
const withinDeadline = async (picture: Asked): Promise<void> => {
  const stopped = new AbortController();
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
  }
};

/** Takes `picture` once the browser is idle, then the one waiting. */
const run = (picture: Asked): void => {
  taking = true;
  whenIdle(() => {
    void (async () => {
      if (mayTake() && !asked.has(keyOf(picture))) {
        asked.add(keyOf(picture));
        await withinDeadline(picture);
      }
      taking = false;
      const next = waiting;
      waiting = undefined;
      if (next !== undefined && mayTake() && !asked.has(keyOf(next))) {
        run(next);
      }
    })();
  });
};

export const takeCardPicture = (
  core: Core,
  app: string,
  version: number,
  take: TakePicture = takeLoaded
): void => {
  const picture: Asked = { core, app, version, take };
  if (asked.has(keyOf(picture)) || !mayTake()) {
    return;
  }
  if (taking) {
    waiting = picture;
    return;
  }
  run(picture);
};
