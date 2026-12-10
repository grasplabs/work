// @vitest-environment happy-dom
import { appIdSchema } from "@grasp-os/shared/ids";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { withSessionOn } from "../test-core.ts";
import { takeCardPicture } from "./card-picture.ts";
import type { TakePicture } from "./card-picture.ts";

// An App's card picture taken in the background (card-picture.ts) on a
// fake core: one deadline covers the whole run, so a call that never
// answers, before the picture or after it, never keeps the tab from
// taking the next, and nothing is saved past it; none while the tab is
// hidden; a workspace left stops its picture, started or not, and the
// next open of the App takes it; and a version is asked about again until
// its picture is saved.

// What the picture's own code imports, loaded cold once: fetched while this
// file loads, outside any test's time. Its own file, small, stays for the
// test that leaves while it loads.
await Promise.all([
  import("@grasp-os/shared/app-review"),
  import("@grasp-os/shared/apps"),
  import("@grasp-os/shared/functions"),
  import("@grasp-os/shared/pages"),
  import("../core.ts"),
  import("./frame-start.ts"),
  import("./page-bridge.ts"),
  import("./page-links.ts"),
]);

const stuck = appIdSchema.parse("0190a6b4-0000-7000-8000-000000000001");
const next = appIdSchema.parse("0190a6b4-0000-7000-8000-000000000003");

/** A call that never answers: a hanging connection. */
const hanging = async (): Promise<never> =>
  await Promise.withResolvers<never>().promise;

/** A picture taken at once. */
const taken: TakePicture = async () =>
  await Promise.resolve(new Uint8Array([0x89]));

/** A picture taken only after the deadline, whatever its signal says. */
const tooLate: TakePicture = async () => {
  const { promise, resolve } = Promise.withResolvers<Uint8Array>();
  setTimeout(() => {
    resolve(new Uint8Array([0x89]));
  }, 70_000);
  return await promise;
};

/**
 * A fake core whose capture of `stuck` never answers, or answers a build,
 * as `captureOfStuck` says, whose other captures find nothing to take,
 * and whose `setPicture` never answers, or saves when `saves`; what each
 * was asked.
 */
const coreWith = (
  captureOfStuck: "never" | "build",
  { saves = false } = {}
) => {
  const asked: string[] = [];
  const session = {
    apps: {
      preview: {
        capture: async (app: string) => {
          asked.push(`capture ${app}`);
          if (app !== stuck) {
            return await Promise.resolve(null);
          }
          return captureOfStuck === "never"
            ? await hanging()
            : {
                app: stuck,
                version: 2,
                artifact: "build",
                frame: {
                  address: "https://app.example",
                  code: "code",
                  key: "key",
                },
              };
        },
        pictureSamples: async () => await Promise.resolve({}),
      },
      setPicture: async (app: string) => {
        asked.push(`setPicture ${app}`);
        return saves ? await Promise.resolve(null) : await hanging();
      },
    },
  };
  // SAFETY: the run reaches only the calls `session` has.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  const withSession = withSessionOn(session) as unknown as Parameters<
    typeof takeCardPicture
  >[0]["withSession"];
  return { core: { withSession }, asked };
};

/** Lets the idle wait and then `ms` more pass. */
const pass = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(3000 + ms);
};

/** Shows or hides the tab. */
const tabShown = (shown: boolean): void => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (shown ? "visible" : "hidden"),
  });
};

/** A picture that waits for `take` to be called, and says whether its signal stopped it. */
const heldPicture = () => {
  const { promise, resolve } = Promise.withResolvers<Uint8Array>();
  const seen = { stopped: false };
  const take: TakePicture = async (_capture, _write, signal) => {
    signal.addEventListener("abort", () => {
      seen.stopped = true;
    });
    return await promise;
  };
  return {
    take,
    seen,
    taken: () => {
      resolve(new Uint8Array([0x89]));
    },
  };
};

