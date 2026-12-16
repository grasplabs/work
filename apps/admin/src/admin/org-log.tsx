/**
 * The record of one organization, as one list, the newest first, ported
 * from the prototype (grasplabs/prototype `components/admin/org-log.tsx`):
 * what happened at the company (the contract and the agreements, the first
 * conversation, the day the team was told, who talked, what was connected,
 * who came in, each workflow going live), and what a person at Grasp did by
 * hand in this admin. The entries are the model's (`logItemsOf`, `logDays`,
 * `logHours`).
 *
 * Made for looking something up in a long log: it says first what the log
 * holds and what it doesn't (`Scope`); it can be narrowed by a stretch of
 * time, what an entry is about, who did it, a team, words in it (its line,
 * who did it, its team), or to what went wrong only, each choice shown as
 * a label that takes it away again; its entries stand under their day,
 * who did it shown at every width; and the sections where what is shown is
 * followed up are a link away (`FollowUp`). A chart shows how busy each day
 * was, by who did it, once the log is long (`chartFrom`), and a day is
 * picked by pressing its bar. What is searched or chosen stays in the
 * page: never in its address, never kept.
 *
 * Not here, as the prototype has it: what the prototype's Worker noted with
 * its time (each link, each interview, each drawing), which core's snapshot
 * doesn't carry; and exporting what is shown.
 */

import {
  LOG_ACTORS,
  LOG_TOPICS,
  logDays,
  logHours,
  logItemsOf,
} from "@grasp-os/shared/admin/admin-log";
import type { LogItem, LogTopic } from "@grasp-os/shared/admin/admin-log";
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import { peopleOf } from "@grasp-os/shared/admin/onboarding-admin";
import type { TrailEntry } from "@grasp-os/shared/admin/trail";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  ChartBar,
  ChartContainer,
  ChartGrid,
  ChartLegend,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from "@grasp-os/ui/components/chart";
import type { ChartConfig } from "@grasp-os/ui/components/chart";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  SearchIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useState } from "react";

import { Choice } from "./choice.tsx";
import { actorWords, logLine, topicWords } from "./log-words.ts";
import { Attention } from "./marks.tsx";
import { PagePart } from "./page-part.tsx";
import { sectionTo, sectionWords } from "./sections.ts";
import { formatDate, plural, whole } from "./words.ts";

/** How many entries the list shows before it asks to show more. */
const page = 150;

/** How many entries a log has before its days are charted. */
const chartFrom = 30;

/** How many of its latest days the chart draws at most (`logDays`'s own). */
const chartDays = 30;

/** What two entries saying the same thing may lie apart and still be one. */
const sameMinuteMs = 60_000;

/** Who did it, each a part of a day's bar, in the chart's tones in this order. */
const busyConfig: ChartConfig = Object.fromEntries(
  LOG_ACTORS.map((actor) => [actor, { label: actorWords[actor] }])
);

/** The stretches of time the log can be narrowed to, the days each holds. */
const spans = [
  { value: "all", label: "Any time", days: null },
  { value: "7", label: "Last 7 days", days: 7 },
  { value: "30", label: "Last 30 days", days: 30 },
  { value: "90", label: "Last 90 days", days: 90 },
] as const;
type Span = (typeof spans)[number]["value"];

/** The sections an entry can be followed up in, in the column's order. */
const followSections = [
  "details",
  "steps",
  "interviews",
  "workflows",
  "setup",
  "integrations",
] as const;
type FollowSection = (typeof followSections)[number];

/** Where what an entry is about is followed up, by what it is about. */
const topicSections: Record<LogTopic, FollowSection> = {
  interviews: "interviews",
  work: "workflows",
  people: "interviews",
  agreements: "details",
  platform: "details",
  setup: "steps",
};

/** The entries followed up elsewhere than what they are about says, by their kind. */
const kindSections: Readonly<Record<string, FollowSection | undefined>> = {
  connected: "integrations",
  asked: "integrations",
  made: "setup",
  go: "steps",
  goBack: "steps",
};

