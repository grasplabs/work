import type { Public as Teammate } from "@grasp-os/shared/teammates";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useOpensChat } from "../chat/chat-soul.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { folded } from "../plain-letters.ts";
import { GetSoul } from "./get-soul.tsx";
import { useRoleWords } from "./jobs.ts";
import { look } from "./look-styles.ts";
import type { Mood } from "./look.ts";
import { NotAll } from "./parts.tsx";
import { QuietRow, QuietRows, QuietSection, SeeAll } from "./quiet-rows.tsx";
import { ReadySection } from "./ready-page.tsx";
import type { Ready } from "./ready.ts";
import { FEW, SoulCards, toMeet } from "./soul-cards.tsx";

// The company's Souls: a few to meet, a few ready-made ones to take, then some
// of each team's, or all of one team's, or those a search finds. Each leads to
// its page, and one its owner shared can be got.

const styles = stylex.create({
  parts: { gap: "2.75rem", paddingBlockStart: "0.5rem" },
});

/** What a search found: the company's as `rows`, and the ready-made ones. */
const Found = ({
  rows,
  ready,
  searched,
  whole,
}: {
  /** None where it found none of the company's. */
  rows: ReactNode;
  ready: readonly Ready[] | undefined;
  /** So many of the company's were looked through, and whether they are all. */
  searched: number;
  whole: boolean;
}) => {
  const none = rows === null && (ready === undefined || ready.length === 0);
  return (
    <>
      {none && (whole || searched > 0) ? (
        <Text as="p" color="muted" size="sm">
          {whole ? (
            <Trans>No Soul fits. Try other words.</Trans>
          ) : (
            <Trans>None of these fits. Show more to look further.</Trans>
          )}
        </Text>
      ) : null}
      {rows}
      {none || whole || searched === 0 ? null : <NotAll count={searched} />}
      <ReadySection ready={ready} whole />
    </>
  );
};

/** What it does, in its owner's words where it is shared. */
const aboutOf = ({ shared, role }: Teammate): string =>
  shared?.description ?? role;

/** The teams each person is in, by their ID. */
export type Teams = ReadonlyMap<string, readonly string[]>;

const EVERY = "every";
/** So many of a team's are shown beside the other teams'. */
const SOME = 4;

/**
 * The teams whose people have a Soul, the most Souls first, each with how
 * many; none where they would tell nothing apart.
 */
const teamsWith = (
  souls: readonly Teammate[],
  teamsOf: (soul: Teammate) => readonly string[]
) => {
  const counts = new Map<string, number>();
  for (const soul of souls) {
    for (const team of new Set(teamsOf(soul))) {
      counts.set(team, (counts.get(team) ?? 0) + 1);
    }
  }
  const teams = [...counts].map(([name, count]) => ({ name, count }));
  return teams.some(({ count }) => count < souls.length)
    ? teams.toSorted(
        (a, b) => b.count - a.count || a.name.localeCompare(b.name)
      )
    : [];
};

/** One of them: a press opens its chat, and it can be got where it is shared. */
export const CompanySoul = ({
  teammate,
  meta,
  mood,
  canGet,
}: {
  teammate: Teammate;
  meta?: string;
  mood: Mood;
  canGet: boolean;
}) => {
  const { teammateId, name, shared } = teammate;
  const opens = useOpensChat();
  const roleWords = useRoleWords();
  return (
    <QuietRow
      action={
        canGet && shared !== null ? (
          <GetSoul blueprint={shared.id} name={name} place="row" />
        ) : undefined
      }
      meta={meta}
      mood={mood}
      name={name}
      onOpen={opens(teammate)}
      roomy
      soul={teammate}
      to={{ to: "/souls", search: { item: teammateId } }}
      words={roleWords(aboutOf(teammate))}
    />
  );
};

