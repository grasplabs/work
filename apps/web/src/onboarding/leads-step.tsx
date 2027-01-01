import type { DirectorySuite } from "@grasp-os/shared/directory";
import { noTeamId, onboardingPeopleMax } from "@grasp-os/shared/onboarding";
import type { RosterPerson, RosterTeam } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SearchIcon, UserPlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { formatList, formatNumber } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { WaitingNote } from "./company-step.tsx";
import { pane } from "./pane.ts";
import { PeopleAdd } from "./people-add.tsx";
import {
  countsOf,
  found,
  leadIdsOf,
  noPicks,
  takesPart,
  teamRowsOf,
  TooManyPeopleError,
  unlisted,
  withAdded,
  withTaking,
} from "./people-picks.ts";
import type { Picks } from "./people-picks.ts";
import { PersonRows, RoundBox, TeamRow, tickedOf } from "./people-rows.tsx";
import { CardStep } from "./setup-card.tsx";
import { orgConfirmed, orgDraft } from "./setup-drafts.ts";
import { useInnerBack } from "./setup-frame.tsx";
import { refreshWhileBusy, suiteNames, useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";

// Who Stephen talks to (Ruben: no HR platform; the people come from the
// Microsoft or Google directory the company step connected). The teams it
// gave stand in one list: the admin takes a whole team out with its box,
// or opens it to take out a person and mark its leads, whom Stephen talks
// to first. In a larger company a search finds someone over every team.
// Someone missing, or no directory at all: they add people by address or
// with a staff list. Nothing goes to core until Continue, which confirms
// the organization as it stands (core checks it is the admin, and every
// address).

/** From this many people on, there is a search and a box for everyone at once. */
const manyPeople = 30;

const styles = stylex.create({
  // The list takes the room the step leaves it (CardStep's `fills`), so it alone scrolls:
  // everything between the step and the list may be as short as that leaves it.
  sheet: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 1,
    minHeight: 0,
    padding: "6px",
  },
  still: { display: "grid", flexShrink: 0 },
  tools: {
    display: "grid",
    gap: space["1"],
    flexShrink: 0,
    padding: "6px 6px 0",
  },
  all: { display: "flex", alignItems: "center", gap: space["1"] },
  // It holds what is laid out absolutely in its rows, so they scroll with it and end where it ends.
  list: {
    position: "relative",
    display: "grid",
    alignContent: "start",
    gap: "2px",
    flexShrink: 1,
    minHeight: "8rem",
    margin: 0,
    padding: 0,
    listStyle: "none",
    overflowY: "auto",
    overscrollBehavior: "contain",
    borderRadius: "24px",
  },
  few: { minHeight: 0 },
  // The address searched for, not on the list: a row like a person's, offering to add them.
  missing: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minHeight: "56px",
    paddingInline: "16px 8px",
  },
});

/** What a team is called; `noTeam` for the people a list gave none. */
const titleOf = (team: RosterTeam, noTeam: string): string =>
  team.id === noTeamId ? noTeam : team.name;

