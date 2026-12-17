import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, MessageSquareIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

import { Band } from "./band.tsx";
import { Transcript } from "./transcript.tsx";

// Where the conversation stands (conversation.tsx): its room on the sheet,
// the stage in the middle with the transcript as a rail at its end, and its
// band, the box they answer in between the pause and the rest. Only the
// places: whose turn it is, and what is said, is the conversation's.

/** From this wide the transcript has room beside the stage. */
export const besideQuery = "(min-width: 80rem)";
const beside = `@media ${besideQuery}`;

const styles = stylex.create({
  // The stage takes the window; the transcript, when open, a column at its end.
  room: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    flexGrow: 1,
    minHeight: 0,
    boxSizing: "border-box",
    width: "100%",
    paddingInline: { default: space["4"], [media.sm]: space["6"] },
    // Even with a keyboard and an error bar together, the whole question must be reachable.
    overflowY: "auto",
  },
  // The stage stays where it stood, in the middle of the window: the transcript takes the room
  // at its end, and the same room is left at its start, so opening it moves nothing.
  roomBeside: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(20rem, 1fr) minmax(0, 44rem) minmax(20rem, 1fr)",
    },
    columnGap: space["6"],
  },
  // Closed, the transcript's column is no box at all, so the stage keeps the room's one row.
  transcriptClosed: { display: "contents" },
  centreBeside: { gridColumn: { default: null, [beside]: "2" } },
  // The transcript's column: a rail at the sheet's end behind a hairline, at most as wide as a
  // chat reads well.
  transcriptBeside: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    width: "100%",
    maxWidth: { default: null, [beside]: "26rem" },
    justifySelf: { default: null, [beside]: "end" },
    gridColumn: { default: null, [beside]: "3" },
    boxSizing: "border-box",
    paddingInlineStart: { default: null, [beside]: space["5"] },
    borderInlineStartWidth: { default: 0, [beside]: "1px" },
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    animationName: {
      default: stylex.keyframes({
        from: { transform: "translateX(1rem)" },
        to: { transform: "none" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  centre: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    width: "100%",
    maxWidth: "44rem",
    marginInline: "auto",
  },
  // On a narrow window the open transcript takes the stage's place.
  hiddenNarrow: { display: { default: "none", [beside]: "flex" } },
  // The band while they talk: the box in its middle, however wide what stands at its ends is; on
  // a phone the box across it and the rest under it.
  foot: {
    display: "grid",
    gridTemplateAreas: {
      default: '"box box" "start end"',
      [media.md]: '"start box end"',
    },
    gridTemplateColumns: {
      default: "auto auto",
      [media.md]: `minmax(auto, 1fr) minmax(0, ${size.promptInputWidth}) minmax(auto, 1fr)`,
    },
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["2"],
    width: "100%",
  },
  footGone: { display: "none" },
  footStart: { gridArea: "start", justifySelf: "start" },
  footEnd: {
    gridArea: "end",
    justifySelf: "end",
    display: "flex",
    alignItems: "center",
    gap: space["2"],
  },
  // Paused, the box's place keeps the box's height: the orb above it stays where it stood.
  slot: { gridArea: "box", minWidth: 0 },
  slotNarrow: { display: { default: "none", [beside]: "block" } },
  slotHeld: (height: number) => ({ minHeight: height }),
});

/**
 * The transcript's button. Where what they said is seen going while the transcript is closed
 * (heard.tsx), and where the guide tells about it (guide.tsx).
 */
export const TranscriptButton = ({
  open,
  onPress,
  size: pressSize = "sm",
}: {
  open: boolean;
  onPress: () => void;
  size?: "sm" | "lg";
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-expanded={open}
      data-transcript-button=""
      onClick={(event) => {
        onPress();
        // Pressed with a pointer, it lets go of focus: a key pressed later (Escape, to close it)
        // would otherwise turn the press into keyboard focus and draw the ring round it.
        if (event.detail > 0) {
          event.currentTarget.blur();
        }
      }}
      size={pressSize}
      variant={open ? "secondary" : "ghost"}
    >
      <Icon icon={MessageSquareIcon} />
      {t`Transcript`}
    </Button>
  );
};

/** The room: the stage in the middle, the transcript at its end when open. */
export const TalkRoom = ({
  transcript,
  alone,
  lines,
  onEdit,
  onRemove,
  children,
}: {
  /** The transcript is open. */
  transcript: boolean;
  /** No room beside the stage: the transcript takes its place. */
  alone: boolean;
  lines: InterviewLine[];
  onEdit: (at: number, text: string) => void;
  onRemove: (at: number) => void;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.room, transcript && styles.roomBeside)}>
    <div
      inert={alone}
      {...stylex.props(
        styles.centre,
        transcript && styles.hiddenNarrow,
        transcript && styles.centreBeside
      )}
    >
      {children}
    </div>
    <div
      {...stylex.props(
        transcript ? styles.transcriptBeside : styles.transcriptClosed
      )}
    >
      <Transcript
        alone={alone}
        lines={lines}
        onEdit={onEdit}
        onRemove={onRemove}
        open={transcript}
      />
    </div>
  </div>
);

/** The band while they talk; `gone` while his summary's answer stands there instead, the box kept as it was. */
export const TalkBand = ({
  start,
  end,
  box,
  boxRef,
  boxHeight,
  transcript,
  alone,
  gone,
}: {
  start: ReactNode;
  end: ReactNode;
  /** What they answer in; nothing while paused. */
  box: ReactNode;
  boxRef: Ref<HTMLDivElement>;
  /** The height kept for it while it is away, so the sheet over it stands still. */
  boxHeight: number | null;
  transcript: boolean;
  alone: boolean;
  gone: boolean;
}) => (
  <Band style={[styles.foot, gone && styles.footGone]}>
    <div {...stylex.props(styles.footStart)}>{start}</div>
    <div
      // The transcript in the stage's place: what is said is read there, and answered once it is
      // put away.
      inert={alone}
      ref={boxRef}
      {...stylex.props(
        styles.slot,
        boxHeight !== null && styles.slotHeld(boxHeight),
        transcript && styles.slotNarrow
      )}
    >
      {box}
    </div>
    <div {...stylex.props(styles.footEnd)}>{end}</div>
  </Band>
);