/**
 * The section where staff follow an entry up: what was connected in
 * Connectors, the organization's adding in its Setup, members in Details,
 * the go in Steps; anything else by what it is about.
 */
const sectionOf = (item: LogItem): FollowSection => {
  const { source } = item;
  let kind = "";
  if (source.from === "company") {
    ({ kind } = source.event);
  } else if (source.from === "hand") {
    kind = source.entry.what;
  }
  return kindSections[kind] ?? topicSections[item.topic];
};

/** The width from which an entry's time, its line and who did it stand side by side. */
const wide = "@container (min-width: 42rem)";

const styles = stylex.create({
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  search: {
    minWidth: 0,
    flexGrow: 1,
    flexBasis: "14rem",
  },
  // A Choice fills its box (it takes no style of its own): the box sizes it in the row.
  when: {
    flexGrow: { default: 1, "@media (min-width: 40rem)": 0 },
    flexBasis: "10rem",
  },
  // The chosen narrowings, each a label that takes itself away.
  chosen: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // What is shown, said in a line, and what to do with it beside it.
  summary: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["2"],
  },
  count: { fontVariantNumeric: "tabular-nums" },
  follow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["3"],
    rowGap: space["1"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    color: colors.mutedForeground,
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    containerType: "inline-size",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  day: {
    margin: 0,
    paddingInline: { default: space["3"], [wide]: space["5"] },
    paddingBlockEnd: space["1"],
    fontFamily: font.sans,
    fontSize: font.textXs,
    fontWeight: 500,
    color: colors.mutedForeground,
  },
  entries: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // Narrow: its time and who did it on a line, what happened under them.
  // Wide: the three side by side.
  entry: {
    display: "grid",
    gridTemplateColumns: { default: "auto 1fr", [wide]: "4rem 1fr 12rem" },
    gridTemplateAreas: {
      default: '"when who" "what what"',
      [wide]: '"when what who"',
    },
    alignItems: "baseline",
    columnGap: space["4"],
    rowGap: space["1"],
    paddingBlock: space["2"],
    paddingInline: { default: space["3"], [wide]: space["5"] },
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontFamily: font.sans,
    fontSize: font.textSm,
    color: colors.foreground,
  },
  time: {
    gridArea: "when",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    fontVariantNumeric: "tabular-nums",
  },
  what: { gridArea: "what", minWidth: 0, overflowWrap: "anywhere" },
  who: {
    gridArea: "who",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "end",
    color: colors.mutedForeground,
    fontSize: font.textXs,
  },
  more: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: space["3"],
  },
});

const two = (value: number): string => String(value).padStart(2, "0");

/** The time of a moment, in UTC as the admin's other times are. */
const timeOf = (at: number): string => new Date(at).toISOString().slice(11, 16);

/** "14 Oct 2026" as "14 Oct", along the chart's foot. */
const shortDate = (said: string | number): string =>
  String(said).split(" ").slice(0, 2).join(" ");

/** `count` entries, in words. */
const entriesWords = (count: number): string =>
  `${whole(count)} ${plural(count, "entry", "entries")}`;

/** The day `days` before `day` ("2026-10-15"), in UTC as the log's days are. */
const daysBefore = (day: string, days: number): string => {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return at.toISOString().slice(0, 10);
};

/** An entry with what it says, who did it and its team, as they are searched. */
interface Said {
  item: LogItem;
  text: string;
  who: string;
  team: string;
}

/** What the log can be narrowed by, each a choice of several. */
type Facet = "topic" | "actor" | "team";

/** Each entry with what it says, leaving out what says nothing and what was just said. */
const saidOf = (items: LogItem[]): Omit<Said, "who" | "team">[] =>
  items
    .map((item) => ({ item, text: logLine(item) }))
    // The same thing done twice in the same minute, as when two fields of one form change, is said once.
    .filter((each, index, list) => {
      const before = list[index - 1];
      const same =
        before !== undefined &&
        before.text === each.text &&
        before.item.actor === each.item.actor &&
        before.item.at !== null &&
        each.item.at !== null &&
        Math.abs(before.item.at - each.item.at) < sameMinuteMs;
      return each.text !== "" && !same;
    });

