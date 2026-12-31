import type { DecisionPage } from "@grasp-os/shared/decisions";

import type { Loaded } from "../core/load-from-core.tsx";
import { usePages } from "../teammates/pages.tsx";

// The answers a workflow's runs wait for from the reader, a page at a
// time: the first as the page read it or heard it since (live-runs.ts),
// the rest as the reader asks for them. Both places that list them read
// them so: Runs (traces.tsx) and the runs beside the canvas
// (runs-panel.tsx).

/** What stands in for a first page that wasn't read. */
const none: DecisionPage = { items: [], next: null, total: 0 };

/** The answers read, latest first, and the button that reads the next page, none at the last. */
export const useWaitingPages = (
  workflow: string,
  decisions: Loaded<DecisionPage>
) =>
  usePages(
    decisions.state === "ready" ? decisions.data : none,
    ({ id }) => id,
    async (session, cursor) =>
      await session.decisions.waiting(workflow, undefined, cursor)
  );
