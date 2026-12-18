import { createFileRoute } from "@tanstack/react-router";

import { readSections } from "../brain-v2/place.ts";

// The Brain's next look, a local preview over a synthetic library
// (brain-v2/synthetic-500k.ts), beside the Brain as it is. The sections the
// sidebar lists (brain-v2/look-section.tsx) are read once, as the library
// opens; the place in it (the index route) as the address changes.

export const Route = createFileRoute("/_shell/brain-look")({
  loader: async () => await readSections(),
  shouldReload: ({ cause }) => (cause === "stay" ? false : undefined),
});
