import { pageModuleFailed } from "@grasp-os/shared/page-limits";
import type { AnyRouter } from "@tanstack/react-router";

import { notLoaded } from "./preview-updates.ts";

/**
 * Keeps, for the frame's life, what core hands each `import()` of one of
 * the App's modules as its catch (core's page-frame.ts `servedModule`),
 * under `pageModuleFailed`. A module only an `import()` reaches, which
 * the frame loads only then (a route's page, say), may no longer load:
 * its token expired, the network failed. Its import then stays pending,
 * so `router` keeps the page it shows, never one that failed, and
 * `restart` asks the page to start the frame again on the version current
 * now, at its location (page-runtime.ts, `PageBridge.lost`): at once when
 * a navigation waits for it, otherwise at the next navigation, so a
 * link's preload that failed as the person pointed at it changes nothing
 * on its own. Asked once. A module of `directory` (the App's) that loaded
 * and threw goes on as it was, as does anything else.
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
  router.subscribe("onBeforeNavigate", () => {
    if (lost) {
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
