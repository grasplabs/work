import type { WorkHours } from "@grasp-os/shared/admin/admin-usage";
/**
 * The hours in the work that is known, and what the workflows free of
 * them, ported from the prototype (grasplabs/prototype
 * `components/admin/org-value.tsx`). The hours come from what the people
 * who do the work said in their interviews: how many they handle a week
 * and how long a normal one takes, averaged over those who gave both and
 * counted for everyone who does it (`valueOf`). Work nobody gave both
 * numbers for has no hours, never zero.
 *
 * The page: the hours in short (in the work with numbers, how much of
 * the work has them, and what workflows free once any run), where the
 * hours are, piece by piece, and every piece of work with its hours,
 * what they rest on and how far it is known, each leading to the
 * company's workflows. What an hour is worth in euros is not here: no
 * company's Grasp sends its hourly cost, and a value worked out at a
 * stand-in rate would be one nobody measured.
 *
 * Before there is any work: why none is known yet, and the way to where
 * the hours will come from.
 */
import { Button } from "@grasp-os/ui/components/button";
import { ChartBarList } from "@grasp-os/ui/components/chart";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { Choice } from "./choice.tsx";
import { DataRows } from "./data-rows.tsx";
import type { RowLook } from "./data-rows.tsx";
import { MissingFigure } from "./figures.tsx";
import { useOrganization } from "./organization.tsx";
import { EmptyPart, PagePart } from "./page-part.tsx";
import { sectionTo, sectionWords } from "./sections.ts";
import type { OrgSection } from "./sections.ts";
import { plural, workflowWords } from "./words.ts";

const styles = stylex.create({
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  part: { display: "flex", flexDirection: "column", gap: space["4"] },
  team: { width: "14rem", maxWidth: "100%" },
});

/** Every team together, as the choice of team says it. */
const allTeams = "all";

/** The most pieces of work the chart of where the hours are names: the rest stand in the list under it. */
const mostBars = 8;

const tenths = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

/** Hours per week, formatted consistently to at most one decimal place: "7.5", "20", "27.5". */
const hoursOf = (hours: number): string => tenths.format(hours);

/** "7.5 hours per week", "1 hour per week". */
const hoursLine = (hours: number): string =>
  `${hoursOf(hours)} ${plural(Math.round(hours * 10) / 10, "hour", "hours")} per week`;

/**
 * Why no hours are known yet, and where to go about it: the interviews
 * haven't started (its steps), or are under way (its interviews). Core
 * sends the work as it draws it, so there is no third case of work
 * agreed to but not read.
 */
const whyNone = (
  told: boolean
): { why: string; way: { section: OrgSection; words: string } } =>
  told
    ? {
        why: "Team leads are interviewed first, and their teams follow the same day.",
        way: { section: "interviews", words: "Open Interviews" },
      }
    : {
        why: "Interviews start once the organization notifies its team.",
        way: { section: "steps", words: "Open Steps" },
      };

