import { pageStyleAttribute } from "@grasp-os/shared/page-frame-names";
import type { AnyRouter } from "@tanstack/react-router";
import type { RpcStub } from "capnweb";

import type { PageBridge, PreviewApplied, PreviewLoad } from "./page-bridge.ts";
import type { PageHooks, PageStart } from "./page-runtime.ts";
/**
 * What runs an App's preview of its draft in its frame: the
 * page runtime (page-runtime.ts) with React Fast Refresh. The preview
 * frame's document loads this in place of the page runtime; published
 * Apps never do, and only the preview kit has it.
 *
 * Refresh must hook into React before React DOM first loads. A bundler
 * may order a module's static imports as it likes, so this imports only
 * the Refresh runtime (preview-refresh.ts), which imports nothing of
 * React, statically, and the page runtime, which imports React DOM,
 * once this has run: by its flat name, which the frame's import map
 * resolves (the compiler puts it in every preview's closure).
 *
 * Once the pages have rendered, it hands the page its receiver of the
 * draft's updates (preview-updates.ts), and tells the page when they
 * rendered nothing at all: a problem the agent hears of, as of an error.
 */
import { commit, discard, refresh } from "./preview-refresh.ts";
import { shown, watch } from "./preview-reveal.ts";
import {
  ModuleNotLoadedError,
  notLoaded,
  previewReceiver,
} from "./preview-updates.ts";

/** The page runtime's module, by its flat name in the kit. */
const pageRuntimeModule = "@grasp-os~runtime~page.js";

/** What the page runtime's module exports, as this calls it. */
interface PageRuntime {
  runPage: (
    port: MessagePort,
    entry: string,
    start: PageStart,
    build: string | undefined,
    hooks?: PageHooks
  ) => Promise<void>;
  reportProblem: (kind: "error" | "rejection", value: unknown) => void;
  routeBy: (router: AnyRouter, module: unknown) => boolean;
}

const isPageRuntime = (module: unknown): module is PageRuntime =>
  typeof module === "object" &&
  module !== null &&
  "runPage" in module &&
  typeof module.runPage === "function" &&
  "reportProblem" in module &&
  typeof module.reportProblem === "function" &&
  "routeBy" in module &&
  typeof module.routeBy === "function";

/** Waits for the next task: what a swap rendered has run its effects. */
const nextTask = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  setTimeout(() => {
    resolve(null);
  }, 0);
  await promise;
};

/**
 * Where `load`'s module is, beside `first`, the address the frame first
 * loaded the route tree's module at: in the same directory, the
 * preview's own on the App's address (core's apps/pages/frame/modules.ts),
 * under its visit from 1 on.
 */
const addressOf = (first: string, { entry, visit }: PreviewLoad): string =>
  new URL(visit === 0 ? `${entry}.js` : `${visit}/${entry}.js`, first).href;

/**
 * The style element the frame's document put the pages' CSS in, which
 * an update's CSS replaces: the one its bootstrap marked
 * (`pageStyleAttribute`), never one a library of the page put first.
 */
export const pageStyle = (): HTMLStyleElement => {
  const found = document.head.querySelector<HTMLStyleElement>(
    `style[${pageStyleAttribute}]`
  );
  if (found !== null) {
    return found;
  }
  const made = document.createElement("style");
  made.setAttribute(pageStyleAttribute, "");
  document.head.append(made);
  return made;
};

/**
 * Answers the one ask on `picturePort` with a picture of the page, or
 * null where it draws none, then closes it.
 */
const answerPicture = (picturePort: MessagePort): void => {
  picturePort.addEventListener(
    "message",
    () => {
      void (async () => {
        try {
          const { takePicture } = await import("./page-picture.ts");
          const picture = await takePicture();
          picturePort.postMessage(picture, [picture.bytes]);
        } catch {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a MessagePort takes no origin
          picturePort.postMessage(null);
        } finally {
          picturePort.close();
        }
      })();
    },
    { once: true }
  );
  picturePort.start();
};

/**
 * Runs the preview's pages as `runPage` runs an App's, registering
 * their components with Refresh once their modules have evaluated, before
 * they first render, and taking the draft's updates once they have
 * rendered, each followed by every live query read again under the
 * draft's new code. With `picturePort`, it answers that port's ask for a
 * picture.
 */
export const runPage = async (
  port: MessagePort,
  entry: string,
  start: PageStart,
  build: string | undefined,
  picturePort?: MessagePort
): Promise<void> => {
  if (picturePort !== undefined) {
    answerPicture(picturePort);
  }
  const pages: unknown = await import(pageRuntimeModule);
  if (!isPageRuntime(pages)) {
    throw new Error("The preview kit has no page runtime.");
  }
  let failures = 0;
  let following = false;
  const rendersNothing = (root: HTMLElement): void => {
    if (root.childNodes.length === 0) {
      pages.reportProblem(
        "error",
        new Error("The page rendered nothing: it returned no content.")
      );
    }
  };
  const follow = (
    page: RpcStub<PageBridge>,
    root: HTMLElement,
    router: AnyRouter,
    again: () => void
  ): void => {
    rendersNothing(root);
    // Its boundary remounts what it shows after an error (as Refresh
    // does): the page has the receiver already.
    if (following) {
      return;
    }
    following = true;
    const receive = previewReceiver({
      evaluate: async (load) => {
        try {
          const evaluated: unknown = await import(addressOf(entry, load));
          return evaluated;
        } catch (error) {
          throw notLoaded(error, new URL("./", entry).href)
            ? new ModuleNotLoadedError("The route tree's module didn't load.", {
                cause: error,
              })
            : error;
        }
      },
      // What the update changes fades in (preview-reveal.ts).
      commit: () => {
        watch();
        commit();
      },
      discard,
      refresh,
      route: (module) => pages.routeBy(router, module),
      renderFailures: () => failures,
      settle: nextTask,
      setCss: (css) => {
        pageStyle().textContent = css;
      },
      report: (value) => {
        pages.reportProblem("error", value);
      },
    });
    void page.refresh(async (load) => {
      // A receiver that throws ends its update's fade too.
      let answer: PreviewApplied = "failed";
      try {
        answer = await receive(load);
      } finally {
        shown(answer);
      }
      if (answer === "applied") {
        rendersNothing(root);
        again();
      }
      return answer;
    });
  };
  await pages.runPage(port, entry, start, build, {
    preview: true,
    ...(picturePort === undefined ? {} : { pictured: true }),
    loaded: commit,
    renderFailed: () => {
      failures += 1;
    },
    mounted: follow,
  });
};
