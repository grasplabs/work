/**
 * The interviews of one organization, by team and by name, ported from
 * the prototype (grasplabs/prototype `components/admin/org-progress.tsx`,
 * `org-people.tsx` and `org-transcripts.tsx`): two of the Interviews
 * section's tabs, composed as the product composes a page. The teams
 * themselves, and one team whole, are in teams.tsx; Stephen's own two
 * tabs are in interviewers.tsx.
 *
 * Core sends an interview as numbers only, so what was said is nowhere
 * here: someone's interview is its minutes and how much they agreed to,
 * beside their name, for support, as it always was; nothing more is
 * derived about anyone. The one exception is how they rated talking to
 * Stephen and what they wrote with it: feedback meant for Grasp, about the
 * interview, never about their work (Ruben: to track and measure it). Staff act from here as from the company's Grasp
 * before (commands.tsx): marking the one reminder, asking a team in,
 * sending a failed mail again and giving someone a new start. The
 * invitation and the list of links to send aren't here: a link is a
 * credential, which core never sends.
 */
import type { AdminLink } from "@grasp-os/shared/admin-snapshot";
import type { Funnel } from "@grasp-os/shared/admin/admin-interviews";
import { funnelOf, talkedByDay } from "@grasp-os/shared/admin/admin-interviews";
import { organizationOf } from "@grasp-os/shared/admin/admin-organization";
import {
  dateOn,
  listenDays,
  REMIND_AFTER,
} from "@grasp-os/shared/admin/onboarding-admin";
import type {
  OrgView,
  PersonView,
} from "@grasp-os/shared/admin/onboarding-admin";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  ChartLine,
  ChartBarList,
  ChartContainer,
  ChartGrid,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from "@grasp-os/ui/components/chart";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowRightIcon, Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { ActionRows } from "./action-rows.tsx";
import type { ActionColumn } from "./action-rows.tsx";
import { Choice } from "./choice.tsx";
import { CommandMenu } from "./command-menu.tsx";
import { CommandButton } from "./commands.tsx";
import { Dot, markOf } from "./interview-parts.tsx";
import { interviewNeeds, NeedsHere } from "./onboarding-needs.tsx";
import {
  personShows,
  personShowWords,
  showOf,
  showsPerson,
} from "./people-filter.ts";
import type { PersonShow } from "./people-filter.ts";
import { countTick } from "./run-charts.tsx";
import { interviewDay } from "./standing.ts";
import { NoTeams, OneTeam, TeamList } from "./teams.tsx";
import { formatDate, interviewPhaseWords, linkWords } from "./words.ts";

const styles = stylex.create({
  // The page's parts, a step further apart than the lines within each.
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  part: { display: "flex", flexDirection: "column", gap: space["4"] },
  // How far everyone has come and the days beside it, once there is room for both.
  charts: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.lg]: "repeat(2, minmax(0, 1fr))",
    },
    gap: space["8"],
  },
  chart: { display: "flex", flexDirection: "column", gap: space["3"] },
  // The search, then who it shows and which team: one row that wraps on a phone.
  filters: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  searchField: { width: { default: "100%", [media.sm]: "14rem" } },
  choice: { width: { default: "100%", [media.sm]: "14rem" } },
  // All of them reminded at once: the line and its button.
  remind: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  name: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Where someone's link stands: their dot, then the words and what goes with them.
  stands: { display: "flex", alignItems: "center", gap: space["2"] },
  standsWords: { display: "flex", flexDirection: "column" },
  actions: {
    display: "flex",
    flexWrap: { default: "wrap", [media.lg]: "nowrap" },
    minWidth: { default: 0, "@media (min-width: 84rem)": "12rem" },
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
});

/** The day `day` of the organization's interviews, as a date. */
const dayDate = (view: OrgView, day: number): string =>
  formatDate(dateOn(view.org, day));

