/**
 * `value` as JSON, every character past ASCII escaped as JSON lets it be
 * (`\uXXXX`, each UTF-16 unit of it): core holds the answer's text at one
 * byte a character, its length its bytes (apps/core's
 * src/packages/builder.ts).
 */
export const asciiJson = (value: unknown): string =>
  JSON.stringify(value).replaceAll(
    // Each UTF-16 unit on its own, a surrogate pair as its two halves.
    // oxlint-disable-next-line require-unicode-regexp -- units, not code points
    /[\u0080-￿]/g,
    (unit) => `\\u${(unit.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`
  );