/** Search and the box for everyone in the shown list, from `manyPeople` on. */
const RosterTools = ({
  query,
  onQuery,
  searching,
  picks,
  shown,
  place,
  onPicks,
}: {
  query: string;
  onQuery: (next: string) => void;
  searching: boolean;
  picks: Picks;
  shown: readonly RosterPerson[];
  place: number;
  onPicks: (picks: Picks) => void;
}) => {
  const { t } = useLingui();
  const foundCount = shown.length;
  const taking = shown.filter((person) => takesPart(picks, person)).length;
  return (
    <div {...stylex.props(styles.tools)}>
      <InputGroup>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Search people`}
          onValueChange={onQuery}
          placeholder={t`Search by name, email or team`}
          type="search"
          value={query}
        />
        <InputGroupClear aria-label={t`Clear the search`} />
      </InputGroup>
      <div {...stylex.props(styles.all)}>
        <RoundBox
          label={searching ? t`Everyone found` : t`Everyone`}
          onTicked={(on) => {
            onPicks(withTaking(picks, new Set(shown.map(({ id }) => id)), on));
          }}
          place={place}
          ticked={tickedOf(taking, foundCount)}
        />
        <Text as="span" color="muted" size="sm">
          {searching
            ? plural(foundCount, {
                0: "Nobody found by that name",
                one: "# person found",
                other: "# people found",
              })
            : t`Everyone`}
        </Text>
      </div>
    </div>
  );
};

/** An address searched for that isn't on the list yet, offered to be added right there. */
const MissingRow = ({
  missing,
  onAdd,
}: {
  missing: readonly { email: string }[];
  onAdd: () => void;
}) => {
  const { t } = useLingui();
  const missingCount = missing.length;
  if (missingCount === 0) {
    return null;
  }
  return (
    <li {...stylex.props(styles.missing)}>
      <Icon icon={UserPlusIcon} />
      <span {...stylex.props(pane.words, pane.grow)}>
        <span {...stylex.props(pane.cut)}>
          {formatList(missing.map(({ email }) => email))}
        </span>
        <span {...stylex.props(pane.small)}>
          {plural(missingCount, {
            one: "Not on the list yet",
            other: "# addresses not on the list yet",
          })}
        </span>
      </span>
      <Button onClick={onAdd} size="sm" variant="outline">
        {t`Add`}
      </Button>
    </li>
  );
};

/** Every team, or, searched, whoever was found; and the way to everyone at once in a larger company. */
const Teams = ({
  picks,
  onPicks,
  noTeam,
  onOpen,
  cameFrom,
  onAddTyped,
}: {
  picks: Picks;
  onPicks: (picks: Picks) => void;
  noTeam: string;
  onOpen: (team: string) => void;
  /** The team closed just now, whose row the keyboard goes on from. */
  cameFrom: string | null;
  /** Adds the addresses searched for that aren't on the list, picking their team. */
  onAddTyped: (text: string) => void;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (cameFrom !== null) {
      list.current
        ?.querySelector<HTMLElement>(`[data-team="${CSS.escape(cameFrom)}"]`)
        ?.focus();
    }
  }, [cameFrom]);
  const searching = query.trim() !== "";
  const shown = found(picks, query);
  // An address searched for that isn't on the list: offered to be added, right where it was looked for.
  const missing = unlisted(picks, query);
  const rows = teamRowsOf(picks, shown, noTeamId, leadIdsOf(picks)).map(
    ({ team, people }) => ({
      team: { ...team, name: titleOf(team, noTeam) },
      people,
    })
  );
  const placeOf = (id: string) =>
    Math.max(
      0,
      picks.teams.findIndex((team) => team.id === id)
    );
  const nameOf = new Map(rows.map(({ team }) => [team.id, team.name]));
  return (
    <div {...stylex.props(pane.sheet, styles.sheet)}>
      {picks.people.length >= manyPeople ? (
        <RosterTools
          onPicks={onPicks}
          onQuery={setQuery}
          picks={picks}
          place={0}
          query={query}
          searching={searching}
          shown={shown}
        />
      ) : null}
      <ul
        aria-label={t`People`}
        ref={list}
        {...stylex.props(styles.list, rows.length < 3 && styles.few)}
      >
        <MissingRow
          missing={missing}
          onAdd={() => {
            onAddTyped(query);
          }}
        />
        {searching ? (
          <PersonRows
            onPicks={onPicks}
            people={rows.flatMap(({ people }) => people)}
            picks={picks}
            placeOf={placeOf}
            teamNameOf={(person) => nameOf.get(person.team) ?? null}
          />
        ) : (
          rows.map(({ team, people }) => (
            <TeamRow
              key={team.id}
              onOpen={() => {
                onOpen(team.id);
              }}
              onPicks={onPicks}
              people={people}
              picks={picks}
              place={placeOf(team.id)}
              team={team}
            />
          ))
        )}
      </ul>
    </div>
  );
};

/** One team opened (or the only populated team): everyone in it, with search and Everyone from `manyPeople` on. */
const OpenTeam = ({
  team,
  picks,
  onPicks,
  focused,
  onAddTyped,
}: {
  team: string;
  picks: Picks;
  onPicks: (picks: Picks) => void;
  /** Opened by a press: the keyboard goes on in the list. */
  focused: boolean;
  /** Adds the addresses searched for that aren't on the list, picking their team. */
  onAddTyped: (text: string) => void;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (focused) {
      list.current?.focus({ preventScroll: true });
    }
  }, [focused]);
  // The leads as it was opened stand first; marking another moves no row, so its star plays where it was pressed.
  // oxlint-disable-next-line react/hook-use-state -- as it was when the team was opened, never set
  const [first] = useState(() => leadIdsOf(picks));
  const people =
    teamRowsOf(
      picks,
      picks.people.filter((person) => person.team === team),
      noTeamId,
      first
    )[0]?.people ?? [];
  const searching = query.trim() !== "";
  const shown = searching
    ? found({ teams: picks.teams, people }, query)
    : people;
  const missing = unlisted(picks, query);
  const place = Math.max(
    0,
    picks.teams.findIndex(({ id }) => id === team)
  );
  return (
    <div {...stylex.props(pane.sheet, styles.sheet)}>
      {people.length >= manyPeople ? (
        <RosterTools
          onPicks={onPicks}
          onQuery={setQuery}
          picks={picks}
          place={place}
          query={query}
          searching={searching}
          shown={shown}
        />
      ) : null}
      <ul
        aria-label={t`People`}
        ref={list}
        tabIndex={-1}
        {...stylex.props(styles.list, shown.length < 3 && styles.few)}
      >
        <MissingRow
          missing={missing}
          onAdd={() => {
            onAddTyped(query);
          }}
        />
        <PersonRows
          onPicks={onPicks}
          people={shown}
          picks={picks}
          placeOf={() => place}
          teamNameOf={() => null}
        />
      </ul>
    </div>
  );
};

/** What Stephen says as the step arrives, by where the people came from. */
const useSpoken = (nobody: boolean, suite: DirectorySuite | null): string => {
  const { t } = useLingui();
  if (nobody) {
    return t`Now for the people I’ll be talking to. I don’t have anyone yet, so add them here by email, or drop in a staff list if you have one. Then mark who leads each team. I always start with the leads, so they hear about this before their team does.`;
  }
  if (suite !== null) {
    const signIn = suiteNames[suite];
    return t`Now let’s decide who I’ll be talking to. Everyone from ${signIn} is already here—just untick anyone who shouldn’t be included, and mark each team’s leads, as many as it has. I always speak with leads first so they know what’s coming before their team does. Missing someone? Add them by email.`;
  }
  return t`Now for the people I’ll be talking to. Everyone from your staff list is already here. Untick anyone who shouldn’t take part, and mark who leads each team. I always start with the leads, so they hear about this before their team does. Someone missing? Add them by email.`;
};

/** How many take part and how many lead: of everyone, or in the team looked into (`team`). */
const useCountWords = (picks: Picks, team: string | null): string => {
  const { t } = useLingui();
  const { taking, leads } = countsOf(picks);
  if (team !== null) {
    const people = picks.people.filter((person) => person.team === team);
    const all = people.length;
    const inTeam = people.filter((person) => takesPart(picks, person)).length;
    return inTeam === all
      ? plural(all, {
          one: "# person takes part",
          other: "# people take part",
        })
      : plural(all, {
          one: `${inTeam} of # person takes part`,
          other: `${inTeam} of # people take part`,
        });
  }
  const people = plural(taking, { one: "# person", other: "# people" });
  const first = plural(leads, { one: "# team lead", other: "# team leads" });
  return leads === 0 ? people : t`${people}, starting with ${first}`;
};

