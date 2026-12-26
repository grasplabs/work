/**
 * The release channels on Platform, derived live (apps/deployer/src/rollout/progress.ts),
 * set on the page as the product sets its parts: each channel a part of its
 * own, its release under its name and what staff may do with it at the
 * end of that line (Resume once its rollout halted, Promote with only the moves
 * the channel may make), then how many of its organizations run it, each
 * one a row to its Setup. Then the latest changes of a channel's release,
 * from the audit log.
 */
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type {
  ChannelProgress,
  ClientProgress,
  PromotionEvent,
  RolloutProgress,
} from "@grasp-os/shared/deployer/rollout";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { Section, SectionHeader } from "@grasp-os/ui/components/section-header";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { thenRefresh } from "../use-action.ts";
import { ChangeDialog } from "./change-dialog.tsx";
import { promoteReleaseFn, resumeRolloutFn } from "./deployer-acts.ts";
import { fetchChannels } from "./deployer-reads.ts";
import { formatTime } from "./format.ts";
import { useLive } from "./live.tsx";
import { EmptyPart, PagePart, PartNote } from "./page-part.tsx";
import { FindBar, NoMatch, useFind } from "./platform-find.tsx";
import { clientStateWords } from "./platform-parts.tsx";
import { clientWords, rolloutWords } from "./rollout-words.ts";
import { actorWords } from "./setup-history.ts";
import { Failure } from "./setup-parts.tsx";
import { useRolloutAction } from "./use-rollout-action.ts";
import { releaseTitle } from "./version.ts";
import { formatList, plural } from "./words.ts";

const styles = stylex.create({
  // A rollout's lines, close together under the channel's heading.
  rollout: { display: "flex", flexDirection: "column", gap: space["1"] },
  // An organization's state: in the destructive colour once its deploy failed,
  // quiet while it waits or is pinned.
  stateFailed: { color: colors.destructive },
  stateQuiet: { color: colors.mutedForeground },
  // Edge, Beta and Stable, one under the other, a hairline between two.
  channels: { display: "flex", flexDirection: "column", gap: space["6"] },
  // Its release and what staff do with it, then how far it has come.
  channel: { display: "flex", flexDirection: "column", gap: space["4"] },
  promote: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The release to move to: a field's width, giving some up on a phone.
  release: { width: "12rem", minWidth: "8rem", flexShrink: 1 },
  stands: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  // The count keeps its words whole on a phone; where they stand gives way.
  standsCount: { flexShrink: 0, whiteSpace: "nowrap" },
  standsWords: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textAlign: "end",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
  },
});

/** What a channel with no release yet says. */
const emptyWords = (channel: ChannelProgress["channel"]): string =>
  channel === "edge"
    ? "No release assigned. Edge automatically receives each new release imported by the admin."
    : `No release assigned. Promote a release to ${channelWords[channel]} before organizations on this channel receive updates.`;

/** One company of a channel, a row to its Setup: where it stands, and why. */
const ClientLine = ({ client, now }: { client: ClientProgress; now: Date }) => (
  <Item asChild size="sm">
    <RouterLink
      params={{ clientId: client.id }}
      to="/organizations/$clientId/setup"
    >
      <ItemContent>
        <ItemTitle>{client.name}</ItemTitle>
        <ItemDescription>
          <span
            {...stylex.props(
              (client.state === "failed" || client.state === "set_aside") &&
                styles.stateFailed
            )}
          >
            {/* Plain words: its code is on its own page and in the audit log. */}
            {clientWords(client, now)}
          </span>
        </ItemDescription>
      </ItemContent>
    </RouterLink>
  </Item>
);

/** How many organizations, in words: "1 organization", "3 organizations". */
const organizations = (count: number): string =>
  `${count} ${plural(count, "organization", "organizations")}`;

/**
 * The question before a move that changes what a channel's companies run:
 * what it is, and whom it reaches. Focus starts on Cancel; the move is the
 * weighty answer.
 */
const ConfirmMove = ({
  title,
  description,
  action,
  onConfirm,
}: {
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
}) => (
  <AlertDialogContent>
    <AlertDialogHeader>
      <AlertDialogTitle>{title}</AlertDialogTitle>
      <AlertDialogDescription>{description}</AlertDialogDescription>
    </AlertDialogHeader>
    <AlertDialogFooter>
      <AlertDialogCancel>Cancel</AlertDialogCancel>
      <AlertDialogAction onClick={onConfirm} variant="destructive">
        {action}
      </AlertDialogAction>
    </AlertDialogFooter>
  </AlertDialogContent>
);

