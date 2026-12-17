import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { HomeLookPage } from "../home-look/home-look-page.tsx";
import type { Direction } from "../home-look/home-look-page.tsx";

// A preview for this branch alone: Home's cards in four directions, with
// made-up work (home-look/home-look-page.tsx). The direction and the item
// open are the address, so either can be linked.

const HomeLook = () => {
  const { identity } = Route.useRouteContext();
  const { look, item } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <HomeLookPage
      chosen={item}
      direction={look ?? 1}
      name={identity.name}
      onDirection={(next) => {
        void navigate({
          replace: true,
          search: (was) => ({ ...was, look: next }),
        });
      }}
      onItem={(next) => {
        void navigate({
          replace: true,
          search: (was) => ({ ...was, item: next }),
        });
      }}
    />
  );
};

export const Route = createFileRoute("/_shell/home-look")({
  validateSearch: (
    search: Record<string, unknown>
  ): { look?: Direction; item?: string } => {
    const look = ([1, 2, 3, 4] as const).find(
      (each) => each === Number(search.look)
    );
    return {
      ...(look === undefined ? {} : { look }),
      ...(typeof search.item === "string" ? { item: search.item } : {}),
    };
  },
  component: HomeLook,
});
