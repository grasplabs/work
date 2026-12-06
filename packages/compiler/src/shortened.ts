// A spec's or a connector's own text, as a message names it: a vendor's
// path, name or reference may be any length, and a message that repeats it
// in full lets a small spec make a large answer. So each piece of that text
// is cut where it is put into a label, reason or message, to its first and
// last characters, enough to find it in the spec, and a digest of the
// whole, so two that differ only in what was cut don't read the same.

/** The longest piece of a spec's or a connector's text a message repeats. */
export const quotedMaxLength = 120;

/** The largest prime below 2³², which a digest is taken modulo. */
const digestModulus = 4_294_967_291;

/**
 * A polynomial hash of `text`'s characters modulo `digestModulus`, as 8
 * hex digits: no secret, only a tell between two texts. Each step stays
 * below 2⁴⁹, which a number holds exactly.
 */
const digestOf = (text: string): string => {
  let hash = 0;
  for (const character of text) {
    hash = (hash * 65_599 + (character.codePointAt(0) ?? 0)) % digestModulus;
  }
  return hash.toString(16).padStart(8, "0");
};

/**
 * `text`, or where it is longer than `max` UTF-16 units, its start and end
 * around an ellipsis and the digest of the whole, never splitting a
 * character in two: at most `max` units in all.
 */
export const shortened = (text: string, max = quotedMaxLength): string => {
  if (text.length <= max) {
    return text;
  }
  const digest = ` (#${digestOf(text)})`;
  const half = Math.floor((max - 1 - digest.length) / 2);
  let head = text.slice(0, half);
  let tail = text.slice(-half);
  if (/[\uD800-\uDBFF]$/u.test(head)) {
    head = head.slice(0, -1);
  }
  if (/^[\uDC00-\uDFFF]/u.test(tail)) {
    tail = tail.slice(1);
  }
  return `${head}…${tail}${digest}`;
};
