import { channelIds } from "@grasp-os/shared/deployer/channel-ids";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type {
  ImportFailure,
  ReleaseSummary,
} from "@grasp-os/shared/deployer/releases";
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
import { FindBar, NoMatch, useFind } from "../../../admin/platform-find.tsx";
import { PlatformPage, platformCrumb } from "../../../admin/platform-nav.tsx";
import { releaseTitle } from "../../../admin/version.ts";
import { plural } from "../../../admin/words.ts";

/** One release, a row to its page: when CI built it and what it holds, the channels it has been on at its end. */
const ReleaseRow = ({
  release,
  on,
}: {
  release: ReleaseSummary;
  on: readonly Channel[];
}) => {
  const title = releaseTitle(release.notes);
  const built = `Built ${formatTime(release.builtAt)} UTC`;
  return (
    <Item asChild>
      <Link
        params={{ releaseId: release.id }}
        to="/platform/releases/$releaseId"
      >
        <ItemContent>
          <ItemTitle>{release.id}</ItemTitle>
          <ItemDescription>
            {title === "" ? built : `${title} · ${built}`}
          </ItemDescription>
        </ItemContent>
        {on.length === 0 ? null : (
          <ItemActions>
            {channelIds
              .filter((channel) => on.includes(channel))
              .map((channel) => (
                <Badge key={channel} variant="secondary">
                  {channelWords[channel]}
                </Badge>
              ))}
          </ItemActions>
        )}
      </Link>
    </Item>
  );
};

/**
 * The releases CI published that the admin couldn't import yet, each with
 * why and whether and when it's tried again: no channel gets one until it
 * does.
 */
const NotImported = ({ failures }: { failures: readonly ImportFailure[] }) => (
  <PagePart
    description={`CI published ${plural(failures.length, "this release", "these releases")}, but import failed. No channel can use ${plural(failures.length, "this release", "these releases")} until import succeeds.`}
    id="not-imported"
    title="Failed imports"
  >
    <ItemGroup aria-labelledby="not-imported" separated>
      {failures.map((failure) => (
        <Item key={failure.releaseId} size="sm">
          <ItemContent>
            <ItemTitle>{failure.releaseId}</ItemTitle>
            <ItemDescription>
              {`${failure.why} Last attempt ${formatTime(failure.failedAt)} UTC. ${failure.nextAttemptAt === null ? "Will not retry automatically." : `Next retry around ${formatTime(failure.nextAttemptAt)} UTC.`}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Badge
              dot
              size="sm"
              variant={
                failure.nextAttemptAt === null ? "destructive" : "warning"
              }
            >
              {failure.nextAttemptAt === null ? "Refused" : "Retrying"}
            </Badge>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  </PagePart>
);

/** How far a release went, for the filter: each channel it has been on, or none. */
const reachedKinds = [
  ...[...channelIds].toReversed().map((channel) => ({
    value: channel,
    label: `Reached ${channelWords[channel]}`,
  })),
  { value: "none", label: "Never on a channel" },
];

/**
 * Every release CI published, as the admin imported it, the newest
 * first, each a row to its own page with the channels it has been on: to
 * search by its id, its title or its commit, and to filter by how far it
 * went once there are many.
 */
const EveryRelease = ({
  releases,
  limited,
  channelsOn,
}: {
  releases: readonly ReleaseSummary[];
  /** Whether older releases are past the list. */
  limited: boolean;
  channelsOn: Readonly<Record<string, readonly Channel[]>>;
}) => {
  const find = useFind({
    rows: releases,
    textOf: (release) => [
      release.id,
      release.notes,
      release.commitSha.slice(0, 12),
    ],
    filter: {
      label: "Show",
      all: "All releases",
      kinds: reachedKinds,
      kindsOf: (release) => {
        const on = channelsOn[release.id] ?? [];
        return on.length === 0 ? ["none"] : on;
      },
    },
  });
  return (
    <PagePart
      description={
        limited
          ? `Showing the newest ${releases.length} releases and their channel history.`
          : "Published releases from CI, newest first, with their channel history."
      }
      id="every-release"
      title="All releases"
    >
      {releases.length === 0 ? (
        <EmptyPart>
          No releases yet. CI publishes a release a few minutes after most
          merges to main, and the admin imports it automatically.
        </EmptyPart>
      ) : null}
      {find.offered ? (
        <FindBar
          noun={["release", "releases"]}
          placeholder="Release, title, or commit"
          search="Search releases"
          find={find}
        />
      ) : null}
      {releases.length > 0 && find.shown.length === 0 ? (
        <NoMatch>
          No matching releases. Search by release ID, title, or commit.
        </NoMatch>
      ) : null}
      {find.shown.length === 0 ? null : (
        <ItemGroup aria-labelledby="every-release" separated>
          {find.shown.map((release) => (
            <ReleaseRow
              key={release.id}
              on={channelsOn[release.id] ?? []}
              release={release}
            />
          ))}
        </ItemGroup>
      )}
    </PagePart>
  );
};

/**
 * Every release CI published, as the admin imported it: what didn't
 * import first, then every release, the newest first.
 */
const ReleasesPage = () => {
  const { releases, older, channelsOn, failures } = Route.useLoaderData();
  return (
    <PlatformPage
      description={`CI publishes a release for most merges to main, and the admin imports it automatically to Edge. Promote releases to Beta and Stable from the Platform overview. All releases and their bundles are retained permanently.${failures.length === 0 ? "" : ` ${failures.length} ${plural(failures.length, "release", "releases")} failed to import.`}`}
      parents={[platformCrumb]}
      title="Releases"
    >
      {failures.length === 0 ? null : <NotImported failures={failures} />}
      <EveryRelease
        channelsOn={channelsOn}
        limited={older !== null}
        releases={releases}
      />
    </PlatformPage>
  );
};

export const Route = createFileRoute("/platform/releases/")({
  loader: async () => await fetchReleases(),
  head: () => ({ meta: [{ title: "Releases" }] }),
  component: ReleasesPage,
  pendingComponent: PageLoading,
});
