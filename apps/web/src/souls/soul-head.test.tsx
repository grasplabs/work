// @vitest-environment happy-dom
import { designOf } from "@grasp-os/souls/design";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { untilShown } from "../testing/test-dom.ts";
import { withRoomFor } from "../testing/test-storage.ts";

// A Soul is always to be seen: as a plain head where the browser has no
// WebGL2, as here, and by its still where the browser stores nothing. Each
// test has modules of its own: once what draws a Soul has found no WebGL2,
// plain heads stand in from then on.

const fresh = async () => {
  vi.resetModules();
  return {
    ...(await import("./drawing.ts")),
    ...(await import("./kept-stills.ts")),
    ...(await import("./pill-head.tsx")),
    ...(await import("./soul-figure.tsx")),
    ...(await import("./soul-head.tsx")),
  };
};

const look = { shape: "cloud", hue: "mint" } as const;
const still = "data:image/png;base64,iVBORw0KGgo=";

let root: Root | undefined;
const show = (soul: React.ReactNode) => {
  // Nothing is laid out here, and a head is drawn for the size it has.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(40);
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(soul);
  });
};

/** How tall a plain head's eyes are. */
const eyes = (slot: string) =>
  document
    .querySelector(`[data-slot="${slot}"] svg rect`)
    ?.getAttribute("height");

/** The inline shift on a pill's head. */
const pillShift = () =>
  document.querySelector('[data-slot="soul-head"]')?.parentElement?.style
    .cssText;

describe("a Soul", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("shows by its still where the browser stores nothing, and goes back to it as less motion is asked for", async () => {
    const { SoulHead, keepStill, loadDrawing } = await fresh();
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(window, "matchMedia").mockReturnValue(motion);
    vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Refused", "SecurityError");
    });
    keepStill("cloud-mint-open-40", still, true);
    show(<SoulHead look={look} mood="working" />);
    expect(document.querySelector("canvas")).not.toBeNull();
    vi.spyOn(motion, "matches", "get").mockReturnValue(true);
    act(() => {
      motion.dispatchEvent(new Event("change"));
    });
    expect(document.querySelector("canvas")).toBeNull();
    const head = document.querySelector('[data-slot="soul-head"] img');
    expect(head?.getAttribute("src")).toBe(still);
    // What draws it comes in before the test ends.
    await act(loadDrawing);
  });

  it("gives its stills up for a new one where the storage is full, and leaves what else is there", async () => {
    const { keepStill, keptStill } = await fresh();
    localStorage.setItem("grasp.chat.draft.one.chat-1", "Who owes us?");
    keepStill("orb-coral-open-40", still, true);
    // One of a head as it was drawn before.
    localStorage.setItem("grasp-soul-head-1:orb-coral-open-40", still);
    const stored = localStorage;
    vi.spyOn(globalThis, "localStorage", "get").mockReturnValue(
      withRoomFor(2, stored)
    );
    keepStill("orb-mint-open-40", still, true);
    expect([stored.key(0), stored.key(1), stored.key(2)]).toStrictEqual([
      "grasp.chat.draft.one.chat-1",
      "grasp-soul-head-2:orb-mint-open-40",
      null,
    ]);
    // This page still has both.
    expect([
      keptStill("orb-coral-open-40"),
      keptStill("orb-mint-open-40"),
    ]).toStrictEqual([still, still]);
  });

  it("shows as a plain head, and a sleeping one with its eyes shut, where it can't be drawn", async () => {
    const { PillHead, SoulFigure } = await fresh();
    show(
      <>
        <PillHead look={{ shape: "drop", hue: "rose" }} />
        <SoulFigure asleep design={designOf(look)} size="hero" />
      </>
    );
    // Before WebGL2 is ruled out, a head with something on it shifts up to stand level.
    expect(pillShift()).toContain("-26%");
    await untilShown('[data-slot="soul-head"] svg');
    await untilShown('[data-slot="soul-figure"] svg');
    expect([eyes("soul-head"), eyes("soul-figure")]).toStrictEqual(["24", "4"]);
    // Once the plain head stands in, that shift is gone.
    expect(pillShift()).toBe("");
  });
});
