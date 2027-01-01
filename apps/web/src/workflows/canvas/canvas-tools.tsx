import { Button } from "@grasp-os/ui/components/button";
import { Separator } from "@grasp-os/ui/components/separator";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  Icon,
  ScanIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart } from "@ui-sdk/react/primitive";
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import type { ComponentProps, ReactNode } from "react";

import { canvasBehaviour } from "./canvas-behaviour.ts";
import type { Edge } from "./canvas-behaviour.ts";
import { canvasDock, dockMarker } from "./canvas-dock.stylex.ts";
import { styles } from "./canvas.styles.ts";
import { FindStep } from "./find-step.tsx";

// What stands over the canvas and holds it: the ground that pans and zooms,
// the notice over its top, the tools at its foot, and the arrows to what is
// out of the frame.

/** Room above the drawing, clear of what floats over the canvas's top, in screen pixels. */
export const ROOM_ABOVE = 72;
/** What centres an arrow (36px) on the line of the bar at the canvas's foot (40px, `space["4"]` up). */
const BESIDE_FOOT = 18;

/** A step's panel or a tool's window is open on the canvas (canvas-dock.stylex.ts). */
const DOCK_OPEN = ":not(:empty)";

/** Where each of the frame's arrows stands, clear of what floats there. */
const edges = stylex.create({
  // At their edge's foot: at mid height they would stand on a block's ports.
  // In line with the bar in its middle where there is room beside that, an
  // open overlay's taken off; else over it.
  foot: {
    insetBlockEnd: {
      default: ROOM_ABOVE,
      [canvasDock.docked]: BESIDE_FOOT,
      [canvasDock.snug]: {
        default: BESIDE_FOOT,
        [stylex.when.siblingBefore(DOCK_OPEN, dockMarker)]: ROOM_ABOVE,
      },
    },
  },
  left: { insetInlineStart: space["4"] },
  right: {
    insetInlineEnd: {
      default: space["4"],
      [canvasDock.docked]: {
        default: space["4"],
        [stylex.when.siblingBefore(DOCK_OPEN, dockMarker)]: canvasDock.clear,
      },
    },
  },
  top: {
    insetBlockStart: ROOM_ABOVE,
    insetInlineStart: 0,
    insetInlineEnd: {
      default: 0,
      [canvasDock.docked]: {
        default: 0,
        [stylex.when.siblingBefore(DOCK_OPEN, dockMarker)]: canvasDock.reach,
      },
    },
  },
  bottom: {
    insetBlockEnd: ROOM_ABOVE,
    insetInlineStart: 0,
    insetInlineEnd: {
      default: 0,
      [canvasDock.docked]: {
        default: 0,
        [stylex.when.siblingBefore(DOCK_OPEN, dockMarker)]: canvasDock.reach,
      },
    },
  },
});

/** The ground's dots, panned via GPU transform instead of background-position repaints. */
export const Dots = () =>
  usePart(
    canvasBehaviour,
    "dots",
    {},
    { "aria-hidden": true, ...stylex.props(styles.dots) },
    "div"
  );

/** Everything on the canvas, moved by the viewport's one transform. */
export const World = ({ children }: { children: ReactNode }) =>
  usePart(
    canvasBehaviour,
    "world",
    {},
    { ...stylex.props(styles.world), children },
    "div"
  );

/** What the browser scrolls, which the viewport turns into pans. */
export const Pane = ({ children }: { children: ReactNode }) =>
  usePart(
    canvasBehaviour,
    "pane",
    {},
    { ...stylex.props(styles.pane), children },
    "div"
  );

/** The zoom as a figure, between its buttons: said as it changes. */
const ZoomFigure = ({
  canvas,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
}) => {
  const { i18n } = useLingui();
  return usePart(
    canvas,
    "zoom",
    {},
    {
      ...stylex.props(styles.zoom),
      children: ({ zoom }: { zoom: number }) =>
        new Intl.NumberFormat(i18n.locale, { style: "percent" }).format(zoom),
    },
    "span"
  );
};

/** What floats over the canvas's top, in its middle: what is happening to the draft. */
export const Top = ({ notice }: { notice: ReactNode }) =>
  notice === undefined ? null : (
    <div {...stylex.props(styles.top)}>
      <div {...stylex.props(styles.notice)}>{notice}</div>
    </div>
  );

