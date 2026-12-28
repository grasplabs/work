import type { Look } from "@grasp-os/souls/design";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { colors, radius, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { SoulHead } from "../../souls/soul-head.tsx";
import { speaking as beside } from "../reading.stylex.ts";

// Who says something in a chat with bubbles, by its head before what it says:
// it moves while that is being said, and rests after. Its name is there for
// who points at the head, comes to it by keyboard or taps it, and for who
// hears the page.

const styles = stylex.create({
  // Everything somebody says stands clear of their head, cards and all.
  room: { position: "relative", paddingInlineStart: beside.room },
  head: {
    position: "absolute",
    // Level with a bubble's first line.
    insetBlockStart: space["2"],
    display: "flex",
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
  },
  inRoom: { insetInlineStart: 0 },
  before: { insetInlineStart: `calc(-1 * ${beside.room})` },
});

/** The room `Speaker` stands in, before what is said. */
export const speakerRoom = styles.room;

export const Speaker = ({
  look,
  name,
  speaking = false,
  outside = false,
}: {
  look: Look | "stephen";
  name: string;
  /** It is being said now. */
  speaking?: boolean;
  /** What it stands in is itself past the room. */
  outside?: boolean;
}) => (
  <Tooltip toggleable>
    <TooltipTrigger asChild>
      <button
        aria-label={name}
        data-slot="speaker"
        type="button"
        {...stylex.props(styles.head, outside ? styles.before : styles.inRoom)}
      >
        <SoulHead
          look={look}
          mood={speaking ? "working" : "watching"}
          size="sm"
        />
      </button>
    </TooltipTrigger>
    <TooltipContent>{name}</TooltipContent>
  </Tooltip>
);
