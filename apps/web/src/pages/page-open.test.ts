import type { PageBridge } from "@grasp-os/runtime/page";
// @vitest-environment happy-dom
import { appIdSchema } from "@grasp-os/shared/ids";
import { portTransport } from "@grasp-os/shared/page-port";
import type { PageBundle, PreviewStartReason } from "@grasp-os/shared/pages";
import {
  pageFrameMounted,
  pageFrameNotLoaded,
  pageFrameReady,
} from "@grasp-os/shared/pages";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "../core-connection.ts";
import { wait } from "../core.ts";
import { coreStandIn } from "../test-core.ts";
import { runPage, runPreview } from "./page-host.ts";
import type { PageState } from "./page-host.ts";

// An App's page, or a preview of its draft, opening in its frame, on a
// stand-in core that records each thing it is asked, in order: core opens
// the build, and the frame's document loads and boots with the port of
// the page's bridge, which its acts come on too. The frame's calls go to
// its App's own address, so the page asks core nothing more for them.

const bundle: PageBundle = {
  app: appIdSchema.parse("notes"),
  name: "Notes",
  version: 1,
  artifact: "artifact",
  frame: { address: "https://app.example", code: "code", key: "key" },
};

/** No decision or link is confirmed here. */
const confirmNothing = async (): Promise<boolean> =>
  await Promise.resolve(false);

/** At the App's `/`, with nothing to confirm leaving. */
const atRoot = {
  location: {
    current: () => "/",
    moved: () => {
      // The page keeps no address here.
    },
    follow: () => {
      // Nothing moves it here.
    },
  },
  leaveGuard: () => {
    // Nothing to confirm.
  },
};

/** The App's name, which shows nowhere here. */
const onOpened = (): void => {
  // Nothing shows it.
};

const stops: (() => void)[] = [];

/**
 * Ada's tab on a stand-in core, with what core was asked, in order, and
 * how each preview's start went, as the page reported it. Each open waits
 * for `opened`, told how many came before it.
 */
