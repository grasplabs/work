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
import { runPage } from "./page-host.ts";
import type { PageState } from "./page-host.ts";

// An App's page opening in its frame, on a stand-in core that records each
// thing it is asked, in order: core opens the build, the frame's document
// loads and boots, and the page's first call goes over the frame's own
// way to its App (`pages.frame`). That way is asked for as core opened the
// build, beside the frame's document, so the first call never waits a
// round for it.

const bundle: PageBundle = {
  app: appIdSchema.parse("notes"),
  name: "Notes",
  version: 1,
  artifact: "artifact",
  frameToken: "token",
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

const stops: (() => void)[] = [];

/**
 * Ada's tab on a stand-in core whose `pages.frame` answers as `frame`
 * says (its `n`th ask, from 1), with what core was asked, in order.
 */
const tabOn = (frame: (n: number) => Promise<void>) => {
  const asked: string[] = [];
  let frames = 0;
  const session = {
    whoami: async () => await Promise.resolve({ userId: "ada" }),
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
 * The page opened in a frame on `core`: its frame, its states, and a way
 * to boot it as a browser's would (its document says it listens, then its
 * page says it mounted), which gives the frame's end of the page's bridge.
 */
const opening = (core: CoreConnection) => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const handed =
    vi.fn<(message: unknown, origin?: string, ports?: MessagePort[]) => void>();
  const frameWindow = { postMessage: handed };
  Object.defineProperty(frame, "contentWindow", { value: frameWindow });
  const states: PageState[] = [];
  stops.push(
    runPage(
      frame,
      core,
      bundle.app,
      (state) => {
        states.push(state);
      },
      () => {
        // Its name shows nowhere here.
      },
      confirmNothing,
      confirmNothing,
      atRoot
    )
  );
  const tell = (data: Record<string, unknown>): void => {
    window.dispatchEvent(
      Object.assign(new Event("message"), {
        data,
        source: frameWindow,
        origin: "null",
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
});
