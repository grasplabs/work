import type { CoreConnection } from "../core-connection.ts";

// When an App's card picture is taken (page-picture.ts, loaded only then):
// once a builder has the App's workspace open and its current version has
// no picture (right after they publish, or later for a version that never
// got one), in the background: once the browser is idle, at most one at a
// time, once per version in this tab, only while the tab is shown, and
// never on a connection that asks to save data. Core decides whether there
// is one to take (`AppPreviewApi.capture`). The builder is never kept
// waiting, and never told anything: whatever fails, the card keeps what it
// shows, and a later open tries again, within core's bound for the version.

/** How long a browser without idle callbacks (Safari) waits instead. */
const idleFallbackMs = 3000;

/** Runs `run` once the browser is idle, or a while from now where it can't say. */
const whenIdle = (run: () => void): void => {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(run);
    return;
  }
  setTimeout(run, idleFallbackMs);
};

/** Whether the browser's connection asks to save data. */
const savesData = (): boolean => {
  const connection: unknown = Reflect.get(navigator, "connection");
  return (
    typeof connection === "object" &&
    connection !== null &&
    Reflect.get(connection, "saveData") === true
  );
};

/** Whether a picture is being taken now: one at a time. */
let taking = false;

/** Each App's version asked for in this tab, so each is asked once. */
const asked = new Set<string>();

/**
 * Takes the picture of `app`'s current version `version` once the browser
 * is idle, when core says it has none to show yet.
 */
export const takeCardPicture = (
  core: CoreConnection,
  app: string,
  version: number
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
    void (async () => {
      try {
        const capture = await core.withSession(
          async (session) => await session.apps.preview.capture(app)
        );
        if (capture !== null) {
          const { pictureCard } = await import("./page-picture.ts");
          await pictureCard(core, capture);
        }
      } catch {
        // The card keeps what it shows; a later open tries again.
      } finally {
        taking = false;
      }
    })();
  });
};
