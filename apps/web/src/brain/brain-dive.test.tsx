// @vitest-environment happy-dom
import {
  errorReportPath,
  errorReportSchema,
} from "@grasp-os/shared/error-reports";
import type { ErrorReport } from "@grasp-os/shared/error-reports";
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

  it("keeps the brain standing, without the dive, when the dive fails", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () => {
        throw new Error("No canvas to draw on");
      }
    );
    // The report core is sent of it: the one call to the outside the page makes here.
    const reported = Promise.withResolvers<ErrorReport>();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === errorReportPath && typeof init?.body === "string") {
        reported.resolve(errorReportSchema.parse(JSON.parse(init.body)));
      }
      return await Promise.resolve(new Response(null, { status: 204 }));
    });
    await brainOn("/brain?think=chat-1:1", testWorkspace(), coreWithThinking());
    const report = await reported.promise;
    await untilShown("table");
    expect({
      drawing: document.querySelector("[data-brain-map]") !== null,
      list: document.querySelector("table") !== null,
      dive: document.querySelector("canvas"),
      report: { kind: report.kind, message: report.message },
    }).toStrictEqual({
      drawing: true,
      list: true,
      dive: null,
      report: { kind: "render", message: "No canvas to draw on" },
    });
  });
});
