// A spec's or a connector's own text, as a message names it: a vendor's
// path, name or reference may be any length, and a message that repeats it
// in full lets a small spec make a large answer. So each piece of that text
// is cut where it is put into a label, reason or message, to its first and
// last characters: enough to find it in the spec.

/** The longest piece of a spec's or a connector's text a message repeats. */
export const quotedMaxLength = 120;

/**
 * `text`, or where it is longer than `max` UTF-16 units, its start and end
 * around an ellipsis, never splitting a character in two.
 */
export const shortened = (text: string, max = quotedMaxLength): string => {
  if (text.length <= max) {
    return text;
  }
  const half = Math.floor((max - 1) / 2);
  let head = text.slice(0, half);
  let tail = text.slice(-half);
  if (/[\uD800-\uDBFF]$/u.test(head)) {
    head = head.slice(0, -1);
  }
  if (/^[\uDC00-\uDFFF]/u.test(tail)) {
    tail = tail.slice(1);
  }
  return `${head}…${tail}`;
};
