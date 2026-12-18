// What `/agents-look` shows, as its address says it: a teammate, or one of
// the pages about all of them. Types and one reader, light enough for the
// frame, which the sidebar's section is part of.

export const views = ["company", "directory", "new"] as const;
export type View = (typeof views)[number];

export const modes = ["live", "preview"] as const;
/** Core's teammates, or the made-up ones; left out, whichever there are. */
export type Mode = (typeof modes)[number];

export interface AgentsLookPlace {
  /** The teammate that is open: its ID. The Chief of Staff when left out. */
  item?: string;
  view?: View;
  /** Who a new teammate is made for: a person's ID. */
  for?: string;
  mode?: Mode;
}

export const placeOf = (search: Record<string, unknown>): AgentsLookPlace => {
  const view = views.find((each) => each === search.view);
  const mode = modes.find((each) => each === search.mode);
  return {
    ...(typeof search.item === "string" ? { item: search.item } : {}),
    ...(view === undefined ? {} : { view }),
    ...(typeof search.for === "string" ? { for: search.for } : {}),
    ...(mode === undefined ? {} : { mode }),
  };
};

/** Another place, in the mode the person is in. */
export const inMode = (
  { mode }: AgentsLookPlace,
  next: Omit<AgentsLookPlace, "mode">
): AgentsLookPlace => (mode === undefined ? next : { ...next, mode });
