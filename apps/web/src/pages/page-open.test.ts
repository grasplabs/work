// @vitest-environment happy-dom
import { appIdSchema } from "@grasp-os/shared/ids";
import { portTransport } from "@grasp-os/shared/page-port";
import type { PageBundle } from "@grasp-os/shared/pages";
import { pageFrameMounted, pageFrameReady } from "@grasp-os/shared/pages";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "../core-connection.ts";
import { coreStandIn } from "../test-core.ts";
import type { FrameTarget } from "./page-bridge.ts";
import { runPage, runPreview } from "./page-host.ts";
import type { PageState } from "./page-host.ts";

// An App's page, or a preview of its draft, opening in its frame, on a
// stand-in core that records each thing it is asked, in order: core opens
// the build, the frame's document loads and boots, and the page's first
// call goes over the frame's own way to its App (`pages.frame`). For a
// leased build that way is asked for as core opened it, beside the
// frame's document, so the first call never waits a round for it; a
// version of a draft opened read-only has no lease, and asks nothing.

const bundle: PageBundle = {
  app: appIdSchema.parse("notes"),
  name: "Notes",
  version: 1,
  artifact: "artifact",
  frame: { address: "https://app.example", code: "code", key: "key" },
  lease: "lease",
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
 * Ada's tab on a stand-in core whose `pages.frame` answers as `frame`
 * says (its `n`th ask, from 1), and whose preview of the draft has
 * `previewLease`, with what core was asked, in order.
 */
const tabOn = (frame: (n: number) => Promise<void>, previewLease?: string) => {
  const asked: string[] = [];
  let frames = 0;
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
            ...(previewLease === undefined ? {} : { lease: previewLease }),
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
      frame: async (_app: string, lease: string) => {
        frames += 1;
        asked.push(`pages.frame ${lease}`);
        await frame(frames);
        return {
          call: async (request: string) => {
            asked.push(`call ${request}`);
            return await Promise.resolve({ result: { ok: true, value: 1 } });
          },
          delivery: async () => await Promise.resolve("open"),
          close: async () => {
            asked.push("frame closed");
            await Promise.resolve();
          },
          [Symbol.dispose]: () => {
            // Nothing to let go of.
          },
        };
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
  return { core, asked };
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
  const frameWindow = { postMessage: handed };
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
          "opened"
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
  const boot = async (): Promise<RpcStub<FrameTarget>> => {
    const load =
      new URL(frame.src, document.baseURI).searchParams.get("load") ?? "";
    tell({ type: pageFrameReady, load, supported: true });
    await vi.waitFor(() => {
      expect(handed.mock.calls.length).toBeGreaterThan(0);
    });
    const [start, , ports] = handed.mock.calls[0] ?? [];
    const { artifact, generation } = z
      .object({ artifact: z.string(), generation: z.string() })
      .parse(start);
    tell({ type: pageFrameMounted, load, artifact, generation });
    const [bridge] = ports ?? [];
    if (bridge === undefined) {
      throw new Error("The page handed the frame its bridge");
    }
    return new RpcSession<FrameTarget>(portTransport(bridge)).getRemoteMain();
  };
  return { frame, states, boot };
};

describe("an App's page opening", () => {
  beforeEach(() => {
    // What the page reads of the person's acts, which happy-dom lacks.
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive: false },
    });
  });

  afterEach(() => {
    for (const stop of stops.splice(0)) {
      stop();
    }
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
  });

  it("asks for the frame's way to its App as core opens the build, before the frame boots, so the first call waits on nothing more", async () => {
    const { core, asked } = tabOn(async () => {
      await Promise.resolve();
    });
    const { frame, boot } = opening(core);
    await vi.waitFor(() => {
      expect(frame.getAttribute("src")).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(asked).toContain("pages.frame lease");
    });
    // Its document asked for, the frame not booted yet.
    const beforeBoot = [...asked];
    const target = await boot();
    const answered = await target.callFunction("first");
    expect({ beforeBoot, asked, answered }).toStrictEqual({
      beforeBoot: ["pages.open", "pages.frame lease"],
      asked: ["pages.open", "pages.frame lease", "call first"],
      answered: { result: { ok: true, value: 1 } },
    });
  });

  it("asks once more at the first call when core refused it as the build opened, and lets go of it once the frame stops before it boots", async () => {
    // Refused the first time: the frame's call asks again, and is answered.
    const refused = tabOn(async (n) => {
      await Promise.resolve();
      if (n === 1) {
        throw Object.assign(new Error("Not now."), { code: "page.not_found" });
      }
    });
    const first = opening(refused.core);
    await vi.waitFor(() => {
      expect(refused.asked).toContain("pages.frame lease");
    });
    const firstTarget = await first.boot();
    const answered = await firstTarget.callFunction("first");

    // Stopped before its frame boots: what core made for it is let go of.
    const stopped = tabOn(async () => {
      await Promise.resolve();
    });
    const second = opening(stopped.core);
    await vi.waitFor(() => {
      expect(stopped.asked).toContain("pages.frame lease");
    });
    stops.pop()?.();
    await vi.waitFor(() => {
      expect(stopped.asked).toContain("frame closed");
    });

    expect({
      refused: refused.asked,
      answered,
      failed: first.states.some(({ status }) => status === "failed"),
      stopped: stopped.asked,
      stoppedStates: second.states,
    }).toStrictEqual({
      refused: [
        "pages.open",
        "pages.frame lease",
        "pages.frame lease",
        "call first",
      ],
      answered: { result: { ok: true, value: 1 } },
      failed: false,
      stopped: ["pages.open", "pages.frame lease", "frame closed"],
      stoppedStates: [],
    });
  });

  it("asks for a draft's preview's way to its App as core opens it, and none for a version opened read-only, which has no lease", async () => {
    const leased = tabOn(async () => {
      await Promise.resolve();
    }, "draft-lease");
    const draft = opening(leased.core, true);
    await vi.waitFor(() => {
      expect(draft.frame.getAttribute("src")).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(leased.asked).toContain("pages.frame draft-lease");
    });
    // Its document asked for, the frame not booted yet.
    const beforeBoot = [...leased.asked];
    const draftTarget = await draft.boot();
    const answered = await draftTarget.callFunction("first");

    const unleased = tabOn(async () => {
      await Promise.resolve();
    });
    const version = opening(unleased.core, true);
    const versionTarget = await (async () => {
      await vi.waitFor(() => {
        expect(version.frame.getAttribute("src")).not.toBeNull();
      });
      return await version.boot();
    })();
    const refused: unknown = await versionTarget
      .callFunction("first")
      .catch((error: unknown) =>
        typeof error === "object" && error !== null && "code" in error
          ? error.code
          : String(error)
      );

    expect({
      beforeBoot,
      leased: leased.asked,
      answered,
      unleased: unleased.asked,
      refused,
    }).toStrictEqual({
      beforeBoot: ["apps.preview.open", "pages.frame draft-lease"],
      leased: ["apps.preview.open", "pages.frame draft-lease", "call first"],
      answered: { result: { ok: true, value: 1 } },
      unleased: ["apps.preview.open"],
      refused: "app.preview_outdated",
    });
  });
});
