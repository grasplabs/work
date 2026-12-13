import type { BrainEntityRef } from "@grasp-os/shared/brain-memories";

// What the Memories page shows, as its address says it: the pill chosen
// (All when left out, a kind, Only you, or To check: the facts sources
// disagree on that are the person's to settle), and the entity open in
// the page's panel. Read from the address strictly, so a link that names
// something malformed opens All, never a guess; whether the person may
// read what it names is core's to answer as the panel asks.

/** The pills after All: the shelf's kinds, then what waits to be checked. */
export const memoriesViews = [
  "own",
  "routines",
  "people",
  "customers",
  "things",
  "check",
] as const;
export type MemoriesPill = "all" | (typeof memoriesViews)[number];

/** What the page shows. */
export interface MemoriesView {
  pill: MemoriesPill;
  /** The entity open in the panel. */
  open?: BrainEntityRef;
}

/** The address's search, as the route keeps it. */
export interface MemoriesSearch {
  view?: (typeof memoriesViews)[number];
  store?: BrainEntityRef["store"];
  entity?: string;
}

/** The route's search, read strictly from what the address holds. */
export const memoriesSearchOf = (
  search: Record<string, unknown>
): MemoriesSearch => {
  const view = memoriesViews.find((each) => each === search.view);
  const store = (["own", "shared"] as const).find(
    (each) => each === search.store
  );
  const entity =
    typeof search.entity === "string" && search.entity !== ""
      ? search.entity
      : undefined;
  return {
    ...(view === undefined ? {} : { view }),
    ...(store === undefined || entity === undefined ? {} : { store, entity }),
  };
};

/** What the page shows for the address's search. */
export const memoriesViewOf = ({
  view,
  store,
  entity,
}: MemoriesSearch): MemoriesView => ({
  pill: view ?? "all",
  ...(store === undefined || entity === undefined
    ? {}
    : { open: { store, id: entity } }),
});

/** The address's search for what the page shows. */
export const memoriesSearch = ({
  pill,
  open,
}: MemoriesView): MemoriesSearch => ({
  ...(pill === "all" ? {} : { view: pill }),
  ...(open === undefined ? {} : { store: open.store, entity: open.id }),
});