/** How many entries a day's or an hour's row holds, whoever did them. */
const entriesIn = (row: Record<string, unknown>): number => {
  let entries = 0;
  for (const actor of LOG_ACTORS) {
    entries += Number(row[actor] ?? 0);
  }
  return entries;
};

/** What each of who did it did in a day's or an hour's row. */
const countsOf = (row: Record<string, unknown>): Record<string, number> =>
  Object.fromEntries(
    LOG_ACTORS.map((actor) => [actor, Number(row[actor] ?? 0)])
  );

/** What the chart says it shows: by the hour, or by day, and whether its earlier days are left out. */
const chartLine = (hourly: boolean, cut: boolean): string => {
  if (hourly) {
    return "All matching entries occurred on one day, grouped by hour (UTC).";
  }
  const press = "Select a day to filter the list.";
  return cut
    ? `Showing the latest ${whole(chartDays)} days. Earlier days appear in the list below. ${press}`
    : press;
};

/** How busy each day was, or each hour of a log that is one day long, by who did it. */
const BusyChart = ({
  items,
  day,
  onDay,
}: {
  items: LogItem[];
  day: string | null;
  onDay: (day: string | null) => void;
}) => {
  const days = logDays(items, chartDays);
  const [firstDay] = items.map((item) => item.on).toSorted();
  // Days before the latest it draws are in the list alone.
  const cut = firstDay !== undefined && firstDay < (days[0]?.day ?? firstDay);
  // A log of one day is drawn by the hour.
  const hourly = days.length === 1 && items.some((item) => item.at !== null);
  // Each row as it is read ("14 Oct 2026", "09:00"), with who did how much.
  const data = hourly
    ? logHours(items).map((row) => ({
        at: `${two(row.hour)}:00`,
        ...countsOf(row),
      }))
    : days.map((row) => ({ at: formatDate(row.day), ...countsOf(row) }));
  let busiest: { at: string; entries: number } | undefined;
  for (const row of data) {
    const entries = entriesIn(row);
    if (busiest === undefined || entries > busiest.entries) {
      busiest = { at: row.at, entries };
    }
  }
  const picked = days.findIndex((each) => each.day === day);
  const description = chartLine(hourly, cut);
  return (
    <PagePart description={description} title="Activity by actor">
      <ChartContainer
        aria-label={hourly ? "Entries by hour" : "Entries by day"}
        config={busyConfig}
        data={data}
        height={176}
        summary={
          busiest === undefined
            ? "No entries yet."
            : `Busiest: ${entriesWords(busiest.entries)} ${hourly ? "at" : "on"} ${busiest.at}.`
        }
        xKey="at"
        {...(hourly
          ? {}
          : {
              // Pressing the day shown alone shows every day again.
              onRowClick: (_row: unknown, index: number) => {
                const pressed = days[index]?.day ?? null;
                onDay(pressed === day ? null : pressed);
              },
              selectedIndex: picked === -1 ? null : picked,
            })}
      >
        <ChartGrid />
        <ChartXAxis valueFormatter={hourly ? undefined : shortDate} />
        <ChartYAxis width={28} />
        {LOG_ACTORS.map((actor) => (
          <ChartBar
            dataKey={actor}
            key={actor}
            stackId={hourly ? "hour" : "day"}
          />
        ))}
        <ChartTooltip />
        <ChartLegend />
      </ChartContainer>
    </PagePart>
  );
};

/** One choice the log can be narrowed by, with how many entries each option keeps. */
interface FacetOptions {
  key: Facet;
  title: string;
  options: { value: string; label: string; count: number }[];
}

