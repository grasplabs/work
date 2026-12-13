import { createFileRoute } from "@tanstack/react-router";

import { PageLoading } from "../../admin/failure.tsx";
import { Content } from "../../research/content.tsx";
import { loadResearch } from "../../research/load.ts";

const Page = () => <Content loaded={Route.useLoaderData()} />;

export const Route = createFileRoute("/research/content")({
  loader: async ({ abortController }) =>
    await loadResearch(abortController.signal),
  head: () => ({ meta: [{ title: "Research content" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
