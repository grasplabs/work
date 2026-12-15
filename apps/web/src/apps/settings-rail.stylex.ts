import * as stylex from "@stylexjs/stylex";

// Where an App's settings put the list of their sections (settings-rail.tsx)
// beside the open one (app-settings.tsx): both files read it.

export const settingsRail = stylex.defineConsts({
  /** The settings' container has room for the list beside the open section. */
  beside: "@container settings (width >= 48rem)",
  /** How wide the list stands beside it, its room included: Damsko has no token for it. */
  width: "14rem",
});
