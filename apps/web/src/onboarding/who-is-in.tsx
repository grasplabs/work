import { leadsOfTeam, noTeamId } from "@grasp-os/shared/onboarding";
import type { Roster } from "@grasp-os/shared/onboarding";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { LeadStar } from "./lead-star.tsx";
import { useBackToRow, useFocusedList } from "./open-team.ts";
import { pane } from "./pane.ts";
import { teamRowsOf } from "./people-picks.ts";
import {
  AboutPerson,
  Capped,
  ledByNames,
  rows,
  TeamLine,
} from "./people-rows.tsx";

// Who Grasp has, on the company step: every team with how many are in it
// and who leads it, and behind a press the people themselves. Only to look
// at: who takes part is chosen on the leads step.

/** What a team is called; `noTeam` for the people a list gave none. */
export const teamTitle = (
  team: { id: string; name: string },
  noTeam: string
): string => (team.id === noTeamId ? noTeam : team.name);

/** Every team, largest first. Without `onOpen`, as while the list is still coming in, a row opens nothing. */
export const TeamsIn = ({
  roster,
  noTeam,
  cameFrom,
  onOpen,
}: {
  roster: Roster;
  noTeam: string;
  /** The team closed just now, whose row the keyboard goes on from. */
  cameFrom: string | null;
  onOpen?: ((team: string) => void) | undefined;
}) => {
  const { t } = useLingui();
  const list = useBackToRow(cameFrom);
  return (
    <div {...stylex.props(pane.sheet, pane.holds)}>
      <ul
        aria-label={t`Teams`}
        ref={list}
        {...stylex.props(pane.scrolls, roster.teams.length < 3 && pane.few)}
      >
        {teamRowsOf(roster, roster.people, noTeamId).map(({ team, people }) => (
          <li key={team.id} {...stylex.props(rows.row)}>
            <TeamLine
              count={people.length}
              id={team.id}
              name={teamTitle(team, noTeam)}
              onOpen={
                onOpen === undefined
                  ? undefined
                  : () => {
                      onOpen(team.id);
                    }
              }
              under={ledByNames(team, people)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
};

/** One team opened: who is in it, its leads first. */
export const TeamIn = ({
  roster,
  team,
  focused,
}: {
  roster: Roster;
  team: string;
  /** Opened by a press: the keyboard goes on in the list. */
  focused: boolean;
}) => {
  const { t } = useLingui();
  const list = useFocusedList(focused);
  const people =
    teamRowsOf(
      roster,
      roster.people.filter((person) => person.team === team),
      noTeamId
    )[0]?.people ?? [];
  const led = new Set(
    roster.teams.filter(({ id }) => id === team).flatMap(leadsOfTeam)
  );
  return (
    <div {...stylex.props(pane.sheet, pane.holds)}>
      <ul
        aria-label={t`People`}
        ref={list}
        tabIndex={-1}
        {...stylex.props(pane.scrolls, people.length < 3 && pane.few)}
      >
        <Capped items={people}>
          {(person) => (
            <li key={person.id} {...stylex.props(rows.row, rows.plain)}>
              <span {...stylex.props(pane.words, pane.grow)}>
                <span {...stylex.props(pane.cut)}>
                  {person.name === "" ? t`Erased` : person.name}
                </span>
                <AboutPerson person={person} />
              </span>
              {led.has(person.id) ? (
                <span {...stylex.props(rows.lead)}>
                  <LeadStar on />
                  {t`Team lead`}
                </span>
              ) : null}
            </li>
          )}
        </Capped>
      </ul>
    </div>
  );
};
