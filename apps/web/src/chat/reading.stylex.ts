import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * How wide the conversation reads full screen, as one column in the
 * middle: one place until Grasp UI has a measure token for it.
 */
export const reading = stylex.defineConsts({
  width: "48rem",
});

export const readingStyles = stylex.create({
  // The same inset as the foot around the composer. The viewport
  // itself stays full width so both margins scroll the conversation.
  column: {
    width: `calc(100% - 2 * ${space["4"]})`,
    maxWidth: `calc(${reading.width} - 2 * ${space["4"]})`,
    marginInline: "auto",
  },
});
