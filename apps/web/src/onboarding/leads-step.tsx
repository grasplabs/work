import type { DirectorySuite } from "@grasp-os/shared/directory";
import { noTeamId, onboardingPeopleMax } from "@grasp-os/shared/onboarding";
import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Icon, SearchIcon, UserPlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useCoreAction } from "../core/use-core-action.ts";
import { formatList, formatNumber } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { face } from "../interview/face.stylex.ts";
import { WaitingNote } from "./company-step.tsx";
import {
  manyPeople,
  useBackToRow,
  useFocusedList,
  useOpenTeam,
} from "./open-team.ts";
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
import {
  PersonRows,
  RoundBox,
  rows,
  TeamRow,
  tickedOf,
} from "./people-rows.tsx";
import { CardStep, Under } from "./setup-card.tsx";
import { orgConfirmed, orgDraft } from "./setup-drafts.ts";
import { useInnerBack } from "./setup-frame.tsx";
import { refreshWhileBusy, suiteNames, useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";
import { teamTitle } from "./who-is-in.tsx";

// Who Stephen talks to (Ruben: no HR platform; the people come from the
// Microsoft or Google directory the company step connected). The teams it
// gave stand in one list: the admin takes a whole team out with its box,
// or opens it to take out a person and mark its leads, whom Stephen talks
// to first. In a larger company a search finds someone over every team.
// Someone missing, or no directory at all: they add people by address or
// with a staff list. Nothing goes to core until Continue, which confirms
// the organization as it stands (core checks it is the admin, and every
// address).

const styles = stylex.create({
  tools: {
    display: "grid",
    gap: space["1"],
    flexShrink: 0,
    paddingBlockEnd: space["1"],
  },
  // In line with the names under it: what stands at their end is the count.
  all: { flexGrow: 1, paddingInlineStart: "6px" },
  allCount: {
    paddingInlineEnd: "38px",
    color: face.soft,
    fontVariantNumeric: "tabular-nums",
  },
  search: { paddingInline: space["1"] },
  // The address searched for, not on the list: a row like a person's, offering to add them.
  missing: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minHeight: "48px",
    paddingInline: "14px 4px",
  },
});

