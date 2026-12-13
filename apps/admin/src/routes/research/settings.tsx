import { createFileRoute } from "@tanstack/react-router";

import { PageLoading } from "../../admin/failure.tsx";
import { loadResearch } from "../../research/load.ts";
import { Settings } from "../../research/settings.tsx";

const Page = () => <Settings loaded={Route.useLoaderData()} />;

export const Route = createFileRoute("/research/settings")({
  loader: async ({ abortController }) =>
    await loadResearch(abortController.signal),
  head: () => ({ meta: [{ title: "Research settings" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
