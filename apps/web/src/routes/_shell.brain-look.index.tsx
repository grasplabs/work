import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { LookPage } from "../brain-v2/look-page.tsx";
import { lookSearch, readPlace } from "../brain-v2/place.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";

// A place in the library, as its address names it (brain-v2/place.ts).

const BrainLook = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const search = Route.useSearch();
  return page.state === "ready" ? (
    <LookPage place={page.data} search={search} />
  ) : (
    <PageNotLoaded
      crumbs={[{ label: t`Brain`, to: "/brain-look", search: {} }]}
      notFound={t`This page isn't in the Brain`}
      page={page}
    />
  );
};

export const Route = createFileRoute("/_shell/brain-look/")({
  validateSearch: lookSearch,
  loaderDeps: ({ search: { scope, folder, doc } }) => ({ scope, folder, doc }),
  loader: async ({ deps }) => await readPlace(deps),
  // What is typed into the search, and the island or the list, change
  // nothing of the place read.
  shouldReload: ({ cause }) => (cause === "stay" ? false : undefined),
  component: BrainLook,
});
