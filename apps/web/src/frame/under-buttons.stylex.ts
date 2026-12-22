import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/**
 * How what scrolls under the buttons floating over a page's top goes, as a
 * gradient's stops from the top down: fully gone at their height, so
 * nothing shows in the gaps between them, and back softly just under them,
 * with no edge. A chat's thread wears it under its bar's pills
 * (chat/chat-page.tsx), a phone's other pages under the frame's buttons
 * (under-buttons.ts).
 */
export const underButtons = stylex.defineVars({
  fade: `transparent ${space["12"]}, rgb(0 0 0 / 10.4%) calc(${space["12"]} + ${space["8"]} * 0.2), rgb(0 0 0 / 35.2%) calc(${space["12"]} + ${space["8"]} * 0.4), rgb(0 0 0 / 64.8%) calc(${space["12"]} + ${space["8"]} * 0.6), rgb(0 0 0 / 89.6%) calc(${space["12"]} + ${space["8"]} * 0.8), black ${space["20"]}`,
});
