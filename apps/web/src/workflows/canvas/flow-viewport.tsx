import { Button } from "@grasp-os/ui/components/button";
import {
  ButtonGroup,
  ButtonGroupText,
} from "@grasp-os/ui/components/button-group";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@grasp-os/ui/components/resizable";
import {
  Icon,
  Maximize2Icon,
  MinusIcon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  media,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";

import { useChatBarShown } from "../../chat/global-chat.tsx";
import { formatPercent } from "../../format.ts";

// Concept E's ground (concept/workflow-canvas only): a field the drawing
// moves on freely, as a design tool's canvas does. Press and drag
// anywhere moves the view both ways, with no scrollbars to fight it
// (a drag that starts on a step moves the view too, and is not taken as
// a press); two fingers on a trackpad pan; a pinch, or the wheel with
// Ctrl or Cmd, zooms round the pointer; Space and drag pans over
// anything. A workflow opens at 100%; it zooms from 10%, where a whole
// workflow fits, to 200%. The keys: + and - zoom, 0 fits. The app has no canvas of its own yet,
// and AI Elements' Canvas is React Flow's, which the app does not carry:
// this is the least of it, written for the concept.

/** Where the view stands: the drawing's offset in the room and its scale. */
export interface View {
  x: number;
  y: number;
  scale: number;
}

/** A box in the drawing's own pixels. */
export interface DrawnBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

const MIN = 0.1;
const MAX = 2;
/** The room kept round what is fitted, in pixels each way. */
const MARGIN = 48;
/** How far the pointer moves before a press becomes a drag. */
const SLOP = 4;
/** The dots' pitch, as the other canvases draw them; it stays at every zoom, so a far view stays calm. */
const PITCH = 16;

const clamp = (scale: number): number => Math.min(Math.max(scale, MIN), MAX);

const place = stylex.create({
  // The controls stand over the bar: the band keeps the bar's room under them.
  over: (height: number) => ({
    paddingBlockEnd: `calc(${String(height)}px + 2 * ${space["4"]})`,
  }),
  // The band as tall as the chat's bar and the room the frame keeps round it (`space4` each side).
  band: (height: number) => ({
    minHeight: `calc(${String(height)}px + 2 * ${space["4"]})`,
  }),
  view: (x: number, y: number, scale: number) => ({
    transform: `translate(${String(x)}px, ${String(y)}px) scale(${String(scale)})`,
  }),
  dots: (x: number, y: number, pitch: number) => ({
    backgroundPosition: `${String(x)}px ${String(y)}px`,
    backgroundSize: `${String(pitch)}px ${String(pitch)}px`,
  }),
});

const styles = stylex.create({
  canvas: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  room: {
    position: "relative",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    cursor: "grab",
    touchAction: "none",
    userSelect: "none",
    backgroundColor: colors.muted,
    // A hairline dot with a soft edge, at the zoom's pitch (`dots` above).
    backgroundImage: `radial-gradient(circle at center, ${colors.border} ${sizes.hairline}, transparent calc(${sizes.hairline} * 1.4))`,
  },
  dragging: { cursor: "grabbing" },
  // The view gliding to a running step; under reduced motion it moves at once.
  glide: {
    transitionProperty: { default: "transform", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  drawing: {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    width: "max-content",
    transformOrigin: "0 0",
  },
  // What stands over the ground: its controls, at its corners.
  // Over the drawing's top, a band of its own: the drawing passes under
  // its edge, never under its controls.
  top: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    padding: space["4"],
    backgroundColor: colors.muted,
    borderBlockEndWidth: sizes.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The canvas's foot: a band of its own under the drawing, never over
  // it, its controls at its start. While the chat's bar stands at the
  // page's foot the band is as tall as the bar and its room round it, so
  // the bar stands in it beside the controls: one calm bar.
  foot: {
    flexShrink: 0,
    display: "grid",
    gridTemplateColumns: "1fr auto 1fr",
    alignItems: "center",
    gap: space["3"],
    paddingInline: space["4"],
    paddingBlock: space["3"],
    backgroundColor: colors.muted,
    borderBlockStartWidth: sizes.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  part: { pointerEvents: "auto", justifySelf: "start" },
  // The canvas's tools and its zoom, side by side.
  tools: { display: "flex", alignItems: "center", gap: space["2"] },
  // The steps to add beside the ground, the ground taking the rest.
  middle: {
    display: "flex",
    flexGrow: 1,
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  // The canvas over a run's drawer, the two sharing the height.
  split: { flexGrow: 1, minHeight: 0 },
  // Under the chat's bar: no part in the middle, where the bar stands.
  // The controls level with the bar's box, under the warning it may carry.
  under: {
    gridTemplateColumns: "1fr",
    alignItems: "end",
    paddingBlockEnd: space["6"],
  },
});

/** The chat's idle bar's height while it stands at the page's foot (app-frame.tsx's dock), or none. */
const useBarBox = (
  shown: boolean
): { width: number; height: number } | null => {
  const [box, setBox] = useState<{ width: number; height: number } | null>(
    null
  );
  useEffect(() => {
    const bar = shown
      ? document.querySelector<HTMLElement>(
          "[data-slot=app-shell-dock] > * > *"
        )
      : null;
    if (bar === null) {
      return () => {
        // No bar to follow.
      };
    }
    const observer = new ResizeObserver(() => {
      const { width, height } = bar.getBoundingClientRect();
      setBox({ width: Math.ceil(width), height: Math.ceil(height) });
    });
    observer.observe(bar);
    return () => {
      observer.disconnect();
    };
  }, [shown]);
  return shown ? box : null;
};

/** The zoom controls' width and the room kept between them and the chat's bar. */
const CONTROLS = 180;

/** Takes a click that ends a drag, so it presses nothing. */
const swallow = (click: MouseEvent): void => {
  click.stopPropagation();
  click.preventDefault();
};

/** Whether a key press belongs to a field or a menu, not to the canvas. */
const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest("input, textarea, select, [role='menu']") !== null);

/** The least shift along one axis that brings `lo`..`hi` between `from` and `to`; the first's (`own`) when they do not all fit. */
const shift = (
  lo: number,
  hi: number,
  own: [number, number],
  from: number,
  to: number
): number => {
  if (hi - lo > to - from) {
    // They do not all fit: the first stands in, as near the middle of the rest as that allows.
    const [a, b] = own;
    const middle = (from + to - lo - hi) / 2;
    return Math.min(Math.max(middle, from - a), to - b);
  }
  if (lo < from) {
    return from - lo;
  }
  return Math.min(0, to - hi);
};

/** The view, the room and the drawing it moves, and the ways to move it. */
export const useFlowView = () => {
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const [room, setRoom] = useState<HTMLDivElement | null>(null);
  const [drawing, setDrawing] = useState<HTMLDivElement | null>(null);
  const [placed, setPlaced] = useState(false);
  /** The height of the controls over the ground's top: what Fit keeps clear. */
  const [inset, setInset] = useState(0);
  /** The room's size, kept as it changes: what a layout fits itself to. */
  const [size, setSize] = useState({ width: 1200, height: 800 });
  useEffect(() => {
    if (room === null) {
      return () => {
        // No room yet.
      };
    }
    const observer = new ResizeObserver(() => {
      setSize({ width: room.clientWidth, height: room.clientHeight });
    });
    observer.observe(room);
    return () => {
      observer.disconnect();
    };
  }, [room]);
  /** Shows `box` whole, centred, at no more than `most`. */
  const fitBox = (box: DrawnBox, most = 1): void => {
    if (room === null) {
      return;
    }
    const width = room.clientWidth;
    const height = room.clientHeight;
    const scale = clamp(
      Math.min(
        (width - MARGIN * 2) / Math.max(box.width, 1),
        (height - inset - MARGIN * 2) / Math.max(box.height, 1),
        most
      )
    );
    setView({
      scale,
      x: (width - box.width * scale) / 2 - box.left * scale,
      y: inset + (height - inset - box.height * scale) / 2 - box.top * scale,
    });
  };
  /** The whole drawing, at no more than 100%. */
  const fit = (): void => {
    if (drawing !== null) {
      fitBox({
        left: 0,
        top: 0,
        width: drawing.offsetWidth,
        height: drawing.offsetHeight,
      });
    }
  };
  /** At 100%, the drawing `top` down from the room's top and `left` in from its left: where a workflow opens. */
  const start = (top: number, left = 0): void => {
    setView({ scale: 1, x: left, y: top });
  };
  /** Zooms by `factor` round a point of the room, its middle when none is given. */
  const zoomAt = (factor: number, at?: { x: number; y: number }): void => {
    const px = at?.x ?? (room?.clientWidth ?? 0) / 2;
    const py = at?.y ?? (room?.clientHeight ?? 0) / 2;
    setView((now) => {
      const scale = clamp(now.scale * factor);
      const ratio = scale / now.scale;
      return {
        scale,
        x: px - (px - now.x) * ratio,
        y: py - (py - now.y) * ratio,
      };
    });
  };
  /**
   * Moves the view the least it must so the first element `selectors`
   * match (a step) stands whole in the room: down, with the rest beside
   * it where they fit; across only when it does not stand in the room
   * across, so a step already in view across moves only up or down.
   * Nothing is zoomed.
   */
  /** Whether the view glides to where it goes next, rather than jumping: while a run plays. */
  const [gliding, setGliding] = useState(false);
  const reveal = (...selectors: string[]): void => {
    if (room === null || drawing === null) {
      return;
    }
    const boxes = selectors.flatMap((selector) => {
      const element = drawing.querySelector(selector);
      return element === null ? [] : [element.getBoundingClientRect()];
    });
    const [first] = boxes;
    if (first === undefined) {
      return;
    }
    const frame = room.getBoundingClientRect();
    // Across: only when the step does not stand whole in the room, and
    // then the least move that brings it in with a card's start on the
    // room's edge, so no card is cut there.
    const from = frame.left + MARGIN;
    const to = frame.right - MARGIN;
    const inside = (dx: number): boolean =>
      first.left + dx >= from && first.right + dx <= to;
    const starts = [
      ...drawing.querySelectorAll("[data-node]:not([data-node^='group:'])"),
    ].map((card) => card.getBoundingClientRect().left);
    const dx = inside(0)
      ? 0
      : (starts
          .map((left) => from - left)
          .filter(inside)
          .toSorted((a, b) => Math.abs(a) - Math.abs(b))[0] ??
        shift(first.left, first.right, [first.left, first.right], from, to));
    // Down: the step and the others with it where they fit, else the step.
    const dy = shift(
      Math.min(...boxes.map((box) => box.top)),
      Math.max(...boxes.map((box) => box.bottom)),
      [first.top, first.bottom],
      frame.top + MARGIN,
      frame.bottom - MARGIN
    );
    if (dx !== 0 || dy !== 0) {
      setView((now) => ({ ...now, x: now.x + dx, y: now.y + dy }));
    }
  };
  /** Takes the drawing as it attaches, and places it at first: at 100%, from its start, in the middle of the room's height. */
  const attach = (element: HTMLDivElement | null): void => {
    setDrawing(element);
    const around = element?.parentElement;
    if (placed || element === null || around === null || around === undefined) {
      return;
    }
    setPlaced(true);
    setView({
      scale: 1,
      x: MARGIN,
      y: Math.max(MARGIN, (around.clientHeight - element.offsetHeight) / 2),
    });
  };
  return {
    inset,
    setInset,
    size,
    view,
    setView,
    room,
    setRoom,
    drawing,
    attach,
    fit,
    fitBox,
    start,
    zoomAt,
    reveal,
    /** Moves the view as `reveal` does, gliding there within the interface's 300ms. */
    glideTo: (selector: string): void => {
      setGliding(true);
      reveal(selector);
      setTimeout(() => {
        setGliding(false);
      }, 320);
    },
    gliding,
  };
};

export type FlowView = ReturnType<typeof useFlowView>;

/** The ground: the drawing, moved and zoomed freely, its controls over it. */
export const FlowViewport = ({
  flow,
  label,
  children,
  top,
  foot,
  over,
  side,
  drawer,
  tools,
}: {
  flow: FlowView;
  /** What the drawing is, for a screen reader. */
  label: string;
  children: ReactNode;
  /** Over the ground's top: the canvas's own controls. */
  top?: ReactNode;
  /** In the middle of its foot. */
  foot?: ReactNode;
  /** Over the ground, where it places itself: a sheet beside a step. */
  over?: ReactNode;
  /** Beside the ground at its start, the ground narrowing for it: the steps to add. */
  side?: ReactNode;
  /** Under the ground, over its foot, the ground shortening for it: a run's drawer. */
  drawer?: ReactNode;
  /** Before the zoom in the foot: the canvas's own tools. */
  tools?: ReactNode;
}) => {
  const { t } = useLingui();
  const { view, setView, room, setRoom, attach, fit, zoomAt } = flow;
  const barBox = useBarBox(useChatBarShown());
  const bar = barBox?.height ?? null;
  // Beside the bar where the room either side of it holds the controls;
  // above it, in the same band, where it does not (a narrow window).
  const above =
    barBox !== null && (flow.size.width - barBox.width) / 2 < CONTROLS;
  const [dragging, setDragging] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  // A press in progress: where it last was, and whether it has become a drag.
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  // The wheel: two fingers pan, a pinch or Ctrl/Cmd zooms round the
  // pointer. Not React's listener: it must be able to keep the page still.
  useEffect(() => {
    if (room === null) {
      return () => {
        // No room yet.
      };
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const frame = room.getBoundingClientRect();
        // A pinch sends small steps; a mouse wheel's notch is held to one.
        const step = Math.max(-50, Math.min(50, event.deltaY));
        zoomAt(Math.exp(-step * 0.01), {
          x: event.clientX - frame.left,
          y: event.clientY - frame.top,
        });
        return;
      }
      setView((now) => ({
        ...now,
        x: now.x - event.deltaX,
        y: now.y - event.deltaY,
      }));
    };
    room.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      room.removeEventListener("wheel", onWheel);
    };
  }, [room, setView, zoomAt]);

  // The keys: + and - zoom, 0 fits, Space held lets a drag pan over anything.
  useEffect(() => {
    const onDown = (event: KeyboardEvent): void => {
      if (typing(event.target) || event.altKey) {
        return;
      }
      if (event.key === " ") {
        if (event.target === document.body) {
          event.preventDefault();
        }
        setSpaceHeld(true);
      } else if (event.key === "+" || event.key === "=") {
        zoomAt(1.25);
      } else if (event.key === "-") {
        zoomAt(0.8);
      } else if (event.key === "0" && !event.ctrlKey && !event.metaKey) {
        fit();
      }
    };
    const onUp = (event: KeyboardEvent): void => {
      if (event.key === " ") {
        setSpaceHeld(false);
      }
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, [fit, zoomAt]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !(event.target instanceof HTMLElement)) {
      return;
    }
    // A control other than a step (a +, a menu, a zoom button) keeps its
    // press, unless Space is held.
    const control = event.target.closest(
      "button, a, input, textarea, select, [role='menu']"
    );
    const step = event.target.closest("[data-node]");
    if (control !== null && step === null && !spaceHeld) {
      return;
    }
    // A card that can be dragged moves itself; the ground stays (Space held, it pans).
    if (event.target.closest("[data-drag]") !== null && !spaceHeld) {
      return;
    }
    press.current = { x: event.clientX, y: event.clientY, moved: false };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const at = press.current;
    if (at === null) {
      return;
    }
    const dx = event.clientX - at.x;
    const dy = event.clientY - at.y;
    if (!at.moved && Math.hypot(dx, dy) < SLOP) {
      return;
    }
    if (!at.moved) {
      at.moved = true;
      setDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    at.x = event.clientX;
    at.y = event.clientY;
    setView((now) => ({ ...now, x: now.x + dx, y: now.y + dy }));
  };
  const onPointerUp = (): void => {
    const moved = press.current?.moved ?? false;
    press.current = null;
    setDragging(false);
    if (moved) {
      // The click that follows a drag is the drag's, not a press on a step.
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => {
        window.removeEventListener("click", swallow, { capture: true });
      }, 0);
    }
  };

  // The canvas: what stands beside it, and the room that pans and zooms.
  const middle = (
    <div {...stylex.props(styles.middle)}>
      {side}
      <div
        onPointerCancel={onPointerUp}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        ref={setRoom}
        {...stylex.props(
          styles.room,
          (dragging || spaceHeld) && styles.dragging,
          place.dots(view.x, view.y, PITCH)
        )}
      >
        <div
          ref={attach}
          {...stylex.props(
            styles.drawing,
            place.view(view.x, view.y, view.scale),
            flow.gliding && styles.glide
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
  return (
    <section aria-label={label} {...stylex.props(styles.canvas)}>
      {top === undefined ? null : (
        <div {...stylex.props(styles.top)}>
          <span {...stylex.props(styles.part)}>{top}</span>
        </div>
      )}
      {/* A run's drawer under the canvas, the line between them dragged to give either more room. */}
      {drawer === undefined ? (
        middle
      ) : (
        <ResizablePanelGroup orientation="vertical" style={styles.split}>
          <ResizablePanel minSize="30%">{middle}</ResizablePanel>
          <ResizableHandle aria-label={t`Resize the run's panel`} />
          <ResizablePanel defaultSize="34%" maxSize="70%" minSize="18%">
            {drawer}
          </ResizablePanel>
        </ResizablePanelGroup>
      )}
      {over}
      <div
        {...stylex.props(
          styles.foot,
          bar !== null && styles.under,
          bar !== null && place.band(bar),
          above && bar !== null && place.over(bar)
        )}
      >
        <span {...stylex.props(styles.part, styles.tools)}>
          {tools}
          <ButtonGroup aria-label={t`Zoom`}>
            <Button
              aria-label={t`Zoom out`}
              disabled={view.scale <= MIN}
              onClick={() => {
                zoomAt(0.8);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={MinusIcon} />
            </Button>
            <ButtonGroupText>{formatPercent(view.scale)}</ButtonGroupText>
            <Button
              aria-label={t`Zoom in`}
              disabled={view.scale >= MAX}
              onClick={() => {
                zoomAt(1.25);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={PlusIcon} />
            </Button>
            <Button
              aria-label={t`Fit to view`}
              onClick={fit}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={Maximize2Icon} />
            </Button>
          </ButtonGroup>
        </span>
        {foot === undefined || bar !== null ? null : (
          <span {...stylex.props(styles.part)}>{foot}</span>
        )}
        {/* Keeps the foot's middle in the middle. */}
        {bar === null ? <span /> : null}
      </div>
    </section>
  );
};
