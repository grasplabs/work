import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { duration, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

// The tray's foot, part of the frame itself (frame.tsx): what a screen asks
// or promises stands there, so it is in one place from the welcome to the
// goodbye and the blocks above it only ever hold what there is to read. A
// screen writes it where it belongs in its own words; the frame draws it
// in the band. The interview's own screens also have the room under the
// tray, for what stands outside it: the promise on the welcome, the box
// they answer in while they talk.

/** What a screen has of the frame it stands in. */
export interface FrameParts {
  /** The tray's foot. */
  band: HTMLElement;
  /** The room under the tray, as wide as it is. */
  under: HTMLElement;
  /** Whether the tray keeps one size for the interview's own screens (`useShell`). */
  shell: boolean;
  /** The summary uses the whole space below the header. */
  setCanvas?: (open: boolean) => void;
  /** One more of those screens is there (1), or one less (-1). */
  hold: (by: 1 | -1) => void;
}

/** The frame's parts; none outside a frame. */
export const FrameContext = createContext<FrameParts | null>(null);

/**
 * This screen is one of the interview's own, from the languages to the
 * thanks: the tray stands in one place, at one size, on all of them, with
 * room over it for Stephen to stand on its edge and room under it
 * (`UnderTray`). Any other screen's tray is as tall as what it holds.
 */
export const useShell = (own = true): void => {
  const hold = use(FrameContext)?.hold;
  // Before anything is painted, so a screen never shows at the other size first.
  useLayoutEffect((): (() => void) | undefined => {
    if (hold === undefined || !own) {
      return undefined;
    }
    hold(1);
    return () => {
      hold(-1);
    };
  }, [hold, own]);
};

// Keep the live room mounted while it clears. Stephen is drawn on the stage
// outside it, so he can leave from his last measured position.
export const useSummaryReady = (requested: boolean) => {
  const [ready, setReady] = useState(requested);
  const reduced = useReducedMotion();
  const under = use(FrameContext)?.under;
  if (!requested && ready) {
    setReady(false);
  }
  const clearing = requested && !ready && !reduced && under !== undefined;
  useLayoutEffect(() => {
    if (!clearing) {
      return nothing;
    }
    const room = under.parentElement;
    const seconds =
      room &&
      Number(getComputedStyle(room).animationDuration.replace(/s$/u, ""));
    const fade =
      room && seconds !== null && seconds > 0
        ? room.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: seconds * 1000,
            easing: "ease-out",
            fill: "forwards",
          })
        : null;
    let active = true;
    const finish = async () => {
      await Promise.allSettled([fade?.finished]);
      if (active) {
        setReady(true);
      }
    };
    void finish();
    return () => {
      active = false;
      fade?.cancel();
    };
  }, [clearing, under]);
  return requested && !clearing;
};

const styles = stylex.create({
  // With nothing beside it, in the band's middle.
  part: { minWidth: 0, marginInline: { default: null, ":only-child": "auto" } },
  // A phone stacks them: the words over the presses, each across the band.
  note: {
    order: 0,
    flexGrow: { default: null, [media.sm]: 1 },
    flexBasis: { default: "auto", [media.sm]: 0 },
    textAlign: { default: "center", [media.sm]: "start" },
    textWrap: { default: "balance", [media.sm]: "pretty" },
  },
  // The yes last, as a dialog's footer has it; on a phone it comes first.
  actions: {
    order: 1,
    display: "flex",
    flexDirection: { default: "column", [media.sm]: "row-reverse" },
    alignItems: { default: "stretch", [media.sm]: "center" },
    flexShrink: 0,
    gap: space["2"],
    width: { default: "100%", [media.sm]: "auto" },
  },
  // Smooth entrance once a screen's words finish arriving (no abrupt pop,
  // and no flash if keyboard focus revealed the buttons early).
  reveal: {
    opacity: 1,
    transform: { default: "translateY(0)", [media.reducedMotion]: "none" },
    transitionProperty: {
      default: "opacity, transform",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.arrive,
    transitionTimingFunction: duration.ease,
  },
  // Held hidden until the greeting finishes; keyboard focus reveals it at once.
  waiting: {
    opacity: { default: 0, ":focus-within": 1 },
    transform: {
      default: "translateY(6px)",
      ":focus-within": "translateY(0)",
      [media.reducedMotion]: "none",
    },
    pointerEvents: { default: "none", ":focus-within": "auto" },
    transitionProperty: "none",
  },
  // On the interview's own screens a pair in the foot's middle.
  pair: {
    flexWrap: "wrap",
    justifyContent: "center",
    gap: { default: space["2"], [media.sm]: space["3"] },
  },
});

/** Something in the band, as it stands there by itself. */
export const Band = ({
  fade = true,
  style,
  children,
}: {
  fade?: boolean;
  style?: stylex.StyleXStyles;
  children: ReactNode;
}) => {
  const frame = use(FrameContext);
  return frame === null
    ? null
    : createPortal(
        <div {...stylex.props(styles.part, fade && fadeIn, style)}>
          {children}
        </div>,
        frame.band
      );
};

/** Something under the tray, outside it, between its two edges. */
export const UnderTray = ({ children }: { children: ReactNode }) => {
  const frame = use(FrameContext);
  return frame === null ? null : createPortal(children, frame.under);
};

/** The band's quiet line, at its start. */
export const BandNote = ({ children }: { children: ReactNode }) => (
  <Band style={styles.note}>
    <Text as="div" color="muted" size="sm">
      {children}
    </Text>
  </Band>
);

/** What there is to do on a screen, at the band's end: its one button first, then what stands with it. */
export const Actions = ({
  children,
  waiting,
}: {
  children: ReactNode;
  waiting?: boolean;
}) => {
  const controlled = waiting !== undefined;
  return (
    <Band
      fade={!controlled}
      style={[
        styles.actions,
        controlled && styles.reveal,
        waiting === true && styles.waiting,
        use(FrameContext)?.shell === true ? styles.pair : null,
      ]}
    >
      {children}
    </Band>
  );
};
