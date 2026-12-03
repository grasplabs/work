import { font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What the Inbox draws differently from Damsko until Damsko ships it, in one
// place: delete a style here, and its uses, once Damsko has the change.
// (The pill's geometry and weight live in ./pill.tsx, the all-clear seal in
// ./all-clear.tsx; both go the same way.)

export const untilDamsko = stylex.create({
  // Buttons' words at the body's weight, as the pill-craft video's pills:
  // Damsko's Button sets `weight-medium`, so within this part that token
  // reads as the normal weight. Set on a card's button rows only, where
  // nothing else stands in the medium weight.
  regularLabels: {
    "--damsko-font-weight-medium": font.weightNormal,
  },
});
