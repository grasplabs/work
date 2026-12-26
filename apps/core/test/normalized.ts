/** Text compared as people read it: case, spacing and Unicode forms aside. */
export const normalized = (text: string): string =>
  text.normalize("NFC").toLowerCase().replaceAll(/\s+/gu, " ").trim();
