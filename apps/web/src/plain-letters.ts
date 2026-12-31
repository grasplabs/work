/** `text` in plain letters: "één" as "een", "Größe" as "Grosse". */
export const unaccented = (text: string): string =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").replaceAll("ß", "ss");

/** Words as a search compares them: without case or accents, so "zurich" finds "Zürich", and with letters a PDF joins ("ﬁ") as the two they are. */
export const folded = (text: string): string =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase();
