import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { PageLoading } from "../../admin/failure.tsx";
import { loadResearch } from "../../research/load.ts";
import { Personas } from "../../research/personas.tsx";

const Page = () => (
  <Personas
    loaded={Route.useLoaderData()}
    persona={Route.useSearch().persona}
  />
);

export const Route = createFileRoute("/research/personas")({
  validateSearch: (search: Record<string, unknown>): { persona?: string } => {
    const id = z.uuid().safeParse(search.persona);
    return id.success ? { persona: id.data } : {};
  },
  loader: async ({ abortController }) =>
    await loadResearch(abortController.signal),
  head: () => ({ meta: [{ title: "Personas" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
