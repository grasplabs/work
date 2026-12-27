/**
 * Platform's overview, composed as the product composes a page, in the
 * order staff act on it: four figures that say at a glance how every
 * organization's own Grasp stands (whether anything stops onboarding, how
 * many run their channel's release, how many cores answer, how many need
 * a look); what blocks, first (what isn't ready while something isn't,
 * then the releases and organizations that need a look, to search and
 * filter once there are many); then the three channels with what staff
 * do with them; what Grasp's own AI costs; and the latest changes of a
 * channel's release. Drawn from what the admin recorded and what each
 * account answers live: names and counts, no person and nothing anyone
 * wrote.
 */
import { channelWords } from "@grasp-os/shared/deployer/channel-words";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import type {
  PlatformData,
  Readiness,
} from "@grasp-os/shared/deployer/platform";
import type { ImportFailure } from "@grasp-os/shared/deployer/releases";
import type { ChannelProgress } from "@grasp-os/shared/deployer/rollout";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemDetail,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { CircleCheckIcon } from "@grasp-os/ui/lib/icons";
import { Link } from "@tanstack/react-router";

import type { LiveStatus } from "../clients/org-live.ts";
import { Channels, openWords, RecentChanges } from "./channel-parts.tsx";
import { LoadingLines, UnreadSection } from "./failure.tsx";
import { LoadingFigure, MissingFigure } from "./figures.tsx";
import { formatTime } from "./format.ts";
import { PagePart, PartNote } from "./page-part.tsx";
import { FindBar, NoMatch, useFind } from "./platform-find.tsx";
import { channelsId } from "./platform-nav.tsx";
import { platformNeedWords, StandingMark } from "./platform-parts.tsx";
import type { PlatformSpend } from "./platform-spend-sums.ts";
import { PlatformSpendPart } from "./platform-spend.tsx";
import { companiesOf } from "./platform.ts";
import type { PlatformNeed, PlatformStanding } from "./platform.ts";
import {
  ReadinessFigure,
  ReadinessPart,
  readinessId,
} from "./readiness-parts.tsx";
import { partValue } from "./settled.tsx";
import type { Part } from "./settled.tsx";
import { formatList, plural } from "./words.ts";

/** What the live reads gave for each company: null while reading, `failed` if they did. */
export type Live = Record<string, LiveStatus> | "failed" | null;

/** How many of every channel's companies run its release: pinned ones aside, as the channels count them. */
const UpToDateFigure = ({
  channels,
}: {
  channels: readonly ChannelProgress[];
}) => {
  const following = channels.reduce((sum, each) => sum + each.following, 0);
  const upToDate = channels.reduce((sum, each) => sum + each.upToDate, 0);
  const failed = channels.some(
    (each) =>
      each.halted ||
      each.clients.some(
        (client) => client.pinnedReleaseId === null && client.state === "failed"
      )
  );
  return (
    <Stat
      change={
        following === 0
          ? "No organizations on a channel"
          : (openWords(
              // Pinned ones aside, as the figure counts them.
              channels
                .flatMap(({ clients }) => clients)
                .filter(({ pinnedReleaseId }) => pinnedReleaseId === null)
            ) ?? "Running channel release")
      }
      label="On channel release"
      value={`${upToDate} of ${following}`}
      {...(failed ? { variant: "destructive" as const } : {})}
    />
  );
};

/** How many active companies' cores the router reaches now, once the accounts are read. */
const CoresFigure = ({ rows, live }: { rows: GridRow[]; live: Live }) => {
  if (live === null) {
    return <LoadingFigure label="Cores reachable" />;
  }
  if (live === "failed") {
    return (
      <MissingFigure
        label="Cores reachable"
        missing="Unavailable"
        why="Could not check core reachability"
      />
    );
  }
  const active = rows.filter(({ status }) => status === "active");
  const reach = active.map(({ id }) => live[id]?.reach ?? "unknown");
  const answering = reach.filter((each) => each === "reachable").length;
  const silent = reach.filter(
    (each) => each === "unreachable" || each === "no_route"
  ).length;
  const unread = reach.length - answering - silent;
  const parts = [
    silent > 0 ? `${silent} unreachable` : null,
    unread > 0 ? `${unread} unchecked` : null,
  ].filter((part) => part !== null);
  let change = parts.join(" · ");
  if (parts.length === 0) {
    if (active.length === 0) {
      change = "No active organizations";
    } else {
      change = active.length === 1 ? "Core reachable" : "All cores reachable";
    }
  }
  return (
    <Stat
      change={change}
      label="Cores reachable"
      value={`${answering} of ${active.length}`}
      {...(silent > 0 ? { variant: "destructive" as const } : {})}
    />
  );
};

