import { announce } from "@grasp-os/ui/lib/utils";
import {
  createRovingFocus,
  createViewport,
  css,
  definePrimitive,
  isFocusFromKeyboard,
  live,
  selects,
  spatialMove,
} from "@ui-sdk/core";
import type { SpatialRect, Viewport } from "@ui-sdk/core";

import { STAGE_HEAD } from "./canvas-layout.ts";

// How a workflow's canvas behaves, on the UI SDK's own behaviours, as
// Damsko composes its primitives (definePrimitive, usePrimitive, usePart):
//
// - `createViewport` (marked experimental in the UI SDK) pans and zooms
//   the world: a drag on empty ground or the wheel pans, a pinch or the
//   wheel with Ctrl or Cmd zooms at the pointer, + and - zoom and 0 goes
//   back to 100%, and its `fit` shows the whole drawing. A pan moves one
//   transform on the world (live state), so no step renders again.
//   `bindFindable` turns the browser's own scrolls in the pane into pans:
//   find in page, and a step focused out of view, bring it into view.
// - `createRovingFocus` with `spatialMove` makes the steps one tab stop:
//   the arrow keys go to the nearest step that way on the drawing, from
//   where the layout placed each card, and Enter or Space opens it.
// - The open step (`chosen`) and what isn't saved (`unsaved`) are the
//   page's options, copied into the state as they change (`onOptions`) and
//   read by each step and its menu through `selects`, as the tab stop is:
//   opening a step renders the step it leaves and the one it opens, not
//   all. Not `sync`: a synced option is rendered ahead through every part,
//   which would render every step.
//
// The world's style is the viewport's, the ground's dots move with it, and
// the ways on past the frame's edges (`beyond`) hide by an attribute, all
// written as the view moves with nothing rendered; everything else is
// StyleX's.

/**
 * Whether keys pressed in `target` are typed into a field: words, never
 * the canvas's keys (its zoom's, the editor's Undo and Redo).
 */
export const typedIn = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  ((target instanceof HTMLElement && target.isContentEditable) ||
    target.closest(
      "input, textarea, select, [contenteditable='true'], [role='textbox'], [role='combobox']"
    ) !== null);

/**
 * A floating surface drawn inside the canvas frame (a step's menu, the
 * action picker's popover, a dialog, a listbox): pointer gestures and
 * wheel scrolls inside it belong to that surface, never the canvas.
 */
const POPUP_SURFACE =
  "[popover], dialog, [role='dialog'], [role='alertdialog'], [role='menu'], [role='menubar'], [role='listbox']";

/**
 * Anything inside the canvas that acts on a press or holds a floating
 * surface: native controls, editable regions, focusable elements
 * (`[tabindex]`), popups, interactive ARIA widgets (including ones driven
 * by `aria-activedescendant`, which carry no `tabindex`), and step cards.
 */
const INTERACTIVE = [
  "a, button, input, select, textarea, summary, label, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']",
  "[tabindex]",
  POPUP_SURFACE,
  "[role='button'], [role='link'], [role='menuitem'], [role='menuitemcheckbox'], [role='menuitemradio'], [role='option'], [role='tab'], [role='switch'], [role='checkbox'], [role='radio'], [role='slider'], [role='combobox'], [role='textbox'], [role='searchbox'], [role='spinbutton'], [role='treeitem']",
  "[data-slot='workflow-canvas-step']",
].join(", ");

/**
 * Whether `target` sits strictly inside `surface` on an element matching
 * `selector`: never matches `surface` itself (which takes `tabIndex={0}`
 * when the canvas holds no steps) or an ancestor outside the canvas.
 */
const withinCanvas = (
  target: EventTarget | null,
  surface: Element | null | undefined,
  selector: string
): boolean => {
  if (
    !(target instanceof Element) ||
    surface === null ||
    surface === undefined ||
    target === surface
  ) {
    return false;
  }
  const match = target.closest(selector);
  return match !== null && match !== surface && surface.contains(match);
};

