// @vitest-environment happy-dom
import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { ListedRun } from "@grasp-os/shared/workflows";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RunsLog } from "./runs.tsx";

// The runs log as core lists an independent workflow's runs: one waiting
// for a decision the reader may answer leads to it, as an App's run does;
// one core names no decision for offers none. Each names its workflow and
// the version it ran, and says how long it took.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** An independent workflow's run, as core lists it, with `fields`. */
const runOf = (id: string, fields: Partial<ListedRun>): ListedRun => ({
  id: runIdSchema.parse(id),
  workflowId: workflowResourceIdSchema.parse("workflow-quotes"),
  name: "Quotes",
  version: 1,
  startedBy: { type: "person", userId: "user-ada" },
  status: "running",
  createdAt: "2026-11-04T09:00:00.000Z",
  endedAt: null,
  ...fields,
});

/** Shows the log of `runs`, the workflows `workflows` known. */
const shown = async (
  log: Pick<Parameters<typeof RunsLog>[0], "runs" | "workflows">
): Promise<void> => {
  const rootRoute = createRootRoute({
    component: () => (
      <RunsLog
        more={false}
        names={{ people: new Map(), me: "user-ada" }}
        {...log}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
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
};

/** The words each row of the log opens its run by: its workflow's name and version. */
const rowNames = (): string[] =>
  [...document.querySelectorAll("[data-row-target]")].map((target) =>
    target.textContent.trim()
  );

describe("the runs log", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("leads from an independent workflow's run to the decision it waits for, where the reader may answer it", async () => {
    await shown({
      runs: [
        runOf("run-waiting", { decision: "decision-7" }),
        runOf("run-going", {}),
      ],
      workflows: new Map(),
    });

    expect(
      [...document.querySelectorAll("a")]
        .filter((link) => link.textContent.trim() === "Decide")
        .map((link) => link.getAttribute("href"))
    ).toStrictEqual(["/decisions/decision-7"]);
  });

  it("names each run's workflow as Workflows does, by its title, where the page knows it, and by core's name where not", async () => {
    await shown({
      runs: [
        runOf("run-titled", {}),
        runOf("run-unknown", {
          workflowId: workflowResourceIdSchema.parse("workflow-other"),
          name: "review-56c5a0d9",
        }),
      ],
      workflows: new Map([["workflow-quotes", "Quote approval"]]),
    });

    expect(rowNames()).toStrictEqual([
      "Quote approval v1",
      "review-56c5a0d9 v1",
    ]);
  });

  it("says how long each run took, and that one that hasn't ended is in progress", async () => {
    await shown({
      runs: [
        runOf("run-quick", {
          status: "completed",
          endedAt: "2026-11-04T09:00:12.000Z",
        }),
        runOf("run-long", {
          status: "failed",
          endedAt: "2026-11-04T09:02:14.000Z",
        }),
        runOf("run-days", {
          status: "completed",
          endedAt: "2026-11-06T13:00:00.000Z",
        }),
        runOf("run-going", {}),
      ],
      workflows: new Map(),
    });

    expect(
      [...document.querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent.trim())
      )
    ).toStrictEqual([
      [expect.any(String), "12s", "You", "Done"],
      [expect.any(String), "2m 14s", "You", "Failed"],
      [expect.any(String), "2d 4h", "You", "Done"],
      [expect.any(String), "In progress", "You", "Running"],
    ]);
  });
});
