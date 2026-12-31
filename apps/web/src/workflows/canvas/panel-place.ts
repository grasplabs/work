import { nothing } from "@grasp-os/ui/lib/utils";
import { sourceOf } from "@ui-sdk/core";
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import { createContext, use, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import type { canvasBehaviour } from "./canvas-behaviour.ts";
import { END_ID, START_ID } from "./canvas-layout.ts";
import type { Box, CanvasLayout } from "./canvas-layout.ts";

// Where an open step's panel stands, and the room the view makes for it:
// docked over the canvas's right edge, or a sheet over its foot where the
// canvas is narrow (canvas-dock.stylex.ts). A window that a tool opens
// takes the same place (`useCanvasDock`), never both at once.

// `canvasDock` (canvas-dock.stylex.ts) in screen pixels, for the view.
/** The canvas this wide has it at its right edge, else as a sheet. */
const DOCK_LEAST = 720;
/** How far from the canvas's right edge it reaches, plus its own breathing margin. */
export const DRAWER_OVER = 444;
const SHEET_ROOM = 8;
/** The most of the canvas's height the sheet takes. */
const SHEET_SHARE = 0.6;

/** A placed box as the canvas behaviour's rect. */
export const boxOf = ({ x, y, width, height }: Box) => ({
  left: x,
  top: y,
  right: x + width,
  bottom: y + height,
});

/**
 * The rects the arrow keys move between: what starts it, each step, one that
 * branches with its ways (a choice without its paths, each its own), its End.
 */
export const rectsOf = (layout: CanvasLayout, start: boolean, end: boolean) =>
  new Map([
    ...(start ? [[START_ID, boxOf(layout.start)] as const] : []),
    ...layout.cards.map(({ task, ...box }) => [task.id, boxOf(box)] as const),
    ...layout.groups.map(({ step, ...box }) => {
      const first = layout.branches.find(
        ({ step: holder, rule }) => holder === step && rule !== null
      );
      return [
        step,
        { ...boxOf(box), ...(first === undefined ? {} : { bottom: first.y }) },
      ] as const;
    }),
    ...layout.rules.map((rule) => [rule.key, boxOf(rule)] as const),
    ...(end && layout.end !== undefined
      ? [[END_ID, boxOf(layout.end)] as const]
      : []),
  ]);

/** The open panel in `box`, to take focus itself: said by its name, its first control the next Tab. */
export const panelIn = (box: HTMLElement | null): HTMLElement | null => {
  const panel = box?.firstElementChild;
  if (!(panel instanceof HTMLElement)) {
    return null;
  }
  panel.tabIndex = -1;
  return panel;
};

/**
 * Makes room in the frame for the open step's panel (`panel`), which its
 * own styles float over the canvas (`dock`): at the canvas's right edge
 * where the canvas (`canvas`) is `DOCK_LEAST` wide, else as a sheet over
 * its foot. Its card comes into view clear of it, at a size that reads,
 * once as it opens and again only as the canvas changes what the panel
 * takes, so saving a change to it moves nothing. Opened with a key, focus
 * goes on into it; Escape gives it back to its card.
 */
export const useMakeRoom = (
  handle: PrimitiveHandle<typeof canvasBehaviour>,
  chosen: string | null,
  rects: ReturnType<typeof rectsOf>,
  canvas: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLDivElement | null>
): void => {
  const madeFor = useRef<{ id: string; below: number; side: number } | null>(
    null
  );
  // Where it stands on the drawing: none until it is drawn.
  const at = chosen === null ? undefined : rects.get(chosen);
  useLayoutEffect(() => {
    if (chosen === null) {
      madeFor.current = null;
    }
    const box = canvas.current;
    if (box === null || chosen === null || at === undefined) {
      return nothing;
    }
    const { api } = handle;
    const make = () => {
      const opens = madeFor.current?.id !== chosen;
      if (opens) {
        api.makeReadable(chosen);
      }
      const card = api.placeOf(chosen);
      if (card === undefined) {
        return;
      }
      const wide = box.getBoundingClientRect().width >= DOCK_LEAST;
      const room = wide
        ? { below: 0, side: DRAWER_OVER }
        : { below: card.frame.height * SHEET_SHARE + 2 * SHEET_ROOM, side: 0 };
      if (
        !opens &&
        madeFor.current?.below === room.below &&
        madeFor.current?.side === room.side
      ) {
        return;
      }
      madeFor.current = { id: chosen, ...room };
      if (opens && sourceOf() === "keyboard") {
        panelIn(panel.current)?.focus({ preventScroll: true });
      }
      api.makeRoom(chosen, room);
    };
    make();
    // As the canvas changes its size, and once it first has one.
    const sizes = new ResizeObserver(make);
    sizes.observe(box);
    return () => {
      sizes.disconnect();
    };
  }, [at, canvas, chosen, handle, panel]);
};

/** Whether the canvas `box` is `DOCK_LEAST` wide, its dock then floating over the frame's right edge (`canvasDock.docked`), as it is now and once it changes its size; as it was while another view shows (`away`), and it has none. */
export const useDocked = (
  box: RefObject<HTMLElement | null>,
  away: boolean
): boolean => {
  const [docked, setDocked] = useState(false);
  useLayoutEffect(() => {
    const canvas = box.current;
    if (canvas === null || away) {
      return nothing;
    }
    const measure = () => {
      setDocked(canvas.getBoundingClientRect().width >= DOCK_LEAST);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(canvas);
    return () => {
      sizes.disconnect();
    };
  }, [away, box]);
  return docked;
};

/**
 * Where a tool on the canvas docks the window it opens (test-draft.tsx):
 * in the open step's overlay (`dock`), whose panel closes as it opens, and
 * which it gives up as a step opens (`stepOpen`); only where that place
 * floats at the right edge (`docked`), else it opens a sheet of its own.
 * `hold(true)` reserves the overlay's width so the view stays put and
 * anything brought into view comes clear of it; `hold(false)` releases it.
 */
export const DockContext = createContext<{
  dock: HTMLElement | null;
  docked: boolean;
  stepOpen: boolean;
  hold: (open?: boolean) => void;
} | null>(null);

/** Where a tool on the canvas docks its window: none outside a canvas, or before its place is drawn. */
export const useCanvasDock = () => use(DockContext);
