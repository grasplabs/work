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
import type { ReactNode, RefObject } from "react";

import { panelFoot } from "../frame/panels/open-margin.stylex.ts";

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

const BOX =
  '[data-slot="prompt-input"] fieldset, [data-slot="questionnaire"], [data-slot="no-provider-box"]';
const IGNORED_MUTATION = `${BOX}, [contenteditable]:not([contenteditable="false"]), [role="textbox"]`;

/**
 * Skips DOM edits inside the box or its text editor (keystrokes, tokens,
 * choice updates), which never move what sits below the box; any resulting
 * height change is already handled by the ResizeObserver on the footer.
 */
const isRelevantMutation = ({ target, type }: MutationRecord): boolean => {
  if (type === "attributes") {
    return true;
  }
  const element = target instanceof Element ? target : target.parentElement;
  return element?.closest(IGNORED_MUTATION) === null;
};

/**
 * Measures the floating footer's height and, when a visible box is laid out
 * inside it, how far above the footer's bottom edge that box ends (its own
 * bottom inset plus any notice below it, so the thread still ends behind it).
 */
const measureFoot = (
  own: HTMLElement
): { height: number; below: number | null } => {
  const height = own.offsetHeight;
  const ownRect = own.getBoundingClientRect();
  if (ownRect.height <= 0) {
    return { height, below: null };
  }
  const box = [...own.querySelectorAll<HTMLElement>(BOX)].find(
    (element) => element.closest("[hidden]") === null
  );
  if (box === undefined) {
    return { height, below: null };
  }
  const boxRect = box.getBoundingClientRect();
  if (boxRect.height <= 0) {
    return { height, below: null };
  }
  return { height, below: Math.max(0, ownRect.bottom - boxRect.bottom) };
};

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
  },
  // Transparent areas around the floating cards and pills let wheel, click
  // and text selection reach the thread underneath.
  foot: {
    position: "absolute",
    insetInline: 0,
    insetBlockEnd: 0,
    zIndex: 1,
    pointerEvents: "none",
  },
});

const heights = stylex.create({
  over: (height: string) => ({
    marginBlockEnd: {
      default: `calc(${BEHIND})`,
      [PHONE]: `calc(${BEHIND_ON_PHONE})`,
    },
    [messageScrollerVars.foot]: {
      default: `max(0px, ${height} - ${BEHIND})`,
      [PHONE]: `max(0px, ${height} - ${BEHIND_ON_PHONE})`,
    },
  }),
  raised: (height: string, below: string) => ({
    marginBlockEnd: `calc(${below} + ${HALF})`,
    [messageScrollerVars.foot]: `max(0px, ${height} - ${below} - ${HALF})`,
  }),
});

/**
 * For a Damsko part floating over the thread (`OverLog`) whose `style` takes
 * layout only: no box of its own in the layout, while its children inherit
 * `pointer-events: auto`.
 */
export const takesPointer = stylex.create({
  contents: { display: "contents", pointerEvents: "auto" },
}).contents;

/** For what stands over the thread and has no ground of its own. */
export const ownGround = stylex.create({
  ground: {
    pointerEvents: "auto",
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
  },
}).ground;

/**
 * With `ownGround`, for a card as wide as the box, right over it: masks the
 * thread from the card's bottom corners down to behind the box in the thread's
 * own surface (`panelFoot.ground`), so no half words show in the gap between
 * them without painting a band of card colour or catching pointers.
 */
export const groundToBox = stylex.create({
  under: {
    position: "relative",
    "::after": {
      content: '""',
      position: "absolute",
      insetInline: 0,
      insetBlockStart: `calc(100% - ${radius.xl})`,
      insetBlockEnd: `calc(-1 * (${space["2"]} + ${HALF}))`,
      zIndex: -1,
      backgroundColor: panelFoot.ground,
      pointerEvents: "none",
    },
  },
}).under;

/**
 * How high `floats`, the box over a thread's foot, is, and how the thread
 * under it is laid out so that it ends behind that box.
 */
export const useLogUnder = (floats: RefObject<HTMLElement | null>) => {
  const [measured, setMeasured] = useState<{
    height: number;
    below: number | null;
  }>({ height: 0, below: null });
  // Before the page is painted, so the thread opens where it stays.
  useLayoutEffect(() => {
    const own = floats.current;
    if (own === null) {
      return () => {
        // Nothing to watch.
      };
    }
    const measure = () => {
      const next = measureFoot(own);
      setMeasured((now) =>
        now.height === next.height && now.below === next.below ? now : next
      );
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(own);
    // A notice appearing or leaving under the box (or a hidden question card
    // showing) can move the box's lower edge even if the footer keeps its height.
    const changes = new MutationObserver((records) => {
      if (records.some(isRelevantMutation)) {
        measure();
      }
    });
    changes.observe(own, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    return () => {
      sizes.disconnect();
      changes.disconnect();
    };
  }, [floats]);
  return {
    height: measured.height,
    look:
      measured.below === null
        ? heights.over(`${measured.height}px`)
        : heights.raised(`${measured.height}px`, `${measured.below}px`),
  };
};

/** A thread as `children`, with its `foot`, the box, floating over it. */
export const OverLog = ({
  foot,
  children,
}: {
  foot: ReactNode;
  children: ReactNode;
}) => {
  const floats = useRef<HTMLDivElement>(null);
  const { look } = useLogUnder(floats);
  return (
    <div {...stylex.props(styles.whole)}>
      <div {...stylex.props(styles.log, look)}>{children}</div>
      <div ref={floats} {...stylex.props(styles.foot)}>
        {foot}
      </div>
    </div>
  );
};
