// @vitest-environment happy-dom
import {
  errorReportPath,
  errorReportSchema,
} from "@grasp-os/shared/error-reports";
import type { ErrorReport } from "@grasp-os/shared/error-reports";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { untilShown } from "../test-dom.ts";
import { brainOn, coreWithThinking, unmountBrain } from "./test-brain-page.tsx";
import { testWorkspace } from "./test-workspace.ts";

// Grasp's thinking is drawn over the Brain's page as a dive, fetched the
// first time there is a thought to show. When the dive fails, in fetching
// its file or in drawing, the page stays as it is, without the dive, and
// the failure is reported. Here the browser gives it no canvas to draw on.

describe("the dive over the brain", () => {
  afterEach(() => {
    unmountBrain();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the brain standing, without the dive, when the dive fails during a thought: reported once, its keys the page's again", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => {
        throw new Error("No canvas to draw on");
      }
    );
    // The reports core is sent: the one call to the outside the page makes here.
    const reports: ErrorReport[] = [];
    const reported = Promise.withResolvers<true>();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === errorReportPath && typeof init?.body === "string") {
        reports.push(errorReportSchema.parse(JSON.parse(init.body)));
        reported.resolve(true);
      }
      return await Promise.resolve(new Response(null, { status: 204 }));
    });
    const router = await brainOn(
      "/brain?think=chat-1:1",
      testWorkspace(),
      coreWithThinking()
    );
    await reported.promise;
    await untilShown("table");
    const standing = {
      drawing: document.querySelector("[data-brain-map]") !== null,
      list: document.querySelector("table") !== null,
      dive: document.querySelector("canvas"),
    };
    // The thought it failed to show holds no key back: the arrows light the regions.
    let kept = true;
    act(() => {
      kept = (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    const lit = document.querySelectorAll(
      'tbody tr[data-state="selected"]'
    ).length;
    // Into a region and back out, and back to the thought, the dive is not tried again.
    await act(async () => {
      await router.navigate({ to: "/brain", search: { region: "occipital" } });
    });
    await act(async () => {
      await router.navigate({ to: "/brain", search: {} });
    });
    await act(async () => {
      await router.navigate({ to: "/brain", search: { think: "chat-1:1" } });
    });
    await untilShown("table");
    // The page's own work for the thought done, as before what follows it.
    await act(async () => {
      await Promise.resolve();
    });
    let keptAgain = true;
    act(() => {
      keptAgain = (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    const again = {
      dive: document.querySelector("canvas"),
      arrowTaken: !keptAgain,
    };
    expect({
      standing,
      arrowTaken: !kept,
      lit,
      again,
      reports: reports.map(({ kind, message }) => ({ kind, message })),
    }).toStrictEqual({
      standing: { drawing: true, list: true, dive: null },
      arrowTaken: true,
      lit: 1,
      again: { dive: null, arrowTaken: true },
      reports: [{ kind: "render", message: "No canvas to draw on" }],
    });
  });
});
