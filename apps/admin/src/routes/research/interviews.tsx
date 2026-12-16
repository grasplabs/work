import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { PageLoading } from "../../admin/failure.tsx";
import {
  Interviews,
  linkedStages,
  loadInterviews,
} from "../../research/interviews.tsx";
import type { LinkedStage } from "../../research/interviews.tsx";

const Page = () => {
  const { stage } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Interviews
      loaded={Route.useLoaderData()}
      stage={stage}
      clearStage={() => {
        void navigate({ search: {}, replace: true });
      }}
    />
  );
};

// The address holds an interview's id, and the list's stage only as one of
// a few fixed codes: never a name, an address or a search. Both keys are
// always set, so a value that isn't one never passes through from the
// root's search unchecked.
export const Route = createFileRoute("/research/interviews")({
  validateSearch: (
    search: Record<string, unknown>
  ): { interview?: string; stage?: LinkedStage } => {
    const id = z.uuid().safeParse(search.interview);
    const stage = z.enum(linkedStages).safeParse(search.stage);
    return {
      interview: id.success ? id.data : undefined,
      stage: !id.success && stage.success ? stage.data : undefined,
    };
  },
  loaderDeps: ({ search }) => ({ interview: search.interview }),
  loader: async ({ deps, preload }) =>
    await loadInterviews({ interview: deps.interview, preload }),
  // A preload of one interview read nothing: opened, it loads anew.
  preloadStaleTime: 0,
  head: () => ({ meta: [{ title: "All interviews" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
