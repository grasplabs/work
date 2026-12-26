/** Whitespace as one space, trimmed, cut at `most` characters. */
export const tidy = (value: string, most: number): string =>
  value.replaceAll(/\s+/gu, " ").trim().slice(0, most);
