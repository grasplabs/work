import type {
  BrainSourceProducer,
  BrainSourceRef,
} from "@grasp-os/shared/brain-sources";

// What the Sources page shows, as its address says it: the shelf (All,
// Only you or Saved results), and the source open in the inspector, at
// a version. Read from the address strictly, so a link that names something
// malformed opens the shelf, never a guess; whether the person may read
// what it names is core's to answer when the inspector asks.

/** All readable sources, personal sources or bookmarked results. */
export const shelves = ["all", "own", "saved"] as const;
export type Shelf = (typeof shelves)[number];

/** The producers a source in the address may be of: those the Sources page lists or opens. */
const producers: readonly BrainSourceProducer[] = [
  "upload",
  "chat",
  "channel",
  "run",
  "capture",
  "interview",
  "claim",
  "drawing",
  "opinion",
  "kickoff",
  "roster",
  "record",
  "connected",
  "sync",
];

/** What the page shows. */
export interface SourcesView {
  shelf: Shelf;
  /** The source open in the inspector, at `version` (its newest when left out). */
  open?: { source: BrainSourceRef; version?: number };
}

/** The address's search, as the route keeps it. */
export interface SourcesSearch {
  scope?: Exclude<Shelf, "all">;
  producer?: BrainSourceProducer;
  id?: string;
  version?: number;
}

/** An id: a string with something besides white space, else undefined. */
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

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

/**
 * The address's search, read strictly: a malformed scope is left out, and
 * the source it opens only whole. A producer, id or version that is there
 * but malformed drops the open source entirely, so a bad link opens the
 * shelf rather than a guess at what it meant; a version left out is fine.
 */
export const sourcesSearchOf = (
  search: Record<string, unknown>
): SourcesSearch => {
  const scope = shelves.find((each) => each !== "all" && each === search.scope);
  const producer = producers.find((each) => each === search.producer);
  const id = textOf(search.id);
  const version = versionOf(search.version);
  const opens =
    producer !== undefined &&
    id !== undefined &&
    (search.version === undefined || version !== undefined);
  return {
    ...(scope === undefined || scope === "all" ? {} : { scope }),
    ...(opens
      ? {
          producer,
          id,
          ...(version === undefined ? {} : { version }),
        }
      : {}),
  };
};

/**
 * What the address's `search` shows, read strictly here: the router keeps
 * a key its `validateSearch` leaves out beside what it returns, so a
 * malformed one still reaches the route's search.
 */
export const viewOf = (address: Record<string, unknown>): SourcesView => {
  const search = sourcesSearchOf(address);
  return {
    shelf: search.scope ?? "all",
    ...(search.producer === undefined || search.id === undefined
      ? {}
      : {
          open: {
            source: { producer: search.producer, id: search.id },
            ...(search.version === undefined
              ? {}
              : { version: search.version }),
          },
        }),
  };
};

/** The address's search for `view`. */
export const searchOf = (view: SourcesView): SourcesSearch => ({
  ...(view.shelf === "all" ? {} : { scope: view.shelf }),
  ...(view.open === undefined
    ? {}
    : {
        producer: view.open.source.producer,
        id: view.open.source.id,
        ...(view.open.version === undefined
          ? {}
          : { version: view.open.version }),
      }),
});

/** Whether a source, theirs alone or not, sits on `shelf`. */
export const onShelf = (shelf: Shelf, personal: boolean): boolean =>
  shelf === "all" || personal;
