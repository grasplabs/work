import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, MessageSquareIcon, XIcon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode, Ref } from "react";

import { Transcript, useShown } from "./transcript.tsx";
import { surface } from "./tray-styles.ts";

// Where the conversation stands (conversation.tsx): in the tray the stage,
// with Stephen on it and the minutes left at its top, and where the window
// is wide enough the transcript beside it, there all the time. On a phone
// the two under each other leave neither any room (Ruben, 2026-12-17): the
// stage has the tray, and a button on it opens the transcript under him.
// At the foot of the stage, the box they answer in. Only the
// places: whose turn it is, and what is said, is the conversation's.

/** From this wide the transcript stands beside the stage. */
const beside = "@media (min-width: 64rem)";
/** Too low for the two under each other: side by side already where there is any width. */
const low = "@container interview (max-height: 47.5rem)";

const one = "minmax(0, 1fr)";
// Keep space for the mic and type button even on a phone turned sideways.
const two = "minmax(0, 1fr) minmax(0, min(23rem, 48%))";
/** Stephen, as large as the stage has room for when it has the tray's whole height. */
const large = "min(15rem, 26cqh)";

const styles = stylex.create({
  room: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: {
      default: one,
      [beside]: two,
      [low]: { default: one, [media.sm]: two },
    },
    gridTemplateRows: one,
    gap: space["2"],
    flexGrow: 1,
    minHeight: 0,
    // How large Stephen is (orb.tsx).
    "--him": large,
  },
  // On a phone with the transcript open: a low stage, and the lines under it.
  roomOpen: {
    gridTemplateRows: {
      default: "9rem minmax(0, 1fr) auto",
      [beside]: one,
      [low]: {
        default: "min(8rem, 34cqh) minmax(0, 1fr) auto",
        [media.sm]: one,
      },
    },
    "--him": {
      default: "7rem",
      [beside]: large,
      [low]: { default: "5.5rem", [media.sm]: large },
    },
  },
  // Stephen in its middle, and what he hears them say at its foot (heard.tsx).
  stage: { display: "flex", flexDirection: "column", minHeight: 0 },
  // With the transcript underneath him, let the same editor take the last grid row.
  stacked: {
    display: {
      default: "contents",
      [beside]: "flex",
      [low]: { default: "contents", [media.sm]: "flex" },
    },
  },
  dock: {
    gridRow: 3,
    flexShrink: 0,
    paddingInline: space["4"],
    paddingBlockEnd: { default: 0, [media.sm]: space["4"] },
  },
  center: {
    flexGrow: 1,
    paddingBlockStart: {
      default: 0,
      [media.sm]: "min(4rem, max(0px, 100cqh - 43rem))",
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
      [beside]: "none",
      [low]: { default: "flex", [media.sm]: "none" },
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
  // Over the transcript the stage is hardly higher than he is: a little over its middle, clear of
  // what he hears, or of the way on at his feet while paused.
  himOpen: {
    marginBlockStart: {
      default: "-2.5rem",
      [beside]: 0,
      [low]: { default: "-2.5rem", [media.sm]: 0 },
    },
  },
  heard: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: space["3"],
    pointerEvents: "none",
  },
  heardOpen: {
    insetBlockEnd: { default: space["1"], [beside]: space["3"] },
  },
  // What he asks, under him, as the transcript has it for whoever types.
  asked: {
    minHeight: 0,
    margin: 0,
    marginBlockEnd: space["4"],
    paddingInline: space["5"],
    overflowY: "auto",
    color: colors.foreground,
    fontSize: font.textBase,
    fontWeight: 500,
    lineHeight: font.textBaseLine,
    textAlign: "center",
    textWrap: "balance",
  },
  // Paused, the way on stands at his feet; the question keeps its place, so he stays in his.
  askedPaused: { visibility: "hidden" },
  // Clear of the button and the minutes over him, while his question takes the rest.
  stageAsking: {
    paddingBlockStart: {
      default: space["12"],
      [beside]: 0,
      [low]: { default: space["12"], [media.sm]: 0 },
    },
  },
  transcript: {
    overflow: "hidden",
    borderBlockStartWidth: size.hairline,
    flexDirection: "column",
    minHeight: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    display: {
      default: "none",
      [beside]: "flex",
      [low]: { default: "none", [media.sm]: "flex" },
    },
  },
  transcriptOpen: { display: "flex" },
  // Over the guide's dim (guide.tsx), while what he says is read there and not heard.
  lit: { position: "relative", zIndex: 4 },
  box: { minWidth: 0 },
  // Paused, the box's place keeps the box's height, so nothing round it moves.
  boxHeld: (height: number) => ({ minHeight: height }),
});

/**
 * What he last asked, under him, until they answer it: for whoever types on a
 * phone, where nobody hears him and the transcript is closed.
 */
const Asked = ({
  lines,
  lit,
  paused,
}: {
  lines: InterviewLine[];
  lit: boolean;
  paused: boolean;
}) => {
  const last = useShown(lines).lines.at(-1);
  return last?.from === "stephen" ? (
    <h2
      {...stylex.props(
        styles.asked,
        styles.stackedOnly,
        lit && styles.lit,
        paused && styles.askedPaused
      )}
    >
      {last.text}
    </h2>
  ) : null;
};

/** The blocks: the stage, and the transcript beside it, or under it once opened on a phone. */
export const TalkRoom = ({
  box,
  lines,
  onEdit,
  onRemove,
  typing,
  lit,
  paused = false,
  clock,
  heard = null,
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
  /** He sleeps until they press him. */
  paused?: boolean;
  /** The minutes left; null while they don't count. */
  clock: ReactNode;
  /** What they say, as it is heard (heard.tsx). */
  heard?: ReactNode;
  /** Stephen. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  // Only a phone has it closed, and the button that opens it.
  const [open, setOpen] = useState(false);
  const asking = typing && !open;
  return (
    <div
      data-talk-room=""
      {...stylex.props(styles.room, open && styles.roomOpen)}
    >
      <div
        {...stylex.props(surface.block, styles.stage, open && styles.stacked)}
      >
        <div
          data-stephen-room=""
          {...stylex.props(styles.center, asking && styles.stageAsking)}
        >
          <div {...stylex.props(styles.top)}>
            {/* Its own box, so the guide's light can find it (guide.tsx). */}
            <span
              data-guide="transcript"
              {...stylex.props(styles.button, styles.stackedOnly)}
            >
              <Button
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
          <div {...stylex.props(styles.him, open && styles.himOpen)}>
            {children}
          </div>
          {asking ? <Asked lines={lines} lit={lit} paused={paused} /> : null}
          <div {...stylex.props(styles.heard, open && styles.heardOpen)}>
            {heard}
          </div>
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
