/** `words` as a search compares them: lower case, without accents. */
const fold = (words: string): string =>
  words.normalize("NFD").replaceAll(/\p{M}/gu, "").toLocaleLowerCase("en");

/**
 * Whether a search for `query` finds what says `texts`: each of the query's
 * words somewhere in them, in any order, whatever the case or accents. An
 * empty query finds everything.
 */
export const matches = (
  query: string,
  texts: readonly (string | null | undefined)[]
): boolean => {
  const said = fold(
    texts.filter((text) => text !== null && text !== undefined).join(" ")
  );
  return fold(query)
    .split(/\s+/u)
    .every((word) => said.includes(word));
};
