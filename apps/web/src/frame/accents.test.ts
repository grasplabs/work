import { readFileSync } from "node:fs";

import { soulDefinitionSchema } from "@grasp-os/shared/teammates";
import { designOf, stephen } from "@grasp-os/souls/design";
import { describe, expect, it } from "vite-plus/test";

import { accentIds } from "./theme.ts";

// The accents' colours (Damsko's themes.css), read as written: whatever the
// theme and the mode, the words on an accent's fill, what is drawn in its
// tone on the page, and the page's words on its wash all stay readable
// (WCAG's contrast ratio).

const css = readFileSync(
  new URL("../../../../packages/ui/src/styles/themes.css", import.meta.url),
  "utf-8"
);

type Tokens = ReadonlyMap<string, string>;

/** The tokens the first rule of `selector` sets. */
const tokensOf = (selector: string): Tokens => {
  const start = css.indexOf(`\n${selector} {\n`);
  if (start === -1) {
    throw new Error(`No rule ${selector}`);
  }
  const rule = css.slice(start, css.indexOf("\n}", start));
  return new Map(
    [...rule.matchAll(/^ {2}--damsko-(?<name>[\w-]+): (?<value>.+);$/gmu)].map(
      ({ groups }) => [groups?.name ?? "", groups?.value ?? ""]
    )
  );
};

type Mode = "light" | "dark";

const pair = /^light-dark\((?<light>.+\)), (?<dark>.+)\)$/u;
const reference = /^var\(--damsko-(?<name>[\w-]+)\)$/u;
const opaque = /^oklch\((?<l>[\d.]+) (?<c>[\d.]+) (?<h>[\d.]+|none)\)$/u;

/** A channel as a screen shows it, never past its ends. */
const shown = (channel: number): number => Math.min(1, Math.max(0, channel));

/** The relative luminance of the colour `tokens` gives `name` in `mode`. */
const luminance = (tokens: Tokens, name: string, mode: Mode): number => {
  let value = tokens.get(name) ?? "";
  value = pair.exec(value)?.groups?.[mode] ?? value;
  const named = reference.exec(value)?.groups?.name;
  if (named !== undefined) {
    return luminance(tokens, named, mode);
  }
  const groups = opaque.exec(value)?.groups;
  if (groups === undefined) {
    throw new Error(`${name} is no opaque oklch colour: ${value}`);
  }
  const lightness = Number(groups.l);
  const hue = groups.h === "none" ? 0 : (Number(groups.h) * Math.PI) / 180;
  const a = Number(groups.c) * Math.cos(hue);
  const b = Number(groups.c) * Math.sin(hue);
  // Oklab to linear sRGB (Björn Ottosson's matrices, as CSS Color 4 has them).
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return (
    0.2126 * shown(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
    0.7152 * shown(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
    0.0722 * shown(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
};

const contrast = (one: number, other: number): number =>
  (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);

const modes: readonly Mode[] = ["light", "dark"];
const themes = ["evergreen", "pine", "paper"].map((id) =>
  tokensOf(`[data-theme="${id}"]`)
);
const fills = [
  "primary",
  "primary-lit",
  "primary-deep",
  "primary-hover",
  "primary-active",
];

/** The lowest contrast, over every theme and mode, between the accent's `name` and the theme's `others`. */
const lowest = (
  accent: Tokens,
  name: string,
  others: readonly string[]
): number =>
  Math.min(
    ...themes.flatMap((theme) =>
      modes.flatMap((mode) =>
        others.map((other) =>
          contrast(luminance(accent, name, mode), luminance(theme, other, mode))
        )
      )
    )
  );

const grounds = ["background", "muted", "card"];

describe.each(accentIds.filter((id) => id !== "default"))(
  "the %s accent",
  (id) => {
    const accent = tokensOf(`[data-accent="${id}"]`);

    it("keeps 7:1 between the words and every step of its fill", () => {
      const steps = modes.flatMap((mode) =>
        fills.map((fill) =>
          contrast(
            luminance(accent, "primary-foreground", mode),
            luminance(accent, fill, mode)
          )
        )
      );
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(7);
    });

    it("draws marks at 5:1 and focus rings at 3:1 on every theme's grounds", () => {
      expect(lowest(accent, "progress-bg", grounds)).toBeGreaterThanOrEqual(5);
      expect(lowest(accent, "ring", grounds)).toBeGreaterThanOrEqual(3);
    });

    it("keeps every theme's words at 10:1 on its wash, and the quieter ones at 4.5:1", () => {
      expect(
        lowest(accent, "bubble-tinted", ["foreground"])
      ).toBeGreaterThanOrEqual(10);
      expect(
        lowest(accent, "bubble-tinted", ["muted-foreground"])
      ).toBeGreaterThanOrEqual(4.5);
    });
  }
);

// What the person says to a Soul, and Send there, in that Soul's deep colour:
// all words on it are white, the quiet ones too (chat/chat-soul.ts).
describe("a Soul's deep colour", () => {
  it.each([
    stephen,
    ...soulDefinitionSchema.shape.hue.options.map((hue) =>
      designOf({ shape: "cloud", hue })
    ),
  ])("keeps white words on it at 4.5:1: $name", ({ deep }) => {
    const fill = luminance(new Map([["deep", deep]]), "deep", "light");
    expect(contrast(1, fill)).toBeGreaterThanOrEqual(4.5);
  });
});