/** What Stephen says of who he'll talk to, as the next step arrives. */
// Only what the screen doesn't say (Ruben: no fluff): who was added or left out shows in the list,
// so he says nothing of it; that he talks to a lead first, he does.
const leadsLeft = {
  leads: msg`Good, I’ll start with the leads you selected.`,
  nobody: msg`Nobody on the list yet, that’s fine. We’ll add them together later.`,
};

/** What Stephen answers as a lead is marked. */
const leadAnswer = msg`Got it, I’ll start with them.`;

/** The step's way on: out of a team looked into, past a step with nobody on it, or on with who takes part. */
const LeadsWay = ({
  nobody,
  inTeam,
  busy,
  onConfirm,
  onDone,
  onSkip,
}: {
  nobody: boolean;
  inTeam: boolean;
  busy: boolean;
  onConfirm: () => void;
  onDone: () => void;
  onSkip: () => void;
}) => {
  const { t } = useLingui();
  if (nobody) {
    return (
      <Button onClick={onSkip} size="lg" variant="outline">
        {t`Skip for now`}
      </Button>
    );
  }
  if (inTeam) {
    return <Button onClick={onDone} size="lg">{t`Done`}</Button>;
  }
  return (
    <Button onClick={onConfirm} size="lg" status={busy ? "loading" : "idle"}>
      {t`Continue`}
    </Button>
  );
};

/** What he says and answers as the list is gone through, and as the step is left. */
const useLeadWords = (picks: Picks): ((next: Picks) => void) => {
  const { leads: marked } = countsOf(picks);
  const answer = useAnswer([leadAnswer]);
  let left: MessageDescriptor | null = null;
  if (picks.people.length === 0) {
    left = leadsLeft.nobody;
  } else if (marked > 0) {
    left = leadsLeft.leads;
  }
  useLeaving(left);
  return (next) => {
    const now = countsOf(next);
    if (now.leads > marked) {
      answer(leadAnswer);
    } else if (now.leads < marked) {
      // A lead unmarked before he answered: nothing to answer.
      answer(null);
    }
  };
};

/** The team looked into (`team`), the one whose people show (with one team alone, that one's at once), and the one closed last. */
const useOpenTeam = (picks: Picks) => {
  const [opened, setOpened] = useState<string | null>(null);
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  const withPeople = picks.teams.filter(({ id }) =>
    picks.people.some((person) => person.team === id)
  );
  const only = withPeople.length === 1 ? (withPeople[0]?.id ?? null) : null;
  const team = withPeople.find(({ id }) => id === opened);
  return {
    team,
    shown: team?.id ?? only,
    cameFrom,
    open: setOpened,
    close: () => {
      setCameFrom(opened);
      setOpened(null);
    },
  };
};

