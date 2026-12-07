// The brand's light, as the onboarding's field reads it: each colour read
// from its token as the page resolves it (`getComputedStyle`), never a copy
// of the palette, so light and dark follow the page.

/** The brand's stops, as Damsko's tokens name them. */
export type Stop = "paper" | "lime" | "sea" | "mint" | "pine" | "ink" | "night";

/** The page's own ground and its quiet edge, for drawings that sit on it. */
export type Ground =
  | "background"
  | "border"
  | "muted-foreground"
  | "foreground";

export type Tone = Stop | Ground;

const variable = (tone: Tone): string =>
  tone === "background" ||
  tone === "border" ||
  tone === "muted-foreground" ||
  tone === "foreground"
    ? `--damsko-${tone}`
    : `--damsko-brand-${tone}`;

/**
 * Every tone as the page resolves it now. A token may be `light-dark(…)`,
 * which a canvas can't read: each is resolved through the `color` of a
 * probe beside the canvas, where the page's light or dark applies.
 */
export const readTones = (element: Element): Record<Tone, string> => {
  const probe = document.createElement("span");
  probe.hidden = true;
  element.parentElement?.append(probe);
  const read = (tone: Tone): string => {
    probe.style.color = `var(${variable(tone)})`;
    return getComputedStyle(probe).color;
  };
  const resolved: Record<Tone, string> = {
    paper: read("paper"),
    lime: read("lime"),
    sea: read("sea"),
    mint: read("mint"),
    pine: read("pine"),
    ink: read("ink"),
    night: read("night"),
    background: read("background"),
    border: read("border"),
    "muted-foreground": read("muted-foreground"),
    foreground: read("foreground"),
  };
  probe.remove();
  return resolved;
};
