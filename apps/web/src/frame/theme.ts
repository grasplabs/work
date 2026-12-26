import { isThemeId, isThemeMode } from "@grasp-os/ui/components/theme-toggle";
import type { ThemeId, ThemeMode } from "@grasp-os/ui/components/theme-toggle";

// Light, dark or the system's (Damsko's modes): a UI preference, the
// person's own, kept in this browser's storage, one entry per person, so
// someone else signing in here keeps theirs. src/theme.js applies it,
// as Damsko's themes.css reads it (the root's `data-mode`), and as the
// scheme resolves (the `dark` class), which an App page's frame and the
// canvas drawings follow: `grasp-theme` is the choice applied last, which
// it reads before first paint.

// The theme's colours and the accent are kept in the same way, each under
// a key of its own.

/**
 * One choice of how Grasp looks, kept under `key`: what a person chose in
 * this browser (`unchosen` until they do), and the choice theme.js applies.
 */
const choiceOf = <Choice extends string>(
  key: string,
  isChoice: (kept: unknown) => kept is Choice,
  unchosen: Choice
) => {
  const keep = (at: string, choice: Choice): void => {
    try {
      localStorage.setItem(at, choice);
    } catch {
      // Storage blocked: theme.js shows the unchosen, whatever is chosen.
    }
  };
  const read = (userId: string): Choice => {
    try {
      const kept = localStorage.getItem(`${key}:${userId}`);
      return isChoice(kept) ? kept : unchosen;
    } catch {
      return unchosen;
    }
  };
  /** Has theme.js apply `choice` now, and on the next load before first paint. */
  const apply = (choice: Choice): void => {
    keep(key, choice);
    document.dispatchEvent(new Event("grasp-theme"));
  };
  const choose = (userId: string, choice: Choice): void => {
    keep(`${key}:${userId}`, choice);
    apply(choice);
  };
  return { read, apply, choose };
};

const mode = choiceOf<ThemeMode>("grasp-theme", isThemeMode, "system");

/** The theme `userId` chose in this browser; the system's until they choose. */
export const readTheme = mode.read;

/** Keeps a theme as a person's choice in this browser, and applies it. */
export const chooseTheme = mode.choose;

/**
 * Calls `onChange` when a choice may have changed: made here (the
 * `grasp-theme` event chooseTheme sends) or in another tab (`storage`).
 * Returns how to stop.
 */
export const onThemeChange = (onChange: () => void): (() => void) => {
  document.addEventListener("grasp-theme", onChange);
  window.addEventListener("storage", onChange);
  return () => {
    document.removeEventListener("grasp-theme", onChange);
    window.removeEventListener("storage", onChange);
  };
};

const darkScheme = (): MediaQueryList | undefined =>
  typeof matchMedia === "function"
    ? matchMedia("(prefers-color-scheme: dark)")
    : undefined;

/**
 * Whether `userId` sees light or dark right now: their stored choice, or
 * the system's scheme when they haven't chosen one (matching theme.js).
 */
export const resolvedTheme = (userId: string): "light" | "dark" => {
  const chosen = readTheme(userId);
  if (chosen === "light" || chosen === "dark") {
    return chosen;
  }
  return darkScheme()?.matches === true ? "dark" : "light";
};

/**
 * Calls `onChange` when the resolved light or dark scheme may have changed:
 * a choice made here or in another tab, or the system's own scheme flipping.
 */
export const onResolvedThemeChange = (onChange: () => void): (() => void) => {
  const stopTheme = onThemeChange(onChange);
  const media = darkScheme();
  media?.addEventListener("change", onChange);
  return () => {
    stopTheme();
    media?.removeEventListener("change", onChange);
  };
};

// The theme's colours (Damsko's themes: Evergreen, Pine, Paper), chosen in
// Settings › Appearance; theme.js puts them on the root as `data-theme`.

const colours = choiceOf<ThemeId>("grasp-theme-id", isThemeId, "evergreen");

/** The colours `userId` chose in this browser; Evergreen until they choose. */
export const readThemeId = colours.read;

/** Keeps colours as a person's in this browser, and applies them. */
export const chooseThemeId = colours.choose;

// The accent: the colour of what acts and what is chosen (buttons, focus
// rings, checks, the person's own chat bubbles), over any theme's, chosen
// in Settings › Appearance. "default" is no accent: each theme keeps its
// own. theme.js puts any other on the root as `data-accent`, which
// Damsko's themes.css reads.

export const accentIds = [
  "default",
  "emerald",
  "cobalt",
  "violet",
  "amber",
  "rose",
  "graphite",
] as const;
export type AccentId = (typeof accentIds)[number];

const accent = choiceOf<AccentId>(
  "grasp-accent",
  (kept): kept is AccentId => accentIds.some((id) => id === kept),
  "default"
);

/** The accent `userId` chose in this browser; the theme's own until they choose. */
export const readAccent = accent.read;

/** Keeps an accent as a person's in this browser, and applies it. */
export const chooseAccent = accent.choose;

/**
 * Applies all `userId` chose: what theme.js painted first was the choice
 * of whoever was here last.
 */
export const applyChoicesOf = (userId: string): void => {
  mode.apply(mode.read(userId));
  colours.apply(colours.read(userId));
  accent.apply(accent.read(userId));
};
