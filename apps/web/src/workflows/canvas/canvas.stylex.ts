// The canvas's own variables (concept/workflow-canvas only): what a part sets
// where it draws and its children read, as StyleX variables rather than raw
// custom properties.
import * as stylex from "@stylexjs/stylex";

/** A canvas's look: the flow's tone, a port's ring and the ground a notch bites out of (connectors.tsx's `flowOf`). */
export const flowVars = stylex.defineVars({
  flow: "currentColor",
  ring: "currentColor",
  ground: "transparent",
});

/** An orb's seven stops, paper light at the top to night at the foot (orbs.tsx's hues). */
export const orbVars = stylex.defineVars({
  paper: "currentColor",
  lime: "currentColor",
  sea: "currentColor",
  mint: "currentColor",
  pine: "currentColor",
  ink: "currentColor",
  night: "currentColor",
});

/** A card's tone, which its mark and state take (flow-card.tsx). */
export const toneVars = stylex.defineVars({ tone: "currentColor" });