/** No work known yet: why, and the way to where the hours will come from. */
const NoneYet = () => {
  const { admin, view } = useOrganization();
  const { why, way } = whyNone(view.told);
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia icon={sectionWords.value.icon} />
        <EmptyTitle level={2}>No time estimates yet</EmptyTitle>
        <EmptyDescription>
          {`Weekly hours are calculated from interview responses on how often each workflow runs and how long it takes. ${why}`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link
            params={{ clientId: admin.client.id }}
            to={sectionTo[way.section]}
          >
            {way.words}
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/** The hours in short: in the work with numbers, the work without, and what workflows free once any run. */
const Summary = () => {
  const { view } = useOrganization();
  const { value } = view;
  const total = value.works.length;
  const running = value.live + value.designs > 0;
  return (
    <StatGroup aria-label="Weekly hours summary" columns={running ? 4 : 2}>
      {value.counted === 0 ? (
        <MissingFigure
          label="Hours per week"
          missing="Not known"
          why="No one has given both frequency and duration yet"
        />
      ) : (
        <Stat
          change={`Combined across ${value.counted} of ${total} mapped ${plural(total, "workflow", "workflows")}`}
          label="Hours per week"
          value={hoursOf(value.hours)}
        />
      )}
      <Stat
        change={
          value.unknown === 0
            ? "All mapped workflows have time estimates"
            : "Missing frequency or duration from interviews"
        }
        label="Missing estimates"
        value={value.unknown === 0 ? "None" : String(value.unknown)}
        variant={
          value.unknown > 0 && value.counted === 0 ? "warning" : "default"
        }
      />
      {running ? (
        <Stat
          change={`${value.live} live ${plural(value.live, "workflow", "workflows")} (measured)`}
          label="Freed per week"
          value={value.live === 0 ? "None yet" : hoursOf(value.freed)}
        />
      ) : null}
      {running ? (
        <Stat
          change={`${value.designs} in design (estimated)`}
          label="Expected freed per week"
          value={value.designs === 0 ? "None" : hoursOf(value.expected)}
        />
      ) : null}
    </StatGroup>
  );
};

/** A piece of work as its row says it, with its team's name. */
interface Row {
  work: WorkHours;
  team: string;
  clientId: string;
}

const rowName = ({ work }: Row): string => work.evidence.work.name;
const rowKey = ({ work }: Row): string => work.evidence.work.id;
// A piece of work opens nothing of its own yet: its row leads to the company's workflows, where it is.
const rowLink = ({ clientId }: Row, look: RowLook) => (
  <Link {...look} params={{ clientId }} to={sectionTo.workflows} />
);

/** How many of the people who do a workflow gave both frequency and duration estimates. */
const respondents = ({ work }: Row): string =>
  `${work.said} of ${work.evidence.doers} ${plural(work.evidence.doers, "person", "people")}`;

const columns = [
  { id: "team", head: "Team", cell: ({ team }: Row) => team },
  {
    id: "hours",
    head: "Hours per week",
    cell: ({ work }: Row) =>
      work.hours === null ? "Not known" : hoursOf(work.hours),
  },
  { id: "rests", head: "Estimates from", cell: respondents },
  {
    id: "known",
    head: "Mapping status",
    cell: ({ work }: Row) => workflowWords[work.evidence.state],
  },
];

/** The pieces of work by their hours, the most first; those without hours last, by name. */
const byHours = (one: WorkHours, other: WorkHours): number => {
  if (one.hours === null || other.hours === null) {
    if (one.hours === other.hours) {
      return one.evidence.work.name.localeCompare(other.evidence.work.name);
    }
    return one.hours === null ? 1 : -1;
  }
  return other.hours - one.hours;
};

/** Where the hours are, piece by piece, and every piece of work with what its hours rest on. */
const ByWork = () => {
  const { admin, view } = useOrganization();
  const [team, setTeam] = useState(allTeams);
  const teamNames = new Map(
    view.teams.map((each) => [each.team.id, each.team.name])
  );
  const works = view.value.works.toSorted(byHours);
  const teams = [
    ...new Set(works.map((each) => each.evidence.work.team)),
  ].toSorted((one, other) =>
    (teamNames.get(one) ?? one).localeCompare(teamNames.get(other) ?? other)
  );
  const shown = works.filter(
    (each) => team === allTeams || each.evidence.work.team === team
  );
  const counted = shown.flatMap((each) =>
    each.hours === null
      ? []
      : [{ work: each.evidence.work.name, hours: each.hours }]
  );
  const inChart = counted.slice(0, mostBars);
  return (
    <PagePart
      action={
        teams.length > 1 ? (
          <Choice
            items={[
              { value: allTeams, label: "All teams" },
              ...teams.map((each) => ({
                value: each,
                label: teamNames.get(each) ?? each,
              })),
            ]}
            label="Team"
            onValueChange={setTeam}
            size="sm"
            style={styles.team}
            value={team}
          />
        ) : undefined
      }
      description="Combined weekly hours across all team members who perform each workflow, estimated from interview responses."
      id="by-work"
      title="By workflow"
    >
      <div {...stylex.props(styles.part)}>
        {counted.length < 2 ? null : (
          <ChartBarList
            aria-label="Weekly hours by workflow"
            config={{ hours: { label: "Hours per week" } }}
            data={inChart}
            nameKey="work"
            summary={`${inChart[0]?.work ?? ""} takes the most time at ${hoursLine(inChart[0]?.hours ?? 0)}.${counted.length > mostBars ? ` Showing the top ${mostBars} of ${counted.length} estimated workflows.` : ""}`}
            valueFormatter={hoursOf}
          />
        )}
        {shown.length === 0 ? (
          <EmptyPart>No mapped workflows in this team.</EmptyPart>
        ) : (
          <DataRows
            columns={columns}
            label="Weekly hours by workflow"
            link={rowLink}
            name={rowName}
            nameHead="Workflow"
            rowKey={rowKey}
            rows={shown.map((work) => ({
              work,
              team: teamNames.get(work.evidence.work.team) ?? "",
              clientId: admin.client.id,
            }))}
          />
        )}
      </div>
    </PagePart>
  );
};

/** An organization's hours: what is known of them, or why none are yet. */
export const Hours = () => {
  const { view } = useOrganization();
  if (view.unknown.works) {
    return (
      <EmptyPart>
        Time estimates are not available yet because this organization’s release
        does not map workflows from interviews.
      </EmptyPart>
    );
  }
  if (view.value.works.length === 0) {
    return <NoneYet />;
  }
  return (
    <div {...stylex.props(styles.parts)}>
      <Summary />
      <ByWork />
    </div>
  );
};
