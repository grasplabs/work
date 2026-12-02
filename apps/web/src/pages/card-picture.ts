import type { CoreConnection } from "../core-connection.ts";

// When a builder has the App's workspace open, asks core for its card
// picture (`AppPreviewApi.capture`, null when there is none to take) and
// takes it in the background: once idle, one at a time, once per version
// in this tab, only while the tab shows and never when saving data.

/** How long a browser without idle callbacks (Safari) waits instead. */
const idleFallbackMs = 3000;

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
