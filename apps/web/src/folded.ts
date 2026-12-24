/** Words as a search compares them: without case or accents, so "zurich" finds "Zürich", and with letters a PDF joins ("ﬁ") as the two they are. */
export const folded = (text: string): string =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase();
