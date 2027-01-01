// A Word file's own styles, as docx-preview writes them, made to be read on
// the page: its colours turned over in the dark, its words broken only where
// the file breaks them, and the lines of a list's item under each other.

const colour = /#[\da-f]{3,8}\b|\brgba?\([^)]*\)|\b(?:black|white)\b/giu;

/** The properties that hold a colour, in docx-preview's rules. */
const coloured =
  /(?<name>(?:--[\w-]*color|(?<![\w-])(?:color|background(?:-color)?|border[\w-]*))\s*:\s*)(?<value>[^;}]+)/giu;

/** One of Word's own names for a colour, such as a highlight's "yellow". */
const named =
  /^(?!(?:inherit|initial|unset|transparent|currentcolor|none|auto|var)\b)[a-z]+$/iu;

/**
 * `color`, and the same turned over for the dark: paper's black becomes
 * light, its white and pale greys all but the page, and a hue stays itself,
 * where it is more than a grey's tinge.
 */
const turned = (color: string): string =>
  `light-dark(${color}, oklch(from ${color} min(0.9, calc(0.95 - 0.75 * pow(l, 1.5))) max(0, calc(c - 0.012)) h))`;

/** `css` with each colour made for paper, and its like in the dark. */
export const inTheDark = (css: string): string =>
  css.replaceAll(coloured, (_, name: string, value: string) =>
    value.includes("light-dark(")
      ? `${name}${value}`
      : `${name}${
          /color\s*:\s*$/iu.test(name) && named.test(value.trim())
            ? turned(value.trim())
            : value.replaceAll(colour, turned)
        }`
  );

/** Words break where the file has them do so, as in Word: never by the page's language. */
export const unbroken = (css: string): string =>
  css.replaceAll(/hyphens:\s*auto/gu, "hyphens: manual");

/** A list's level in docx-preview's rules, and how far its first line hangs out. */
const hanging =
  /(?<level>p\.[\w-]+-num-[\w-]+)\s*\{[^}]*text-indent:\s*-(?<out>[\d.]+pt)/gu;

/** `css` with each number or bullet as wide as its line hangs out, so the next line stands under the words. */
export const alignedLists = (css: string): string =>
  `${css}\n${[...css.matchAll(hanging)]
    .map(
      ({ groups: { level = "", out = "0" } = {} }) =>
        `${level}:before { display: inline-block; box-sizing: border-box; min-width: ${out}; padding-inline-end: 0.2em; text-indent: 0; }`
    )
    .join("\n")}`;
