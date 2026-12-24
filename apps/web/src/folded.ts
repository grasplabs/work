/** Words as a search compares them: without case or accents, so "zurich" finds "Zürich". */
export const folded = (text: string): string =>
  text.normalize("NFD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase();
