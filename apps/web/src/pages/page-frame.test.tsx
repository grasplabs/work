// @vitest-environment happy-dom
import type { PageBridge } from "@grasp-os/runtime/page";
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  appIdSchema,
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { portTransport } from "@grasp-os/shared/page-port";
import {
  pageFrameMounted,
  pageFrameNotLoaded,
  pageFrameReady,
  pageLimits,
} from "@grasp-os/shared/pages";
import type { AppVersionPush, PageBundle } from "@grasp-os/shared/pages";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "../core-connection.ts";
import { coreStandIn } from "../test-core.ts";
import { wordsOf } from "../test-words.ts";
import { PageFrame } from "./page-frame.tsx";

// An App's page, its frame starting afresh by itself once it couldn't
// load a module of its page: through the page's one way of starting a
// frame afresh, the new frame element a new version gets, so what the
// frame before held (its question, its leave guard) goes with it; never
// while the page holds unsaved edits, which a new version waits for too;
// and once a start. The frame is a browser's as far as the page sees it:
// its window answers, and its page speaks over the bridge it was handed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const bundle: PageBundle = {
  app: appIdSchema.parse("notes"),
  name: "Notes",
  version: 1,
  artifact: "artifact",
  frame: { address: "https://app.example", code: "code", key: "key" },
};

/** A decision the App's page answers, which the person confirms first. */
const decision: DecisionView = {
  id: "decision-1",
  workflowResource: {
    id: workflowResourceIdSchema.parse("wr-1"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("invoices"),
  run: runIdSchema.parse("run-1"),
  description: "Pay Globex the 50,000 it asked for?",
  input: { supplier: "Globex", amount: 50_000 },
  status: "open",
  expiresAt: "2026-11-20T09:00:00.000Z",
  revision: "revision-1",
};

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** Whether the page says `text` anywhere. */
const says = (text: string): boolean =>
  document.body.textContent.includes(text);

/** The page's button that says `name`. */
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (element) => wordsOf(element) === name
  );

/**
 * The notes App's page open for Ada on a stand-in core: how many times
 * core opened its build, and core's push of the App's version once the
 * page follows it.
 */
const opened = async () => {
  let opens = 0;
  let reloads = 0;
  const following = Promise.withResolvers<(push: AppVersionPush) => void>();
  const session = {
    whoami: async () => await Promise.resolve({ userId: "ada" }),
    pages: {
      open: async () => {
        opens += 1;
        return await Promise.resolve(bundle);
      },
      watchVersion: async (
        _app: string,
        onVersion: (push: AppVersionPush) => void
      ) => {
        following.resolve(onVersion);
        return await Promise.resolve({
          release: async () => {
            await Promise.resolve();
          },
        });
      },
      reviewDecision: async () =>
        await Promise.resolve({
          state: "open",
          decision,
          response: { approved: true },
        }),
    },
  };
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () => await Promise.resolve(session),
      }).api,
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => Date.now(), visible: () => true },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <PageFrame
        app={bundle.app}
        onReload={() => {
          reloads += 1;
        }}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return {
    opens: () => opens,
    /** How often the page asked what holds it to load the App again. */
    reloads: () => reloads,
    /** Core's push of version `version` of the App, as it goes live. */
    live: async (version: number): Promise<void> => {
      const push = await following.promise;
      await act(async () => {
        push({ type: "current", version, recheck: false });
        await Promise.resolve();
      });
      await settled();
    },
  };
};

/** What each frame element's window was handed, as the page posted it. */
const windows = new WeakMap<
  HTMLIFrameElement,
  ReturnType<
    typeof vi.fn<
      (message: unknown, origin?: string, ports?: MessagePort[]) => void
    >
  >
>();

/**
 * The frame element on the page now, once the page set its document for
 * a load (other than `not`): its window answering as a browser's would,
 * as happy-dom loads no frame's document.
 */
