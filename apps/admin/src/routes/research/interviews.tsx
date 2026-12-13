import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { PageLoading } from "../../admin/failure.tsx";
import { Interviews, loadInterviews } from "../../research/interviews.tsx";

const Page = () => <Interviews loaded={Route.useLoaderData()} />;

export const Route = createFileRoute("/research/interviews")({
  validateSearch: (search: Record<string, unknown>): { interview?: string } => {
    const id = z.uuid().safeParse(search.interview);
    return id.success ? { interview: id.data } : {};
  },
  loaderDeps: ({ search }) => ({ interview: search.interview }),
  loader: async ({ deps, preload, abortController }) =>
    await loadInterviews({
      interview: deps.interview,
      preload,
      signal: abortController.signal,
    }),
  // A preload of one interview read nothing: opened, it loads anew.
  preloadStaleTime: 0,
  head: () => ({ meta: [{ title: "Interviews" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