/** The steps everyone goes through with their link, from being asked to having talked. */
const funnelSteps = ["asked", "out", "opened", "started", "talked"] as const;
type FunnelStep = (typeof funnelSteps)[number];

const funnelWords: Record<FunnelStep, string> = {
  asked: "Included",
  out: "Link sent",
  opened: "Opened",
  started: "Started",
  talked: "Completed",
};

/** How far everyone has come, as five bars in their own order: each as long as its count. */
const FunnelChart = ({ funnel }: { funnel: Funnel }) => (
  <div {...stylex.props(styles.chart)}>
    <Text size="sm" weight="medium">
      Interview progress
    </Text>
    <ChartBarList
      aria-label="Interview progress"
      config={{ people: { label: "People" } }}
      data={funnelSteps.map((step) => ({
        step: funnelWords[step],
        people: funnel[step],
      }))}
      nameKey="step"
      sortOrder="none"
      summary={`${funnel.talked} of ${funnel.asked} people completed their interview.`}
    />
  </div>
);

/**
 * How many had talked by each day so far, against everyone who is asked:
 * from the day the team was told until the links close.
 */
const TalkedDays = ({ view, asked }: { view: OrgView; asked: number }) => {
  if (!view.told) {
    return (
      <div {...stylex.props(styles.chart)}>
        <Text size="sm" weight="medium">
          Cumulative completions
        </Text>
        <Empty align="start" size="sm">
          <EmptyHeader>
            <EmptyDescription>
              Starts once the organization notifies its team.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  const days = talkedByDay(view).filter((each) => each.total !== null);
  const talked = days.at(-1)?.total ?? 0;
  const day = interviewDay(view) ?? listenDays(view.org);
  const line = `${talked} of ${asked} by day ${day} of ${listenDays(view.org)}`;
  return (
    <div {...stylex.props(styles.chart)}>
      <Text size="sm" weight="medium">
        {`Cumulative completions: ${line}`}
      </Text>
      <ChartContainer
        aria-label="Cumulative interview completions"
        config={{ talked: { label: "Completed" } }}
        data={days.map((each) => ({
          day: dayDate(view, each.day),
          talked: each.total ?? 0,
        }))}
        summary={`${line}.`}
        xKey="day"
      >
        <ChartGrid />
        <ChartXAxis />
        <ChartYAxis width={52} valueFormatter={countTick} />
        <ChartLine dataKey="talked" />
        <ChartTooltip />
      </ChartContainer>
    </div>
  );
};

/** `count` of `total` as a whole percentage; none of none is none. */
const shareOf = (count: number, total: number): string =>
  total === 0 ? "0%" : `${Math.round((count / total) * 100)}%`;

/**
 * Where the people who are asked stand now, across every team that takes
 * part: who talked, who started and didn't finish, whose link is out
 * unused, and who can still get the one reminder, with the way to them.
 */
const NowFigures = ({
  view,
  funnel,
  clientId,
}: {
  view: OrgView;
  funnel: Funnel;
  clientId: string;
}) => {
  const asked = view.people.filter((each) => each.state !== "away");
  const started = asked.filter(
    (each) => each.state === "progress" || each.state === "incomplete"
  ).length;
  const unused = asked.filter(
    (each) =>
      each.state === "invited" ||
      each.state === "opened" ||
      each.state === "expired"
  ).length;
  const remind = view.closed ? 0 : funnel.toRemind.length;
  return (
    <>
      <StatGroup
        aria-label={`Current interview status for ${funnel.asked} people`}
        columns={4}
      >
        <Stat
          change={`${shareOf(funnel.talked, funnel.asked)} of ${funnel.asked} people`}
          label="Completed"
          value={String(funnel.talked)}
        />
        <Stat
          change="Talking now or stopped halfway"
          label="In progress"
          value={String(started)}
        />
        <Stat
          change="Link sent, not started"
          label="Not started"
          value={String(unused)}
        />
        <Stat
          change="Haven’t received their one reminder yet"
          label="Can be reminded"
          value={String(remind)}
          variant={remind > 0 ? "warning" : "default"}
        />
      </StatGroup>
      {remind > 0 ? (
        <span>
          <Button asChild size="sm" variant="outline">
            <Link
              params={{ clientId }}
              search={{ show: "remind" }}
              to="/organizations/$clientId/interviews/people"
            >
              View who can be reminded
              <Icon icon={ArrowRightIcon} />
            </Link>
          </Button>
        </span>
      ) : null}
    </>
  );
};

/**
 * The Teams tab: the team `team` names, whole; or where the interviews
 * stand in one look (how far everyone who is asked has come with their
 * link, how many had talked by each day), then every team with who talked
 * there. A team the company doesn't have shows them all.
 */
export const InterviewTeams = ({
  view,
  clientId,
  team,
  titles,
}: {
  view: OrgView;
  clientId: string;
  /** The team that is open. */
  team: string | undefined;
  /** Each person's title, by their id, as the company's list has it. */
  titles: ReadonlyMap<string, string>;
}) => {
  const chart = organizationOf(view);
  const open = chart.teams.find((each) => each.view.team.id === team);
  if (open !== undefined) {
    return (
      <OneTeam clientId={clientId} team={open} titles={titles} view={view} />
    );
  }
  if (chart.teams.length === 0) {
    return <NoTeams view={view} />;
  }
  const funnel = funnelOf(view);
  // The links close at the end of the plan's last day, counting its first as day 0.
  const lastDay = dayDate(view, listenDays(view.org) - 1);
  let links = "Links go out once the organization notifies its team.";
  if (view.closed) {
    links = `Links closed after ${lastDay}.`;
  } else if (view.told) {
    links = `Links stay open until ${lastDay}.`;
  }
  return (
    <div {...stylex.props(styles.parts)}>
      <NeedsHere
        clientId={clientId}
        id="interview-needs"
        kinds={interviewNeeds}
        view={view}
      />
      <Part aria-labelledby="standing">
        <SectionHeader
          description={`One reminder after ${REMIND_AFTER} working days, then no more. ${links}`}
          id="standing"
          title="Interview overview"
          variant="group"
        />
        <div {...stylex.props(styles.part)}>
          <NowFigures clientId={clientId} funnel={funnel} view={view} />
          <div {...stylex.props(styles.charts)}>
            <FunnelChart funnel={funnel} />
            <TalkedDays asked={funnel.asked} view={view} />
          </div>
        </div>
      </Part>
      <TeamList chart={chart} clientId={clientId} view={view} />
    </div>
  );
};

/** The last thing that happened with someone's link, and when. */
const lastOf = (view: OrgView, each: PersonView): string => {
  if (each.last === null) {
    return "";
  }
  const date = dayDate(view, each.last.day);
  const lines: Record<NonNullable<PersonView["last"]>["what"], string> = {
    sent: `Link sent on ${date}`,
    opened: `Opened on ${date}`,
    reminded: `Reminded on ${date}`,
    stopped: `Stopped on ${date}`,
    completed: `Finished on ${date}`,
  };
  return lines[each.last.what];
};

/** What goes with where someone's link stands, on a second line. */
const besideOf = (each: PersonView, link: AdminLink | undefined): string => {
  const failed = link?.failedMail ?? null;
  if (failed !== null) {
    const mail = failed.kind === "reminder" ? "Reminder" : "Invite";
    return `${mail} email failed on ${formatDate(failed.at)}: ${failed.reason ?? "no reason given"}`;
  }
  if (each.deleted) {
    return "Deleted at their request";
  }
  if (each.stoppedAt !== null) {
    return interviewPhaseWords[each.stoppedAt];
  }
  return each.out ? "Team not included" : "";
};

/**
 * What Grasp can do for one person: note the one reminder, send their
 * failed mail again once what stopped it is put right, and, in the row's
 * menu, give them a new start when their interview went wrong (a link
 * opened at a wrong address among it), which deletes what they said, so
 * only on their request.
 */
const PersonActions = ({
  clientId,
  each,
  failed,
}: {
  clientId: string;
  each: PersonView;
  failed: boolean;
}) => {
  const { id, name } = each.person;
  return (
    <span {...stylex.props(styles.actions)}>
      {each.mayRemind ? (
        <CommandButton
          clientId={clientId}
          command={{ type: "onboarding.remind", payload: { people: [id] } }}
          label={`Mark reminded · ${name}`}
        >
          Mark reminded
        </CommandButton>
      ) : null}
      {failed ? (
        <CommandButton
          clientId={clientId}
          command={{
            type: "onboarding.send_mail_again",
            payload: { person: id },
          }}
          label={`Resend email to ${name}`}
        >
          Resend email
        </CommandButton>
      ) : null}
      <CommandMenu
        clientId={clientId}
        items={
          each.sent === null
            ? []
            : [
                {
                  words: "Reset interview",
                  command: {
                    type: "onboarding.new_start",
                    payload: { person: id },
                  },
                  confirm: {
                    title: `Reset ${name}’s interview?`,
                    description:
                      "This deletes everything they’ve said so far and reopens their link for the next person who signs in with their email address. Only do this if they asked.",
                    action: "Delete and reset",
                  },
                },
              ]
        }
        label={`More actions for ${name}`}
      />
    </span>
  );
};

/** One person as the list says them: their team, where their link stands, and their interview's numbers. */
interface PersonRow {
  each: PersonView;
  clientId: string;
  team: string;
  /** They lead their team, which has a lead. */
  lead: boolean;
  link: AdminLink | undefined;
  stands: string;
  beside: string;
  last: string;
  minutes: string;
  facts: string;
  /** How they found talking to Stephen, "4 of 5"; "–" when they didn't say. */
  rating: string;
  /** What they wrote with their rating; "" when they wrote nothing. */
  feedback: string;
}

/** Their name, and the Badge of a team lead. */
const PersonName = ({ row }: { row: PersonRow }) => (
  <span {...stylex.props(styles.name)}>
    {row.each.person.name}
    {row.lead ? <Badge variant="outline">Team lead</Badge> : null}
  </span>
);

/** Where their link stands: their dot, the words, and what goes with them. */
const PersonStands = ({ row }: { row: PersonRow }) => (
  <span {...stylex.props(styles.stands)}>
    <Dot mark={markOf(row.each.state)} />
    <span {...stylex.props(styles.standsWords)}>
      {row.stands}
      {row.beside === "" ? null : (
        <Text color="muted" size="xs">
          {row.beside}
        </Text>
      )}
    </span>
  </span>
);

/** Where someone's link stands, in a row's line: the words and what goes with them. */
const standsFact = (row: PersonRow): string =>
  row.beside === "" ? row.stands : `${row.stands}: ${row.beside}`;

/** A figure that isn't there: left out of a row's line. */
const shownFigure = (figure: string): string | null =>
  figure === "–" ? null : figure;

const personColumns: readonly ActionColumn<PersonRow>[] = [
  { id: "team", head: "Team", cell: (row) => row.team, wrap: true },
  {
    id: "stands",
    head: "Status",
    cell: (row) => <PersonStands row={row} />,
    wrap: true,
    fact: standsFact,
  },
  {
    id: "last",
    head: "Last activity",
    wrap: true,
    cell: (row) => row.last,
    fact: (row) => (row.last === "" ? null : row.last),
  },
  {
    id: "minutes",
    head: "Minutes",
    cell: (row) => row.minutes,
    figure: true,
    fact: (row) => shownFigure(row.minutes),
  },
  {
    id: "facts",
    head: "Facts agreed",
    cell: (row) => row.facts,
    figure: true,
    fact: (row) => shownFigure(row.facts),
  },
  {
    id: "rating",
    head: "Rating",
    cell: (row) => row.rating,
    figure: true,
    fact: (row) => (row.rating === "–" ? null : `Rated ${row.rating}`),
  },
  {
    id: "feedback",
    head: "Feedback",
    cell: (row) => row.feedback,
    wrap: true,
    fact: (row) => (row.feedback === "" ? null : `“${row.feedback}”`),
  },
];

const personName = (row: PersonRow) => <PersonName row={row} />;

const personActions = (row: PersonRow) => (
  <PersonActions
    clientId={row.clientId}
    each={row.each}
    failed={(row.link?.failedMail ?? null) !== null}
  />
);

/** Who People shows: a state, and one team; everyone in every team when neither is set. */
export interface PeopleFilter {
  show: PersonShow;
  /** A team's id; every team when none. */
  team: string | undefined;
}

/**
 * Where every person stands with their link, by name: for Grasp only.
 * The company never sees this list: it gets numbers per team. Narrowed by
 * a state that asks something of Grasp and by team (`filter`, kept in the
 * address so a need can link to it), and searched by name or team; each
 * state's count is over everyone, whatever the list shows.
 */
export const InterviewPeople = ({
  view,
  clientId,
  links,
  filter,
  onFilterChange,
}: {
  view: OrgView;
  clientId: string;
  /** Each link as core sends it: whose mail failed. */
  links: readonly AdminLink[];
  filter: PeopleFilter;
  onFilterChange: (filter: PeopleFilter) => void;
}) => {
  const [query, setQuery] = useState("");
  if (view.people.length === 0) {
    return (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyTitle>No people yet</EmptyTitle>
          <EmptyDescription>
            People appear here once the organization’s admin uploads the staff
            list during onboarding.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const teams = new Map(view.teams.map((team) => [team.team.id, team]));
  const linkOf = new Map(links.map((link) => [link.person, link]));
  // Someone's interview, finished or stopped halfway, by who held it.
  const interviewOf = new Map(
    view.interviews.map((interview) => [interview.id, interview])
  );
  const factsOf = (each: PersonView) => ({
    failed: (linkOf.get(each.person.id)?.failedMail ?? null) !== null,
    closed: view.closed,
  });
  // Everyone who can still have the one reminder, whatever the list shows.
  const reminders = view.people
    .filter((each) => showsPerson("remind", each, factsOf(each)))
    .map((each) => each.person.id);
  const counts = new Map(
    personShows.map((show) => [
      show,
      view.people.filter((each) => showsPerson(show, each, factsOf(each)))
        .length,
    ])
  );
  const showItems = personShows
    .filter(
      (show) =>
        show === "all" || show === filter.show || (counts.get(show) ?? 0) > 0
    )
    .map((show) => ({
      value: show,
      label: `${personShowWords[show]} (${String(counts.get(show) ?? 0)})`,
    }));
  const teamItems = [
    { value: "", label: "All teams" },
    ...view.teams
      .filter((team) => team.people.length > 0)
      .map((team) => ({ value: team.team.id, label: team.team.name })),
  ];
  const team = teams.has(filter.team ?? "") ? filter.team : undefined;
  const wanted = query.trim().toLowerCase();
  const shown = view.people.filter(
    (each) =>
      showsPerson(filter.show, each, factsOf(each)) &&
      (team === undefined || each.person.team === team) &&
      (wanted === "" ||
        each.person.name.toLowerCase().includes(wanted) ||
        (teams.get(each.person.team)?.team.name.toLowerCase() ?? "").includes(
          wanted
        ))
  );
  const narrowed = filter.show !== "all" || team !== undefined || wanted !== "";
  const clear = () => {
    setQuery("");
    onFilterChange({ show: "all", team: undefined });
  };
  const rows = shown.map((each): PersonRow => {
    const ownTeam = teams.get(each.person.team);
    const link = linkOf.get(each.person.id);
    const interview = interviewOf.get(each.person.id);
    return {
      each,
      clientId,
      team: ownTeam?.team.name ?? "",
      lead: each.person.lead && (ownTeam?.lead ?? null) !== null,
      link,
      stands:
        each.out && each.state === "away" ? "Not asked" : linkWords[each.state],
      beside: besideOf(each, link),
      last: lastOf(view, each),
      minutes: interview === undefined ? "–" : String(interview.minutes),
      facts:
        interview === undefined
          ? "–"
          : `${interview.approved ? interview.facts - interview.out : 0} of ${interview.facts}`,
      rating:
        interview === undefined || interview.rating === null
          ? "–"
          : `${String(interview.rating)} of 5`,
      feedback: interview?.feedback ?? "",
    };
  });
  return (
    <Part aria-labelledby="people">
      <SectionHeader
        description="Visible to Grasp staff only. The organization sees team totals, and interview transcripts stay in the organization’s Grasp."
        id="people"
        title="People"
        variant="group"
      />
      <div {...stylex.props(styles.part)}>
        {/* More than one: all at once, as each row does for its own. */}
        {reminders.length > 1 ? (
          <div {...stylex.props(styles.remind)}>
            <Text color="muted" size="sm">
              {`${reminders.length} people can still be sent their one reminder.`}
            </Text>
            <CommandButton
              clientId={clientId}
              command={{
                type: "onboarding.remind",
                payload: { people: reminders },
              }}
            >
              {`Mark ${reminders.length} people reminded`}
            </CommandButton>
          </div>
        ) : null}
        <div {...stylex.props(styles.filters)}>
          <InputGroup style={styles.searchField}>
            <InputGroupInput
              aria-label="Search people"
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="Search by name or team"
              type="search"
              value={query}
            />
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
          </InputGroup>
          <span {...stylex.props(styles.choice)}>
            <Choice
              items={showItems}
              label="Show"
              onValueChange={(value) => {
                onFilterChange({
                  show: showOf(value) ?? "all",
                  team,
                });
              }}
              size="sm"
              value={filter.show}
            />
          </span>
          {teamItems.length > 2 ? (
            <span {...stylex.props(styles.choice)}>
              <Choice
                items={teamItems}
                label="Team"
                onValueChange={(value) => {
                  onFilterChange({
                    show: filter.show,
                    team: value === "" ? undefined : value,
                  });
                }}
                size="sm"
                value={team ?? ""}
              />
            </span>
          ) : null}
        </div>
        <div {...stylex.props(styles.remind)}>
          <span aria-live="polite">
            <Text color="muted" size="sm">
              {`Showing ${shown.length} of ${view.people.length} people`}
            </Text>
          </span>
          {narrowed && rows.length > 0 ? (
            <Button onClick={clear} size="sm" variant="ghost">
              Clear filters
            </Button>
          ) : null}
        </div>
        {rows.length === 0 ? (
          <Empty align="start" size="sm">
            <EmptyHeader>
              <EmptyTitle>No matching people</EmptyTitle>
              <EmptyDescription>
                Try a different name, status or team.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={clear} size="sm" variant="outline">
                Clear filters
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          // A person opens nothing of their own: each row holds what Grasp can do for them.
          <ActionRows
            actions={personActions}
            actionsHead="Actions"
            columns={
              rows.some((row) => row.feedback !== "")
                ? personColumns
                : personColumns.filter((column) => column.id !== "feedback")
            }
            label="People"
            name={personName}
            nameHead="Name"
            rowKey={(row) => row.each.person.id}
            rows={rows}
          />
        )}
      </div>
    </Part>
  );
};

/** Before any interview: whom they wait on. */
export const noInterviewsYet = (view: OrgView): string =>
  view.told
    ? "No interviews yet. The team leads go first."
    : "No interviews yet. They start once the company has told its team.";
