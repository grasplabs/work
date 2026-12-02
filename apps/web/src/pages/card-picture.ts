import type { PreviewCapture } from "@grasp-os/shared/app-review";

import type { CoreConnection } from "../core-connection.ts";
import { unlessAborted } from "../core.ts";
import type { WriteSamples } from "./page-picture.ts";

// When a builder has the App's workspace open, asks core for its card
// picture (`AppPreviewApi.capture`, null when there is none to take) and
// takes it in the background: once idle, one at a time, once per version
// in this tab, only while the tab shows and never when saving data.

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

let taking = false;

/** Each App's version asked for in this tab. */
const asked = new Set<string>();

/** Asks core for `app`'s capture, takes its picture and hands it over. */
const cardPicture = async (
  core: Core,
  app: string,
  take: TakePicture,
  signal: AbortSignal
): Promise<void> => {
  const capture = await core.withSession(
    async (session) => await session.apps.preview.capture(app)
  );
  if (capture === null) {
    return;
  }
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
          )
      ),
    signal
  );
  if (bytes !== undefined) {
    await core.withSession(
      async (session) => await session.apps.setPicture(app, version, bytes)
    );
  }
};

export const takeCardPicture = (
  core: Core,
  app: string,
  version: number,
  take: TakePicture = takeLoaded
): void => {
  const key = `${app}:${String(version)}`;
  if (
    taking ||
    asked.has(key) ||
    document.visibilityState !== "visible" ||
    savesData()
  ) {
    return;
  }
  asked.add(key);
  taking = true;
  whenIdle(() => {
    const stopped = new AbortController();
    const timer = setTimeout(() => {
      stopped.abort();
    }, pictureMs);
    void (async () => {
      try {
        await unlessAborted(
          cardPicture(core, app, take, stopped.signal),
          stopped.signal
        );
      } catch {
        // The card keeps what it shows; a later open tries again.
      } finally {
        clearTimeout(timer);
        stopped.abort();
        taking = false;
      }
    })();
  });
};
