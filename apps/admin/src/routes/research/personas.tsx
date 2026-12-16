import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { PageLoading } from "../../admin/failure.tsx";
import { loadResearch } from "../../research/load.ts";
import { Personas } from "../../research/personas.tsx";

/**
 * A revision's number as a link gives it: a whole number from 1, written as
 * a number or as its digits. Anything else is no revision at all.
 */
const revisionSchema = z.union([
  z.int().positive(),
  z
    .string()
    .regex(/^[1-9]\d*$/u)
    .transform(Number)
    .pipe(z.int()),
]);

const Page = () => {
  const { persona, revision } = Route.useSearch();
  return (
    <Personas
      loaded={Route.useLoaderData()}
      persona={persona}
      revision={revision}
    />
  );
};

export const Route = createFileRoute("/research/personas")({
  // A revision only means something with its persona: on its own it is
  // dropped. What doesn't pass is set undefined, not left out: the router
  // keeps the address's own value for a key the route leaves out.
  validateSearch: (
    search: Record<string, unknown>
  ): { persona?: string | undefined; revision?: number | undefined } => {
    const id = z.uuid().safeParse(search.persona);
    if (!id.success) {
      return { persona: undefined, revision: undefined };
    }
    const revision = revisionSchema.safeParse(search.revision);
    return {
      persona: id.data,
      revision: revision.success ? revision.data : undefined,
    };
  },
  loader: loadResearch,
  head: () => ({ meta: [{ title: "Personas" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
