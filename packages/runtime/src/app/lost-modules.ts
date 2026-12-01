import { pageModuleFailed } from "@grasp-os/shared/page-limits";
import type { AnyRouter } from "@tanstack/react-router";

import { notLoaded } from "./preview-updates.ts";

/**
 * Keeps, for the frame's life, the catch of each `import()` of a route's
 * code the seal split out (core's page-frame.ts `FrameCode.lazy`), under
 * `pageModuleFailed`. The frame loads such a module only once the router
 * goes to its route, and by then it may no longer load: its token
 * expired, the network failed. Its import then stays pending, so `router`
 * keeps the page it shows, never one that failed, and `restart` asks the
 * page to start the frame again on the version current now, at its
 * location (page-runtime.ts, `PageBridge.lost`): at once when a
 * navigation waits for it, otherwise at the next navigation to another
 * path, so a link's preload that failed as the person pointed at it, or
 * the router loading the same page again (a preview's update, a change
 * of its search), changes nothing on its own. Asked once. A module of
 * `directory` (the App's) that loaded and threw goes on as it was, as
 * does anything else.
 */
export const restartOnLostModules = (
  router: AnyRouter,
  directory: string,
  restart: () => void
): void => {
  let lost = false;
  let asked = false;
  const ask = (): void => {
    if (!asked) {
      asked = true;
      restart();
    }
  };
  router.subscribe("onBeforeNavigate", ({ pathChanged }) => {
    if (lost && pathChanged) {
      ask();
    }
  });
  Reflect.set(
    globalThis,
    Symbol.for(pageModuleFailed),
    async (reason: unknown): Promise<never> => {
      if (!notLoaded(reason, directory)) {
        throw reason;
      }
      if (router.state.isLoading) {
        ask();
      } else {
        lost = true;
      }
      // Never settled: what waits on it waits until the frame starts again.
      const { promise } = Promise.withResolvers<never>();
      return await promise;
    }
  );
};
