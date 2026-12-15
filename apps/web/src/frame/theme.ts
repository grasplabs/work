import { isThemeId, isThemeMode } from "@grasp-os/ui/components/theme-toggle";
import type { ThemeId, ThemeMode } from "@grasp-os/ui/components/theme-toggle";

// Light, dark or the system's (Damsko's modes): a UI preference, the
// person's own, kept in this browser's storage, one entry per person, so
// someone else signing in here keeps theirs. src/theme.js applies it,
// as Damsko's themes.css reads it (the root's `data-mode`), and as the
// scheme resolves (the `dark` class), which an App page's frame and the
// canvas drawings follow: `grasp-theme` is the choice applied last, which
// it reads before first paint.

/** The choice theme.js applies. */
const appliedKey = "grasp-theme";

const personKey = (userId: string): string => `grasp-theme:${userId}`;

/** The theme `userId` chose in this browser; the system's until they choose. */
export const readTheme = (userId: string): ThemeMode => {
  try {
    const kept = localStorage.getItem(personKey(userId));
    return isThemeMode(kept) ? kept : "system";
  } catch {
    return "system";
  }
};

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
  const mode = readTheme(userId);
  if (mode === "light" || mode === "dark") {
    return mode;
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

/** Has theme.js apply `theme` now, and on the next load before first paint. */
export const applyTheme = (theme: ThemeMode): void => {
  try {
    localStorage.setItem(appliedKey, theme);
  } catch {
    // Storage blocked: theme.js follows the system.
  }
  document.dispatchEvent(new Event("grasp-theme"));
};

/** Keeps `theme` as `userId`'s choice in this browser, and applies it. */
export const chooseTheme = (userId: string, theme: ThemeMode): void => {
  try {
    localStorage.setItem(personKey(userId), theme);
  } catch {
    // Storage blocked: theme.js follows the system whatever is chosen.
  }
  applyTheme(theme);
};

// The theme's colours (Damsko's themes: Evergreen, Pine, Paper), chosen in
// Settings › Appearance, kept beside the mode in the same way: one entry
// per person, and `grasp-theme-id`, the one applied last, which theme.js
// puts on the root as `data-theme` before first paint.

/** The colours theme.js applies. */
const appliedIdKey = "grasp-theme-id";

const personIdKey = (userId: string): string => `grasp-theme-id:${userId}`;

/** The colours `userId` chose in this browser; Evergreen until they choose. */
export const readThemeId = (userId: string): ThemeId => {
  try {
    const kept = localStorage.getItem(personIdKey(userId));
    return isThemeId(kept) ? kept : "evergreen";
  } catch {
    return "evergreen";
  }
};

/** Has theme.js apply the colours `id` now, and on the next load before first paint. */
export const applyThemeId = (id: ThemeId): void => {
  try {
    localStorage.setItem(appliedIdKey, id);
  } catch {
    // Storage blocked: theme.js shows Evergreen.
  }
  document.dispatchEvent(new Event("grasp-theme"));
};

/** Keeps `id` as `userId`'s colours in this browser, and applies them. */
export const chooseThemeId = (userId: string, id: ThemeId): void => {
  try {
    localStorage.setItem(personIdKey(userId), id);
  } catch {
    // Storage blocked: theme.js shows Evergreen whatever is chosen.
  }
  applyThemeId(id);
};

// The accent: the colour of what acts and what is chosen (buttons, focus
// rings, checks, the person's own chat bubbles), over any theme's, chosen
// in Settings › Appearance and kept as the theme's colours are. "default"
// is no accent: each theme keeps its own. theme.js puts any other on the
// root as `data-accent`, which Damsko's themes.css reads.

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

/** The accent theme.js applies. */
const appliedAccentKey = "grasp-accent";

const personAccentKey = (userId: string): string => `grasp-accent:${userId}`;

/** The accent `userId` chose in this browser; the theme's own until they choose. */
export const readAccent = (userId: string): AccentId => {
  try {
    const kept = localStorage.getItem(personAccentKey(userId));
    return accentIds.find((id) => id === kept) ?? "default";
  } catch {
    return "default";
  }
};

/** Has theme.js apply `accent` now, and on the next load before first paint. */
export const applyAccent = (accent: AccentId): void => {
  try {
    localStorage.setItem(appliedAccentKey, accent);
  } catch {
    // Storage blocked: theme.js keeps the theme's own.
  }
  document.dispatchEvent(new Event("grasp-theme"));
};

/** Keeps `accent` as `userId`'s in this browser, and applies it. */
export const chooseAccent = (userId: string, accent: AccentId): void => {
  try {
    localStorage.setItem(personAccentKey(userId), accent);
  } catch {
    // Storage blocked: theme.js keeps the theme's own whatever is chosen.
  }
  applyAccent(accent);
};