/** What a need is, in a word or two, for the figure's line. */
const needKindWords: Readonly<
  Record<PlatformNeed["kind"], readonly [string, string]>
> = {
  needs_attention: ["setup needs action", "setups need action"],
  not_started: ["not provisioned", "not provisioned"],
  stopped: ["setup stopped", "setups stopped"],
  setup_unread: ["setup status unavailable", "setup statuses unavailable"],
  failed: ["failed deploy", "failed deploys"],
  drift: ["version mismatch", "version mismatches"],
  unreachable: ["unreachable", "unreachable"],
};

/** A company that needs a look, how it stands, and what it needs. */
interface Looked {
  row: GridRow;
  standing: PlatformStanding;
  needs: PlatformNeed[];
}

/**
 * The companies whose platform needs a look, isn't set up yet or, once
 * the accounts were read, didn't answer: until the accounts are read, one
 * that isn't read yet is no finding.
 */
const needingALook = (rows: readonly GridRow[], live: Live): Looked[] => {
  const answered = live !== null && live !== "failed";
  return companiesOf(rows, answered ? live : {}).filter(
    ({ standing }) =>
      standing === "attention" ||
      standing === "setup" ||
      (standing === "unread" && answered)
  );
};

/**
 * How many companies need a look, and for what, in a few words: once the
 * accounts are read. Until then it waits; when they couldn't be read it
 * counts what the admin recorded and says the rest wasn't read, never
 * that all is well.
 */
const NeedsFigure = ({ looked, live }: { looked: Looked[]; live: Live }) => {
  if (live === null) {
    return <LoadingFigure label="Needs attention" />;
  }
  const count = (
    kept: (each: Looked) => boolean,
    words: readonly [string, string]
  ) => {
    const many = looked.filter(kept).length;
    return many === 0 ? [] : [`${many} ${plural(many, words[0], words[1])}`];
  };
  const parts = [
    ...Object.entries(needKindWords).flatMap(([kind, words]) =>
      count(({ needs }) => needs.some((need) => need.kind === kind), words)
    ),
    // Its version wasn't read (`platformStandingOf` reads drift): its core may well answer.
    ...count(
      ({ needs, standing }) => needs.length === 0 && standing === "unread",
      ["status unavailable", "statuses unavailable"]
    ),
    ...count(
      ({ needs, standing }) => needs.length === 0 && standing === "setup",
      ["provisioning", "provisioning"]
    ),
  ];
  const recorded = parts.length === 0 ? null : formatList(parts);
  let change = recorded ?? "All organizations healthy";
  if (live === "failed") {
    change =
      recorded === null
        ? "Live status unavailable"
        : `${recorded}. Live status unavailable`;
  }
  return (
    <Stat
      change={change}
      label="Needs attention"
      value={String(looked.length)}
      {...(looked.length > 0 || live === "failed"
        ? { variant: "warning" as const }
        : {})}
    />
  );
};

/** What the list says of its rows while the accounts are read, or when they couldn't be. */
const lookLine = (live: Live): string | undefined => {
  if (live === null) {
    return "Checking live deployment status for each organization.";
  }
  return live === "failed"
    ? "Live deployment checks failed, so runtime status is unavailable."
    : undefined;
};

/** What a company needs first; with no need, that it is being set up or that what it runs wasn't read. */
const lookWords = ({ needs, standing }: Looked): string => {
  const [first] = needs;
  if (first === undefined) {
    return standing === "setup"
      ? "Provisioning in progress."
      : "Could not read running release.";
  }
  return platformNeedWords(first);
};