const frameAt = async (not?: string) =>
  await vi.waitFor(() => {
    const frame = document.querySelector("iframe");
    const load =
      frame?.getAttribute("src") === null || frame === null
        ? null
        : new URL(frame.src, document.baseURI).searchParams.get("load");
    expect(load).not.toBeNull();
    expect(load).not.toBe(not);
    if (frame === null || load === null) {
      throw new Error("No frame");
    }
    let handed = windows.get(frame);
    if (handed === undefined) {
      handed =
        vi.fn<
          (message: unknown, origin?: string, ports?: MessagePort[]) => void
        >();
      windows.set(frame, handed);
      Object.defineProperty(frame, "contentWindow", {
        value: {
          postMessage: handed,
          location: { replace: vi.fn<(to: string) => void>() },
        },
      });
    }
    return { frame, load, handed };
  });

/**
 * The frame's document of a load other than `not` saying it listens, and,
 * unless `mounted` is false, its page saying it rendered: its load, its
 * element, its page's end of the bridge, and what its document tells the
 * page from now on.
 */
const started = async ({
  not,
  mounted = true,
}: { not?: string; mounted?: boolean } = {}) => {
  const { frame, load, handed } = await frameAt(not);
  const window_ = frame.contentWindow;
  const tell = async (data: Record<string, unknown>): Promise<void> => {
    await act(async () => {
      // As the browser sends it: from the frame's window, at its App's
      // own address.
      window.dispatchEvent(
        Object.assign(new Event("message"), {
          data,
          source: window_,
          origin: bundle.frame.address,
        })
      );
      await Promise.resolve();
    });
  };
  await tell({ type: pageFrameReady, load, supported: true });
  const [start, , ports] = await vi.waitFor(() => {
    const found = handed.mock.calls.find(
      ([message]) =>
        z.object({ key: z.string(), load: z.literal(load) }).safeParse(message)
          .success
    );
    expect(found).toBeDefined();
    return found ?? [];
  });
  const { artifact, generation } = z
    .object({ artifact: z.string(), generation: z.string() })
    .parse(start);
  if (mounted) {
    await tell({ type: pageFrameMounted, load, artifact, generation });
  }
  await settled();
  const [port] = ports ?? [];
  if (port === undefined) {
    throw new Error("The page handed the frame its bridge");
  }
  const bridge: RpcStub<PageBridge> = new RpcSession<PageBridge>(
    portTransport(port)
  ).getRemoteMain();
  return {
    load,
    /** The generation its start was handed, which its mounted message names. */
    generation,
    frame,
    bridge,
    tell,
    /** Its document saying the browser couldn't load a module of its page. */
    unloaded: async (): Promise<void> => {
      await tell({ type: pageFrameNotLoaded, load });
      await settled();
    },
  };
};

/** How a decision the frame's page asked the person about ended: waiting while it does. */
const asked = (frame: { bridge: RpcStub<PageBridge> }) => {
  const outcome = { now: "waiting" };
  void (async () => {
    try {
      await frame.bridge.decide("run-1", "approve", { ok: 1 });
      outcome.now = "answered";
    } catch {
      outcome.now = "refused";
    }
  })();
  return outcome;
};

