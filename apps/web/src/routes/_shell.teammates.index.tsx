import { createFileRoute } from "@tanstack/react-router";

import { Desk } from "../teammates/page.tsx";

const Page = () => <Desk who={Route.useSearch().who} />;
export const Route = createFileRoute("/_shell/teammates/")({
  validateSearch: (search: Record<string, unknown>): { who?: string } =>
    typeof search.who === "string" ? { who: search.who } : {},
  component: Page,
});
