import { channelIds } from "@grasp-os/shared/deployer/channel-ids";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type { ReleaseSummary } from "@grasp-os/shared/deployer/releases";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { createFileRoute, Link } from "@tanstack/react-router";

import { fetchReleases } from "../../../admin/deployer-reads.ts";
import { PageLoading } from "../../../admin/failure.tsx";
import { formatTime } from "../../../admin/format.ts";
import { EmptyPart, PagePart } from "../../../admin/page-part.tsx";
import { PlatformPage, platformCrumb } from "../../../admin/platform-nav.tsx";
import { releaseTitle } from "../../../admin/version.ts";

/** One release, a row to its page: when CI built it and what it holds, the channels it has been on at its end. */
const ReleaseRow = ({
  release,
  on,
}: {
  release: ReleaseSummary;
  on: readonly Channel[];
}) => {
  const title = releaseTitle(release.notes);
  const built = `${formatTime(release.builtAt)} UTC`;
  return (
    <Item asChild>
      <Link
        params={{ releaseId: release.id }}
        to="/platform/releases/$releaseId"
      >
        <ItemContent>
          <ItemTitle>{release.id}</ItemTitle>
          <ItemDescription>
            {title === "" ? built : `${built} · ${title}`}
          </ItemDescription>
        </ItemContent>
        {on.length === 0 && release.bundleDeletedAt === null ? null : (
          <ItemActions>
            {channelIds
              .filter((channel) => on.includes(channel))
              .map((channel) => (
                <Badge key={channel} variant="secondary">
                  {channelWords[channel]}
                </Badge>
              ))}
            {release.bundleDeletedAt === null ? null : (
              <Badge variant="outline">Bundle deleted</Badge>
            )}
          </ItemActions>
        )}
      </Link>
    </Item>
  );
};

/**
 * Every release CI published, as the admin imported it, the newest first,
 * each a row to its own page with the channels it has been on.
 */
const ReleasesPage = () => {
  const { releases, older, channelsOn, failures } = Route.useLoaderData();
  return (
    <PlatformPage
      description="CI publishes a release for most merges to main; the admin imports it and puts it on Edge by itself. Promote it to Beta, then Stable, from Platform. Every release is kept for good, its bundle too."
      parents={[platformCrumb]}
      title="Releases"
    >
      {failures.length === 0 ? null : (
        <PagePart
          description="CI published these, and the admin couldn't import them yet: no channel gets them until it does."
          id="not-imported"
          title="Didn't import"
        >
          <ItemGroup aria-labelledby="not-imported" separated>
            {failures.map((failure) => (
              <Item key={failure.releaseId} size="sm">
                <ItemContent>
                  <ItemTitle>{failure.releaseId}</ItemTitle>
                  <ItemDescription>
                    {`${failure.why} Tried again from about ${formatTime(failure.nextAttemptAt)} UTC.`}
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </PagePart>
      )}
      <PagePart
        description={
          older === null
            ? "As CI made them, the newest first, with the channels each has been on."
            : `The newest ${releases.length} releases, with the channels each has been on.`
        }
        id="every-release"
        title="Every release"
      >
        {releases.length === 0 ? (
          <EmptyPart>
            No releases yet. CI publishes a release for most merges to main, a
            few minutes after the merge, and the admin imports it at once.
          </EmptyPart>
        ) : (
          <ItemGroup aria-labelledby="every-release" separated>
            {releases.map((release) => (
              <ReleaseRow
                key={release.id}
                on={channelsOn[release.id] ?? []}
                release={release}
              />
            ))}
          </ItemGroup>
        )}
      </PagePart>
    </PlatformPage>
  );
};

export const Route = createFileRoute("/platform/releases/")({
  loader: async () => await fetchReleases(),
  component: ReleasesPage,
  pendingComponent: PageLoading,
});