describe("an App's page whose frame couldn't load a module of its page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("starts it afresh as a new frame, the question its page asked going with the frame before: the fresh one asks its own", async () => {
    const page = await opened();
    const first = await started();
    const before = asked(first);
    await vi.waitFor(() => {
      expect(says(decision.description)).toBeTruthy();
    });
    await first.unloaded();
    const again = await started({ not: first.load });
    const after = asked(again);
    await vi.waitFor(() => {
      expect(says(decision.description)).toBeTruthy();
    });
    await settled();

    expect({
      opens: page.opens(),
      newFrame: again.frame !== first.frame,
      before: before.now,
      after: after.now,
      dialogs: document.querySelectorAll('[role="dialog"]').length,
    }).toStrictEqual({
      opens: 2,
      newFrame: true,
      before: "refused",
      after: "waiting",
      dialogs: 1,
    });
  });

  it("starts afresh once, when the person switches, while a new version waits for its unsaved edits", async () => {
    const page = await opened();
    const first = await started();
    await first.bridge.leaveGuard(true);
    await settled();
    await page.live(2);
    const asking = says("A new version of this App is ready");
    await first.unloaded();
    const whileAsking = page.opens();
    await act(async () => {
      button("Switch now")?.click();
      await Promise.resolve();
    });
    await started({ not: first.load });

    expect({ asking, whileAsking, opens: page.opens() }).toStrictEqual({
      asking: true,
      whileAsking: 1,
      opens: 2,
    });
  });

  it("keeps the frame holding unsaved edits, as it is, until nothing is left unsaved, then starts it afresh", async () => {
    const page = await opened();
    const first = await started();
    await first.bridge.leaveGuard(true);
    await settled();
    await first.unloaded();
    const whileGuarded = {
      opens: page.opens(),
      same: document.querySelector("iframe") === first.frame,
      emptied: first.frame.getAttribute("src") === null,
      asks: says("A new version of this App is ready"),
    };
    await first.bridge.leaveGuard(false);
    await settled();
    await started({ not: first.load });

    expect({ whileGuarded, opens: page.opens() }).toStrictEqual({
      whileGuarded: { opens: 1, same: true, emptied: false, asks: false },
      opens: 2,
    });
  });

  it("starts it afresh no more than once a start, however often its page says it, and fails the fresh start that says it again as a start that failed, with Try again", async () => {
    const page = await opened();
    const first = await started({ mounted: false });
    await first.unloaded();
    await first.unloaded();
    const again = await started({ not: first.load });
    await again.unloaded();
    await again.unloaded();

    expect({
      opens: page.opens(),
      failed: says("This page couldn't load"),
      retry: button("Try again") !== undefined,
    }).toStrictEqual({ opens: 2, failed: true, retry: true });
  });

  it("keeps showing the fresh start loading when the frame before says it mounted right behind its not-loaded message", async () => {
    const page = await opened();
    const first = await started({ mounted: false });
    await act(async () => {
      // Both queued for the frame before as the page starts afresh.
      await first.tell({ type: pageFrameNotLoaded, load: first.load });
      await first.tell({
        type: pageFrameMounted,
        load: first.load,
        artifact: bundle.artifact,
        generation: first.generation,
      });
    });
    await settled();
    const meanwhile = {
      loading: says("Loading the app"),
      failed: says("This page couldn't load"),
    };
    await started({ not: first.load });

    expect({
      meanwhile,
      opens: page.opens(),
      loading: says("Loading the app"),
    }).toStrictEqual({
      meanwhile: { loading: true, failed: false },
      opens: 2,
      loading: false,
    });
  });

  it("keeps showing the fresh start loading when the start before times out as the page starts afresh", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    const page = await opened();
    const first = await started({ mounted: false });
    await act(async () => {
      await first.tell({ type: pageFrameNotLoaded, load: first.load });
      // The time the frame before had to say it mounted runs out.
      await vi.advanceTimersByTimeAsync(pageLimits.stageMs);
    });
    await settled();
    const meanwhile = {
      loading: says("Loading the app"),
      timedOut: says("This page didn't start"),
    };
    await started({ not: first.load });

    expect({
      meanwhile,
      opens: page.opens(),
      timedOut: says("This page didn't start"),
    }).toStrictEqual({
      meanwhile: { loading: true, timedOut: false },
      opens: 2,
      timedOut: false,
    });
  });

  it("loads nothing again once the person left a page whose new version waits for its edits to be saved", async () => {
    const page = await opened();
    const first = await started();
    await first.bridge.leaveGuard(true);
    await settled();
    await page.live(2);
    await act(async () => {
      button("Save first")?.click();
      await Promise.resolve();
    });
    await act(async () => {
      root?.unmount();
      root = undefined;
      await Promise.resolve();
    });
    await settled();

    expect({ opens: page.opens(), reloads: page.reloads() }).toStrictEqual({
      opens: 1,
      reloads: 0,
    });
  });

  it("opens nothing more once the page is gone as its frame would start afresh", async () => {
    const page = await opened();
    const first = await started();
    await act(async () => {
      void first.tell({ type: pageFrameNotLoaded, load: first.load });
      root?.unmount();
      root = undefined;
      await Promise.resolve();
    });
    await settled();

    expect(page.opens()).toBe(1);
  });
});
