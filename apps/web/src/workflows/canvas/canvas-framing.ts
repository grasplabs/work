import type { WorkflowDiagram } from "@grasp-os/shared/workflow-diagrams";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffectEvent, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

import { LEAST_OPEN, ROOM_BELOW, ROOM_SIDES } from "./canvas-behaviour.ts";
import { layoutOf, stackedSaves } from "./canvas-layout.ts";
import type { CanvasLayout, LayoutOptions } from "./canvas-layout.ts";

// Where what starts a workflow stands, beside its first steps or over them,
// as the frame the canvas opens in has room.

/** The least a frame takes across to show a workflow with no steps from its start to its End. */
const BLANK_W = 680;
/** The least it takes to show what starts a workflow beside its first steps. */
export const BESIDE_W = 580;

/** The padding round the drawing's box, in canvas units. */
export const ROOM = 28;

/**
 * Where what starts a workflow stands: before its first steps (`beside`), or
 * over them: as the frame is too narrow for both (`under`), or as all of the
 * drawing then shows where it wouldn't otherwise, up to the frame's sides
 * (`snug`).
 */
type Framing = "beside" | "under" | "snug";

/** How `frame` shows a drawing best as it opens, at a size that reads. `across` and `down` are what it takes with its start beside its steps, `blank` with none yet. */
const framingIn = (
  frame: { width: number; height: number },
  drawing: {
    across: number;
    down: number;
    blank: boolean;
    above: number;
  }
): Framing => {
  const { across, down, blank, above } = drawing;
  if (frame.width === 0) {
    return "beside";
  }
  if (frame.width < (blank ? BLANK_W : BESIDE_W)) {
    return "under";
  }
  const shows = (width: number) =>
    width * LEAST_OPEN + 2 * ROOM_SIDES <= frame.width;
  const isWhole =
    shows(across - stackedSaves.across) &&
    (down - stackedSaves.down) * LEAST_OPEN + above + ROOM_BELOW <=
      frame.height;
  return !blank && isWhole && !shows(across + 2 * ROOM) ? "snug" : "beside";
};

/**
 * `diagram` laid out for the frame it opens in (`box`), and its room at each
 * side. Framed as it opens, gets its first steps and as `box` changes its
 * size: never as its steps change otherwise, so what starts it doesn't move
 * while someone works on them. `above` is the room over it.
 */
export const useFramedLayout = (
  box: RefObject<HTMLElement | null>,
  diagram: WorkflowDiagram,
  options: Omit<LayoutOptions, "stacked">,
  above: number
): { layout: CanvasLayout; sides: number } => {
  const [framing, setFraming] = useState<Framing>("beside");
  const isStacked = framing !== "beside";
  const layout = layoutOf(diagram, { ...options, stacked: isStacked });
  const isBlank = diagram.tasks.length === 0;
  const onSize = useEffectEvent((frame: DOMRect, blank: boolean) => {
    // The same whichever way it is laid out now: only its start moves.
    setFraming(
      framingIn(frame, {
        across: layout.bounds.right + (isStacked ? stackedSaves.across : 0),
        down: layout.bounds.bottom + (isStacked ? stackedSaves.down : 0),
        blank,
        above,
      })
    );
  });
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) {
      return nothing;
    }
    const read = () => {
      onSize(element.getBoundingClientRect(), isBlank);
    };
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(element);
    return () => {
      sizes.disconnect();
    };
  }, [box, isBlank]);
  return { layout, sides: framing === "snug" ? 0 : ROOM };
};
