import { createFileRoute } from "@tanstack/react-router";

import { PageLoading } from "../../admin/failure.tsx";
import { loadResearch } from "../../research/load.ts";
import { ResultsPage } from "../../research/results.tsx";

const Page = () => <ResultsPage loaded={Route.useLoaderData()} />;

export const Route = createFileRoute("/research/")({
  loader: async ({ abortController }) =>
    await loadResearch(abortController.signal),
  head: () => ({ meta: [{ title: "Research" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
