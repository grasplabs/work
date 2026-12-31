import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

// A chat's thread, and over its foot the box to ask in. Nothing is painted
// round the box, as round the pills over the thread's top (chat-bar.tsx):
// what is said goes behind it, sharp and whole, and the last of it comes to
// rest above it, however tall the box grows. The thread itself ends halfway
// down the box's last line, where its round ends are at their widest: so its
// end is never seen, and no half words come out under the box.

const PHONE = media.maxSm;
/** Half of a box of one line: its tools, and the room over and under them. */
const HALF = `(${size.controlXs} / 2 + ${space["2"]})`;
const BEHIND = `(${space["4"]} + ${HALF})`;
const BEHIND_ON_PHONE = `(${space["2"]} + ${HALF})`;

const styles = stylex.create({
  whole: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  log: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    marginBlockEnd: {
      default: `calc(${BEHIND})`,
      [PHONE]: `calc(${BEHIND_ON_PHONE})`,
    },
  },
  foot: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: 0,
    zIndex: 1,
  },
});

const heights = stylex.create({
  over: (height: string) => ({
    [messageScrollerVars.foot]: {
      default: `calc(${height} - ${BEHIND})`,
      [PHONE]: `calc(${height} - ${BEHIND_ON_PHONE})`,
    },
  }),
});

/** For what stands over the thread and has no ground of its own. */
export const ownGround = stylex.create({
  ground: {
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
  },
}).ground;

/** A thread as `children`, with its `foot`, the box, floating over it. */
export const OverLog = ({
  foot,
  children,
}: {
  foot: ReactNode;
  children: ReactNode;
}) => {
  const floats = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  // Before the page is painted, so the thread opens where it stays.
  useLayoutEffect(() => {
    const own = floats.current;
    if (own === null) {
      return () => {
        // Nothing to watch.
      };
    }
    const measure = () => {
      setHeight(own.offsetHeight);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(own);
    return () => {
      sizes.disconnect();
    };
  }, []);
  return (
    <div {...stylex.props(styles.whole)}>
      <div {...stylex.props(styles.log, heights.over(`${height}px`))}>
        {children}
      </div>
      <div ref={floats} {...stylex.props(styles.foot)}>
        {foot}
      </div>
    </div>
  );
};
