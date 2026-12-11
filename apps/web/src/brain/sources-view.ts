import type {
  BrainSourceProducer,
  BrainSourceRef,
  BrainSourceScope,
  BrainSourcesFilter,
} from "@grasp-os/shared/brain-sources";

// What the Sources page shows, as its address says it: the shelf by who a
// source answers for (All, Company, Teams, Only you), the team picked on
// Teams, the source open in the reader, at a version, or a new document
// being written (`compose`). Read from the
// address strictly, so a link that names something malformed opens the
// shelf, never a guess; whether the person may read what it names is
// core's to answer when the reader asks.

/** The shelves, by who a source answers for. */
export const shelves = ["all", "company", "teams", "own"] as const;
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
  "connected",
  "sync",
];

/** What the page shows. */
export interface SourcesView {
  shelf: Shelf;
  /** The team picked on Teams: all of the person's when left out. */
  team?: string;
  /** The source open in the reader, at `version` (its newest when left out). */
  open?: { source: BrainSourceRef; version?: number };
  /** A new document being written, in the reader's place. */
  compose?: boolean;
}

/** The address's search, as the route keeps it. */
export interface SourcesSearch {
  scope?: Exclude<Shelf, "all">;
  team?: string;
  producer?: BrainSourceProducer;
  id?: string;
  version?: number;
  compose?: true;
}

/** A non-empty string, else undefined. */
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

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

/** The address's search, read strictly: what is malformed is left out. */
export const sourcesSearchOf = (
  search: Record<string, unknown>
): SourcesSearch => {
  const scope = shelves.find((each) => each !== "all" && each === search.scope);
  const producer = producers.find((each) => each === search.producer);
  const id = textOf(search.id);
  const version = versionOf(search.version);
  const team = textOf(search.team);
  const compose = search.compose === true || search.compose === "true";
  return {
    ...(scope === undefined || scope === "all" ? {} : { scope }),
    ...(team === undefined || scope !== "teams" ? {} : { team }),
    ...(producer === undefined || id === undefined
      ? {}
      : {
          producer,
          id,
          ...(version === undefined ? {} : { version }),
        }),
    ...(compose && (producer === undefined || id === undefined)
      ? { compose: true }
      : {}),
  };
};

/** What `search` shows. */
export const viewOf = (search: SourcesSearch): SourcesView => ({
  shelf: search.scope ?? "all",
  ...(search.team === undefined ? {} : { team: search.team }),
  ...(search.producer === undefined || search.id === undefined
    ? {}
    : {
        open: {
          source: { producer: search.producer, id: search.id },
          ...(search.version === undefined ? {} : { version: search.version }),
        },
      }),
  ...(search.compose === true ? { compose: true } : {}),
});

/** The address's search for `view`. */
export const searchOf = (view: SourcesView): SourcesSearch => ({
  ...(view.shelf === "all" ? {} : { scope: view.shelf }),
  ...(view.team === undefined || view.shelf !== "teams"
    ? {}
    : { team: view.team }),
  ...(view.open === undefined
    ? {}
    : {
        producer: view.open.source.producer,
        id: view.open.source.id,
        ...(view.open.version === undefined
          ? {}
          : { version: view.open.version }),
      }),
  ...(view.compose === true && view.open === undefined
    ? { compose: true as const }
    : {}),
});

/**
 * What each shelf asks core for: a store, and on Teams the uploads alone,
 * which are the only sources shared with one team.
 */
export const shelfFilter: Record<Shelf, BrainSourcesFilter | undefined> = {
  all: undefined,
  company: { scope: "shared" },
  teams: { scope: "shared", producers: ["upload"] },
  own: { scope: "own" },
};

/**
 * Whether a source answering for `scope` sits on `shelf` (and the team
 * picked): Company holds what everyone reads, and what is synced from a
 * shared connection, whose readers are its system's; a source core can
 * only say is shared sits on All alone, never guessed as the company's.
 */
export const onShelf = (
  shelf: Shelf,
  scope: BrainSourceScope,
  team?: string
): boolean => {
  switch (shelf) {
    case "all": {
      return true;
    }
    case "company": {
      return scope.kind === "company" || scope.kind === "synced";
    }
    case "teams": {
      return (
        scope.kind === "team" && (team === undefined || scope.teamId === team)
      );
    }
    case "own": {
      return scope.kind === "own";
    }
    default: {
      return false;
    }
  }
};
