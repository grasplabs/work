import type { CoreConnection } from "../core-connection.ts";

// When an App's card picture is taken (page-picture.ts, loaded only then):
// in the background, once the browser is idle after the preview of the
// draft as it is now ran, at most one at a time, only while the tab is
// shown, and never on a connection that asks to save data. The builder is
// never kept waiting, and never told anything: whatever fails, the card
// keeps what it shows, and the draft's next build tries again.

/** Whether the browser's connection asks to save data. */
const savesData = (): boolean => {
  const connection: unknown = Reflect.get(navigator, "connection");
  return (
    typeof connection === "object" &&
    connection !== null &&
    Reflect.get(connection, "saveData") === true
  );
};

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

/** The picture taking now, if any: one at a time. */
let taking: Promise<void> | undefined;

/** The revision of each App a picture was last asked for, so each is asked once. */
const asked = new Map<string, number>();

/**
 * Takes the picture of `app`'s draft at `revision` once the browser is
 * idle, and hands it to core (`AppsApi.setDraftPicture`): only while the
 * tab is shown, the connection doesn't ask to save data, no other is being
 * taken, and none was asked for that revision. Core answers only for the
 * draft's newest build that passed (`AppPreviewApi.capture`). Whatever
 * fails, the card keeps what it shows: never a word to the builder.
 */
export const takeCardPicture = (
  core: CoreConnection,
  app: string,
  revision: number
): void => {
  if (
    taking !== undefined ||
    asked.get(app) === revision ||
    document.visibilityState !== "visible" ||
    savesData()
  ) {
    return;
  }
  asked.set(app, revision);
  whenIdle(() => {
    if (taking !== undefined || document.visibilityState !== "visible") {
      return;
    }
    taking = (async () => {
      try {
        const { takePicture } = await import("./page-picture.ts");
        const capture = await core.withSession(
          async (session) => await session.apps.preview.capture(app)
        );
        if (capture.revision !== revision) {
          return;
        }
        const bytes = await takePicture(capture);
        if (bytes !== undefined) {
          await core.withSession(
            async (session) =>
              await session.apps.setDraftPicture(app, revision, bytes)
          );
        }
      } catch {
        // The card keeps what it shows; the next build tries again.
      } finally {
        taking = undefined;
      }
    })();
  });
};