/** What the canvas takes. */
export interface CanvasBehaviourOptions {
  /** Each step's card on the canvas, by its ID, in canvas units. */
  rects?: ReadonlyMap<string, SpatialRect>;
  /** The box the whole drawing stands in, in canvas units. */
  bounds?: SpatialRect;
  /** Room above the drawing, clear of what floats over the frame's top, in screen pixels. */
  roomAbove?: number;
  /** Room taken at the frame's right by a docked overlay (a step's panel or a tool's window), in screen pixels. */
  dockWidth?: number;
  /** Opens a step. */
  onOpen?: (id: string) => void;
  /** What a screen reader hears after a zoom key, in the page's language. */
  zoomWords?: (zoom: number) => string;
  /** The step open, by its ID; null for none. */
  chosen?: string | null;
  /** What holds something typed that isn't saved, its panel closed, by its ID. */
  unsaved?: readonly string[];
}

// The canvas's view: it opens at full size, or a little under where that
// shows more of it, so every word reads, centred on the drawing where it
// fits across the frame, else from its left edge,
// where what starts it stands (the drawing reads left to right); an arrow
// on each edge the drawing runs past goes on that way. Fit shows all
// of it, from 20% to full size; the zoom buttons step by 10%, from 20% to
// 150%. The UI SDK's own + and - keys zoom by its steps within that range.

/** Room at its sides, in screen pixels: the drawing's box keeps some of its own. */
export const ROOM_SIDES = 4;
/** Room under the drawing when fitted, for the zoom bar at the canvas's foot. */
export const ROOM_BELOW = 96;
const MIN_ZOOM = 0.2;
/** It never opens smaller than this: every word still reads. */
export const LEAST_OPEN = 0.85;
const MAX_ZOOM = 1.5;

/** Everything typed is saved. */
const allSaved: readonly string[] = [];

/** No step has had focus yet: the first takes the tab stop. */
const noFocus: string | null = null;

const noRect: SpatialRect = { left: 0, top: 0, right: 0, bottom: 0 };

/** An edge of the frame the drawing may run past. */
export type Edge = "left" | "right" | "top" | "bottom";

/** How much of the drawing must stand past an edge before the frame says so, in screen pixels. */
const PAST_EDGE = 48;
/** How much of the frame its arrows move on by. */
const PAGE = 0.75;
/** The least room round what the view goes to, in screen pixels. */
const ROOM_ROUND = 12;
/** How much of the room to spare stands over the drawing, under what floats over it: it stands a little over the middle. */
const OVER = 0.4;

/**
 * Where the view goes along one axis when asked for `wanted`, standing at
 * `at`: `start` has the drawing's start at the frame's, `end` its end at the
 * frame's end. A drawing that fits stays once all of it shows; neither end
 * of a longer one comes further in than its own edge.
 */
const heldTo = (
  wanted: number,
  at: number,
  start: number,
  end: number
): number => {
  const least = Math.min(start, end);
  const most = Math.max(start, end);
  return start <= end && at >= least && at <= most
    ? at
    : Math.min(most, Math.max(least, wanted));
};

/** Where the view stands across `drawing` at `zoom` in a frame `width` wide: centred where it fits, else from its left edge. */
const acrossAt = (zoom: number, drawing: SpatialRect, width: number): number =>
  Math.max(ROOM_SIDES, (width - (drawing.right - drawing.left) * zoom) / 2) -
  drawing.left * zoom;

/** The shift of `[start, end]` that is least and brings it between `from` and `to`; its start wins where it can't fit. */
const leastShift = (
  start: number,
  end: number,
  from: number,
  to: number
): number => Math.max(from - start, Math.min(0, to - end));

/** The ground's dots, a step apart at full size, in screen pixels. */
const GRID = 20;
/** How far the dots layer bleeds past the frame on every edge (must exceed max `gridAt(zoom)` = 30px). */
const DOTS_BLEED = 40;

/** Modulo offset in `[0, step)` so translating the bled dots layer stays aligned with `at` without repainting. */
const dotShift = (at: number, step: number): number =>
  (((at + DOTS_BLEED) % step) + step) % step;
