import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { HomeLookPage } from "../home-look/home-look-page.tsx";

// A preview for this branch alone: Home's card as the contrast tray, with
// made-up work (home-look/home-look-page.tsx). The item open is the
// address, so each can be linked.

const HomeLook = () => {
  const { identity } = Route.useRouteContext();
  const { item } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <HomeLookPage
      chosen={item}
      name={identity.name}
      onItem={(next) => {
        void navigate({ replace: true, search: { item: next } });
      }}
    />
  );
};

export const Route = createFileRoute("/_shell/home-look")({
  validateSearch: (search: Record<string, unknown>): { item?: string } =>
    typeof search.item === "string" ? { item: search.item } : {},
  component: HomeLook,
});