const tabOn = (
  opened: (before: number) => Promise<void> = async () => {
    await Promise.resolve();
  }
) => {
  const asked: string[] = [];
  const starts: { why: string; outcome: string }[] = [];
  const session = {
    whoami: async () => await Promise.resolve({ userId: "ada" }),
    apps: {
      preview: {
        open: async () => {
          await opened(asked.length);
          asked.push("apps.preview.open");
          return await Promise.resolve({
            app: bundle.app,
            name: bundle.name,
            artifact: bundle.artifact,
            frame: bundle.frame,
            revision: 1,
          });
        },
        started: async (
          _app: string,
          { why, outcome }: { why: string; outcome: string }
        ) => {
          starts.push({ why, outcome });
          await Promise.resolve();
        },
      },
    },
    pages: {
      open: async () => {
        await opened(asked.length);
        asked.push("pages.open");
        return await Promise.resolve(bundle);
      },
      watchVersion: async () =>
        await Promise.resolve({
          release: async () => {
            await Promise.resolve();
          },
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
  return { core, asked, starts };
};

/**
 * The App's page, or with `preview` its draft's, opened in a frame on
 * `core`, for `why` (the page's start afresh is `unloaded`): its frame,
 * its states, and a way to boot it as a browser's would (its document
 * says it listens, then its page says it mounted), which gives the
 * frame's end of the page's bridge.
 */
const opening = (
  core: CoreConnection,
  preview = false,
  why: PreviewStartReason = "opened"
) => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const handed =
    vi.fn<(message: unknown, origin?: string, ports?: MessagePort[]) => void>();
  // A failed start sends it nowhere: emptied (page-host.ts `fail`).
  const frameWindow = {
    postMessage: handed,
    location: { replace: vi.fn<(to: string) => void>() },
  };
  Object.defineProperty(frame, "contentWindow", { value: frameWindow });
  const states: PageState[] = [];
  const onState = (state: PageState): void => {
    states.push(state);
  };
  stops.push(
    preview
      ? runPreview(
          frame,
          core,
          { app: bundle.app },
          atRoot.location,
          onState,
          onOpened,
          why
        )
      : runPage(
          frame,
          core,
          bundle.app,
          onState,
          onOpened,
          confirmNothing,
          confirmNothing,
          { ...atRoot, afresh: why === "unloaded" }
        )
  );
  // As the browser sends it: from the frame's window, at its App's own
  // address.
  const tell = (data: Record<string, unknown>): void => {
    window.dispatchEvent(
      Object.assign(new Event("message"), {
        data,
        source: frameWindow,
        origin: bundle.frame.address,
      })
    );
  };
  /** The load the page started the frame's document for, once one other than `not`. */
  const loaded = async (not?: string): Promise<string> =>
    await vi.waitFor(() => {
      const load = new URL(
        frame.getAttribute("src") ?? "about:blank",
        document.baseURI
      ).searchParams.get("load");
      expect(load).not.toBeNull();
      expect(load).not.toBe(not);
      return load ?? "";
    });
  /**
   * The frame's document saying it listens, for the load it is of: the
   * start the page then hands it, with its ports.
   */
  const listens = async () => {
    const load = await loaded();
    tell({ type: pageFrameReady, load, supported: true });
    const [start, , ports] = await vi.waitFor(() => {
      const found = handed.mock.calls.find(
        ([message]) =>
          z
            .object({ key: z.string(), load: z.literal(load) })
            .safeParse(message).success
      );
      expect(found).toBeDefined();
      return found ?? [];
    });
    const { artifact, generation } = z
      .object({ artifact: z.string(), generation: z.string() })
      .parse(start);
    return { load, artifact, generation, ports };
  };
  const boot = async (): Promise<{
    bridge: RpcStub<PageBridge>;
    ports: number;
  }> => {
    const { load, artifact, generation, ports } = await listens();
    tell({ type: pageFrameMounted, load, artifact, generation });
    const [bridge] = ports ?? [];
    if (bridge === undefined) {
      throw new Error("The page handed the frame its bridge");
    }
    return {
      bridge: new RpcSession<PageBridge>(portTransport(bridge)).getRemoteMain(),
      ports: ports?.length ?? 0,
    };
  };
  return { frame, states, listens, boot, tell, loaded };
};

describe("an App's page opening", () => {
  afterEach(() => {
    for (const stop of stops.splice(0)) {
      stop();
    }
    document.body.replaceChildren();
  });

  it("opens the build and hands the frame its bridge's port alone, asking core nothing for the frame's calls, a preview's alike", async () => {
    const page = tabOn();
    const app = opening(page.core);
    await vi.waitFor(() => {
      expect(app.frame.getAttribute("src")).not.toBeNull();
    });
    const appBooted = await app.boot();
    const appAt = await appBooted.bridge.location();

    const preview = tabOn();
    const draft = opening(preview.core, true);
    await vi.waitFor(() => {
      expect(draft.frame.getAttribute("src")).not.toBeNull();
    });
    const draftBooted = await draft.boot();
    const draftAt = await draftBooted.bridge.location();

    expect({
      app: { asked: page.asked, ports: appBooted.ports, at: appAt },
      preview: { asked: preview.asked, ports: draftBooted.ports, at: draftAt },
    }).toStrictEqual({
      app: { asked: ["pages.open"], ports: 1, at: "/" },
      preview: { asked: ["apps.preview.open"], ports: 1, at: "/" },
    });
  });
});

describe("a frame that couldn't load a module of its page", () => {
  afterEach(() => {
    for (const stop of stops.splice(0)) {
      stop();
    }
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("tells the page so once, as a preview's frame starts or once a page's runs, and opens nothing more itself", async () => {
    const tab = tabOn();
    const draft = opening(tab.core, true);
    const { load: starting } = await draft.listens();
    draft.tell({ type: pageFrameNotLoaded, load: starting });
    draft.tell({ type: pageFrameNotLoaded, load: starting });
    await vi.waitFor(() => {
      expect(tab.starts).toHaveLength(1);
    });

    const app = opening(tab.core);
    const running = await app.loaded();
    await app.boot();
    await vi.waitFor(() => {
      expect(app.states).toStrictEqual([{ status: "running" }]);
    });
    app.tell({ type: pageFrameNotLoaded, load: running });
    app.tell({ type: pageFrameNotLoaded, load: running });
    await vi.waitFor(() => {
      expect(app.states).toHaveLength(2);
    });

    expect({
      asked: tab.asked,
      preview: { states: draft.states, starts: tab.starts },
      page: app.states,
      loads: [
        draft.frame.getAttribute("src"),
        app.frame.getAttribute("src"),
      ].map((src) =>
        new URL(src ?? "about:blank", document.baseURI).searchParams.get("load")
      ),
    }).toStrictEqual({
      asked: ["apps.preview.open", "pages.open"],
      preview: {
        states: [{ status: "unloaded" }],
        starts: [{ why: "opened", outcome: "unloaded" }],
      },
      page: [{ status: "running" }, { status: "unloaded" }],
      loads: [starting, running],
    });
  });

  it("fails the start afresh that says it again, as a start that failed", async () => {
    const tab = tabOn();
    const app = opening(tab.core, false, "unloaded");
    const { load } = await app.listens();
    app.tell({ type: pageFrameNotLoaded, load });
    await vi.waitFor(() => {
      expect(app.states.at(-1)?.status).toBe("failed");
    });

    expect({
      asked: tab.asked,
      states: app.states,
      emptied: app.frame.getAttribute("src"),
    }).toStrictEqual({
      asked: ["pages.open"],
      states: [{ status: "failed", reason: "unknown" }],
      emptied: null,
    });
  });

  it("runs the build a preview's start afresh waits for, longer than a start's stage may take", async () => {
    vi.useFakeTimers();
    // Core builds the draft again as the frame's file was found gone: the
    // start afresh's open waits for that build.
    const rebuildMs = 30_000;
    const tab = tabOn(async () => {
      await wait(rebuildMs);
    });
    const draft = opening(tab.core, true, "unloaded");
    await vi.advanceTimersByTimeAsync(rebuildMs);
    await draft.boot();
    await vi.waitFor(() => {
      expect(tab.starts).toHaveLength(1);
    });

    expect({ states: draft.states, starts: tab.starts }).toStrictEqual({
      states: [{ status: "running" }],
      starts: [{ why: "unloaded", outcome: "running" }],
    });
  });
});
