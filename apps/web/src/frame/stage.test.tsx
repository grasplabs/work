// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Stage, useStage } from "./stage.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const Fills = () => {
  const stage = useStage();
  const [undo, setUndo] = useState<{ cover: () => void }>();
  return (
    <>
      <button
        onClick={() => {
          const cover = stage?.cover(() => {
            cover?.();
            setUndo(undefined);
          });
          setUndo(cover && { cover });
        }}
        type="button"
      >
        Fill
      </button>
      {undo !== undefined && stage !== undefined && stage.place !== null
        ? createPortal(<p data-fills />, stage.place)
        : null}
    </>
  );
};

const opened = async () => {
  const route = createRootRoute({
    component: () => (
      <Stage>
        <Fills />
        <Outlet />
      </Stage>
    ),
  });
  const router = createRouter({
    routeTree: route.addChildren([
      createRoute({ getParentRoute: () => route, path: "/" }),
      createRoute({ getParentRoute: () => route, path: "/apps" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  act(() => {
    document.querySelector("button")?.click();
  });
  return router;
};

const fills = () => document.querySelector("[data-fills]");
const page = () => document.querySelector("button");

describe("the room beside the sidebar", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("keeps the page under it out of reach until the person goes elsewhere", async () => {
    const router = await opened();
    expect(fills()?.closest("[inert]")).toBeNull();
    expect(page()?.closest("[inert][data-covered]")).not.toBeNull();
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    expect(fills()).toBeNull();
    expect(page()?.closest("[inert], [data-covered]")).toBeNull();
  });

  it("stays as the same page's address changes", async () => {
    const router = await opened();
    await act(async () => {
      await router.navigate({ to: ".", hash: "there" });
    });
    expect(fills()).not.toBeNull();
  });
});
