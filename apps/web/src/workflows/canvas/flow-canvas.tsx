import { Button } from "@grasp-os/ui/components/button";
import {
  ButtonGroup,
  ButtonGroupText,
} from "@grasp-os/ui/components/button-group";
import {
  Icon,
  Maximize2Icon,
  MinusIcon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

// The ground a flow is drawn on (AI Elements' Canvas and Controls, on
// StyleX and Damsko's tokens): a quiet dotted field the drawing sits on,
// at its own size, its words at the size of the rest of the product
// (Ruben, 30 November: "we need font sizes and screen normal sizes"),
// scrolled sideways along a long flow, with its zoom and fit in one small
// pill at the foot. It never shrinks itself: Fit does, on a press, and
// never below the smallest size its words still read at. It knows nothing of what is drawn; `panel` stands over it at
// the foot's other end (a run's summary, the one action).

/** The zoom steps: never so small that its words stop reading. */
const zooms = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;
const unzoomed = 2;
/** The room kept round the drawing when it is fitted, in pixels each way. */
const margin = 96;

const scales = stylex.create({
  at: (scale: number) => ({ zoom: scale }),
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
  ground: {
    flexGrow: 1,
    minHeight: 0,
    overflow: "auto",
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(circle at center, ${colors.border} 1px, transparent 1.4px)`,
    backgroundSize: `${space["4"]} ${space["4"]}`,
  },
  // The flow from the ground's start, in the middle of its height.
  room: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    minWidth: "100%",
    minHeight: "100%",
    width: "max-content",
    paddingInline: space["16"],
    paddingBlockStart: space["12"],
    paddingBlockEnd: space["24"],
  },
  drawing: { width: "max-content", height: "max-content" },
  foot: {
    position: "absolute",
    insetInline: space["4"],
    insetBlockEnd: space["4"],
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    pointerEvents: "none",
  },
  footPart: { pointerEvents: "auto" },
});

/** The largest zoom step at which the drawing fits its room, never above 100%; the smallest when none does. */
const fitting = (
  drawing: HTMLElement | null,
  room: HTMLElement | null
): number => {
  if (drawing === null || room === null) {
    return unzoomed;
  }
  const ratio = Math.min(
    (room.clientWidth - margin) / Math.max(drawing.offsetWidth, 1),
    (room.clientHeight - margin) / Math.max(drawing.offsetHeight, 1)
  );
  let chosen = 0;
  for (const [at, scale] of zooms.entries()) {
    if (scale <= Math.min(ratio, 1)) {
      chosen = at;
    }
  }
  return chosen;
};

/** A flow's ground: the drawing, zoomed and fitted, with its controls at the foot. */
export const FlowCanvas = ({
  children,
  panel,
  label,
}: {
  /** The drawing. */
  children: ReactNode;
  /** At the foot's end: a run's summary, or the one action. */
  panel?: ReactNode;
  /** What the drawing is, for a screen reader. */
  label: string;
}) => {
  const { t } = useLingui();
  const [zoom, setZoom] = useState(unzoomed);
  const room = useRef<HTMLDivElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const zoomTo = (next: number): void => {
    setZoom(Math.min(Math.max(next, 0), zooms.length - 1));
  };
  const scale = zooms[zoom] ?? 1;
  return (
    <section aria-label={label} {...stylex.props(styles.canvas)}>
      <div ref={room} {...stylex.props(styles.ground)}>
        <div {...stylex.props(styles.room)}>
          <div
            ref={drawing}
            {...stylex.props(styles.drawing, scales.at(scale))}
          >
            {children}
          </div>
        </div>
      </div>
      <div {...stylex.props(styles.foot)}>
        <span {...stylex.props(styles.footPart)}>
          <ButtonGroup aria-label={t`Zoom`}>
            <Button
              aria-label={t`Zoom out`}
              disabled={zoom === 0}
              onClick={() => {
                zoomTo(zoom - 1);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={MinusIcon} />
            </Button>
            <ButtonGroupText>
              {`${String(Math.round(scale * 100))}%`}
            </ButtonGroupText>
            <Button
              aria-label={t`Zoom in`}
              disabled={zoom === zooms.length - 1}
              onClick={() => {
                zoomTo(zoom + 1);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={PlusIcon} />
            </Button>
            <Button
              aria-label={t`Fit to view`}
              onClick={() => {
                setZoom(fitting(drawing.current, room.current));
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={Maximize2Icon} />
            </Button>
          </ButtonGroup>
        </span>
        {panel === undefined ? null : (
          <span {...stylex.props(styles.footPart)}>{panel}</span>
        )}
      </div>
    </section>
  );
};