/** The menu that narrows the log by what an entry is about, who did it, and a team. */
const FilterMenu = ({
  facets,
  selected,
  onChange,
}: {
  facets: FacetOptions[];
  selected: Record<Facet, string[]>;
  onChange: (key: Facet, values: string[]) => void;
}) => {
  const chosen =
    selected.topic.length + selected.actor.length + selected.team.length;
  const shown = facets.filter((facet) => facet.options.length > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">
          <Icon icon={SlidersHorizontalIcon} />
          {chosen === 0 ? "Filter" : `Filter (${whole(chosen)})`}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {shown.map((facet, index) => (
          <DropdownMenuGroup key={facet.key}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel>{facet.title}</DropdownMenuLabel>
            {facet.options.map((option) => (
              <DropdownMenuCheckboxItem
                checked={selected[facet.key].includes(option.value)}
                key={option.value}
                onCheckedChange={(checked) => {
                  const others = selected[facet.key].filter(
                    (value) => value !== option.value
                  );
                  onChange(
                    facet.key,
                    checked ? [...others, option.value] : others
                  );
                }}
              >
                {`${option.label} (${whole(option.count)})`}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * What the log holds and what it doesn't, said before it: what the
 * company's own Grasp reported, known by its day, up to the day it counts
 * to; and of what staff do here, only the day the organization was added.
 * Staff's other changes, its provisioning and its deploys are the Setup's
 * history, a link away.
 */
const Scope = ({
  clientId,
  asOf,
  timed,
}: {
  clientId: string;
  asOf: string;
  timed: boolean;
}) => (
  <Text color="muted" size="sm">
    {`Shows events reported by this organization's workspace through ${formatDate(asOf)}, plus when Grasp added the organization. Organization events are recorded by date only${timed ? ", and timestamps are in UTC" : ""}. Other staff changes, provisioning, and deploys are in `}
    <Link asChild>
      <RouterLink
        params={{ clientId }}
        search={{ tab: "history" }}
        to={sectionTo.setup}
      >
        Setup history
      </RouterLink>
    </Link>
    .
  </Text>
);

/** Links to the sections where what is shown is followed up, in the column's order. */
const FollowUp = ({
  clientId,
  sections,
}: {
  clientId: string;
  sections: ReadonlySet<FollowSection>;
}) => {
  const shown = followSections.filter((section) => sections.has(section));
  if (shown.length === 0) {
    return null;
  }
  return (
    <nav aria-label="Follow up in" {...stylex.props(styles.follow)}>
      <span>Follow up in</span>
      {shown.map((section) => (
        <Link asChild key={section}>
          <RouterLink params={{ clientId }} to={sectionTo[section]}>
            {sectionWords[section].title}
          </RouterLink>
        </Link>
      ))}
    </nav>
  );
};

/** An organization's Log: everything that happened there, and what Grasp did by hand. */
export const OrgLog = ({
  clientId,
  view,
  trail,
}: {
  clientId: string;
  view: AdminView;
  trail: TrailEntry[];
}) => {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Record<Facet, string[]>>({
    topic: [],
    actor: [],
    team: [],
  });
  const [span, setSpan] = useState<Span>("all");
  const [problems, setProblems] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const [limit, setLimit] = useState(page);

  const { org } = view;
  const people = peopleOf(org);
  // The team an entry is about: its own, or the team of the person or piece of work it is about.
  const teamOf = (item: LogItem): string =>
    item.team ??
    people.find((each) => each.id === item.person)?.team ??
    org.works.find((each) => each.id === item.work)?.team ??
    "";
  const whoOf = (item: LogItem): string =>
    item.actor === "person" && item.person !== undefined
      ? (people.find((each) => each.id === item.person)?.name ??
        actorWords.person)
      : actorWords[item.actor];
  const teamName = (id: string): string =>
    org.teams.find((team) => team.id === id)?.name ?? "";
  const all: Said[] = saidOf(logItemsOf(view, trail)).map((each) => ({
    ...each,
    who: whoOf(each.item),
    team: teamOf(each.item),
  }));
  const since = (() => {
    const days = spans.find((each) => each.value === span)?.days ?? null;
    return days === null ? null : daysBefore(view.asOf, days - 1);
  })();
  const wanted = query.trim().toLowerCase();
  const found = (each: Said): boolean =>
    wanted === "" ||
    [each.text, each.who, teamName(each.team)].some((words) =>
      words.toLowerCase().includes(wanted)
    );
  const matches = (each: Said, skip?: Facet | "day"): boolean =>
    found(each) &&
    (!problems || each.item.problem) &&
    (since === null || each.item.on >= since) &&
    (skip === "day" || day === null || each.item.on === day) &&
    (skip === "topic" ||
      filters.topic.length === 0 ||
      filters.topic.includes(each.item.topic)) &&
    (skip === "actor" ||
      filters.actor.length === 0 ||
      filters.actor.includes(each.item.actor)) &&
    (skip === "team" ||
      filters.team.length === 0 ||
      filters.team.includes(each.team));
  const shown = all.filter((each) => matches(each));
  const wrong = all.filter((each) => each.item.problem).length;
  const narrowed =
    wanted !== "" ||
    problems ||
    since !== null ||
    day !== null ||
    filters.topic.length + filters.actor.length + filters.team.length > 0;
  const listed = shown.slice(0, limit);
  /** How many entries `keep` keeps, among those the other choices keep. */
  const countOf = (facet: Facet, keep: (each: Said) => boolean): number =>
    all.filter((each) => keep(each) && matches(each, facet)).length;
  /** The options of a facet that keep something, or are chosen. */
  const optionsOf = (
    facet: Facet,
    options: { value: string; label: string; count: number }[]
  ) =>
    options.filter(
      (option) => option.count > 0 || filters[facet].includes(option.value)
    );
  const facets: FacetOptions[] = [
    {
      key: "topic",
      title: "Topic",
      options: optionsOf(
        "topic",
        LOG_TOPICS.map((topic) => ({
          value: topic,
          label: topicWords[topic],
          count: countOf("topic", (each) => each.item.topic === topic),
        }))
      ),
    },
    {
      key: "actor",
      title: "Actor",
      options: optionsOf(
        "actor",
        LOG_ACTORS.map((actor) => ({
          value: actor,
          label: actorWords[actor],
          count: countOf("actor", (each) => each.item.actor === actor),
        }))
      ),
    },
    {
      key: "team",
      title: "Team",
      options: optionsOf(
        "team",
        org.teams.map((team) => ({
          value: team.id,
          label: team.name,
          count: countOf("team", (each) => each.team === team.id),
        }))
      ),
    },
  ];
  /** Each choice of the filter menu, by its words, to take it away again. */
  const chosenLabels = facets.flatMap((facet) =>
    filters[facet.key].map((value) => ({
      facet: facet.key,
      value,
      // A chosen option stays among the facet's options (`optionsOf`).
      label:
        facet.options.find((option) => option.value === value)?.label ?? value,
    }))
  );
  // A new narrowing starts again at the newest entries.
  const startOver = () => {
    setLimit(page);
  };
  const clearAll = () => {
    setQuery("");
    setFilters({ topic: [], actor: [], team: [] });
    setSpan("all");
    setProblems(false);
    setDay(null);
    startOver();
  };

  // The entries listed, under the day each is on.
  const listedDays: { on: string; entries: Said[] }[] = [];
  for (const each of listed) {
    const last = listedDays.at(-1);
    if (last?.on === each.item.on) {
      last.entries.push(each);
    } else {
      listedDays.push({ on: each.item.on, entries: [each] });
    }
  }

  const charted = all.length > chartFrom;
  return (
    <>
      <Scope
        asOf={view.asOf}
        clientId={clientId}
        timed={all.some((each) => each.item.at !== null)}
      />
      {/* Only a long log is charted: a short one is read as it is. The chart keeps every day in view while one is picked, so another can be picked. */}
      {charted ? (
        <BusyChart
          day={day}
          items={all
            .filter((each) => matches(each, "day"))
            .map((each) => each.item)}
          onDay={(picked) => {
            setDay(picked);
            startOver();
          }}
        />
      ) : null}
      <PagePart title="Entries">
        <div {...stylex.props(styles.bar)}>
          <InputGroup style={styles.search}>
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search log entries"
              autoComplete="off"
              onChange={(event) => {
                const typed = event.target.value;
                setQuery(typed);
                startOver();
              }}
              placeholder="Search by name, team, or keyword"
              type="search"
              value={query}
            />
          </InputGroup>
          <div {...stylex.props(styles.when)}>
            <Choice
              items={spans.map(({ value, label }) => ({ value, label }))}
              label="Time range"
              onValueChange={(value) => {
                const picked = spans.find((each) => each.value === value);
                if (picked !== undefined) {
                  setSpan(picked.value);
                  // A day picked outside the new stretch would show nothing.
                  setDay(null);
                  startOver();
                }
              }}
              value={span}
            />
          </div>
          <FilterMenu
            facets={facets}
            onChange={(key, values) => {
              setFilters({ ...filters, [key]: values });
              startOver();
            }}
            selected={filters}
          />
          {wrong > 0 ? (
            <Button
              aria-pressed={problems}
              onClick={() => {
                setProblems(!problems);
                startOver();
              }}
              variant={problems ? "secondary" : "outline"}
            >
              <Icon icon={TriangleAlertIcon} />
              {`${whole(wrong)} ${plural(wrong, "issue", "issues")}`}
            </Button>
          ) : null}
        </div>
        {day === null && chosenLabels.length === 0 ? null : (
          <div {...stylex.props(styles.chosen)}>
            {day === null ? null : (
              <Badge
                onRemove={() => {
                  setDay(null);
                  startOver();
                }}
                variant="secondary"
              >
                {formatDate(day)}
              </Badge>
            )}
            {chosenLabels.map((each) => (
              <Badge
                key={`${each.facet} ${each.value}`}
                onRemove={() => {
                  setFilters({
                    ...filters,
                    [each.facet]: filters[each.facet].filter(
                      (value) => value !== each.value
                    ),
                  });
                  startOver();
                }}
                variant="secondary"
              >
                {each.label}
              </Badge>
            ))}
          </div>
        )}
        <div {...stylex.props(styles.summary)}>
          <Text color="muted" size="sm">
            <span aria-live="polite" {...stylex.props(styles.count)}>
              {narrowed
                ? `${whole(shown.length)} of ${entriesWords(all.length)}`
                : entriesWords(all.length)}
              {since === null ? "" : `, since ${formatDate(since)}`}
            </span>
          </Text>
          {narrowed ? (
            <Button onClick={clearAll} size="sm" variant="ghost">
              Clear filters
            </Button>
          ) : null}
        </div>
        <FollowUp
          clientId={clientId}
          sections={new Set(shown.map((each) => sectionOf(each.item)))}
        />
        {shown.length === 0 ? (
          <Text color="muted">
            {all.length === 0
              ? "No entries yet."
              : "No matching entries. Try different search terms or clear filters."}
          </Text>
        ) : (
          <ol
            aria-label="Log entries, newest first"
            {...stylex.props(styles.list)}
          >
            {listedDays.map(({ on, entries }) => (
              <li key={on}>
                <h3 {...stylex.props(styles.day)}>{formatDate(on)}</h3>
                <ol {...stylex.props(styles.entries)}>
                  {entries.map(({ item, text, who }) => (
                    <li key={item.key} {...stylex.props(styles.entry)}>
                      <span {...stylex.props(styles.time)}>
                        {item.at === null ? "" : timeOf(item.at)}
                      </span>
                      <span {...stylex.props(styles.what)}>
                        {item.problem ? <Attention>{text}</Attention> : text}
                      </span>
                      <span {...stylex.props(styles.who)} title={who}>
                        {who}
                      </span>
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        )}
        {shown.length > limit ? (
          <div {...stylex.props(styles.more)}>
            <Text color="muted" size="sm">
              {`Showing the newest ${whole(listed.length)} of ${whole(shown.length)} entries.`}
            </Text>
            <Button
              onClick={() => {
                setLimit(limit + page);
              }}
              size="sm"
              variant="outline"
            >
              {`Show ${whole(Math.min(page, shown.length - limit))} more`}
            </Button>
          </div>
        ) : null}
      </PagePart>
    </>
  );
};
