import { transform } from "lightningcss";

/**
 * Grasp answers within 300 ms (AGENTS.md, Design): a hover or a check in
 * 100 to 150, a menu or a tooltip in 150 to 250, a dialog, a drawer or a
 * panel in 200 to 300. This finds a duration over that in a class list
 * (Tailwind's `duration-*`), unless the same classes loop: work still
 * going on runs as long as it goes on, and one round of it is not a wait.
 *
 * An arbitrary duration (`duration-[…]`) is worked out as CSS works it
 * out, by Lightning CSS, the parser Vite and Tailwind build with: `0.35s`,
 * `calc(2*200ms)` and `calc(1s - 700ms)` come to one time. One that comes
 * to no time of its own, such as `calc(var(--strength)*400ms)`, can't be
 * read, and says so. So is a duration a style writes out
 * (`transitionDuration: "240ms, 0.1s"`).
 */
export const LIMIT_MS = 300;

const tailwindDuration = /(?:^|[\s:])duration-(?<ms>\d+)(?=\s|$)/gu;
const tailwindArbitrary = /(?:^|[\s:])duration-\[(?<value>[^\]\s]+)\]/gu;
const loops = /\banimate-(?:spin|pulse|ping|bounce|caret-blink)\b/u;
/** The durations Lightning CSS has worked out, as it writes them. */
const workedOut = /transition-duration:(?<values>[^}]*)\}/u;
const oneTime = /^(?<value>\d*\.?\d+)(?<unit>ms|s)$/u;

/** What a written duration comes to: a time in ms, or a value that comes to no time. */
export type Duration = { ms: number } | { unread: string };

/**
 * The durations `css` comes to, worked out as a browser would; `css`
 * itself, unread, if any of them comes to no time.
 */
const resolved = (css: string): Duration[] => {
  try {
    const { code } = transform({
      filename: "duration.css",
      code: Buffer.from(`a{transition-duration:${css}}`),
      minify: true,
    });
    const values = workedOut.exec(code.toString())?.groups?.values ?? "";
    const times = values.split(",").map((each) => oneTime.exec(each)?.groups);
    if (times.every((time) => time !== undefined)) {
      return times.map(({ value, unit }) => ({
        ms: Math.round(Number(value) * (unit === "s" ? 1000 : 1)),
      }));
    }
  } catch {
    // Not CSS at all: no time either.
  }
  return [{ unread: css }];
};

/** Whether a duration is over the limit, or comes to no time. */
const isSlow = (each: Duration): boolean =>
  !("ms" in each) || each.ms > LIMIT_MS;

/**
 * The first duration a class list sets that is over the limit, or that
 * comes to no time it can read, if any.
 */
export const findSlowClass = (classes: string): Duration | undefined => {
  if (loops.test(classes)) {
    return undefined;
  }
  const found: Duration[] = [
    ...[...classes.matchAll(tailwindDuration)].map((match) => ({
      ms: Number(match.groups?.ms),
    })),
    // Tailwind writes a space as `_`.
    ...[...classes.matchAll(tailwindArbitrary)].flatMap((match) =>
      resolved((match.groups?.value ?? "").replaceAll("_", " "))
    ),
  ];
  return found.find(isSlow);
};

/** The first of a style's durations that is over the limit, or comes to no time, if any. */
export const findSlowStyle = (value: string): Duration | undefined =>
  resolved(value).find(isSlow);

/** The unit a number of a motion option is in: Motion's are seconds, the Web Animations API's milliseconds. */
export type MotionUnit = "s" | "ms";

/** A motion option's duration, in ms. */
export const durationMs = (value: number, unit: MotionUnit): number =>
  unit === "s" ? value * 1000 : value;
