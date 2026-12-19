import type { ReleaseDetail } from "@grasp-os/shared/deployer";
import { channelIds } from "@grasp-os/shared/deployer/channel-ids";
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type { WorkerView } from "@grasp-os/shared/deployer/releases";
import { releaseIdSchema } from "@grasp-os/shared/release-id";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import {
  createFileRoute,
  Link as RouterLink,
  notFound,
} from "@tanstack/react-router";

import { fetchRelease } from "../../../admin/deployer-reads.ts";
import { PageLoading } from "../../../admin/failure.tsx";
import { formatTime } from "../../../admin/format.ts";
import { EmptyPart, PagePart } from "../../../admin/page-part.tsx";
import { FindBar, NoMatch, useFind } from "../../../admin/platform-find.tsx";
import {
  channelsId,
  PlatformPage,
  platformCrumb,
  releasesCrumb,
} from "../../../admin/platform-nav.tsx";
import { ReleaseChangesList } from "../../../admin/release-changes.tsx";
import { actorWords } from "../../../admin/setup-history.ts";
import { Facts } from "../../../admin/setup-parts.tsx";
import { releaseTitle } from "../../../admin/version.ts";
import { formatDate, plural } from "../../../admin/words.ts";

/** What a release whose manifest is of a retired format says in place of what it holds. */
const retiredLine =
  "Built in a format this deployer no longer reads: it can't be deployed or rolled back to";

/** A list, in words: `none` when it's empty. */
const listed = (items: readonly string[]): string => items.join(", ") || "none";

/** One of the release's Workers, in a line: what deploying it changes. */
const workerLine = (worker: WorkerView): string =>
  `${worker.modules} ${plural(worker.modules, "module", "modules")}, ${worker.d1Migrations} D1 ${plural(worker.d1Migrations, "migration", "migrations")}, Durable Object migrations: ${listed(worker.durableObjectMigrations)}`;

/** How many changes it holds beyond the release before it, as a figure, and what that leaves out. */
const changesFigure = ({
  manifest,
}: ReleaseDetail): { value: string; change: string } => {
  if (manifest === null) {
    return { value: "Unavailable", change: retiredLine };
  }
  const { changes } = manifest;
  const count = changes.commits.length;
  if (count === 0) {
    return changes.complete
      ? { value: "0", change: "No changes" }
      : {
          value: "Unavailable",
          change: "Built before change lists were recorded",
        };
  }
  const since =
    changes.since === null ? "Full history" : `Since ${changes.since}`;
  return changes.complete
    ? { value: String(count), change: since }
    : { value: `${count}+`, change: `${since}. Older changes may be missing` };
};

/** The release at a glance: who runs it, the channels it reached, what it holds, and when CI built it. */
const ReleaseFigures = ({ release }: { release: ReleaseDetail }) => {
  const reached = channelIds.filter((channel) =>
    release.history.some((event) => event.channel === channel)
  );
  const changes = changesFigure(release);
  return (
    <StatGroup aria-label="Release summary" columns={4}>
      <Stat
        change={plural(release.running.length, "organization", "organizations")}
        label="Active deployments"
        value={String(release.running.length)}
      />
      <Stat
        change={
          reached.length === 0
            ? "Never on a channel"
            : `${reached.length} ${plural(reached.length, "channel", "channels")} reached`
        }
        label="Furthest channel"
        value={
          reached.length === 0 ? "None" : channelWords[reached.at(-1) ?? "edge"]
        }
      />
      <Stat change={changes.change} label="Changes" value={changes.value} />
      <Stat
        change={`${release.builtAt.toISOString().slice(11, 16)} UTC`}
        label="Built"
        value={formatDate(release.builtAt.toISOString())}
      />
    </StatGroup>
  );
};