/**
 * What the list shows with no company in it: that nothing needs a look,
 * once the accounts answered; until then it waits, and when they couldn't
 * be read its line (`lookLine`) says so and nothing more.
 */
const NoneNeedsALook = ({ live }: { live: Live }) => {
  if (live === null) {
    return <LoadingLines lines={2} />;
  }
  if (live === "failed") {
    return null;
  }
  return (
    <Empty align="start" size="sm">
      <EmptyHeader>
        <EmptyMedia icon={CircleCheckIcon} />
        <EmptyTitle>Nothing needs attention</EmptyTitle>
        <EmptyDescription>
          Organizations with failed deploys, stalled setup, unreachable cores,
          or version drift appear here.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
};

/** What kind of look a company needs, for the list's filter: a need's kind, or how it stands. */
const lookKinds = [
  { value: "deploy", label: "Deploy failed" },
  { value: "setup", label: "Provisioning" },
  { value: "version", label: "Version mismatch" },
  { value: "unreachable", label: "Unreachable" },
  { value: "unread", label: "Status unavailable" },
] as const;

const kindOfNeed: Readonly<
  Record<PlatformNeed["kind"], (typeof lookKinds)[number]["value"]>
> = {
  needs_attention: "setup",
  not_started: "setup",
  stopped: "setup",
  setup_unread: "setup",
  failed: "deploy",
  drift: "version",
  unreachable: "unreachable",
};

/** The kinds of look `each` needs, as the filter names them. */
const kindsOf = ({ needs, standing }: Looked): string[] => {
  if (needs.length === 0) {
    return [standing === "setup" ? "setup" : "unread"];
  }
  return [...new Set(needs.map(({ kind }) => kindOfNeed[kind]))];
};

/** Open Monitoring for reachability issues and Setup for deployment or release issues. */
const LookRow = ({
  each,
  filter,
}: {
  each: Looked;
  filter: string | undefined;
}) => {
  // Put the issue the row opens first. Without a specific filter, restore reachability first.
  const selected =
    filter === undefined || filter === "all" ? "unreachable" : filter;
  const first =
    each.needs.find((need) => kindOfNeed[need.kind] === selected) ??
    each.needs[0];
  const issues = first
    ? [first, ...each.needs.filter((need) => need !== first)]
    : [];
  const monitoring = first?.kind === "unreachable";
  return (
    <Item asChild size="sm">
      <Link
        params={{ clientId: each.row.id }}
        to={
          monitoring
            ? "/organizations/$clientId/monitoring"
            : "/organizations/$clientId/setup"
        }
      >
        <ItemContent>
          <ItemTitle>
            {each.row.name}
            <ItemDetail>
              {[
                channelWords[each.row.channel],
                each.row.release,
                each.row.pinnedReleaseId === null ? null : "Pinned",
              ]
                .filter((part) => part !== null)
                .join(" · ")}
            </ItemDetail>
          </ItemTitle>
          <ItemDescription>
            {issues.length
              ? issues.map(platformNeedWords).join(" ")
              : lookWords(each)}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <StandingMark standing={each.standing} />
        </ItemActions>
      </Link>
    </Item>
  );
};

/**
 * What needs a look: releases that didn't import first, each a row to the
 * releases with why and when it's tried again; then the companies, each
 * a link to the page for the selected issue. A long list of companies offers a search and a filter by what they need.
 */
const NeedsALook = ({
  looked,
  live,
  failures,
}: {
  looked: Looked[];
  live: Live;
  /** Undefined when they couldn't be read: the list is then never said to be empty. */
  failures: readonly ImportFailure[] | undefined;
}) => {
  const find = useFind({
    rows: looked,
    textOf: (each) => [
      each.row.name,
      channelWords[each.row.channel],
      each.row.release,
      lookWords(each),
      ...each.needs.map(platformNeedWords),
    ],
    filter: {
      label: "Show",
      all: "All issues",
      kinds: lookKinds,
      kindsOf,
    },
  });
  const imports = failures ?? [];
  return (
    <PagePart
      description={lookLine(live)}
      id="needs-a-look"
      title="Needs attention"
    >
      {failures === undefined ? (
        <PartNote>Could not check release import failures.</PartNote>
      ) : null}
      {failures?.length === 0 && looked.length === 0 ? (
        <NoneNeedsALook live={live} />
      ) : null}
      {find.offered ? (
        <FindBar
          noun={["organization", "organizations"]}
          placeholder="Organization, channel, or release"
          search="Search organizations needing attention"
          find={find}
        />
      ) : null}
      {looked.length > 0 || imports.length > 0 ? (
        <ItemGroup aria-labelledby="needs-a-look" separated>
          {imports.map((failure) => (
            <Item asChild key={failure.releaseId} size="sm">
              <Link hash="not-imported" to="/platform/releases">
                <ItemContent>
                  <ItemTitle>{`${failure.releaseId} failed to import`}</ItemTitle>
                  <ItemDescription>
                    {`${failure.why} ${failure.nextAttemptAt === null ? "Will not retry automatically." : `Next retry around ${formatTime(failure.nextAttemptAt)} UTC.`}`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Badge dot size="sm" variant="warning">
                    Import failed
                  </Badge>
                </ItemActions>
              </Link>
            </Item>
          ))}
          {find.shown.map((each) => (
            <LookRow
              each={each}
              key={each.row.id}
              filter={find.filter?.value}
            />
          ))}
        </ItemGroup>
      ) : null}
      {looked.length > 0 && find.shown.length === 0 ? (
        <NoMatch>No matching organizations need attention.</NoMatch>
      ) : null}
    </PagePart>
  );
};

/** A figure whose read failed: said in its place, never a count of nothing. */
const UnreadFigure = ({ label }: { label: string }) => (
  <MissingFigure
    label={label}
    missing="Unavailable"
    why="Could not load data"
  />
);

/**
 * Everything the overview shows under its tabs. Each of its reads on its
 * own: a figure or part whose read failed says so in its place, and the
 * rest shows.
 */
export const PlatformOverview = ({
  rows: rowsPart,
  platform: platformPart,
  channels,
  readiness: readinessPart,
  spend,
  live,
}: {
  rows: Part<GridRow[]>;
  platform: Part<PlatformData>;
  /** As `useFollowDeploys` follows them, once `platform` is read. */
  channels: readonly ChannelProgress[];
  readiness: Part<Readiness>;
  spend: Promise<PlatformSpend | null>;
  live: Live;
}) => {
  const rows = partValue(rowsPart);
  const platform = partValue(platformPart);
  const readiness = partValue(readinessPart);
  const looked = rows === undefined ? [] : needingALook(rows, live);
  return (
    <>
      <StatGroup aria-label="Platform summary" columns={4}>
        {readiness === undefined ? (
          <UnreadFigure label="Onboarding" />
        ) : (
          <ReadinessFigure readiness={readiness} />
        )}
        {platform === undefined ? (
          <UnreadFigure label="On channel release" />
        ) : (
          <UpToDateFigure channels={channels} />
        )}
        {rows === undefined ? (
          <>
            <UnreadFigure label="Cores reachable" />
            <UnreadFigure label="Needs attention" />
          </>
        ) : (
          <>
            <CoresFigure live={live} rows={rows} />
            <NeedsFigure live={live} looked={looked} />
          </>
        )}
      </StatGroup>
      {readiness === undefined ? (
        <UnreadSection id={readinessId} title="Readiness" />
      ) : (
        <ReadinessPart readiness={readiness} />
      )}
      {rows === undefined ? (
        <UnreadSection id="needs-a-look" title="Needs attention" />
      ) : (
        <NeedsALook
          failures={platform?.importFailures}
          live={live}
          looked={looked}
        />
      )}
      {platform === undefined ? (
        <UnreadSection id={channelsId} title="Channels" />
      ) : (
        <Channels
          channels={channels}
          history={platform.history}
          id={channelsId}
        />
      )}
      <PlatformSpendPart spend={spend} />
      {platform === undefined ? (
        <UnreadSection id="changes" title="Recent changes" />
      ) : (
        <RecentChanges history={platform.history} />
      )}
    </>
  );
};
