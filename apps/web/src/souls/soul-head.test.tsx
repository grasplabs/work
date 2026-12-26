// @vitest-environment happy-dom
import { designOf } from "@grasp-os/souls/design";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { untilShown } from "../test-dom.ts";
import { loadDrawing } from "./drawing.ts";
import { keepStill, keptStill } from "./kept-stills.ts";
import { SoulFigure } from "./soul-figure.tsx";
import { SoulHead } from "./soul-head.tsx";

// A Soul is always to be seen: as a plain head where the browser has no
// WebGL2, as here, and by its still where the browser stores nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(window, "matchMedia").mockReturnValue(motion);
    vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Refused", "SecurityError");
    });
    keepStill("cloud-mint-open-40", still, true);
    // All in one go: what it loads finds no WebGL2 here, and then a plain head stands in.
    show(<SoulHead look={look} mood="working" />);
    expect(document.querySelector("canvas")).not.toBeNull();
    vi.spyOn(motion, "matches", "get").mockReturnValue(true);
    act(() => {
      motion.dispatchEvent(new Event("change"));
    });
    expect(document.querySelector("canvas")).toBeNull();
    const head = document.querySelector('[data-slot="soul-head"] img');
    expect(head?.getAttribute("src")).toBe(still);
    await act(loadDrawing);
  });

  it("gives its stills up for a new one where the storage is full, and leaves what else is there", () => {
    localStorage.setItem("grasp.chat.draft.one.chat-1", "Who owes us?");
    keepStill("orb-coral-open-40", still, true);
    const stored = localStorage;
    const roomForTwo: Storage = {
      length: stored.length,
      key: (at) => stored.key(at),
      getItem: (key) => stored.getItem(key),
      removeItem: (key) => {
        stored.removeItem(key);
      },
      clear: () => {
        stored.clear();
      },
      setItem: (key, value) => {
        if (stored.length > 1) {
          throw new DOMException("Full", "QuotaExceededError");
        }
        stored.setItem(key, value);
      },
    };
    vi.spyOn(globalThis, "localStorage", "get").mockReturnValue(roomForTwo);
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
    show(
      <>
        <SoulHead look={{ shape: "drop", hue: "rose" }} />
        <SoulFigure asleep design={designOf(look)} size="hero" />
      </>
    );
    await untilShown('[data-slot="soul-head"] svg');
    await untilShown('[data-slot="soul-figure"] svg');
    expect([eyes("soul-head"), eyes("soul-figure")]).toStrictEqual(["24", "4"]);
  });
});
