import type { StaffEvent } from "@grasp-os/shared/deployer/platform";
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
import type { ReactNode } from "react";

import { AlertChannels } from "../../admin/alert-parts.tsx";
import {
  fetchPlatform,
  fetchAlertChannelsFn,
  fetchClientGrid,
} from "../../admin/deployer-reads.ts";
import { PageLoading, UnreadSection } from "../../admin/failure.tsx";
import { formatTime } from "../../admin/format.ts";
import { EmptyPart, PagePart } from "../../admin/page-part.tsx";
import { platformCrumb, PlatformPage } from "../../admin/platform-nav.tsx";
import { eventWords } from "../../admin/platform-parts.tsx";
import { SharedSecrets } from "../../admin/secrets-parts.tsx";
import { partValue } from "../../admin/settled.tsx";

/** What a thing staff did touched, in a word: a channel's release, an organization, or the alerts. */
const eventKind = ({ action }: StaffEvent): string => {
  if (action.startsWith("channel.")) {
    return "Release";
  }
  return action.startsWith("alerts.") ? "Alerts" : "Organization";
};

/**
 * One thing staff did, as a row: a row to what it touched when that
 * still has a page here (the release a channel was set to, the
 * organization the grid still lists), a plain row otherwise.
 */
const EventRow = ({
  event,
  names,
}: {
  event: StaffEvent;
  names: ReadonlyMap<string, string>;
}) => {
  const words: ReactNode = (
    <>
      <ItemContent>
        <ItemTitle>{eventWords(event, (id) => names.get(id) ?? id)}</ItemTitle>
        <ItemDescription>{`${formatTime(event.at)} UTC`}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge size="sm" variant="secondary">
          {eventKind(event)}
        </Badge>
      </ItemActions>
    </>
  );
  if (event.action === "channel.promote" && event.target !== null) {
    return (
      <Item asChild size="sm">
        <Link
          params={{ releaseId: event.target }}
          to="/platform/releases/$releaseId"
        >
          {words}
        </Link>
      </Item>
    );
  }
  if (event.clientId !== null && names.has(event.clientId)) {
    return (
      <Item asChild size="sm">
        <Link
          params={{ clientId: event.clientId }}
          to="/organizations/$clientId/setup"
        >
          {words}
        </Link>
      </Item>
    );
  }
  return <Item size="sm">{words}</Item>;
};

/** What someone at Grasp did, the latest first, as the admin's audit log keeps it, each a row to what it touched. */
const DoneHere = ({
  events,
  names,
}: {
  events: StaffEvent[];
  names: ReadonlyMap<string, string>;
}) => (
  <PagePart
    description="Recent manual staff actions on the platform, newest first. Select an entry to open the related release or organization."
    id="done-here"
    title="Staff activity"
  >
    {events.length === 0 ? (
      <EmptyPart>No manual staff actions recorded yet.</EmptyPart>
    ) : (
      <ItemGroup aria-labelledby="done-here" separated>
        {events.map((event) => (
          <EventRow event={event} key={event.id} names={names} />
        ))}
      </ItemGroup>
    )}
  </PagePart>
);

/**
 * Platform's Maintenance page: what is rarely needed and so stays off its
 * overview. Where alerts go, whether the shared secrets' old values can
 * go, and what someone at Grasp did, as the admin's audit log keeps it.
 */
const MaintenancePage = () => {
  const { rows, platform, alertChannels } = Route.useLoaderData();
  const channels = partValue(alertChannels);
  const events = partValue(platform)?.events;
  // An organization's id stands for its name while they couldn't be read.
  const names = new Map(
    (partValue(rows) ?? []).map(({ id, name }) => [id, name])
  );
  return (
    <PlatformPage
      description="Alert channels, shared secret rotation checks, and recent staff activity."
      parents={[platformCrumb]}
      title="Maintenance"
    >
      {channels === undefined ? (
        <UnreadSection id="alerts" title="Alerts" />
      ) : (
        <AlertChannels channels={channels} />
      )}
      <SharedSecrets />
      {events === undefined ? (
        <UnreadSection id="done-here" title="Staff activity" />
      ) : (
        <DoneHere events={events} names={names} />
      )}
    </PlatformPage>
  );
};

export const Route = createFileRoute("/platform/maintenance")({
  loader: async () => {
    // Every company read anew on entering: staff act on them here. Each
    // on its own: one that fails says so in its place.
    const [rows, platform, alertChannels] = await Promise.allSettled([
      fetchClientGrid(),
      fetchPlatform(),
      fetchAlertChannelsFn(),
    ]);
    return { rows, platform, alertChannels };
  },
  head: () => ({ meta: [{ title: "Maintenance" }] }),
  component: MaintenancePage,
  pendingComponent: PageLoading,
});
