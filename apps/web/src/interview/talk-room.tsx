import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, MessageSquareIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode, Ref } from "react";

import { layout } from "./interview.stylex.ts";
import { Transcript, transcriptId } from "./transcript.tsx";
import { surface } from "./tray-styles.ts";

// Where the conversation stands (conversation.tsx): in the tray the stage,
// with Stephen on it and the minutes left at its top, and where the window
// is wide enough the transcript beside it, there all the time. On a phone
// the two under each other leave neither any room (Ruben, 2026-12-17): the
// stage has the tray, and a button on it opens the transcript under him.
// At the foot of the stage, the box they answer in. Only the
// places: whose turn it is, and what is said, is the conversation's.

// With the keyboard up, share the row above the composer so the transcript
// still has room to scroll and Stephen stays large enough to press.
const low = "@container interview (width >= 40rem) and (height <= 47.5rem)";

const one = "minmax(0, 1fr)";
// Keep space for the mic and type button even on a phone turned sideways.
const two = "minmax(0, 1fr) minmax(0, min(23rem, 48%))";
/** Stephen, as large as the stage has room for when it has the tray's whole height. */
const large = "min(15rem, max(11rem, 26cqh), 48cqh)";

const styles = stylex.create({
  room: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: {
      default: one,
      [media.lg]: two,
    },
    gridTemplateRows: one,
    gap: space["2"],
    flexGrow: 1,
    minHeight: 0,
    // How large Stephen is (orb.tsx).
    "--him": { default: "min(80vw, 42cqh, 18rem)", [media.sm]: large },
  },
  roomOpen: {
    gridTemplateColumns: {
      default: one,
      [media.lg]: two,
      [low]: two,
      [layout.compact]: "min(42%, 11rem) minmax(0, 1fr)",
    },
    gridTemplateRows: {
      default: "11rem minmax(0, 1fr) auto",
      [media.lg]: one,
      [low]: one,
      [layout.compact]: "minmax(0, 1fr) auto",
    },
    "--him": {
      default: "11rem",
      [media.lg]: large,
      [low]: large,
      [layout.compact]: "min(42vw, 11rem, 54cqh)",
    },
  },
  // Stephen in the middle of the stage.
  stage: { display: "flex", flexDirection: "column", minHeight: 0 },
  // With the transcript underneath him, let the same editor take the last grid row.
  stacked: {
    display: {
      default: "contents",
      [media.lg]: "flex",
      [low]: "flex",
    },
  },
  dock: {
    gridRow: { default: 3, [layout.compact]: 2 },
    gridColumn: "1 / -1",
    flexShrink: 0,
    paddingInline: space["4"],
    paddingBlockEnd: { default: 0, [media.sm]: space["4"] },
  },
  center: {
    flexGrow: 1,
    paddingBlockStart: {
      default: 0,
      [media.sm]: "min(4rem, max(0px, 100cqh - 43rem))",
      [layout.compact]: space["6"],
    },
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 0,
    overflow: "hidden",
  },
  // Over him: the transcript's button where it needs one, and the minutes left at the end.
  top: {
    position: "absolute",
    zIndex: 1,
    insetBlockStart: 0,
    insetInline: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    boxSizing: "border-box",
    // A press on Stephen under it is his.
    pointerEvents: "none",
    padding: { default: space["2"], [media.sm]: space["4"] },
  },
  button: { pointerEvents: "auto" },
  // Only where the transcript isn't beside the stage.
  stackedOnly: {
    display: {
      default: "flex",
      [media.lg]: "none",
    },
  },
  clock: {
    display: "flex",
    alignItems: "center",
    minHeight: space["8"],
    marginInlineStart: "auto",
    paddingInlineEnd: space["2"],
  },
  him: { flexShrink: 0 },
  transcript: {
    overflow: "hidden",
    borderBlockStartWidth: size.hairline,
    flexDirection: "column",
    minHeight: 0,
    paddingBlock: space["3"],
    paddingInline: { default: space["4"], [layout.compact]: 0 },
    display: {
      default: "none",
      [media.lg]: "flex",
    },
  },
  transcriptOpen: { display: "flex" },
  // Over the guide's dim (guide.tsx), while what he says is read there and not heard.
  lit: { position: "relative", zIndex: 4 },
  box: { minWidth: 0 },
  // Paused, the box's place keeps the box's height, so nothing round it moves.
  boxHeld: (height: number) => ({ minHeight: height }),
});

/** The blocks: the stage, and the transcript beside it, or under it once opened on a phone. */
export const TalkRoom = ({
  box,
  lines,
  onEdit,
  onRemove,
  typing,
  lit,
  clock,
  children,
}: {
  box: ReactNode;
  lines: InterviewLine[];
  onEdit: (at: number, text: string) => void;
  onRemove: (at: number) => void;
  /** They type: nobody hears him, so his question is read, and stands out in the transcript. */
  typing: boolean;
  /** Nothing dims what he says: the guide is read there. */
  lit: boolean;
  /** The minutes left; null while they don't count. */
  clock: ReactNode;
  /** Stephen. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <div
      data-talk-room=""
      {...stylex.props(styles.room, open && styles.roomOpen)}
    >
      <div
        {...stylex.props(surface.block, styles.stage, open && styles.stacked)}
      >
        <div data-stephen-room="" {...stylex.props(styles.center)}>
          <div {...stylex.props(styles.top)}>
            {/* Its own box, so the guide's light can find it (guide.tsx). */}
            <span
              data-guide="transcript"
              {...stylex.props(styles.button, styles.stackedOnly)}
            >
              <Button
                aria-controls={transcriptId}
                aria-expanded={open}
                aria-label={t`Transcript`}
                onClick={() => {
                  setOpen(!open);
                }}
                // Open, it is only the way to close it: beside him there is no room for its name.
                size={open ? "icon-sm" : "sm"}
                variant="ghost"
              >
                <Icon icon={open ? XIcon : MessageSquareIcon} />
                {open ? null : t`Transcript`}
              </Button>
            </span>
            <div {...stylex.props(styles.clock)}>{clock}</div>
          </div>
          <div {...stylex.props(styles.him)}>{children}</div>
        </div>
        <div {...stylex.props(styles.dock)}>{box}</div>
      </div>
      <div
        // Its own box, so the guide's light can find it (guide.tsx).
        data-guide="transcript"
        {...stylex.props(
          surface.block,
          styles.transcript,
          open && styles.transcriptOpen,
          fadeIn,
          lit && styles.lit
        )}
      >
        <Transcript
          // Opened, it stands at its newest line: one that was not shown had nowhere to scroll.
          key={open ? "open" : "beside"}
          lines={lines}
          onEdit={onEdit}
          onRemove={onRemove}
          typing={typing}
        />
      </div>
    </div>
  );
};

/** At the foot, what they answer in; nothing while paused, its place kept as it was. */
export const TalkBox = ({
  ref,
  height,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  /** The height kept for it while it is away. */
  height: number | null;
  children: ReactNode;
}) => (
  <div
    ref={ref}
    {...stylex.props(styles.box, height !== null && styles.boxHeld(height))}
  >
    {children}
  </div>
);
