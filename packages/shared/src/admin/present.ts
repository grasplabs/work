/**
 * Whether a piece of text is there: given, and not empty, spelled out rather than asked with
 * `if (text)`.
 */
export const present = (text: string | null | undefined): text is string =>
  text !== undefined && text !== null && text !== "";
