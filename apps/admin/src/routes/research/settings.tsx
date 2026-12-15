import { createFileRoute } from "@tanstack/react-router";

import { PageLoading } from "../../admin/failure.tsx";
import { loadSetup } from "../../research/load.ts";
import { Settings } from "../../research/settings.tsx";

const Page = () => <Settings loaded={Route.useLoaderData()} />;

export const Route = createFileRoute("/research/settings")({
  // Only the setup: the interviews are no part of the settings.
  loader: loadSetup,
  head: () => ({ meta: [{ title: "Interview settings" }] }),
  component: Page,
  pendingComponent: PageLoading,
});
