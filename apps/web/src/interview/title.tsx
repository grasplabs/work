import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The one title a screen of the interview has, the same on every screen: in
// the sans of everything around it, so a screen speaks in one voice.
// Damsko's own titles of this size are its serif.

const styles = stylex.create({
  title: {
    margin: 0,
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.headingMd,
    fontWeight: font.weightMedium,
    lineHeight: font.headingMdLine,
    letterSpacing: font.trackingUiTitle,
    overflowWrap: "break-word",
    textWrap: "balance",
  },
});

export const Title = ({
  id,
  children,
}: {
  id?: string;
  children: ReactNode;
}) => (
  <h1 id={id} {...stylex.props(styles.title)}>
    {children}
  </h1>
);
