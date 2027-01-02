import { colors, shadow } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * The colour of a chat's own side: the person's bubbles, where it is with a
 * Soul, and the box's Send. The action's own, until a Soul's chat sets that
 * Soul's (`tintOf` in chat-soul.ts).
 */
export const ownSide = stylex.defineVars({
  fill: colors.primary,
  hover: colors.primaryHover,
  press: colors.primaryActive,
  ink: colors.primaryForeground,
  off: colors.primaryDisabled,
  offInk: colors.primaryForegroundDisabled,
  // The light over Send's fill, and its edge.
  light: colors.primaryLight,
  lightHover: colors.primaryLightHover,
  lightPress: colors.primaryLightPress,
  edge: shadow.bevelInk,
  edgeHover: shadow.bevelInkHover,
  edgePress: shadow.bevelInkPress,
  // Send's arrow while there is nothing to send.
  quietInk: colors.mintDeep,
  // The pill with its name over the chat; grey until it is known whose it is.
  pill: colors.muted,
  pillHover: `color-mix(in srgb, ${colors.foreground} 8%, ${colors.background})`,
  pillInk: colors.foreground,
});
