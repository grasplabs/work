// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { AppBlueprintCanvas } from "./app-blueprint-canvas.tsx";
import { sketchStrokes } from "./app-sketch.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const ownMedia = window.matchMedia.bind(window);

const reduceMotion = () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = ownMedia(query);
    if (query.includes("prefers-reduced-motion")) {
      Object.defineProperty(media, "matches", { value: true });
    }
    return media;
  });
};

const show = async () => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <AppBlueprintCanvas hint="Describe your App in chat.">
        <button type="button">Open Chat</button>
      </AppBlueprintCanvas>
    );
    await Promise.resolve();
  });
  const sketch = host.querySelector("[data-slot=app-sketch]");
  const ink = [...host.querySelectorAll("[data-slot=app-sketch] path")].map(
    (path) => path.getAttribute("d") ?? ""
  );
  return { host, sketch, ink };
};

describe("the New app canvas", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("shows its sketch and the Orb as decoration, beside the words and controls it frames", async () => {
    reduceMotion();
    const { host, sketch } = await show();
    expect(sketch?.getAttribute("aria-hidden")).toBe("true");
    expect(sketch?.querySelector("[data-slot=agent-orb]")).not.toBeNull();
    expect(host.textContent).toContain("Describe your App in chat.");
    expect(host.querySelector("button")?.textContent).toBe("Open Chat");
  });

  it("shows the finished sketch at once under reduced motion", async () => {
    reduceMotion();
    const { ink } = await show();
    expect(ink).toHaveLength(sketchStrokes.length);
    expect(ink.filter((d) => !d.startsWith("M"))).toStrictEqual([]);
  });

  it("starts from an empty sheet on a first visit, and shows it finished on a return visit in the tab", async () => {
    const first = await show();
    expect(first.ink).toHaveLength(sketchStrokes.length);
    expect(first.ink.filter((d) => d !== "")).toStrictEqual([]);
    act(() => {
      root?.unmount();
    });
    sessionStorage.setItem("grasp.apps.new.sketch", "1");
    const again = await show();
    expect(again.ink.filter((d) => !d.startsWith("M"))).toStrictEqual([]);
  });
});
