import { font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { face } from "../interview/face.stylex.ts";

// The windows of the setup: its dialogs, menus and lists open outside its
// frame, so they take the card's look from the page's root for as long as
// the setup stands. Everywhere else they look as the platform's own. Set on
// the root itself: the theme's own values stand there, and win over a class.

const look: Readonly<Record<string, string>> = {
  "--damsko-foreground": face.ink,
  "--damsko-body-foreground": face.ink,
  "--damsko-muted-foreground": face.soft,
  "--damsko-ring": face.mark,
  "--damsko-primary": face.pill,
  "--damsko-primary-hover": face.pillLit,
  "--damsko-primary-active": face.pill,
  "--damsko-primary-foreground": "#fff",
  "--damsko-primary-light": "none",
  "--damsko-primary-light-hover": "none",
  "--damsko-primary-light-press": "none",
  "--damsko-card": "#fcfcff",
  "--damsko-popover": "#fcfcff",
  "--damsko-accent": face.touch,
  "--damsko-accent-highlight": face.touch,
  "--damsko-muted": "rgb(90 100 210 / 0.07)",
  "--damsko-dialog-scrim": "rgb(30 30 110 / 0.24)",
  "--damsko-shadow-lg": `${face.edge}, 0 40px 90px -40px rgb(30 30 120 / 0.6)`,
  "--damsko-popup-shadow": `${face.edge}, 0 18px 44px -18px rgb(30 30 120 / 0.5)`,
  "--damsko-radius": "18px",
  "--damsko-radius-md": "14px",
};

/** A window's heading, as the card's. */
export const windowTitle = stylex.create({
  serif: {
    fontFamily: font.serif,
    fontSize: "1.375rem",
    fontWeight: font.weightNormal,
    lineHeight: 1.2,
  },
});

/** The setup's windows in its card's look, for as long as the setup stands. */
export const roomWindows = (): (() => void) => {
  const { style } = document.documentElement;
  for (const [name, value] of Object.entries(look)) {
    style.setProperty(name, value);
  }
  return () => {
    for (const name of Object.keys(look)) {
      style.removeProperty(name);
    }
  };
};