/** How far apart they stand at `zoom`: every other one goes before they crowd. */
const gridAt = (zoom: number): number => {
  let step = GRID * zoom;
  while (step < GRID * 0.7) {
    step *= 2;
  }
  return step;
};

/** Where a step's card stands in the frame, and the frame's size, in screen pixels. */
export interface CardPlace extends SpatialRect {
  frame: { width: number; height: number };
}

export const canvasBehaviour = definePrimitive({
  name: "workflow-canvas",
  options: {
    rects: "value",
    bounds: "value",
    roomAbove: "value",
    dockWidth: "value",
    onOpen: "callback",
    zoomWords: "value",
    chosen: "value",
    unsaved: "value",
  },
  state: (options: CanvasBehaviourOptions) => ({
    viewport: { x: 0, y: 0, zoom: 1 } satisfies Viewport,
    focused: noFocus,
    chosen: options.chosen ?? null,
    unsaved: options.unsaved ?? allSaved,
    // The frame's size, the drawing's box, and the right overlay's width,
    // for what stands past its edges.
    size: { width: 0, height: 0 },
    drawing: options.bounds ?? noRect,
    side: 0,
  }),
  // A pan, a zoom or an overlay opening changes live state alone: nothing renders.
  live: ["viewport", "size", "drawing", "side"],
  api: (context) => {
    // Whether the person has moved the view yet: until then, it opens
    // afresh whenever the frame's size or the drawing changes (the page
    // settling round it, Grasp writing it); after, it stays where they
    // left it. Either way a step open stays in view (`settle`).
    let moved = false;
    // Whether the view has stood on the drawing yet (`showAt`): a step
    // open as the canvas opens (a link to it) is made room for from where
    // the drawing stands across the frame, never from its corner.
    let placed = false;
    // What the open step's panel takes of the frame (`makeRoom`): its right
    // edge as a floating overlay on a wide canvas, or its foot as a sheet
    // over a narrow one. Kept apart from a docked tool window's right edge
    // (`toolSide`) so switching straight between the two never clears it.
    let stepRoom = { below: 0, side: 0 };
    let toolSide = 0;
    const side = (): number => Math.max(stepRoom.side, toolSide);
    const syncSide = (): void => {
      const next = side();
      if (context.store.get().side !== next) {
        context.store.set({ side: next });
      }
    };
    const viewport = createViewport(context, {
      key: "viewport",
      surface: () => context.element("root"),
      set: (value, { reason }) => {
        if (reason !== "imperative") {
          // Where the person put it, it stands: never placed over again.
          moved = true;
          placed = true;
        }
        // The browser scrolls the pane for what it finds or focuses, as far
        // as it likes: never past the drawing, as in any scroller.
        context.store.set({
          viewport:
            reason === "find-in-page" || reason === "focus-in"
              ? // oxlint-disable-next-line no-use-before-define -- called once both are made
                withinDrawing(value)
              : value,
        });
        return true;
      },
      minZoom: () => MIN_ZOOM,
      maxZoom: () => MAX_ZOOM,
      message: (zoom) =>
        context.options().zoomWords?.(zoom) ??
        `Zoom ${String(Math.round(zoom * 100))}%`,
    });
    const roving = createRovingFocus(context, {
      slot: "step",
      key: "focused",
      move: spatialMove({
        rect: (_el, key) => context.options().rects?.get(key) ?? noRect,
      }),
    });
    /** The frame's size, or none while it has none (its view away). */
    const frame = (): { width: number; height: number } | undefined => {
      const box = context.element("root")?.getBoundingClientRect();
      return box === undefined || box.width === 0 || box.height === 0
        ? undefined
        : { width: box.width, height: box.height };
    };
    /**
     * The view as it shows, to move it from. The browser says that it
     * scrolled the pane (to a card focused or pressed out of view) only a
     * frame later: taken in here first (`bindFindable`), or that scroll
     * would come on top of the move made meanwhile.
     */
    const shown = (): Viewport => {
      context.element("pane")?.dispatchEvent(new Event("scroll"));
      return viewport.get();
    };
    /** `next`, a pan, held to the drawing (`heldTo`). */
    const withinDrawing = (next: Viewport): Viewport => {
      const { bounds, roomAbove = 0 } = context.options();
      const size = frame();
      if (bounds === undefined || size === undefined) {
        return next;
      }
      const now = viewport.get();
      const rightEdge = side() > 0 ? side() + ROOM_ROUND : ROOM_SIDES;
      return {
        zoom: next.zoom,
        x: heldTo(
          next.x,
          now.x,
          ROOM_SIDES - bounds.left * next.zoom,
          size.width - rightEdge - bounds.right * next.zoom
        ),
        y: heldTo(
          next.y,
          now.y,
          roomAbove - bounds.top * next.zoom,
          size.height -
            Math.max(ROOM_BELOW, stepRoom.below) -
            bounds.bottom * next.zoom
        ),
      };
    };
    /** The drawing at `zoom`: centred across where it fits, else from its left edge; from its top, where it stays as it grows down. */
    const showAt = (zoom: number): void => {
      const { bounds, roomAbove = 0 } = context.options();
      const size = frame();
      if (bounds === undefined || size === undefined) {
        return;
      }
      const spare =
        size.height -
        roomAbove -
        ROOM_BELOW -
        (bounds.bottom - bounds.top) * zoom;
      placed = true;
      viewport.setViewport({
        x: acrossAt(zoom, bounds, Math.max(0, size.width - toolSide)),
        y: roomAbove + Math.max(0, spare) * OVER - bounds.top * zoom,
        zoom,
      });
    };

    /** All of the drawing, never larger than full size nor smaller than `least`. */
    const fit = (least = MIN_ZOOM): void => {
      const { bounds, roomAbove = 0 } = context.options();
      const size = frame();
      if (bounds === undefined || size === undefined) {
        return;
      }
      const wide =
        (Math.max(1, size.width - toolSide) - ROOM_SIDES * 2) /
        Math.max(1, bounds.right - bounds.left);
      const tall =
        (size.height - roomAbove - ROOM_BELOW) /
        Math.max(1, bounds.bottom - bounds.top);
      showAt(Math.max(least, Math.floor(Math.min(1, wide, tall) * 20) / 20));
    };
    /**
     * Moves the view by `move`, gliding there: the view is there at once,
     * and the world is drawn catching up, so nothing waits for it. Whether
     * it moved.
     */
    const glide = (move: () => void): boolean => {
      const from = shown();
      move();
      const to = viewport.get();
      const world = context.element("world");
      if (
        to === from ||
        world?.animate === undefined ||
        matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        return to !== from;
      }
      world.animate(
        [
          {
            translate: `${String(from.x - to.x)}px ${String(from.y - to.y)}px`,
          },
          { translate: "0 0" },
        ],
        { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" }
      );
      return true;
    };
    /**
     * Brings `rect` into view the least way there is, clear of what floats
     * over the frame: the docked overlay at its right (`rightRoom`) or the
     * open step's sheet over its foot (`belowRoom`).
     */
    const bring = (
      rect: SpatialRect,
      belowRoom = stepRoom.below,
      rightRoom = side(),
      reason: "imperative" | "focus-in" = "imperative"
    ): void => {
      const size = frame();
      if (size === undefined) {
        return;
      }
      const { roomAbove = 0 } = context.options();
      const { x, y, zoom } = shown();
      const left = rect.left * zoom + x;
      const right = rect.right * zoom + x;
      const dx = leastShift(
        left,
        right,
        ROOM_ROUND,
        size.width - rightRoom - ROOM_ROUND
      );
      const top = rect.top * zoom + y;
      const bottom = rect.bottom * zoom + y;
      const foot = size.height - Math.max(ROOM_BELOW, belowRoom);
      // Its block's header over it too, where the frame is tall enough.
      const head = Math.min(
        roomAbove + STAGE_HEAD * zoom,
        foot - (bottom - top)
      );
      const dy = leastShift(top, bottom, Math.max(roomAbove, head), foot);
      if (dx !== 0 || dy !== 0) {
        viewport.panBy(dx, dy, { reason });
      }
    };
    /**
     * The view as the drawing or the frame changes: the open step kept in
     * view where it is, moved only as far as it takes; with none open,
     * afresh while the person hasn't moved the view.
     */
    const settle = (): void => {
      const { chosen } = context.store.get();
      const rect =
        chosen === null ? undefined : context.options().rects?.get(chosen);
      if (rect !== undefined) {
        // Not the person's move: the view still opens afresh after.
        bring(rect);
        return;
      }
      if (!moved) {
        fit(LEAST_OPEN);
      }
    };
    // A drawing that changes (the draft as someone writes it) settles the
    // view. Another step opened is the state's, for the two steps it
    // changes.
    let { rects, bounds, roomAbove } = context.options();
    context.onOptions((options) => {
      const chosen = options.chosen ?? null;
      if (context.store.get().chosen !== chosen) {
        context.store.set({ chosen });
      }
      if (chosen === null) {
        stepRoom = { below: 0, side: 0 };
        syncSide();
      }
      const unsaved = options.unsaved ?? allSaved;
      if (context.store.get().unsaved !== unsaved) {
        context.store.set({ unsaved });
      }
      if (
        options.rects === rects &&
        options.bounds === bounds &&
        options.roomAbove === roomAbove
      ) {
        return;
      }
      const was = chosen === null ? undefined : rects?.get(chosen);
      ({ rects, bounds, roomAbove } = options);
      context.store.set({ drawing: bounds ?? noRect });
      const now = chosen === null ? undefined : rects?.get(chosen);
      if (was !== undefined && now !== undefined) {
        const dx = was.left - now.left;
        const dy = was.top - now.top;
        if (dx === 0 && dy === 0) {
          return;
        }
        // Steps came or went before the open one: it stays where it stood.
        const { zoom } = viewport.get();
        viewport.panBy(dx * zoom, dy * zoom, { reason: "imperative" });
      }
      settle();
    });
    /** Says the zoom, as the UI SDK's own zoom keys do. */
    const sayZoom = (): void => {
      const { zoom } = viewport.get();
      announce(
        context.options().zoomWords?.(zoom) ??
          `Zoom ${String(Math.round(zoom * 100))}%`
      );
    };
    return {
      viewport,
      roving,
      /** Fit, from its tools, where it then stays. */
      fit: () => {
        moved = true;
        fit();
        sayZoom();
      },
      /** The frame's size, as it is given one or it changes. */
      resize: (size: { width: number; height: number }) => {
        context.store.set({ size });
        settle();
      },
      /** Goes on past `edge`, most of the unobstructed frame at a time. */
      goOn: (edge: Edge) => {
        const { width = 0, height = 0 } = frame() ?? {};
        const usableWidth = Math.max(0, width - side());
        moved = true;
        glide(() => {
          viewport.panBy(
            { left: 1, right: -1, top: 0, bottom: 0 }[edge] *
              usableWidth *
              PAGE,
            { top: 1, bottom: -1, left: 0, right: 0 }[edge] * height * PAGE
          );
        });
      },
      /** Brings `rect` into view, where a line or a way leads: whether that moved the view. */
      show: (rect: SpatialRect): boolean => {
        moved = true;
        return glide(() => {
          bring(rect);
        });
      },
      /** Back to a size that reads round step `id`'s card, from one shown too small to: as someone opens it from the whole drawing. */
      makeReadable: (id: string) => {
        const rect = context.options().rects?.get(id);
        if (rect !== undefined && shown().zoom < LEAST_OPEN) {
          viewport.zoomTo(
            LEAST_OPEN,
            viewport.toScreen({
              x: (rect.left + rect.right) / 2,
              y: (rect.top + rect.bottom) / 2,
            }),
            { reason: "imperative" }
          );
        }
      },
      /**
       * Makes room for step `id`'s panel — `side` of the frame's right where
       * it floats over a wide canvas, or `below` of its foot where it is a
       * sheet over a narrow one — and brings its card clear of it: nothing
       * moves where it stands clear already. The room is kept while a step
       * is open.
       */
      makeRoom: (id: string, room: { below: number; side: number }) => {
        stepRoom = room;
        syncSide();
        const rect = context.options().rects?.get(id);
        if (rect === undefined) {
          return;
        }
        // Someone works on it: the view stays theirs from here.
        moved = true;
        // Placed first, at once: it glides from where the drawing stands,
        // never from the frame's corner.
        const size = frame();
        if (!placed && bounds !== undefined && size !== undefined) {
          const now = shown();
          placed = true;
          viewport.setViewport({
            ...now,
            x: acrossAt(now.zoom, bounds, size.width),
          });
        }
        glide(() => {
          bring(rect, room.below, side());
        });
      },
      /**
       * Reserves or releases the right overlay's width for a docked tool
       * window (test-draft.tsx): while open, the view stays where it stood
       * and anything brought into view comes clear of it.
       */
      hold: (open = true) => {
        if (open) {
          moved = true;
          toolSide = context.options().dockWidth ?? 0;
        } else {
          toolSide = 0;
        }
        syncSide();
      },
      /** Where step `id`'s card stands in the frame. */
      placeOf: (id: string): CardPlace | undefined => {
        const rect = context.options().rects?.get(id);
        const size = frame();
        if (rect === undefined || size === undefined) {
          return undefined;
        }
        const { x, y, zoom } = viewport.get();
        return {
          left: rect.left * zoom + x,
          right: rect.right * zoom + x,
          top: rect.top * zoom + y,
          bottom: rect.bottom * zoom + y,
          frame: size,
        };
      },
      /** Focus to the first step, or to the frame with none: the step it was on is gone. */
      focusFirst: () => {
        const [first] = context.options().rects?.keys() ?? [];
        if (first === undefined) {
          context.element("root")?.focus();
          return;
        }
        roving.focus(first);
      },
      /** Zooms in or out by 10% at the middle of the canvas, from its tools. */
      zoomStep: (direction: 1 | -1) => {
        moved = true;
        const now = viewport.get().zoom;
        viewport.zoomTo(
          Math.min(
            MAX_ZOOM,
            Math.max(MIN_ZOOM, Math.round((now + direction * 0.1) * 10) / 10)
          )
        );
        sayZoom();
      },
      /** Brings step `id`'s card into view with room round it, as focus lands on it. */
      reveal: (id: string) => {
        const rect = context.options().rects?.get(id);
        if (rect !== undefined) {
          bring(rect, undefined, undefined, "focus-in");
        }
      },
      step: (id: string) => {
        context.options().onOpen?.(id);
      },
    };
  },
  slots: (slot) => ({
    // The frame: it clips the world and takes the gestures, and the zoom
    // keys from the step that has focus.
    root: slot({
      on: {
        wheel: (event, { el, api }) => {
          if (withinCanvas(event.target, el, POPUP_SURFACE)) {
            return;
          }
          api.viewport.wheel(event);
        },
        pointerdown: (event, { el, api }) => {
          // A press on a step, a popup, or anything else that acts inside
          // the frame is its own: only empty ground pans, as the viewport asks.
          if (
            event.defaultPrevented ||
            withinCanvas(event.target, el, INTERACTIVE)
          ) {
            return;
          }
          api.viewport.pointerdown(event);
        },
        keydown: (event, { api }) => {
          // Keys typed in a field (the picker's search, a step's panel) are
          // words, never the zoom's: `0`, `+` and `-` among them.
          if (typedIn(event.target)) {
            return;
          }
          api.viewport.keydown(event);
        },
      },
      // Opened once the frame has a size: while its view is away, it has
      // none. A size that changes after settles it.
      bind: (el, { api }) => {
        const sized = new ResizeObserver(() => {
          const { width, height } = el.getBoundingClientRect();
          if (width > 0 && height > 0) {
            api.resize({ width, height });
          }
        });
        sized.observe(el);
        return () => {
          sized.disconnect();
        };
      },
    }),
    // The ground's dots: translated on the compositor instead of repainting
    // `background-position` on a full-screen radial-gradient every wheel tick.
    dots: slot({
      live: live(({ viewport: { x, y, zoom } }) => {
        const step = gridAt(zoom);
        return {
          style: css({
            transform: `translate3d(${String(dotShift(x, step))}px, ${String(dotShift(y, step))}px, 0)`,
            "background-size": `${String(step)}px ${String(step)}px`,
          }),
        };
      }),
    }),
    // The way on past an edge of the frame, there while the drawing runs
    // past it (or behind a docked right overlay). A frame with no size yet shows none.
    beyond: slot<{ value: Edge }>({
      props: { value: "string" },
      live: live(
        (
          { viewport: { x, y, zoom }, size, drawing, side: right },
          { props }
        ) => {
          const past = {
            left: -(drawing.left * zoom + x),
            top: -(drawing.top * zoom + y),
            right: drawing.right * zoom + x - (size.width - right),
            bottom: drawing.bottom * zoom + y - size.height,
          }[props.value];
          return {
            hidden: size.width === 0 || past < PAST_EDGE ? "" : undefined,
          };
        }
      ),
      press: ({ api, props }) => {
        api.goOn(props.value);
      },
    }),
    // What a drawing gets only where the frame can't show it whole at a size
    // that reads, wherever the view stands: it comes and goes with the frame,
    // the overlay docked over its right or the drawing, never with a pan or
    // a zoom.
    cropped: slot({
      live: live(({ size, drawing, side }) => ({
        hidden:
          size.width === 0 ||
          ((drawing.right - drawing.left) * LEAST_OPEN <= size.width - side &&
            (drawing.bottom - drawing.top) * LEAST_OPEN <=
              size.height - ROOM_BELOW)
            ? ""
            : undefined,
      })),
    }),
    // What the browser scrolls, for find in page and focus: its scrolls
    // become pans.
    pane: slot({
      // The world is what moves; the pane passes presses through to the frame.
      bind: (el, { api }) => api.viewport.bindFindable(el),
    }),
    // Everything on the canvas, moved by one transform.
    world: slot({
      live: live((state, { api }) => ({ style: api.viewport.style(state) })),
    }),
    // A step's card: one tab stop for them all, the arrows to the nearest
    // step that way, Enter or Space to open it.
    step: slot<{ value: string }, { chosen: boolean; unsaved: boolean }>({
      props: { value: "string" },
      // Moving the tab stop, or opening another step, renders the two
      // steps it leaves and lands on, not all.
      selects: selects({
        focused: ({ key }) => [key, null],
        chosen: ({ key }) => [key],
        unsaved: ({ key }) => [key],
      }),
      state: (state, { key }) => ({
        chosen: state.chosen === key,
        unsaved: state.unsaved.includes(key),
      }),
      attrs: (state, part) => ({
        type: "button",
        tabindex: part.api.roving.tabIndex(state, part),
        "aria-pressed": String(state.chosen === part.key),
      }),
      press: ({ api, key }) => {
        api.step(key);
      },
      on: {
        keydown: (event, { el, api }) => {
          if (el !== undefined && el !== null) {
            api.roving.keydown(event, el);
          }
        },
        focus: (_event, { api, key }) => {
          // Never under a pointer pressing it: the press would miss it.
          if (isFocusFromKeyboard()) {
            api.reveal(key);
          }
        },
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
    // Where a step's menu stands, which shows while its step is open.
    menu: slot<{ value: string }, { chosen: boolean }>({
      props: { value: "string" },
      selects: selects({
        focused: [],
        chosen: ({ key }) => [key],
        unsaved: [],
      }),
      state: (state, { key }) => ({ chosen: state.chosen === key }),
    }),
    // The zoom, as a figure between the zoom buttons: the one part that
    // renders again as the view zooms.
    zoom: slot<object, { zoom: number }>({
      state: (state) => ({ zoom: state.viewport.zoom }),
    }),
  }),
});
