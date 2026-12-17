import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createContext, use } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

// The tray's foot, part of the frame itself (frame.tsx): what a screen asks
// or promises stands there, so it is in one place from the welcome to the
// goodbye and the blocks above it only ever hold what there is to read. A
// screen writes it where it belongs in its own words; the frame draws it
// in the band.

/** The frame's band; none outside a frame. */
export const BandContext = createContext<HTMLElement | null>(null);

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
});

/** Something in the band, as it stands there by itself. */
export const Band = ({
  style,
  children,
}: {
  style?: stylex.StyleXStyles;
  children: ReactNode;
}) => {
  const band = use(BandContext);
  return band === null
    ? null
    : createPortal(
        <div {...stylex.props(styles.part, fadeIn, style)}>{children}</div>,
        band
      );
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
export const Actions = ({ children }: { children: ReactNode }) => (
  <Band style={styles.actions}>{children}</Band>
);
