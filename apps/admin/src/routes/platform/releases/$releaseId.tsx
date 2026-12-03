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

/** A list, in words: `none` when it's empty. */
const listed = (items: readonly string[]): string => items.join(", ") || "none";

/** One of the release's Workers, in a line: what deploying it changes. */
const workerLine = (worker: WorkerView): string =>
  `${worker.modules} modules, ${worker.d1Migrations} D1 migrations, Durable Object migrations ${listed(worker.durableObjectMigrations)}`;

/**
 * One release: what it holds (its note, and what changed since the
 * release built before it), the channels it has been on and who runs it,
 * and its record.
 */
const ReleasePage = () => {
  const release = Route.useLoaderData();
  const title = releaseTitle(release.notes);
  return (
    <PlatformPage
      action={
        <Button asChild>
          <RouterLink hash={channelsId} to="/platform">
            Promote it
          </RouterLink>
        </Button>
      }
      description={title === "" ? undefined : title}
      parents={[platformCrumb, releasesCrumb]}
      title={release.id}
    >
      <PagePart id="holds" title="What changed">
        {/* Its list names its own change too; the note alone when it lists none. */}
        {release.changes.commits.length > 0 ? null : (
          <Text size="sm">
            {release.notes === "" ? "No note." : release.notes}
          </Text>
        )}
        <ReleaseChangesList
          changes={release.changes}
          comparedWith={`${release.changes.since ?? "the release before it"}, the release before it`}
        />
      </PagePart>
      <PagePart
        description="Every time a channel was set to it, the newest first."
        id="channels"
        title="Channels"
      >
        {release.history.length === 0 ? (
          <EmptyPart>It hasn&apos;t been on a channel.</EmptyPart>
        ) : (
          <ItemGroup aria-labelledby="channels" separated>
            {release.history.map((event) => (
              <Item key={`${event.at.getTime()}-${event.channel}`} size="sm">
                <ItemContent>
                  <ItemTitle>{channelWords[event.channel]}</ItemTitle>
                  <ItemDescription>{`${actorWords(event.actor)} · ${formatTime(event.at)}`}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        )}
      </PagePart>
      <PagePart id="runs" title="Who runs it">
        {release.running.length === 0 ? (
          <EmptyPart>No organization runs it now.</EmptyPart>
        ) : (
          <ItemGroup aria-labelledby="runs" separated>
            {release.running.map((client) => (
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
      <PagePart id="record" title="The record">
        <Facts
          rows={[
            { label: "Commit", value: release.commitSha, mono: true },
            { label: "Built (UTC)", value: formatTime(release.builtAt) },
            {
              label: "Imported (UTC)",
              value: formatTime(release.importedAt),
            },
            {
              label: "Bundle",
              value:
                release.bundleDeletedAt === null
                  ? "Kept"
                  : `Deleted ${formatTime(release.bundleDeletedAt)} UTC, before every release was kept`,
              attention: release.bundleDeletedAt !== null,
            },
            {
              label: "Manifest SHA-256",
              value: release.manifestSha256,
              mono: true,
            },
            {
              label: "Compatibility date",
              value: release.compatibilityDate,
              mono: true,
            },
            ...release.workers.map((worker) => ({
              label: worker.app,
              value: workerLine(worker),
            })),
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
  component: ReleasePage,
  pendingComponent: PageLoading,
});
