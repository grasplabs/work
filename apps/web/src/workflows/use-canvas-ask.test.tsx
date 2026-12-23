// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { workflowSearchOf } from "./page-search.ts";
import { useCanvasAsk } from "./use-canvas-ask.ts";

// What a link asks of a workflow's canvas, a step to open or a run to test
// the draft on, is taken once: the page keeps it, its address doesn't, so
// going back to the page asks nothing again, and another link asks anew.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The page: what it was asked, as it has it. */
const Page = () => {
  const { workflow } = useParams({ strict: false });
  const { step, testRun, start } = workflowSearchOf(
    useSearch({ strict: false })
  );
  const ask = useCanvasAsk({
    workflow: workflow ?? "wf-1",
    step,
    testRun,
    start,
  });
  // How often it was asked: each is a new one, whatever it says.
  const [times, setTimes] = useState(0);
  const [last, setLast] = useState(ask);
  if (ask !== last) {
    setLast(ask);
    setTimes(times + 1);
  }
  return (
    <>
      <output>{JSON.stringify(ask ?? null)}</output>
      <b>{times}</b>
    </>
  );
};

/** Makes `move`, then lets every load it leads to land. */
const go = async (move: () => void): Promise<void> => {
  await act(async () => {
    move();
    for (let turn = 0; turn < 30; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

const shown = async (at: string) => {
  const top = createRootRoute();
  const page = createRoute({
    getParentRoute: () => top,
    path: "/page",
    validateSearch: workflowSearchOf,
    component: Page,
  });
  const named = createRoute({
    getParentRoute: () => top,
    path: "/workflows/$workflow",
    validateSearch: workflowSearchOf,
    component: Page,
  });
  const away = createRoute({
    getParentRoute: () => top,
    path: "/away",
    component: () => null,
  });
  const router = createRouter({
    routeTree: top.addChildren([page, named, away]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  return {
    history: router.history,
    now: () => ({
      ask: document.querySelector("output")?.textContent,
      address: router.state.location.href,
    }),
  };
};

describe("what a link asks of a workflow's canvas", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("is kept by the page and taken out of its address, the rest of it left", async () => {
    const { now } = await shown("/page?chat=c-1&step=send&testRun=r-1");
    await go(() => {
      // Lets the address change land.
    });

    expect(now()).toStrictEqual({
      ask: '{"step":"send","testRun":"r-1"}',
      address: "/page?chat=c-1",
    });
  });

  it("isn't asked again on coming back, and is anew by another link", async () => {
    const { now, history } = await shown("/page?step=send");
    await go(() => {
      history.push("/away");
    });
    await go(() => {
      history.back();
    });
    const back = now();
    await go(() => {
      history.push("/page?step=read");
    });

    expect({ back, next: now() }).toStrictEqual({
      back: { ask: "null", address: "/page" },
      next: { ask: '{"step":"read"}', address: "/page" },
    });
  });

  it("is asked again by the same link pressed again on the page", async () => {
    const { now, history } = await shown("/page");
    const asks: (string | null | undefined)[] = [];
    const press = async (): Promise<void> => {
      await go(() => {
        history.push("/page?step=send");
      });
      asks.push(now().address, document.querySelector("b")?.textContent);
    };
    await press();
    await press();

    expect(asks).toStrictEqual(["/page", "1", "/page", "2"]);
  });

  it("is a start to fill in where it is one, and nothing where it isn't", async () => {
    const start = { kind: "schedule", cron: "0 8 * * 1", timeZone: "UTC" };
    const { now, history } = await shown(
      `/page?start=${encodeURIComponent(JSON.stringify(start))}`
    );
    await go(() => {
      // Lets the address change land.
    });
    const one = now();
    await go(() => {
      history.push(
        `/page?start=${encodeURIComponent('{"kind":"schedule","input":{"to":"me"}}')}`
      );
    });

    expect({ one, other: now() }).toStrictEqual({
      one: { ask: JSON.stringify({ start }), address: "/page" },
      other: { ask: "{}", address: "/page" },
    });
  });

  it("drops a taken ask when moving to another workflow", async () => {
    const start = { kind: "schedule", cron: "0 8 * * 1", timeZone: "UTC" };
    const { now, history } = await shown(
      `/workflows/wf-1?start=${encodeURIComponent(JSON.stringify(start))}`
    );
    await go(() => {
      // Lets the address change land.
    });
    const first = now();
    await go(() => {
      history.push("/workflows/wf-2");
    });

    expect({ first, next: now() }).toStrictEqual({
      first: { ask: JSON.stringify({ start }), address: "/workflows/wf-1" },
      next: { ask: "null", address: "/workflows/wf-2" },
    });
  });
});
