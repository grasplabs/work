import type { PageBridge } from "@grasp-os/runtime/page";
// @vitest-environment happy-dom
import { appIdSchema } from "@grasp-os/shared/ids";
import { portTransport } from "@grasp-os/shared/page-port";
import type { AppVersionPush, PageBundle } from "@grasp-os/shared/pages";
import { pageFrameMounted, pageFrameReady } from "@grasp-os/shared/pages";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "../core/core-connection.ts";
import { coreStandIn } from "../testing/test-core.ts";
import { runPage } from "./page-host.ts";
import type { PageState } from "./page-state.ts";
import { runPreview } from "./preview-host.ts";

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
 * core's push of the App's version once a frame follows it.
 */
const tabOn = () => {
  const asked: string[] = [];
  const following = Promise.withResolvers<(push: AppVersionPush) => void>();
  const session = {
    whoami: async () => await Promise.resolve({ userId: "ada" }),
    apps: {
      preview: {
        open: async () => {
          asked.push("apps.preview.open");
          return await Promise.resolve({
            app: bundle.app,
            name: bundle.name,
            artifact: bundle.artifact,
            frame: bundle.frame,
            revision: 1,
            refresh: {
              revision: 1,
              entry: "desk-1",
              modules: { "desk-1": 10 },
              css: "",
              kit: [],
              kitOpened: 0,
              packages: {},
              pages: ["/"],
            },
          });
        },
        started: async () => {
          await Promise.resolve();
        },
      },
    },
    pages: {
      open: async () => {
        asked.push("pages.open");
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
  return { core, asked, pushVersion: following.promise };
};

/**
 * The App's page, or with `preview` its draft's, opened in a frame on
 * `core`: its frame, its states, and a way to boot it as a browser's would
 * (its document says it listens, then its page says it mounted), which
 * gives the frame's end of the page's bridge.
 */
const opening = (core: CoreConnection, preview = false) => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const handed =
    vi.fn<(message: unknown, origin?: string, ports?: MessagePort[]) => void>();
  // Where the page sends the frame's document once it stops it.
  const unloaded = vi.fn<(href: string) => void>();
  const frameWindow = { postMessage: handed, location: { replace: unloaded } };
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
          "opened",
          { latest: 1, built: undefined, listener: undefined }
        )
      : runPage(
          frame,
          core,
          bundle.app,
          onState,
          onOpened,
          confirmNothing,
          confirmNothing,
          atRoot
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
  /** The frame's document says it listens: the page hands it its bridge, before its page ran. */
  const ready = async () => {
    const load =
      new URL(frame.src, document.baseURI).searchParams.get("load") ?? "";
    tell({ type: pageFrameReady, load, supported: true });
    await vi.waitFor(() => {
      expect(handed.mock.calls.length).toBeGreaterThan(0);
    });
    const [start, , ports] = handed.mock.calls[0] ?? [];
    const [bridge] = ports ?? [];
    if (bridge === undefined) {
      throw new Error("The page handed the frame its bridge");
    }
    return {
      load,
      start,
      port: bridge,
      bridge: new RpcSession<PageBridge>(portTransport(bridge)).getRemoteMain(),
      ports: ports?.length ?? 0,
    };
  };
  const boot = async (): Promise<{
    port: MessagePort;
    bridge: RpcStub<PageBridge>;
    ports: number;
  }> => {
    const { load, start, port, bridge, ports } = await ready();
    const { artifact, generation } = z
      .object({ artifact: z.string(), generation: z.string() })
      .parse(start);
    tell({ type: pageFrameMounted, load, artifact, generation });
    return { port, bridge, ports };
  };
  return { frame, states, unloaded, ready, boot };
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

  it("empties a preview's frame once its builder loses the App, before its page ran: the App's version refused them", async () => {
    const tab = tabOn();
    const draft = opening(tab.core, true);
    await vi.waitFor(() => {
      expect(draft.frame.getAttribute("src")).not.toBeNull();
    });
    await draft.ready();
    const pushVersion = await tab.pushVersion;
    pushVersion({
      type: "refused",
      error: { code: "role.forbidden", message: "Refused." },
    });
    expect({
      states: draft.states,
      src: draft.frame.getAttribute("src"),
      unloaded: draft.unloaded.mock.calls,
    }).toStrictEqual({
      states: [{ status: "failed", reason: "forbidden" }],
      src: null,
      unloaded: [["about:blank"]],
    });
  });

  it("empties a preview's frame once core refused its call at the draft's address, before its page ran", async () => {
    const tab = tabOn();
    const draft = opening(tab.core, true);
    await vi.waitFor(() => {
      expect(draft.frame.getAttribute("src")).not.toBeNull();
    });
    const { bridge } = await draft.ready();
    // Never answered: the page stops the frame, and its bridge with it.
    await Promise.allSettled([
      bridge.called({
        name: "notes.list",
        kind: "query",
        outcome: "failed",
        code: "request.forbidden",
        waiting: 0,
      }),
    ]);
    expect({
      states: draft.states,
      src: draft.frame.getAttribute("src"),
      unloaded: draft.unloaded.mock.calls,
    }).toStrictEqual({
      states: [{ status: "failed", reason: "forbidden" }],
      src: null,
      unloaded: [["about:blank"]],
    });
  });

  it("reopens an editable preview over its bridge only after a trusted act in the frame, and at most once", async () => {
    const tab = tabOn();
    const draft = opening(tab.core, true);
    await vi.waitFor(() => {
      expect(draft.frame.getAttribute("src")).not.toBeNull();
    });
    const { port, bridge } = await draft.boot();
    await vi.waitFor(() => {
      expect(draft.states).toContainEqual({ status: "running" });
    });

    // Without a trusted click in the frame: ignored (never auto-loops).
    await bridge.reopen();
    const withoutClick = [...draft.states];

    // A trusted click reported by the frame bootstrap on the port, then reopen.
    port.postMessage(true);
    await bridge.reopen();
    const afterClick = [...draft.states];

    // A second trusted click + reopen on the same frame does nothing.
    port.postMessage(true);
    await bridge.reopen();
    const afterSecondClick = [...draft.states];

    expect({
      withoutClick,
      afterClick,
      afterSecondClick,
    }).toStrictEqual({
      withoutClick: [{ status: "running" }],
      afterClick: [
        { status: "running" },
        { status: "updated", why: "retried" },
      ],
      afterSecondClick: [
        { status: "running" },
        { status: "updated", why: "retried" },
      ],
    });
  });
});