/** The fewest steps worth a list to find one in: fewer where some are out of sight. */
const FIND_FROM = 4;
const FIND_FROM_CROPPED = 2;

/** `children`, only where the frame can't show the whole drawing at a size that reads. */
const WhileCropped = ({
  canvas,
  children,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  children: ReactNode;
}) =>
  usePart(
    canvas,
    "cropped",
    {},
    { ...stylex.props(styles.whileCropped), children },
    "span"
  );

/**
 * What stands at the canvas's foot, on one bar: its builders' `tools` (Undo
 * and Redo), Find a step and its zoom; gone while a step's sheet stands over
 * it, where Tab would reach what nobody sees.
 */
export const Foot = ({
  canvas,
  docked,
  stepOpen,
  tools,
  onFit,
  find,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  docked: boolean;
  stepOpen: boolean;
  tools: ReactNode;
  find: ComponentProps<typeof FindStep>;
  /** Before it fits: what stands over the drawing goes. */
  onFit: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  const divider = (
    <Separator decorative orientation="vertical" style={styles.divider} />
  );
  // The line after it comes and goes with it.
  const finder = (
    <>
      <FindStep {...find} />
      {divider}
    </>
  );
  return stepOpen && !docked ? null : (
    <div {...stylex.props(styles.foot)}>
      <div {...stylex.props(styles.bar)}>
        {tools === undefined ? null : (
          <>
            {tools}
            {divider}
          </>
        )}
        {find.steps.length >= FIND_FROM ? finder : null}
        {find.steps.length >= FIND_FROM_CROPPED &&
        find.steps.length < FIND_FROM ? (
          <WhileCropped canvas={canvas}>{finder}</WhileCropped>
        ) : null}
        <fieldset {...stylex.props(styles.zoomGroup)}>
          <legend {...stylex.props(visuallyHidden)}>{t`Zoom`}</legend>
          <Button
            aria-label={t`Fit to the screen`}
            onClick={() => {
              onFit?.();
              canvas.api.fit();
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ScanIcon} />
          </Button>
          <Button
            aria-label={t`Zoom out`}
            onClick={() => {
              canvas.api.zoomStep(-1);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ZoomOutIcon} />
          </Button>
          <ZoomFigure canvas={canvas} />
          <Button
            aria-label={t`Zoom in`}
            onClick={() => {
              canvas.api.zoomStep(1);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ZoomInIcon} />
          </Button>
        </fieldset>
      </div>
    </div>
  );
};

/**
 * The way on past `edge` of the frame, while the drawing runs past it: an
 * arrow, and a short word where the frame is narrow for the way it reads.
 * What is there may be steps or its End, so it says neither.
 */
const Beyond = ({
  canvas,
  edge,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  edge: Edge;
}) => {
  const { t } = useLingui();
  const { icon, label } = {
    left: { icon: ArrowLeftIcon, label: t`More to the left` },
    right: { icon: ArrowRightIcon, label: t`More to the right` },
    top: { icon: ArrowUpIcon, label: t`More above` },
    bottom: { icon: ArrowDownIcon, label: t`More below` },
  }[edge];
  return usePart(
    canvas,
    "beyond",
    { value: edge },
    {
      type: "button",
      "aria-label": label,
      ...stylex.props(
        styles.beyond,
        edge === "right" && styles.beyondNamed,
        (edge === "left" || edge === "right") && edges.foot,
        edges[edge]
      ),
      children: (
        <>
          {edge === "right" ? (
            <span {...stylex.props(styles.beyondName)}>{t`More`}</span>
          ) : null}
          <Icon icon={icon} />
        </>
      ),
    },
    "button"
  );
};

/** The ways on past each edge of the frame (`Beyond`), but while a step's panel stands over the frame, which has its room. */
export const BeyondEdges = ({
  canvas,
  docked,
  stepOpen,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  docked: boolean;
  stepOpen: boolean;
}) =>
  stepOpen && !docked
    ? null
    : (["left", "right", "top", "bottom"] as const).map((edge) => (
        <Beyond canvas={canvas} edge={edge} key={edge} />
      ));
