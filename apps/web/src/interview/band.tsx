import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createContext, use, useLayoutEffect } from "react";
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
  // On the interview's own screens a pair in the foot's middle.
  waiting: {
    opacity: { default: 0, ":focus-within": 1 },
    pointerEvents: { default: "none", ":focus-within": "auto" },
    animationName: "none",
  },
  pair: {
    flexWrap: "wrap",
    justifyContent: "center",
    gap: { default: space["2"], [media.sm]: space["3"] },
  },
});

/** Something in the band, as it stands there by itself. */
export const Band = ({
  style,
  children,
}: {
  style?: stylex.StyleXStyles;
  children: ReactNode;
}) => {
  const frame = use(FrameContext);
  return frame === null
    ? null
    : createPortal(
        <div {...stylex.props(styles.part, fadeIn, style)}>{children}</div>,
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
  waiting = false,
}: {
  children: ReactNode;
  waiting?: boolean;
}) => (
  <Band
    style={[
      styles.actions,
      waiting && styles.waiting,
      use(FrameContext)?.shell === true ? styles.pair : null,
    ]}
  >
    {children}
  </Band>
);
