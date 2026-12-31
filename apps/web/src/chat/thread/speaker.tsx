import type { Look } from "@grasp-os/souls/design";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

import { SoulHead } from "../../souls/soul-head.tsx";
import { speaking as beside } from "../reading.stylex.ts";

// Who says something in a chat with bubbles, by its head before what it says,
// only while that is being said: then it fades, and what was said stays where
// it is. Its name is there for who points at the head, comes to it by keyboard
// or taps it, and always for who hears the page.

/** It is gone once it has faded, in `duration.open`. */
const LEAVES = 300;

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
  leaves: {
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: duration.open,
    transitionTimingFunction: "ease-in",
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
}) => {
  const [there, setThere] = useState(speaking);
  if (speaking && !there) {
    setThere(true);
  }
  const leaves = there && !speaking;
  useEffect(() => {
    const timer = leaves
      ? setTimeout(() => {
          setThere(false);
        }, LEAVES)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [leaves]);
  if (!there) {
    return <span {...stylex.props(visuallyHidden)}>{name}</span>;
  }
  return (
    <Tooltip toggleable>
      <TooltipTrigger asChild>
        <button
          aria-label={name}
          data-slot="speaker"
          type="button"
          {...stylex.props(
            styles.head,
            outside ? styles.before : styles.inRoom,
            leaves && styles.leaves
          )}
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
};
