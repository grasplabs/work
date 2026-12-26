import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

/** The room around a row of a chat with a Soul: a question, an answer or a greeting. */
export const talkRow = stylex.create({
  // In a chat with a Soul, a reaction stands half over its bubble, and a row
  // clips what sticks out of it: some of its room below goes above, and with
  // larger letters more, as the reaction grows with them.
  room: {
    marginBlockStart: `calc(1.5rem - ${space["4"]})`,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
  },
});
