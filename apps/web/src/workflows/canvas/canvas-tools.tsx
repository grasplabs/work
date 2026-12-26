import { Button } from "@grasp-os/ui/components/button";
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
import { styles } from "./canvas.styles.ts";
import { FindStep } from "./find-step.tsx";

// What stands over the canvas and holds it: the ground that pans and zooms,
// the notice over its top, the tools at its foot, and the arrows to what is
// out of the frame.

/** Room above the drawing, clear of what floats over the canvas's top, in screen pixels. */
export const ROOM_ABOVE = 72;

/** Where each of the frame's arrows stands, clear of what floats there. */
const edges = stylex.create({
  // At their edge's foot: at mid height they would stand on a block's ports.
  left: { insetInlineStart: space["4"], insetBlockEnd: ROOM_ABOVE },
  right: { insetInlineEnd: space["4"], insetBlockEnd: ROOM_ABOVE },
  top: { insetBlockStart: ROOM_ABOVE, insetInline: 0 },
  bottom: { insetBlockEnd: ROOM_ABOVE, insetInline: 0 },
});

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

/** What floats over the canvas's top: its builders' tools, and what is happening to the draft. */
export const Top = ({
  tools,
  notice,
  backOver,
}: {
  tools: ReactNode;
  notice: ReactNode;
  /** The page's way back floats over the tools' corner: they stand under it. */
  backOver: boolean;
}) => (
  <>
    {tools === undefined ? null : (
      <div {...stylex.props(styles.corner, backOver && styles.cornerUnder)}>
        {tools}
      </div>
    )}
    {notice === undefined ? null : (
      <div {...stylex.props(styles.notice)}>{notice}</div>
    )}
  </>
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

/** What stands at the canvas's foot: Find a step, its zoom, and Run. */
export const Foot = ({
  canvas,
  run,
  onFit,
  find,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  run: ReactNode;
  find: ComponentProps<typeof FindStep>;
  /** Before it fits: what stands over the drawing goes. */
  onFit: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.foot)}>
      <div {...stylex.props(styles.bar, styles.zoomBar)}>
        <fieldset {...stylex.props(styles.zoomGroup)}>
          <legend {...stylex.props(visuallyHidden)}>{t`Zoom`}</legend>
          {find.steps.length >= FIND_FROM ? <FindStep {...find} /> : null}
          {find.steps.length >= FIND_FROM_CROPPED &&
          find.steps.length < FIND_FROM ? (
            <WhileCropped canvas={canvas}>
              <FindStep {...find} />
            </WhileCropped>
          ) : null}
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
      {run === undefined ? null : (
        <div {...stylex.props(styles.bar, styles.runBar)}>{run}</div>
      )}
    </div>
  );
};

/**
 * The way on past `edge` of the frame, while the drawing runs past it: an
 * arrow, and a short word where the frame is narrow for the way it reads.
 * What is there may be steps or its End, so it says neither.
 */
export const Beyond = ({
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