export const Company = ({
  teammates,
  ready,
  whole,
  more,
  canGet,
  sought,
  you,
  moodOf,
  teams,
  team,
  onTeam,
}: {
  teammates: readonly Teammate[];
  /** The ready-made ones the person can take; undefined where it isn't known which they have. */
  ready: readonly Ready[] | undefined;
  /** They are all of them: only then are they counted, and does finding none mean there is none. */
  whole: boolean;
  /** The way to the next page of them. */
  more: ReactNode;
  /** The person may have Souls of their own. */
  canGet: boolean;
  sought: string;
  you: string;
  moodOf: (teammate: Teammate) => Mood;
  teams: Teams;
  /** Only the Souls of this team's people are listed. */
  team: string | undefined;
  onTeam: (team: string | undefined) => void;
}) => {
  const { t } = useLingui();
  const words = folded(sought.trim());
  const whose = ({ ownerName }: Teammate) => ownerName ?? t`No owner`;
  const teamsOf = ({ ownerId }: Teammate) =>
    ownerId === null ? [] : (teams.get(ownerId) ?? []);
  const rowsOf = (souls: readonly Teammate[]) => (
    <QuietRows>
      {souls.map((teammate) => (
        <CompanySoul
          canGet={canGet && teammate.ownerId !== you}
          key={teammate.teammateId}
          // One with no owner is paused until it has one: that is what to know.
          meta={
            teammate.state === "paused" && teammate.ownerId !== null
              ? t`Paused`
              : whose(teammate)
          }
          mood={moodOf(teammate)}
          teammate={teammate}
        />
      ))}
    </QuietRows>
  );
  const met = toMeet(teammates, you);
  const filters = teamsWith(teammates, teamsOf);
  // One that has no Soul here any more filters nothing.
  const chosen = filters.find(({ name }) => name === team)?.name;
  const of = (name: string) =>
    teammates.filter((each) => teamsOf(each).includes(name));
  const pool = chosen === undefined ? teammates : of(chosen);
  const found = pool.filter((teammate) =>
    folded(
      [teammate.name, teammate.role, aboutOf(teammate), whose(teammate)].join(
        " "
      )
    ).includes(words)
  );
  const rest = teammates.filter((each) => teamsOf(each).length === 0);
  const counted = (souls: readonly Teammate[]) =>
    whole ? souls.length : undefined;
  // A ready-made one is in no team.
  const offered = chosen === undefined ? ready : [];
  let shown: ReactNode;
  if (words !== "") {
    shown = (
      <Found
        ready={offered?.filter(({ name, role, about }) =>
          folded(`${name} ${role} ${about}`).includes(words)
        )}
        rows={found.length === 0 ? null : rowsOf(found)}
        searched={teammates.length}
        whole={whole}
      />
    );
  } else if (teammates.length === 0) {
    shown = (
      <>
        {whole ? (
          <Text as="p" color="muted" size="sm">
            <Trans>Nobody here has a Soul yet.</Trans>
          </Text>
        ) : null}
        <ReadySection ready={offered} />
      </>
    );
  } else if (chosen === undefined) {
    shown = (
      <>
        {met.length >= FEW ? (
          <SoulCards canGet={canGet} teammates={met} />
        ) : null}
        <ReadySection ready={offered} />
        {filters.length === 0 ? (
          <QuietSection count={counted(teammates)} name={t`All Souls`}>
            {rowsOf(teammates)}
          </QuietSection>
        ) : (
          filters.map(({ name, count }) => (
            <QuietSection
              count={counted(of(name))}
              end={
                count > SOME ? (
                  <SeeAll
                    of={name}
                    to={{
                      to: "/souls",
                      search: { view: "company", team: name },
                    }}
                  />
                ) : undefined
              }
              key={name}
              name={name}
            >
              {rowsOf(of(name).slice(0, SOME))}
            </QuietSection>
          ))
        )}
        {filters.length > 0 && rest.length > 0 ? (
          <QuietSection count={counted(rest)} name={t`Without a team`}>
            {rowsOf(rest)}
          </QuietSection>
        ) : null}
      </>
    );
  } else {
    shown = (
      <QuietSection count={counted(of(chosen))} name={chosen}>
        {rowsOf(of(chosen))}
      </QuietSection>
    );
  }
  const parts = (
    <div {...stylex.props(look.stack, styles.parts)}>
      {shown}
      {more}
    </div>
  );
  return filters.length === 0 ? (
    parts
  ) : (
    <PillTabs
      label={t`Teams`}
      onChange={(value) => {
        onTeam(filters.find(({ name }) => `team ${name}` === value)?.name);
      }}
      tabs={[
        {
          value: EVERY,
          label: t({ message: "All", context: "every team's Souls" }),
        },
        ...filters.map(({ name }) => ({ value: `team ${name}`, label: name })),
      ]}
      value={chosen === undefined ? EVERY : `team ${chosen}`}
    >
      {parts}
    </PillTabs>
  );
};

/** Others to look at, under a Soul's own page. */
export const MoreSouls = ({
  name,
  souls,
  whose,
  canGet,
}: {
  name: string;
  souls: readonly Teammate[];
  /** They are several people's, so each says whose it is. */
  whose: boolean;
  canGet: boolean;
}) => {
  const { t } = useLingui();
  return (
    <QuietSection
      end={<SeeAll to={{ to: "/souls", search: { view: "company" } }} />}
      name={name}
    >
      <QuietRows>
        {souls.map((teammate) => (
          <CompanySoul
            canGet={canGet}
            key={teammate.teammateId}
            {...(whose ? { meta: teammate.ownerName ?? t`No owner` } : {})}
            mood="watching"
            teammate={teammate}
          />
        ))}
      </QuietRows>
    </QuietSection>
  );
};
