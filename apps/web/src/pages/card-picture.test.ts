// @vitest-environment happy-dom
import { appIdSchema } from "@grasp-os/shared/ids";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { withSessionOn } from "../test-core.ts";
import { takeCardPicture } from "./card-picture.ts";
import type { TakePicture } from "./card-picture.ts";

// An App's card picture taken in the background (card-picture.ts) on a
// fake core: one deadline covers the whole run, so a call that never
// answers, before the picture or after it, never keeps the tab from
// taking the next, and nothing is saved past it; one picture at a time,
// the latest asked for meanwhile next; none while the tab is hidden; and
// none of a workspace left, before its picture started or while it is
// taken.

const stuck = appIdSchema.parse("0190a6b4-0000-7000-8000-000000000001");
const waiting = appIdSchema.parse("0190a6b4-0000-7000-8000-000000000002");
const next = appIdSchema.parse("0190a6b4-0000-7000-8000-000000000003");
const replaced = appIdSchema.parse("0190a6b4-0000-7000-8000-000000000004");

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
 * and whose `setPicture` never answers; what each was asked.
 */
const coreWith = (captureOfStuck: "never" | "build") => {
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
                frameToken: "token",
              };
        },
        pictureSamples: async () => await Promise.resolve({}),
      },
      setPicture: async (app: string) => {
        asked.push(`setPicture ${app}`);
        return await hanging();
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

describe(takeCardPicture, () => {
  afterEach(() => {
    tabShown(true);
    vi.useRealTimers();
  });

  it("gives up a capture that never answers once the deadline passes, then takes the latest asked for meanwhile", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("never");

    takeCardPicture(core, stuck, 1, taken);
    await pass(0);
    takeCardPicture(core, replaced, 1, taken);
    takeCardPicture(core, waiting, 1, taken);
    await pass(60_000);
    takeCardPicture(core, next, 1, taken);
    await pass(0);

    expect(asked).toStrictEqual([
      `capture ${stuck}`,
      `capture ${waiting}`,
      `capture ${next}`,
    ]);
  });

  it("gives up a picture core never takes once the deadline passes, then takes the next", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");

    takeCardPicture(core, stuck, 2, taken);
    await pass(60_000);
    takeCardPicture(core, next, 2, taken);
    await pass(0);

    expect(asked).toStrictEqual([
      `capture ${stuck}`,
      `setPicture ${stuck}`,
      `capture ${next}`,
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

  it("takes none of a workspace left before the browser is idle or while another is taken, takes it when opened again, and takes the one asked for behind a picture left", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("never");

    const leaveBeforeIdle = takeCardPicture(core, next, 5, taken);
    leaveBeforeIdle();
    await pass(0);
    takeCardPicture(core, stuck, 5, taken);
    await pass(0);
    const leaveWhileWaiting = takeCardPicture(core, waiting, 5, taken);
    leaveWhileWaiting();
    await pass(60_000);
    const whileLeft = [...asked];
    takeCardPicture(core, next, 5, taken);
    await pass(0);
    const leaveBeforeIdleWithOneBehind = takeCardPicture(core, next, 6, taken);
    takeCardPicture(core, waiting, 6, taken);
    leaveBeforeIdleWithOneBehind();
    await pass(0);

    expect({ whileLeft, asked }).toStrictEqual({
      whileLeft: [`capture ${stuck}`],
      asked: [`capture ${stuck}`, `capture ${next}`, `capture ${waiting}`],
    });
  });

  it("stops a picture under way when its workspace is left, saving nothing of it, and takes the one asked for behind it at once", async () => {
    vi.useFakeTimers();
    const { core, asked } = coreWith("build");
    // The picture under way: taken only once its workspace is gone.
    const { promise: held, resolve: take } =
      Promise.withResolvers<Uint8Array>();
    let stopped = false;
    const slow: TakePicture = async (_capture, _write, signal) => {
      signal.addEventListener("abort", () => {
        stopped = true;
      });
      return await held;
    };

    const leave = takeCardPicture(core, stuck, 7, slow);
    await pass(0);
    takeCardPicture(core, next, 7, taken);
    leave();
    take(new Uint8Array([0x89]));
    await pass(0);

    expect({ stopped, asked }).toStrictEqual({
      stopped: true,
      asked: [`capture ${stuck}`, `capture ${next}`],
    });
  });
});