/** The organizations whose core runs it, each a row to its Setup: to search once there are many. */
const WhoRunsIt = ({ running }: { running: ReleaseDetail["running"] }) => {
  const find = useFind({ rows: running, textOf: (client) => [client.name] });
  return (
    <PagePart
      description="Organizations currently running this release."
      id="runs"
      title="Organizations on this release"
    >
      {running.length === 0 ? (
        <EmptyPart>
          No organizations are currently running this release.
        </EmptyPart>
      ) : null}
      {find.offered ? (
        <FindBar
          noun={["organization", "organizations"]}
          placeholder="Organization"
          search="Search organizations on this release"
          find={find}
        />
      ) : null}
      {running.length > 0 && find.shown.length === 0 ? (
        <NoMatch>No matching organizations on this release.</NoMatch>
      ) : null}
      {find.shown.length === 0 ? null : (
        <ItemGroup aria-labelledby="runs" separated>
          {find.shown.map((client) => (
            <Item asChild key={client.id} size="sm">
              <RouterLink
                params={{ clientId: client.id }}
                to="/organizations/$clientId/setup"
              >
                <ItemContent>
                  <ItemTitle>{client.name}</ItemTitle>
                </ItemContent>
              </RouterLink>
            </Item>
          ))}
        </ItemGroup>
      )}
    </PagePart>
  );
};

/**
 * One release: at a glance who runs it, how far it went, what it holds
 * and when it was built; then what changed since the release built
 * before it, every time a channel was set to it, who runs it, and its
 * record.
 */
const ReleasePage = () => {
  const release = Route.useLoaderData();
  const title = releaseTitle(release.notes);
  return (
    <PlatformPage
      action={
        <Button asChild>
          <RouterLink hash={channelsId} to="/platform">
            Manage channels
          </RouterLink>
        </Button>
      }
      description={title === "" ? undefined : title}
      parents={[platformCrumb, releasesCrumb]}
      title={release.id}
    >
      <ReleaseFigures release={release} />
      <PagePart id="holds" title="What changed">
        {/* Its list names its own change too; the note alone when it lists none. */}
        {release.manifest !== null &&
        release.manifest.changes.commits.length > 0 ? null : (
          <Text size="sm">
            {release.notes === "" ? "No release notes." : release.notes}
          </Text>
        )}
        {release.manifest === null ? (
          <Text size="sm">{`${retiredLine}.`}</Text>
        ) : (
          <ReleaseChangesList
            changes={release.manifest.changes}
            comparedWith={
              release.manifest.changes.since === null
                ? "the previous release"
                : `${release.manifest.changes.since}, the previous release`
            }
          />
        )}
      </PagePart>
      <PagePart
        description="Channel promotions and rollbacks for this release, newest first."
        id="channels"
        title="Channels"
      >
        {release.history.length === 0 ? (
          <EmptyPart>
            This release has not been assigned to a channel.
          </EmptyPart>
        ) : (
          <ItemGroup aria-labelledby="channels" separated>
            {release.history.map((event) => (
              <Item key={`${event.at.getTime()}-${event.channel}`} size="sm">
                <ItemContent>
                  <ItemTitle>{channelWords[event.channel]}</ItemTitle>
                  <ItemDescription>{`${actorWords(event.actor)} · ${formatTime(event.at)} UTC${event.from === null ? "" : ` · from ${event.from}`}${event.back ? " · rollback" : ""}`}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        )}
      </PagePart>
      <WhoRunsIt running={release.running} />
      <PagePart
        description="Build and import details recorded by CI for verification."
        id="record"
        title="Build metadata"
      >
        <Facts
          rows={[
            { label: "Commit", value: release.commitSha, mono: true },
            { label: "Built (UTC)", value: formatTime(release.builtAt) },
            {
              label: "Imported (UTC)",
              value: formatTime(release.importedAt),
            },
            {
              label: "Manifest SHA-256",
              value: release.manifestSha256,
              mono: true,
            },
            ...(release.manifest === null
              ? []
              : [
                  {
                    label: "Compatibility date",
                    value: release.manifest.compatibilityDate,
                    mono: true,
                  },
                  ...release.manifest.workers.map((worker) => ({
                    label: worker.app,
                    value: workerLine(worker),
                  })),
                ]),
          ]}
        />
      </PagePart>
    </PlatformPage>
  );
};

export const Route = createFileRoute("/platform/releases/$releaseId")({
  loader: async ({ params }) => {
    const id = releaseIdSchema.safeParse(params.releaseId);
    const release = id.success
      ? await fetchRelease({ data: { id: id.data } })
      : null;
    if (release === null) {
      throw notFound();
    }
    return release;
  },
  head: ({ loaderData }) => ({
    meta: [{ title: loaderData === undefined ? "Release" : loaderData.id }],
  }),
  component: ReleasePage,
  pendingComponent: PageLoading,
});
