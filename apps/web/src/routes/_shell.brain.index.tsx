import { isAdmin } from "@grasp-os/shared/roles";
import { createFileRoute, useRouteContext } from "@tanstack/react-router";

import { atlasOf, spacesOf } from "../brain/brain-atlas.ts";
import { useBrainData } from "../brain/brain-data.ts";
import { BrainOverview } from "../brain/brain-overview.tsx";
import { SpacePage } from "../brain/space-page.tsx";

/** A value of the address that reads as text. */
const textOf = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** The space in the address, if it names one. */
const validateSearch = (
  search: Record<string, unknown>
): { space?: string } => {
  const space = textOf(search.space);
  return space === undefined ? {} : { space };
};

/**
 * The Brain's own address: the company's knowledge overview, or a space's
 * page when the address names one.
 */
const BrainIndexPage = () => {
  const { workspace, brain } = useBrainData();
  const { identity } = useRouteContext({ from: "/_shell" });
  const search = Route.useSearch();
  const atlas = atlasOf(workspace, brain);
  const selected =
    search.space === undefined
      ? undefined
      : spacesOf(workspace, atlas).find(
          (candidate) => candidate.id === search.space && candidate.name !== ""
        );

  if (selected !== undefined) {
    return (
      <SpacePage
        brain={brain}
        canOrganize={isAdmin(identity.role)}
        space={selected}
        workspace={workspace}
      />
    );
  }

  return (
    <BrainOverview
      admin={isAdmin(identity.role)}
      atlas={atlas}
      brain={brain}
      member={identity.staff ? undefined : identity.userId}
      workspace={workspace}
    />
  );
};

export const Route = createFileRoute("/_shell/brain/")({
  validateSearch,
  component: BrainIndexPage,
});
