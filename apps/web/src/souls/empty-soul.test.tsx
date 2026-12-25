// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { EmptySoul } from "./empty-soul.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// What it loads as it shows, here beforehand: the first time takes long.
await import("@grasp-os/souls/draw");
await import("@grasp-os/souls/empty");

let root: Root | undefined;

describe("a page with nothing to show", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it("shows a plain head where the one that plays it can't be drawn", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    act(() => {
      root = createRoot(host);
      root.render(<EmptySoul mood="search" />);
    });
    await vi.waitFor(() => {
      expect(host.querySelectorAll("svg circle")).toHaveLength(1);
    });
  });
});
