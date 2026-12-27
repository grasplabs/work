// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, use } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { PanelPlaceContext } from "./float-window.tsx";
import type { PanelPlacement } from "./float-window.tsx";
import type { PanelPosition } from "./floating.ts";
import { Panels } from "./panels.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const Head = () => {
  const { handleMovePress } = use(PanelPlaceContext);
  return (
    <div data-testid="head" onPointerDown={handleMovePress}>
      Chat
    </div>
  );
};

/** The chat as a window over a page, and what its host is told. */
const float = async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onPositionChange = vi.fn<(position: PanelPosition) => void>();
  const onWidthChange = vi.fn<(width: number) => void>();
  const onPlacementChange = vi.fn<(placement: PanelPlacement) => void>();
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <Panels
          card="Page"
          panels={<Head />}
          open
          placement="floating"
          position={{ x: 40, y: 40 }}
          width={400}
          height={500}
          min={340}
          max={600}
          covered={false}
          narrow={false}
          resizeLabel="Resize chat"
          keep={{ current: 0 }}
          onNarrowChange={vi.fn<() => void>()}
          onCrowdedChange={vi.fn<() => void>()}
          onPlacementChange={onPlacementChange}
          onPositionChange={onPositionChange}
          onWidthChange={onWidthChange}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  const shell = new DOMRect(0, 0, 1200, 800);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(shell);
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  return {
    host,
    onPositionChange,
    onWidthChange,
    onPlacementChange,
    pointer: (on: EventTarget | null, type: string, clientX: number) => {
      act(() => {
        on?.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            button: 0,
            clientX,
            clientY: 300,
          })
        );
      });
    },
  };
};

describe("the floating window", () => {
  it("tells its host the place of a drag and the width of a resize once, as the pointer lets go", async () => {
    const { host, pointer, onPositionChange, onWidthChange } = await float();
    const head = host.querySelector('[data-testid="head"]');
    pointer(head, "pointerdown", 600);
    pointer(window, "pointermove", 590);
    pointer(window, "pointermove", 580);
    const dragging = onPositionChange.mock.calls.length;
    pointer(window, "pointerup", 580);

    pointer(
      host.querySelector("[data-slot=app-shell-panels] button"),
      "pointerdown",
      600
    );
    pointer(window, "pointermove", 590);
    pointer(window, "pointermove", 580);
    const resizing = onWidthChange.mock.calls.length;
    pointer(window, "pointerup", 580);

    expect({
      dragging,
      resizing,
      places: onPositionChange.mock.calls,
      widths: onWidthChange.mock.calls,
    }).toStrictEqual({
      dragging: 0,
      resizing: 0,
      places: [[{ x: 60, y: 40 }]],
      widths: [[420]],
    });
  });

  it.each([
    { ending: "pointerup", placed: [["docked"]] },
    { ending: "pointercancel", placed: [] },
  ])(
    "docks at the edge only when let go there ($ending)",
    async ({ ending, placed }) => {
      const { host, pointer, onPlacementChange, onPositionChange } =
        await float();
      pointer(host.querySelector('[data-testid="head"]'), "pointerdown", 600);
      pointer(window, "pointermove", 1199);
      pointer(window, ending, 1199);
      expect({
        placed: onPlacementChange.mock.calls,
        // The window stays where the drag left it.
        places: onPositionChange.mock.calls.length,
      }).toStrictEqual({ placed, places: 1 });
    }
  );
});