/** Every team, or, searched or all in one team, the people themselves; and the way to everyone at once in a larger company. */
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
  const list = useBackToRow(cameFrom);
  const searching = query.trim() !== "";
  const shown = found(picks, query);
  const foundCount = shown.length;
  // One team alone has nothing to open: its people stand here, its leads as the list opened first,
  // so marking another moves no row.
  const alone = new Set(picks.people.map(({ team }) => team)).size === 1;
  const byPerson = searching || alone;
  // oxlint-disable-next-line react/hook-use-state -- as it was when the list opened, never set
  const [first] = useState(() => leadIdsOf(picks));
  // An address searched for that isn't on the list: offered to be added, right where it was looked for.
  const missing = unlisted(picks, query);
  const missingCount = missing.length;
  const teams = teamRowsOf(
    picks,
    shown,
    noTeamId,
    alone ? first : leadIdsOf(picks)
  ).map(({ team, people }) => ({
    team: { ...team, name: teamTitle(team, noTeam) },
    people,
  }));
  const placeOf = (id: string) =>
    Math.max(
      0,
      picks.teams.findIndex((team) => team.id === id)
    );
  const nameOf = new Map(teams.map(({ team }) => [team.id, team.name]));
  const taking = shown.filter((person) => takesPart(picks, person)).length;
  return (
    <div {...stylex.props(pane.sheet, pane.holds)}>
      {picks.people.length >= manyPeople ? (
        <div {...stylex.props(styles.tools)}>
          <div {...stylex.props(rows.row)}>
            <RoundBox
              label={searching ? t`Everyone found` : t`Everyone`}
              onTicked={(on) => {
                onPicks(
                  withTaking(picks, new Set(shown.map(({ id }) => id)), on)
                );
              }}
              place={0}
              ticked={tickedOf(taking, foundCount)}
            />
            <span {...stylex.props(styles.all)}>
              {searching
                ? plural(foundCount, {
                    0: "Nobody found by that name",
                    one: "# person found",
                    other: "# people found",
                  })
                : t`Everyone`}
            </span>
            {searching ? null : (
              <span {...stylex.props(styles.allCount)}>
                {taking === foundCount
                  ? foundCount
                  : t`${taking} of ${foundCount}`}
              </span>
            )}
          </div>
          <div {...stylex.props(styles.search)}>
            <InputGroup>
              <InputGroupAddon>
                <Icon icon={SearchIcon} />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={t`Search people`}
                onValueChange={setQuery}
                placeholder={t`Search by name, email or team`}
                type="search"
                value={query}
              />
              <InputGroupClear aria-label={t`Clear the search`} />
            </InputGroup>
          </div>
        </div>
      ) : null}
      <ul
        aria-label={t`People`}
        ref={list}
        {...stylex.props(
          pane.scrolls,
          (byPerson ? foundCount : teams.length) < 3 && pane.few
        )}
      >
        {missing.length === 0 ? null : (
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
            <Button
              onClick={() => {
                onAddTyped(query);
              }}
              size="sm"
              variant="outline"
            >
              {t`Add`}
            </Button>
          </li>
        )}
        {byPerson ? (
          <PersonRows
            onPicks={onPicks}
            people={teams.flatMap(({ people }) => people)}
            picks={picks}
            placeOf={placeOf}
            teamNameOf={(person) =>
              alone ? null : (nameOf.get(person.team) ?? null)
            }
          />
        ) : (
          teams.map(({ team, people }) => (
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

/** One team opened: everyone in it. */
const OpenTeam = ({
  team,
  picks,
  onPicks,
  focused,
}: {
  team: string;
  picks: Picks;
  onPicks: (picks: Picks) => void;
  /** Opened by a press: the keyboard goes on in the list. */
  focused: boolean;
}) => {
  const { t } = useLingui();
  const list = useFocusedList(focused);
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
  const place = Math.max(
    0,
    picks.teams.findIndex(({ id }) => id === team)
  );
  return (
    <div {...stylex.props(pane.sheet, pane.holds)}>
      <ul
        aria-label={t`People`}
        ref={list}
        tabIndex={-1}
        {...stylex.props(pane.scrolls, people.length < 3 && pane.few)}
      >
        <PersonRows
          onPicks={onPicks}
          people={people}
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
    return t`I don’t know anyone yet. Add the people I should interview, by email or with a staff list. Then mark who leads each team. I talk to them first, so they know about this before their team does.`;
  }
  if (suite !== null) {
    const signIn = suiteNames[suite];
    return t`I’ll interview everyone who is ticked here. They come from ${signIn}. Untick anyone who shouldn’t take part. Open a team to mark its lead with the star. I talk to the leads first, so they know about this before their team does.`;
  }
  return t`I’ll interview everyone who is ticked here. They come from your staff list. Untick anyone who shouldn’t take part. Open a team to mark its lead with the star. I talk to the leads first, so they know about this before their team does.`;
};

/** The line under the title: how many take part, and what a press here does, of everyone or in the team looked into (`team`). */
const useCountWords = (picks: Picks, team: string | null): string => {
  const { t } = useLingui();
  const { taking, leads } = countsOf(picks);
  if (team !== null) {
    const people = picks.people.filter((person) => person.team === team);
    const all = people.length;
    const inTeam = people.filter((person) => takesPart(picks, person)).length;
    const part =
      inTeam === all
        ? plural(all, {
            one: "# person takes part",
            other: "# people take part",
          })
        : plural(inTeam, {
            one: `# of ${all} takes part`,
            other: `# of ${all} take part`,
          });
    return `${part}. ${t`With the star you mark a team lead. I talk to them first.`}`;
  }
  const people = plural(taking, {
    one: "I’ll interview # person",
    other: "I’ll interview # people",
  });
  const first = plural(leads, { one: "# team lead", other: "# team leads" });
  const who = leads === 0 ? people : t`${people}, starting with ${first}`;
  return `${who}. ${t`Untick anyone who shouldn’t take part.`}`;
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

/** The step's way on: out of a team looked into, to adding people where there is nobody, or on with who takes part; and under it the lesser way. */
const LeadsWay = ({
  nobody,
  inTeam,
  busy,
  onAdd,
  onConfirm,
  onDone,
  onSkip,
}: {
  nobody: boolean;
  inTeam: boolean;
  busy: boolean;
  onAdd: () => void;
  onConfirm: () => void;
  onDone: () => void;
  onSkip: () => void;
}) => {
  const { t } = useLingui();
  if (inTeam) {
    return <Button onClick={onDone}>{t`Done`}</Button>;
  }
  return (
    <>
      <Button
        onClick={nobody ? onAdd : onConfirm}
        status={busy ? "loading" : "idle"}
      >
        {nobody ? t`Add people` : t`Continue`}
      </Button>
      <Under>
        <Button onClick={nobody ? onSkip : onAdd} size="sm" variant="link">
          {nobody ? t`Skip for now` : t`Add people`}
        </Button>
      </Under>
    </>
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
      body={
        nobody
          ? t`I don’t know anyone yet. Add the people I should interview.`
          : counts
      }
      end={
        <LeadsWay
          busy={busy || refreshing}
          inTeam={team !== undefined}
          nobody={nobody}
          onAdd={() => {
            setAdding(true);
          }}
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
        team === undefined ? t`Who shall I talk to?` : teamTitle(team, noTeam)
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
          onPicks={pick}
          picks={picks}
          team={shown}
        />
      )}
      <WaitingNote waiting={waiting} />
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
