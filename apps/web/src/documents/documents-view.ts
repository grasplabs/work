// What the Documents page shows, as its address says it: the first screen
// on Recent or on what others shared with the person (`shelf`), one
// document open in the workspace at a version (`id`, `version`), or a
// new document being written (`new`). A document is an upload of the
// Brain's (`upload:<id>`), so the address names its upload alone. Read
// from the address strictly, so a link that names something malformed
// opens the first screen, never a guess; whether the person may read what
// it names is core's to answer when the workspace asks.

/** What the page shows. */
export type DocumentsView =
  | { kind: "home"; shelf: DocumentsShelf }
  | { kind: "open"; id: string; version?: number }
  | { kind: "new" };

/** The list the first screen shows: what changed last, or what others shared with them. */
export type DocumentsShelf = "recent" | "shared";

/** The address's search, as the route keeps it. */
export interface DocumentsSearch {
  id?: string;
  version?: number;
  new?: "document";
  shelf?: "shared";
}

/** A version as the address writes it: a whole number from 1. */
const versionOf = (value: unknown): number | undefined => {
  const number =
    typeof value === "string" && /^[1-9]\d*$/u.test(value)
      ? Number(value)
      : value;
  return typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
    ? number
    : undefined;
};

/** The address's search, read strictly: what is malformed is left out, and a document open wins over a new one. */
export const documentsSearchOf = (
  search: Record<string, unknown>
): DocumentsSearch => {
  const id =
    typeof search.id === "string" && search.id !== "" ? search.id : undefined;
  if (id !== undefined) {
    const version = versionOf(search.version);
    return version === undefined ? { id } : { id, version };
  }
  if (search.new === "document") {
    return { new: "document" };
  }
  return search.shelf === "shared" ? { shelf: "shared" } : {};
};

/** What `search` shows. */
export const documentsViewOf = (search: DocumentsSearch): DocumentsView => {
  if (search.id !== undefined) {
    return search.version === undefined
      ? { kind: "open", id: search.id }
      : { kind: "open", id: search.id, version: search.version };
  }
  if (search.new === "document") {
    return { kind: "new" };
  }
  return { kind: "home", shelf: search.shelf ?? "recent" };
};

/** The address's search for `view`. */
export const documentsSearchFor = (view: DocumentsView): DocumentsSearch => {
  if (view.kind === "open") {
    return view.version === undefined
      ? { id: view.id }
      : { id: view.id, version: view.version };
  }
  if (view.kind === "new") {
    return { new: "document" };
  }
  return view.shelf === "shared" ? { shelf: "shared" } : {};
};
