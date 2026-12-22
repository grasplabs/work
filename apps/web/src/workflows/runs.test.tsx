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
import { act, createContext, useContext } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { RunsList } from "./runs.tsx";

// The runs list as core lists an independent workflow's runs: one waiting
// for a decision the reader may answer leads to it, as an App's run does;
// one core names no decision for offers none. Each row names its workflow,
// how it stands and what started it, who it ran for and how long it took.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** An independent workflow's run, as core lists it, with `fields`. */
const runOf = (id: string, fields: Partial<ListedRun>): ListedRun => ({
  id: runIdSchema.parse(id),
  workflowId: workflowResourceIdSchema.parse("workflow-quotes"),
  name: "Quotes",
  version: 1,
  startedBy: { type: "person", userId: "user-ada" },
  source: "email",
  status: "running",
  createdAt: "2026-11-04T09:00:00.000Z",
  endedAt: null,
  ...fields,
});

/** Shows the list of `runs`, the workflows `workflows` known. */
const shown = async (
  log: Pick<Parameters<typeof RunsList>[0], "runs" | "workflows"> &
    Partial<Pick<Parameters<typeof RunsList>[0], "older" | "opened">>
) => {
  const Page = createContext(log);
  const List = () => {
    const page = useContext(Page);
    return (
      <RunsList
        empty="Nothing has run yet."
        older={undefined}
        names={{ people: new Map(), me: "user-ada" }}
        opened={undefined}
        {...page}
      />
    );
  };
  const rootRoute = createRootRoute({ component: List });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const render = (page: typeof log) => (
    <I18nProvider i18n={i18n}>
      <Page value={page}>
        <RouterProvider router={router} />
      </Page>
    </I18nProvider>
  );
  await act(async () => {
    root = createRoot(host);
    root.render(render(log));
    await router.load();
  });
  return (next: typeof log) => {
    act(() => {
      root?.render(render(next));
    });
  };
};

/** The words each row opens its run by: its workflow's name, described by how it stands. */
const rowNames = (): string[] =>
  [...document.querySelectorAll("[data-row-target]")].map((target) => {
    const stands = document.querySelector(
      `[id="${target.getAttribute("aria-describedby") ?? ""}"]`
    );
    return `${target.textContent.trim()}, ${stands?.textContent.trim() ?? ""}`;
  });

describe("the runs list", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("offers the runs after those shown while there are any, and follows the arrows when rows return", async () => {
    let asked = 0;
    const page = {
      workflows: new Map<string, string>(),
      older: {
        busy: false,
        failure: undefined,
        onShow: () => {
          asked += 1;
        },
      },
    };
    const update = await shown({ ...page, runs: [] });
    expect(document.body.textContent).toContain("Nothing has run yet.");
    update({
      ...page,
      runs: [runOf("first", {}), runOf("second", {})],
      opened: { run: "first", workflow: "other" },
    });
    act(() => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent.includes("Show older runs"))
        ?.click();
    });
    expect(asked).toBe(1);
    const [first, second] =
      document.querySelectorAll<HTMLAnchorElement>("a[data-row-target]");
    expect(first?.getAttribute("aria-current")).toBeNull();
    first?.focus();
    first?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
    expect(document.activeElement).toBe(second);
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
      "Quote approval, Running · From an email",
      "review-56c5a0d9, Running · From an email",
    ]);
  });

  it("says who each run ran for and how long it took, and nothing for one that hasn't ended", async () => {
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
      [...document.querySelectorAll("li")].map((row) =>
        [...row.children].slice(3, 5).map((cell) => cell.textContent.trim())
      )
    ).toStrictEqual([
      ["You", "12s"],
      ["You", "2m 14s"],
      ["You", "2d 4h"],
      ["You", ""],
    ]);
  });
});
