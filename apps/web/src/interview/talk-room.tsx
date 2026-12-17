import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, MessageSquareIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

import { Band } from "./band.tsx";
import { Transcript } from "./transcript.tsx";
import { surface } from "./tray-styles.ts";

// Where the conversation stands (conversation.tsx): its blocks in the tray,
// the stage with the transcript beside it as a block of its own, and the
// tray's foot, the box they answer in with the pause and the rest in one
// quiet row under it. Only the places: whose turn it is, and what is said,
// is the conversation's.

/** From this wide the transcript has room beside the stage. */
export const besideQuery = "(min-width: 64rem)";
const beside = `@media ${besideQuery}`;

const styles = stylex.create({
  // The stage, and the transcript at its end when open, each a block of the tray.
  room: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    gap: space["2"],
    flexGrow: 1,
    minHeight: 0,
  },
  roomBeside: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 1fr) minmax(0, 23rem)",
    },
  },
  transcript: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    paddingBlock: space["2"],
    paddingInline: space["4"],
  },
  centre: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
  },
  // Even with a keyboard and an error bar together, the whole question must be reachable.
  stage: { overflowY: "auto", paddingInline: space["5"] },
  // On a narrow window the open transcript takes the stage's place.
  hiddenNarrow: { display: { default: "none", [beside]: "flex" } },
  // The foot while they talk: the box across it, and one row of quiet presses under it.
  foot: {
    display: "grid",
    gridTemplateAreas: '"box box" "start end"',
    gridTemplateColumns: "auto auto",
    alignItems: "center",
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

/** The blocks: the stage, and the transcript at its end when open. */
export const TalkRoom = ({
  transcript,
  alone,
  lines,
  onEdit,
  onRemove,
  summing = false,
  children,
}: {
  /** The transcript is open. */
  transcript: boolean;
  /** No room beside the stage: the transcript takes its place. */
  alone: boolean;
  lines: InterviewLine[];
  onEdit: (at: number, text: string) => void;
  onRemove: (at: number) => void;
  /** His summary is on it, whose blocks stand in the tray themselves (summary.tsx). */
  summing?: boolean;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.room, transcript && styles.roomBeside)}>
    <div
      inert={alone}
      {...stylex.props(
        styles.centre,
        !summing && surface.block,
        !summing && styles.stage,
        transcript && styles.hiddenNarrow
      )}
    >
      {children}
    </div>
    {transcript ? (
      <div {...stylex.props(surface.block, styles.transcript, fadeIn)}>
        <Transcript
          alone={alone}
          lines={lines}
          onEdit={onEdit}
          onRemove={onRemove}
        />
      </div>
    ) : null}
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
  /** The height kept for it while it is away, so the blocks over it stand still. */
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
