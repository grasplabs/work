import { font } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { onResolvedThemeChange } from "../frame/theme.ts";
import { face } from "./face.stylex.ts";

// What makes a page Stephen's light room, whoever's theme it is: Damsko's
// parts in the room's own colours, and the whole window light and blue for
// as long as it stands.

/** Damsko's parts in the room's own colours, on the element everything in it stands in. */
export const roomColours = stylex.create({
  on: {
    "--damsko-foreground": face.ink,
    "--damsko-body-foreground": face.ink,
    "--damsko-muted-foreground": face.soft,
    "--damsko-ring": face.mark,
    "--damsko-primary": face.pill,
    "--damsko-primary-hover": face.pillLit,
    "--damsko-primary-active": face.pill,
    "--damsko-primary-foreground": "#fff",
    "--damsko-primary-light": "none",
    "--damsko-primary-light-hover": `linear-gradient(${face.pillLit}, ${face.pillLit})`,
    "--damsko-primary-light-press": "none",
    "--damsko-bevel-ink": "none",
    "--damsko-bevel-ink-hover": "none",
    "--damsko-bevel-ink-press": "none",
    "--damsko-heading-xl": "clamp(1.8125rem, 3cqw, 2.6rem)",
    "--damsko-heading-xl-line": "1.1",
    fontFamily: font.sans,
  },
});

/** Light, and in blue, for as long as it stands: dialogs and menus too, which open outside the frame. */
export const lightRoom = (): (() => void) => {
  const root = document.documentElement;
  const light = () => {
    root.dataset.mode = "light";
    root.dataset.accent = "cobalt";
    root.classList.remove("dark");
  };
  light();
  const stop = onResolvedThemeChange(light);
  return () => {
    stop();
    // Back to what this person chose (src/theme.js).
    document.dispatchEvent(new Event("grasp-theme"));
  };
};

const visibleHeight = () => {
  const viewport = window.visualViewport;
  return viewport?.scale === 1 ? viewport.height : null;
};

/**
 * The height a phone's keyboard leaves, which neither svh nor a media query
 * knows; null where nothing tells, or while the page is pinched larger.
 */
export const visibleRoom = {
  subscribe: (resize: () => void) => {
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", resize);
    return () => viewport?.removeEventListener("resize", resize);
  },
  height: visibleHeight,
};