/**
 * Moves `channel` to a release it may take: promoted from the channel
 * before, or back. Every company that follows the channel moves, so it
 * asks first.
 */
const Promote = ({ channel }: { channel: ChannelProgress }) => {
  const router = useRouter();
  const { busy, failure, run } = useRolloutAction();
  // The release chosen, and the one the channel was on when staff asked, while the question stands.
  const [asking, setAsking] = useState<{
    releaseId: string;
    fromReleaseId: string | null;
  } | null>(null);
  // The release staff picked, while the channel may still take it.
  const [chosen, setChosen] = useState<string | null>(null);
  if (channel.promotable.length === 0) {
    return null;
  }
  const name = channelWords[channel.channel];
  const back = channel.channel === "edge";
  const stable = channel.channel === "stable";
  // Made only from the release staff were asked about: a channel someone
  // else moved since is refused, to be looked at again.
  const promote = (releaseId: string, fromReleaseId: string | null) => {
    void run(
      async () =>
        await thenRefresh(
          async () =>
            await promoteReleaseFn({
              data: { channel: channel.channel, releaseId, fromReleaseId },
            }),
          async () => {
            await router.invalidate({ sync: true });
          }
        )
    );
  };
  // The release offered first is the newest it may take, until staff choose another.
  const [firstOffered] = channel.promotable;
  const release = channel.promotable.some(
    ({ releaseId }) => releaseId === chosen
  )
    ? chosen
    : (firstOffered?.releaseId ?? null);
  return (
    <form
      {...stylex.props(styles.promote)}
      onSubmit={(event) => {
        event.preventDefault();
        if (release !== null) {
          setAsking({ releaseId: release, fromReleaseId: channel.releaseId });
        }
      }}
    >
      <Combobox
        aria-label={`Release for ${name}`}
        id={`promote-${channel.channel}`}
        items={channel.promotable.map(({ releaseId, back: before }) => ({
          value: releaseId,
          label: before ? `${releaseId} (rollback)` : releaseId,
          ...(before ? { description: `Previously on ${name}` } : {}),
        }))}
        onValueChange={(value) => {
          if (value !== null) {
            setChosen(value);
          }
        }}
        placeholder="Select a release"
        size="sm"
        style={styles.release}
        triggerLabel="Show available releases"
        value={release}
      />
      <Button disabled={busy} size="sm" type="submit" variant="outline">
        {back ? "Roll back" : "Promote"}
      </Button>
      {stable ? (
        <ChangeDialog
          change={
            asking === null
              ? null
              : {
                  action: "channel.promote",
                  channel: channel.channel,
                  releaseId: asking.releaseId,
                }
          }
          onClose={() => {
            setAsking(null);
          }}
          onConfirm={(preview) => {
            setAsking(null);
            if (preview.change.action === "channel.promote") {
              promote(preview.change.releaseId, preview.fromReleaseId);
            }
          }}
        />
      ) : (
        <AlertDialog
          onOpenChange={(open) => {
            if (!open) {
              setAsking(null);
            }
          }}
          open={asking !== null}
        >
          <ConfirmMove
            action={back ? "Roll back" : "Promote"}
            description={`${organizations(channel.following)} on ${name} will ${back ? "roll back" : "update"} to ${asking?.releaseId ?? ""} in stages. Pinned organizations stay on their pinned release.`}
            onConfirm={() => {
              if (asking !== null) {
                promote(asking.releaseId, asking.fromReleaseId);
              }
            }}
            title={
              back
                ? `Roll back ${name} to ${asking?.releaseId ?? ""}?`
                : `Promote ${asking?.releaseId ?? ""} to ${name}?`
            }
          />
        </AlertDialog>
      )}
      <Failure failure={failure} />
    </form>
  );
};

/**
 * Resumes a channel's halted rollout, its failed deploys tried again: it
 * asks first, as its companies take the release again.
 */