describe(takeCardPicture, () => {
  afterEach(() => {
    tabShown(true);
    vi.useRealTimers();
  });

  it("gives up a capture that never answers once the deadline passes, and asks again at the App's next open", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("never");

    takeCardPicture(core, stuck, 1, taken);
    await pass(60_000);
    takeCardPicture(core, stuck, 1, taken);
    await pass(0);

    expect(asked).toStrictEqual([`capture ${stuck}`, `capture ${stuck}`]);
  });

  it("gives up a picture core never takes once the deadline passes, and takes it again at the App's next open", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    takeCardPicture(core, stuck, 2, taken);
    await pass(60_000);
    takeCardPicture(core, stuck, 2, taken);
    await pass(0);

    expect(asked).toStrictEqual([
      `capture ${stuck}`,
      `setPicture ${stuck}`,
      `capture ${stuck}`,
      `setPicture ${stuck}`,
    ]);
  });

  it("saves nothing once the deadline has passed", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    takeCardPicture(core, stuck, 3, tooLate);
    await pass(80_000);

    expect(asked).toStrictEqual([`capture ${stuck}`]);
  });

  it("takes none while the tab is hidden, even when it hides during the idle wait, and takes it when opened again", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    takeCardPicture(core, next, 4, taken);
    tabShown(false);
    await pass(0);
    const whileHidden = [...asked];
    tabShown(true);
    takeCardPicture(core, next, 4, taken);
    await pass(0);

    expect({ whileHidden, asked }).toStrictEqual({
      whileHidden: [],
      asked: [`capture ${next}`],
    });
  });

  it("takes none of a workspace left before the browser is idle, and takes it when opened again", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    const leave = takeCardPicture(core, next, 5, taken);
    leave();
    await pass(0);
    const whileLeft = [...asked];
    takeCardPicture(core, next, 5, taken);
    await pass(0);

    expect({ whileLeft, asked }).toStrictEqual({
      whileLeft: [],
      asked: [`capture ${next}`],
    });
  });

  it("stops a picture under way when its workspace is left, saving nothing of it, and takes it when the App is opened again, at once or later", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");
    const atOnce = heldPicture();
    const later = heldPicture();

    // Left, then opened again, as React cleans up before it sets up.
    const leave = takeCardPicture(core, stuck, 6, atOnce.take);
    await pass(0);
    leave();
    takeCardPicture(core, stuck, 6, taken);
    atOnce.taken();
    await pass(0);
    const leaveLater = takeCardPicture(core, stuck, 7, later.take);
    await pass(0);
    leaveLater();
    later.taken();
    await pass(0);
    takeCardPicture(core, stuck, 7, taken);
    await pass(0);

    expect({
      stopped: [atOnce.seen.stopped, later.seen.stopped],
      asked,
    }).toStrictEqual({
      stopped: [true, true],
      asked: [
        `capture ${stuck}`,
        `capture ${stuck}`,
        `setPicture ${stuck}`,
        `capture ${stuck}`,
        `capture ${stuck}`,
        `setPicture ${stuck}`,
      ],
    });
  });

  it("takes a version's picture once for a builder who stays, asks nothing at the next open of it, and takes the next version's", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build", { saves: true });

    takeCardPicture(core, stuck, 8, taken);
    await pass(0);
    takeCardPicture(core, stuck, 8, taken);
    await pass(0);
    const sameVersion = [...asked];
    takeCardPicture(core, stuck, 9, taken);
    await pass(0);

    expect({ sameVersion, asked }).toStrictEqual({
      sameVersion: [`capture ${stuck}`, `setPicture ${stuck}`],
      asked: [
        `capture ${stuck}`,
        `setPicture ${stuck}`,
        `capture ${stuck}`,
        `setPicture ${stuck}`,
      ],
    });
  });

  it("asks nothing more of a version that had no picture to take", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    takeCardPicture(core, next, 8, taken);
    await pass(0);
    takeCardPicture(core, next, 8, taken);
    await pass(0);

    expect(asked).toStrictEqual([`capture ${next}`]);
  });

  it("makes no frame for a workspace left while the picture's code still loads", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    // Every frame put on the page from here on.
    let frames = 0;
    const watching = new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const node of addedNodes) {
          if (node.nodeName === "IFRAME") {
            frames += 1;
          }
        }
      }
    });
    watching.observe(document, { childList: true, subtree: true });

    // The picture's own code, loaded only once its capture is answered.
    const leave = takeCardPicture(core, stuck, 10);
    await pass(0);
    leave();
    await import("./page-picture.ts");
    await pass(1000);
    watching.disconnect();

    expect({ frames, asked }).toStrictEqual({
      frames: 0,
      asked: [`capture ${stuck}`],
    });
  });
});
