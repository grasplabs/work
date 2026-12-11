import * as stylex from "@stylexjs/stylex";

/**
 * What glides on its own as a page opens, apart from the window's fade
 * (styles.css, navigation.ts): the box Chat's start asked in, which stands
 * at the foot of the chat's page it opens. One name on each side.
 */
export const glide = stylex.defineConsts({
  box: "chat-box",
});