const Resume = ({ channel }: { channel: ChannelProgress }) => {
  const router = useRouter();
  const { busy, failure, run } = useRolloutAction();
  const name = channelWords[channel.channel];
  const failed = channel.clients.filter(
    (client) => client.state === "failed"
  ).length;
  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button disabled={busy} size="sm">
            Resume
          </Button>
        </AlertDialogTrigger>
        <ConfirmMove
          action="Resume"
          description={`Retries failed deploys for ${organizations(failed)} on ${name} using each organization's target release, and resumes queued deploys.`}
          onConfirm={() => {
            void run(
              async () =>
                await thenRefresh(
                  async () =>
                    await resumeRolloutFn({
                      data: { channel: channel.channel },
                    }),
                  async () => {
                    await router.invalidate({ sync: true });
                  }
                )
            );
          }}
          title={`Resume ${name} rollout?`}
        />
      </AlertDialog>
      <Failure failure={failure} />
    </>
  );
};

/** The states of a channel's companies that say something is still to happen, the most pressing first. */
const openStates = [
  "failed",
  "set_aside",
  "deploying",
  "waiting",
  "window",
  "no_release",
  "pinned",
] as const satisfies readonly ClientProgress["state"][];

/** How many companies aren't up to date and why, in a few words; null when all of them are. */
export const openWords = (
  clients: readonly ClientProgress[]
): string | null => {
  const parts = openStates.flatMap((state) => {
    const count = clients.filter((client) => client.state === state).length;
    if (count === 0) {
      return [];
    }
    return state === "window"
      ? [
          `${count} ${plural(count, "waiting for maintenance window", "waiting for maintenance windows")}`,
        ]
      : [`${count} ${clientStateWords[state].toLowerCase()}`];
  });
  return parts.length === 0 ? null : formatList(parts);
};

/**
 * A channel's companies, folded under one line that says how many there
 * are and where they stand. Open from the start while a deploy moves or
 * failed, which is when each company's state is what the page is opened
 * for. Kept on the page while folded: found by its search. A long list
 * offers a search by name and a filter by where each stands, in the
 * rollout's own order.
 */