export const LeadsStep = ({ data, onward }: StepProps) => {
  const { t } = useLingui();
  const { run, busy, failure } = useCoreAction();
  const refresh = useRefresh();
  const { roster, waiting } = data.view;
  const from = JSON.stringify(roster);
  // Changed and not confirmed yet, it is as they left it.
  const [picks, setPicks] = useState<Picks>(
    () => orgDraft.of(from) ?? roster ?? noPicks
  );
  const [adding, setAdding] = useState(false);
  // The addresses a search offered to add, and a fresh dialog for each such offer.
  const [searched, setSearched] = useState("");
  const [addKey, setAddKey] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const noTeam = t({
    message: "Other",
    context: "the team for people a staff list gives no team",
  });
  const directory =
    data.directory?.status === "active" ? data.directory.suite : null;
  // By what core has, not by what the admin changes here: Stephen says the step once, as it arrives.
  const spoken = useSpoken(roster === null, directory);
  const change = (next: Picks) => {
    setProblem(null);
    if (next.people.length > 0) {
      orgDraft.keep(from, next);
    }
    setPicks(next);
  };
  const { taking } = countsOf(picks);
  const answers = useLeadWords(picks);
  // A lead marked, or someone left out, as they do it in the list.
  const pick = (next: Picks) => {
    answers(next);
    change(next);
  };
  const confirm = async () => {
    if (busy || refreshing) {
      return;
    }
    if (taking === 0) {
      setProblem(
        t`Tick at least one person to take part, or skip this for now.`
      );
      return;
    }
    // Confirmed as it stands before, on this page, its teams not erased from
    // the Brain since: nothing to send again.
    if (
      JSON.stringify(picks) === from &&
      orgConfirmed.of(from) === true &&
      data.view.teamsInBrain === "in"
    ) {
      await onward();
      return;
    }
    const kept = await run(
      async (session) => await session.onboarding.confirmRoster(picks)
    );
    if (kept !== undefined) {
      orgConfirmed.keep(JSON.stringify(kept.roster), true);
      await refreshWhileBusy(refresh, setRefreshing);
      await onward();
    }
  };
  const nobody = picks.people.length === 0;
  const { team, shown, cameFrom, open, close } = useOpenTeam(picks);
  useInnerBack(team === undefined ? null : close);
  const counts = useCountWords(picks, team?.id ?? null);
  return (
    <CardStep
      body={nobody ? t`Add your people first.` : counts}
      end={
        <LeadsWay
          busy={busy || refreshing}
          inTeam={team !== undefined}
          nobody={nobody}
          onConfirm={() => {
            void confirm();
          }}
          onDone={close}
          onSkip={() => {
            void onward();
          }}
        />
      }
      fills
      spoken={spoken}
      title={
        team === undefined ? t`Who shall I talk to?` : titleOf(team, noTeam)
      }
    >
      {nobody || shown !== null ? null : (
        <Teams
          cameFrom={cameFrom}
          noTeam={noTeam}
          onAddTyped={(text) => {
            setSearched(text);
            setAddKey(addKey + 1);
            setAdding(true);
          }}
          onOpen={open}
          onPicks={pick}
          picks={picks}
        />
      )}
      {shown === null ? null : (
        <OpenTeam
          focused={team !== undefined}
          key={shown}
          onAddTyped={(text) => {
            setSearched(text);
            setAddKey(addKey + 1);
            setAdding(true);
          }}
          onPicks={pick}
          picks={picks}
          team={shown}
        />
      )}
      <div {...stylex.props(styles.still)}>
        {team === undefined ? (
          <span {...stylex.props(nobody ? pane.start : pane.aside)}>
            <Button
              onClick={() => {
                setAdding(true);
              }}
              size={nobody ? "default" : "sm"}
              variant={nobody ? "default" : "link"}
            >
              <Icon icon={UserPlusIcon} />
              {t`Add people`}
            </Button>
          </span>
        ) : null}
        <WaitingNote waiting={waiting} />
      </div>
      <PeopleAdd
        key={addKey}
        noTeam={noTeam}
        text={searched}
        onAdd={(typed, to) => {
          try {
            change(withAdded(picks, typed, to).picks);
            return true;
          } catch (error) {
            if (error instanceof TooManyPeopleError) {
              const most = formatNumber(onboardingPeopleMax);
              setProblem(t`That’s more people than I can take: up to ${most}.`);
              return false;
            }
            throw error;
          }
        }}
        onList={(next) => {
          change(next);
        }}
        onOpenChange={setAdding}
        open={adding}
        picks={picks}
      />
      <TopError>{problem ?? failure}</TopError>
    </CardStep>
  );
};
