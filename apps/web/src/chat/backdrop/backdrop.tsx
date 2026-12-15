import type { BackdropKind } from "@grasp-os/shared/backdrop";
import { colors, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { washes } from "./washes.ts";

// What stands behind Chat's start and a page that failed: a quiet wash on
// the page's own ground, in CSS alone, so it is there in the first paint,
// never moves, and follows the theme, light or dark, and the accent. Damsko
// has no backdrop: it is the product's own.

const styles = stylex.create({
  // The box, with what stands on it above the wash: the page's whole area,
  // a column what stands on it grows in.
  box: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: "100%",
    backgroundColor: colors.background,
  },
  // Behind what stands in the box that isolates it. Decoration only, so it
  // goes in forced colours.
  wash: {
    position: "absolute",
    inset: 0,
    zIndex: -1,
    pointerEvents: "none",
    display: { default: "block", [media.forcedColors]: "none" },
  },
});

/** The wash alone, filling the box it stands in, which isolates it; nothing for `"none"`. */
export const BackdropWash = ({
  backdrop,
  small = false,
}: {
  backdrop: BackdropKind;
  /** In a thumbnail: the grid's dots closer together. */
  small?: boolean;
}) =>
  backdrop === "none" ? null : (
    <span
      aria-hidden="true"
      data-slot="backdrop-wash"
      {...stylex.props(
        styles.wash,
        washes[backdrop],
        small && backdrop === "grid" && washes.gridSmall
      )}
    />
  );

type Layout = string | number | null;

/**
 * What a caller may style: where the box sits, how big it is and how what
 * stands in it is laid out. Never its look.
 */
type BackdropLayout = stylex.StyleXStyles<{
  display?: Layout;
  boxSizing?: Layout;
  flexGrow?: Layout;
  width?: Layout;
  minWidth?: Layout;
  minHeight?: Layout;
  paddingInline?: Layout;
  paddingBlock?: Layout;
}>;

/** The page's area, `backdrop` drawn behind what stands in it. */
export const Backdrop = ({
  children,
  backdrop,
  style,
}: {
  children: ReactNode;
  backdrop: BackdropKind;
  /** Layout only: under a page's bar, the room left (`minHeight: 0`) rather than the page's whole height. */
  style?: BackdropLayout;
}) => (
  <div
    data-slot="backdrop"
    data-backdrop={backdrop}
    {...stylex.props(styles.box, style)}
  >
    <BackdropWash backdrop={backdrop} />
    {children}
  </div>
);
