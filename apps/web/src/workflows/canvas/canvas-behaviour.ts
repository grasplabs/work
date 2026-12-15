import { announce } from "@grasp-os/ui/lib/utils";
import {
  createRovingFocus,
  createViewport,
  definePrimitive,
  live,
  selects,
  spatialMove,
} from "@ui-sdk/core";
import type { SpatialRect, Viewport } from "@ui-sdk/core";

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
// - The open step (`chosen`) is the page's option, copied into the state
//   as it changes (`onOptions`) and read by each step through `selects`,
//   as the tab stop is: opening a step renders the step it leaves and the
//   one it opens, not all. Not `sync`: a synced option is rendered ahead
//   through every part, which would render every step.
//
// The world's style is the viewport's; everything else is StyleX's.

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
  /** Opens a step. */
  onOpen?: (id: string) => void;
  /** What a screen reader hears after a zoom key, in the page's language. */
  zoomWords?: (zoom: number) => string;
  /** The step open, by its ID; null for none. */
  chosen?: string | null;
}

// The canvas's view: it opens at 100%, from the drawing's top, centred on
// it where it fits across the frame, else from its left edge, where what
// starts it stands (the drawing reads left to right); Fit shows as much of
// it as reads, never below 40%; the zoom buttons step by 10%, from 20% to
// 150%. The UI SDK's own + and - keys zoom by its steps within that range.

/** Room at its sides, in screen pixels. */
const ROOM_SIDES = 48;
/** Room under the drawing when fitted, for the zoom bar at the canvas's foot. */
const ROOM_BELOW = 96;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 1.5;
/** Fit never goes below this: smaller, a step can't be read. */
const LEAST_FIT = 0.4;

/** No step has had focus yet: the first takes the tab stop. */
const noFocus: string | null = null;

const noRect: SpatialRect = { left: 0, top: 0, right: 0, bottom: 0 };

export const canvasBehaviour = definePrimitive({
  name: "workflow-canvas",
  options: {
    rects: "value",
    bounds: "value",
    roomAbove: "value",
    onOpen: "callback",
    zoomWords: "value",
    chosen: "value",
  },
  state: (options: CanvasBehaviourOptions) => ({
    viewport: { x: 0, y: 0, zoom: 1 } satisfies Viewport,
    focused: noFocus,
    chosen: options.chosen ?? null,
  }),
  // A pan or a zoom changes the world's transform alone: nothing renders.
  live: ["viewport"],
  api: (context) => {
    // Whether the person has moved the view yet: until then, it opens
    // afresh whenever the frame's size or the drawing changes (the page
    // settling round it, a panel docking beside it, Grasp writing it);
    // after, it stays where they left it. Either way a step open stays in
    // view (`settle`).
    let moved = false;
    const viewport = createViewport(context, {
      key: "viewport",
      surface: () => context.element("root"),
      set: (value, { reason }) => {
        if (reason !== "imperative") {
          moved = true;
        }
        context.store.set({ viewport: value });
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
    /** The drawing at `zoom`, from its top: centred across where it fits, else from its left edge. */
    const showAt = (zoom: number): void => {
      const { bounds, roomAbove = 0 } = context.options();
      const size = frame();
      if (bounds === undefined || size === undefined) {
        return;
      }
      const fits =
        (bounds.right - bounds.left) * zoom <= size.width - ROOM_SIDES * 2;
      viewport.setViewport({
        x: fits
          ? size.width / 2 - ((bounds.left + bounds.right) / 2) * zoom
          : ROOM_SIDES - bounds.left * zoom,
        y: roomAbove - bounds.top * zoom,
        zoom,
      });
    };
    /** How it opens: at 100%, from its start. */
    const open = (): void => {
      showAt(1);
    };
    /** As much of the drawing as reads, from its top: never larger than full size, never below 40%. */
    const fit = (): void => {
      const { bounds, roomAbove = 0 } = context.options();
      const size = frame();
      if (bounds === undefined || size === undefined) {
        return;
      }
      const wide =
        (size.width - ROOM_SIDES * 2) / Math.max(1, bounds.right - bounds.left);
      const tall =
        (size.height - roomAbove - ROOM_BELOW) /
        Math.max(1, bounds.bottom - bounds.top);
      showAt(
        Math.max(LEAST_FIT, Math.floor(Math.min(1, wide, tall) * 20) / 20)
      );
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
        viewport.reveal(rect, { padding: 24 }, { reason: "imperative" });
        return;
      }
      if (!moved) {
        open();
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
      if (
        options.rects === rects &&
        options.bounds === bounds &&
        options.roomAbove === roomAbove
      ) {
        return;
      }
      ({ rects, bounds, roomAbove } = options);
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
      /** Fit, from its tools: as much as reads, where it then stays. */
      fit: () => {
        moved = true;
        fit();
        sayZoom();
      },
      open,
      settle,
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
          viewport.reveal(rect, { padding: 24 });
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
            api.settle();
          }
        });
        sized.observe(el);
        return () => {
          sized.disconnect();
        };
      },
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
    step: slot<{ value: string }, { chosen: boolean }>({
      props: { value: "string" },
      // Moving the tab stop, or opening another step, renders the two
      // steps it leaves and lands on, not all.
      selects: selects({
        focused: ({ key }) => [key, null],
        chosen: ({ key }) => [key],
      }),
      state: (state, { key }) => ({ chosen: state.chosen === key }),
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
          api.reveal(key);
        },
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
    // The zoom, as a figure between the zoom buttons: the one part that
    // renders again as the view zooms.
    zoom: slot<object, { zoom: number }>({
      state: (state) => ({ zoom: state.viewport.zoom }),
    }),
  }),
});
