import { colors, media, size } from "@grasp-os/ui/lib/tokens.stylex";
import { pixel } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  // The calm dither: mint light falling from the top, seen through the system's one pixel (a 2px
  // square in every 3px), at the texture's faint strength. Decoration: hidden from assistive tech,
  // never moves, not drawn in forced colours.
  over: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    borderRadius: "inherit",
    cornerShape: "inherit",
    opacity: size.textureStrength,
    maskImage: pixel.mask,
    maskSize: "3px 3px",
    display: { default: "block", [media.forcedColors]: "none" },
    backgroundImage: `linear-gradient(to bottom, ${colors.mint}, transparent 95%)`,
  },
});

/**
 * The calm dither on a surface (the suggested reminder time, the research site's opening): its
 * first child, in its corner, over its fill. The words after it need a layer of their own to stand
 * above it: on an Item, its ItemContent's `zIndex: 0` (start.tsx).
 */
export const DitherOver = () => (
  <span aria-hidden="true" {...stylex.props(styles.over)} />
);
