// The lines a memory card's miniature dossier shows: what the shelf previews of an entity, as
// short remembered facts, so the sheet reads as a list rather than one cramped block.

/** At most this many lines fit the sheet above the pocket's foot. */
const most = 4;

/**
 * The miniature's lines from `preview`: its entries as they are when there are several, or the one
 * entry cut at its sentences; none for none.
 */
export const miniatureLinesOf = (preview: readonly string[]): string[] => {
  const entries = preview
    .map((each) => each.trim())
    .filter((each) => each !== "");
  const [only] = entries;
  const lines =
    entries.length === 1 && only !== undefined
      ? only.split(/(?<=[.!?])\s+/u)
      : entries;
  return lines.filter((each) => each !== "").slice(0, most);
};