const ChannelClients = ({ channel }: { channel: ChannelProgress }) => {
  const now = channel.readAt;
  const { clients } = channel;
  const moving = clients.some(
    ({ state }) =>
      state === "failed" || state === "deploying" || state === "waiting"
  );
  const find = useFind({
    rows: clients,
    textOf: (client) => [client.name, client.running, client.pinnedReleaseId],
    filter: {
      label: "Show",
      all: "All organizations",
      kinds: [...openStates, "up_to_date" as const].map((state) => ({
        value: state,
        label: clientStateWords[state],
      })),
      kindsOf: (client) => [client.state],
    },
  });
  return (
    <Collapsible defaultOpen={moving}>
      <CollapsibleTrigger>
        <span {...stylex.props(styles.stands)}>
          <span {...stylex.props(styles.standsCount)}>
            {`${clients.length} ${plural(clients.length, "organization", "organizations")}`}
          </span>
          <span {...stylex.props(visuallyHidden)}>: </span>
          <span
            {...stylex.props(
              styles.standsWords,
              channel.halted && styles.stateFailed
            )}
          >
            {openWords(clients) ?? "All up to date"}
          </span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div {...stylex.props(styles.channel)}>
          {find.offered ? (
            <FindBar
              noun={["organization", "organizations"]}
              placeholder="Organization or release"
              search={`Search ${channelWords[channel.channel]} organizations`}
              find={find}
            />
          ) : null}
          {find.shown.length === 0 ? (
            <NoMatch>No matching organizations on this channel.</NoMatch>
          ) : (
            <ItemGroup separated>
              {find.shown.map((client) => (
                <ClientLine client={client} key={client.id} now={now} />
              ))}
            </ItemGroup>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};

/** When a channel took its release, and who set it, as the audit log keeps it: null once that's older than the history read. */
const sinceWords = (
  channel: ChannelProgress,
  history: readonly PromotionEvent[]
): string | null => {
  const set = history.find(
    (event) =>
      event.channel === channel.channel && event.releaseId === channel.releaseId
  );
  if (set === undefined) {
    return null;
  }
  const by =
    set.actor === "system"
      ? "imported automatically"
      : `${set.back ? "rolled back" : "set"} by ${set.actor}`;
  return `Active since ${formatTime(set.at)} UTC · ${by}`;
};

/** A channel's release under its name: its id, to its page, its title, and since when. */
const ReleaseLine = ({
  channel,
  since,
}: {
  channel: ChannelProgress;
  since: string | null;
}) => {
  if (channel.releaseId === null) {
    return emptyWords(channel.channel);
  }
  const title = releaseTitle(channel.notes);
  return (
    <>
      <Link asChild variant="plain">
        <RouterLink
          params={{ releaseId: channel.releaseId }}
          to="/platform/releases/$releaseId"
        >
          {channel.releaseId}
        </RouterLink>
      </Link>
      {title === "" ? null : ` · ${title}`}
      {since === null ? null : (
        <>
          <br />
          {since}
        </>
      )}
    </>
  );
};

/**
 * A rollout under way, in a few lines: halted when it is; how many have
 * it and how the rest stand; who started it; how long a deploy usually
 * takes; and who it leaves out for now, on a line of its own.
 */
const RolloutLines = ({
  rollout,
  readAt,
}: {
  rollout: RolloutProgress;
  readAt: Date;
}) => {
  const { headline, counts, started, usual, leftOut } = rolloutWords(
    rollout,
    readAt
  );
  return (
    <div {...stylex.props(styles.rollout)}>
      {headline === "" ? null : (
        <Text size="sm" weight="medium">
          {headline}
        </Text>
      )}
      <Text size="sm">{counts}</Text>
      <Text color="muted" size="sm">
        {started}
      </Text>
      {usual === "" ? null : (
        <Text color="muted" size="sm">
          {usual}
        </Text>
      )}
      {leftOut === "" ? null : <Text size="sm">{leftOut}</Text>}
    </div>
  );
};

/** How a channel stands, when that's more than going: halted, waiting for the admin, rolling out or done. */
const ChannelBadge = ({ channel }: { channel: ChannelProgress }) => {
  if (channel.halted) {
    return <Badge variant="destructive">Halted</Badge>;
  }
  if (channel.waitsForAdmin) {
    return <Badge variant="warning">Waiting for admin update</Badge>;
  }
  if (channel.rollout?.status === "running") {
    return (
      <Badge dot variant="info">
        Rolling out
      </Badge>
    );
  }
  return channel.rollout?.status === "done" ? (
    <Badge dot variant="success">
      Done
    </Badge>
  ) : null;
};

/**
 * One channel: its name, its release and what staff can do with it on
 * one line, how many of its companies run that release, and its companies
 * folded under that.
 */
const ChannelPart = ({
  channel,
  history,
}: {
  channel: ChannelProgress;
  history: readonly PromotionEvent[];
}) => {
  const name = channelWords[channel.channel];
  const heading = `channel-${channel.channel}`;
  const actions =
    channel.halted || channel.promotable.length > 0 ? (
      <>
        {channel.halted ? <Resume channel={channel} /> : null}
        <Promote channel={channel} />
      </>
    ) : undefined;
  return (
    <Section aria-labelledby={heading}>
      <SectionHeader
        actions={actions}
        badge={<ChannelBadge channel={channel} />}
        description={
          <ReleaseLine channel={channel} since={sinceWords(channel, history)} />
        }
        headingLevel={3}
        id={heading}
        size="sm"
        title={name}
        variant="group"
      />
      {channel.rollout === null || channel.rollout.status === "done" ? null : (
        <RolloutLines readAt={channel.readAt} rollout={channel.rollout} />
      )}
      {channel.clients.length === 0 ? (
        <PartNote>No organizations on this channel.</PartNote>
      ) : (
        <div {...stylex.props(styles.channel)}>
          {channel.releaseId === null || channel.following === 0 ? null : (
            // A reading, not a task: how many of the companies following
            // it run its release (none to count while every one is pinned).
            <Meter
              getAriaValueText={() =>
                `${channel.upToDate} of ${channel.following} up to date`
              }
              max={channel.following}
              value={channel.upToDate}
              variant={channel.halted ? "destructive" : "default"}
            >
              <MeterLabel>Organizations up to date</MeterLabel>
              <MeterValue>
                {(_, value) =>
                  `${String(value)} of ${String(channel.following)}`
                }
              </MeterValue>
            </Meter>
          )}
          <ChannelClients channel={channel} />
        </div>
      )}
    </Section>
  );
};

/** Channels read again, and the page's `channels` they were read after. */
interface Followed {
  after: readonly ChannelProgress[];
  channels: readonly ChannelProgress[];
}

/**
 * Reads each channel's progress again whenever the admin says something
 * changed (`useLive`), so its state, Resume and the counts follow the
 * rollout pass. Only the channels: the rest of the Platform page, every
 * company's AI spend above all (a read of each core), isn't read again.
 * Once the page itself is read again (after Promote or Resume), its own
 * channels show. Answers them, whether the page is live, and the read, to
 * do by hand while it isn't.
 */
export const useFollowDeploys = (
  channels: readonly ChannelProgress[]
): {
  channels: readonly ChannelProgress[];
  live: boolean;
  read: () => Promise<void>;
} => {
  const [followed, setFollowed] = useState<Followed | null>(null);
  const read = async () => {
    setFollowed({ after: channels, channels: await fetchChannels() });
  };
  const live = useLive(() => true, read);
  return {
    channels:
      followed !== null && followed.after === channels
        ? followed.channels
        : channels,
    live,
    read,
  };
};

/** Edge, Beta and Stable, one under the other, as `useFollowDeploys` follows them. */
export const Channels = ({
  id,
  channels,
  history,
}: {
  id: string;
  channels: readonly ChannelProgress[];
  /** The latest changes of a channel's release: when each took the one it has. */
  history: readonly PromotionEvent[];
}) => (
  <PagePart
    description="Each organization follows one channel. Edge receives imported releases automatically. Staff promote releases from Edge to Beta, then to Stable."
    id={id}
    title="Channels"
  >
    <div {...stylex.props(styles.channels)}>
      {channels.map((channel, at) => (
        <div key={channel.channel} {...stylex.props(styles.channel)}>
          {at === 0 ? null : <Separator />}
          <ChannelPart channel={channel} history={history} />
        </div>
      ))}
    </div>
  </PagePart>
);

/** How many changes show before the rest are a click away. */
const changesShownFirst = 6;

/** A change of a channel's release, as a list keys it. */
const keyOf = (event: PromotionEvent): string =>
  `${event.at.getTime()}-${event.channel}-${event.releaseId}`;

/** One change of a channel's release, a row to the release it set. */
const ChangeRow = ({ event }: { event: PromotionEvent }) => (
  <Item asChild size="sm">
    <RouterLink
      params={{ releaseId: event.releaseId }}
      to="/platform/releases/$releaseId"
    >
      <ItemContent>
        <ItemTitle>
          {`${channelWords[event.channel]} ${event.back ? "rolled back" : "set"} to ${event.releaseId}`}
        </ItemTitle>
        <ItemDescription>
          {[
            event.from === null ? null : `From ${event.from}`,
            actorWords(event.actor),
            `${formatTime(event.at)} UTC`,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </ItemDescription>
      </ItemContent>
      {event.back ? (
        <ItemActions>
          <Badge size="sm" variant="warning">
            Rollback
          </Badge>
        </ItemActions>
      ) : null}
    </RouterLink>
  </Item>
);

/**
 * The latest changes of a channel's release, the newest first, as the
 * audit log keeps it, each a row to the release it set: the first few,
 * the rest folded under a line that counts them.
 */
export const RecentChanges = ({
  history,
}: {
  history: readonly PromotionEvent[];
}) => {
  const first = history.slice(0, changesShownFirst);
  const more = history.slice(changesShownFirst);
  return (
    <PagePart
      description="Recent channel release promotions and rollbacks, newest first."
      id="changes"
      title="Recent changes"
    >
      {history.length === 0 ? (
        <EmptyPart>No releases have been assigned to a channel yet.</EmptyPart>
      ) : (
        <div {...stylex.props(styles.channel)}>
          <ItemGroup aria-labelledby="changes" separated>
            {first.map((event) => (
              <ChangeRow event={event} key={keyOf(event)} />
            ))}
          </ItemGroup>
          {more.length === 0 ? null : (
            <Collapsible>
              <CollapsibleTrigger>
                {`${more.length} older ${plural(more.length, "change", "changes")}`}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ItemGroup aria-label="Older changes" separated>
                  {more.map((event) => (
                    <ChangeRow event={event} key={keyOf(event)} />
                  ))}
                </ItemGroup>
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      )}
    </PagePart>
  );
};
