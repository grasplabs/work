import {
  createRovingFocus,
  createViewport,
  definePrimitive,
  live,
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
//
// The world's style is the viewport's; everything else is StyleX's.

/** What the canvas takes. */
export interface CanvasBehaviourOptions {
  /** Each step's card on the canvas, by its ID, in canvas units. */
  rects?: ReadonlyMap<string, SpatialRect>;
  /** The box the whole drawing stands in, in canvas units. */
  bounds?: SpatialRect;
  /** Opens a step. */
  onOpen?: (id: string) => void;
  /** What a screen reader hears after a zoom key, in the page's language. */
  zoomWords?: (zoom: number) => string;
}

/** The room kept round the drawing when it is fitted, in screen pixels. */
const FIT_PADDING = 48;

/** Below this, the whole drawing is too small to read: it opens at 100%, from its start. */
const LEAST_OPENING_ZOOM = 0.5;

/** No step has had focus yet: the first takes the tab stop. */
const noFocus: string | null = null;

const noRect: SpatialRect = { left: 0, top: 0, right: 0, bottom: 0 };

export const canvasBehaviour = definePrimitive({
  name: "workflow-canvas",
  options: {
    rects: "value",
    bounds: "value",
    onOpen: "callback",
    zoomWords: "value",
  },
  state: (_options: CanvasBehaviourOptions) => ({
    viewport: { x: 0, y: 0, zoom: 1 } satisfies Viewport,
    focused: noFocus,
  }),
  // A pan or a zoom changes the world's transform alone: nothing renders.
  live: ["viewport"],
  api: (context) => {
    // Whether the person has moved the view yet: until then, it opens
    // afresh whenever the frame's size changes (the page settling round
    // it, a panel docking beside it); after, it stays where they left it.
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
      maxZoom: () => 2,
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
    const fit = (): void => {
      const { bounds } = context.options();
      if (bounds !== undefined) {
        viewport.fit(bounds, { padding: FIT_PADDING, maxZoom: 1 });
      }
    };
    /**
     * How it opens: the whole drawing when it reads at half its size or
     * more; else at 100%, from its start at the top, the rest to pan to:
     * centred where it is narrow enough, else on the start's own axis (0),
     * so the column it reads down stands in the middle (a phone).
     */
    const open = (): void => {
      fit();
      const { bounds } = context.options();
      const surface = context.element("root");
      if (
        bounds === undefined ||
        surface === undefined ||
        viewport.get().zoom >= LEAST_OPENING_ZOOM
      ) {
        return;
      }
      const { width } = surface.getBoundingClientRect();
      const across =
        bounds.right - bounds.left <= width
          ? (bounds.left + bounds.right) / 2
          : 0;
      viewport.setViewport({
        x: width / 2 - across,
        y: FIT_PADDING - bounds.top,
        zoom: 1,
      });
    };
    return {
      viewport,
      roving,
      /** Fit, from its tools: the whole drawing, where it then stays. */
      fit: () => {
        moved = true;
        fit();
      },
      open,
      moved: () => moved,
      /** Zooms in or out at the middle of the canvas, as + and - do, from its tools. */
      zoomBy: (factor: number) => {
        moved = true;
        viewport.zoomBy(factor);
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
        wheel: (event, { api }) => {
          api.viewport.wheel(event);
        },
        pointerdown: (event, { api }) => {
          // A press on a step is the step's: only empty ground pans.
          const { target } = event;
          if (
            target instanceof Element &&
            target.closest("[data-slot='workflow-canvas-step']") !== null
          ) {
            return;
          }
          api.viewport.pointerdown(event);
        },
        keydown: (event, { api }) => {
          api.viewport.keydown(event);
        },
      },
      // Opened once the frame has a size: while its view is away, it has none.
      bind: (el, { api }) => {
        const sized = new ResizeObserver(() => {
          const { width, height } = el.getBoundingClientRect();
          if (width > 0 && height > 0 && !api.moved()) {
            api.open();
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
      bind: (el, { api }) => api.viewport.bindFindable(el),
    }),
    // Everything on the canvas, moved by one transform.
    world: slot({
      live: live((state, { api }) => ({ style: api.viewport.style(state) })),
    }),
    // A step's card: one tab stop for them all, the arrows to the nearest
    // step that way, Enter or Space to open it.
    step: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (state, part) => ({
        type: "button",
        tabindex: part.api.roving.tabIndex(state, part),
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
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
  }),
});
