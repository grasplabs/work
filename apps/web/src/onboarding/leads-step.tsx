import {
  leadsOfTeam,
  noTeamId,
  onboardingPeopleMax,
} from "@grasp-os/shared/onboarding";
import type { RosterPerson, RosterTeam } from "@grasp-os/shared/onboarding";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import type { CheckedState } from "@grasp-os/ui/components/checkbox";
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
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Icon,
  SearchIcon,
  UserPlusIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList, formatNumber } from "../format.ts";
import { TopError } from "../frame/top-error.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { CalmStep } from "./calm-frame.tsx";
import { WaitingNote } from "./company-step.tsx";
import { LeadStar } from "./lead-star.tsx";
import { PeopleAdd } from "./people-add.tsx";
import { personRowMarker } from "./people-list.stylex.ts";
import {
  countsOf,
  found,
  leadIdsOf,
  leads,
  noPicks,
  takesPart,
  teamRowsOf,
  TooManyPeopleError,
  unlisted,
  withAdded,
  withLead,
  withTaking,
} from "./people-picks.ts";
import type { Picks } from "./people-picks.ts";
import { refreshWhileBusy, suiteNames, useRefresh } from "./step-parts.ts";
import type { StepProps } from "./step-parts.ts";
import { useAnswer, useLeaving } from "./step-voice.tsx";
import { orgConfirmed, orgDraft } from "./visit.ts";

// Who Stephen talks to (Ruben: no HR platform; the people come from the
// Microsoft or Google directory the company step connected). Everyone it
// gave is on one list, by team: the admin unticks who doesn't take part,
// a whole team at once if they like, and marks each team's leads, whom
// Stephen talks to first. Someone missing, or no directory at all: they
// add people by address or with a staff list. Nothing goes to core until
// Continue, which confirms the organization as it stands (core checks it
// is the admin, and every address).

/** More people than this, and each team opens on its own press. */
const openUpTo = 30;
/** The most rows one team shows before a press shows the rest. */
const rowsShown = 150;

// The list takes the room the step leaves it (CalmStep's `fills`), so it alone scrolls: everything
// between the step and the list may be as short as that leaves it.
const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space[4],
    minHeight: 0,
  },
  card: { minHeight: 0 },
  // The card's one child: the toolbar as tall as it is, the list what is left.
  inside: { display: "flex", flexDirection: "column", minHeight: 0 },
  toolbar: {
    display: "grid",
    gap: space[3],
    padding: space[3],
  },
  // Everyone at once, and how many take part.
  all: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    paddingInline: space[1],
  },
  // It holds what is laid out absolutely in its rows (each checkbox's hidden input), so they scroll
  // with it and end where it ends; placed by the room around, the rows far down stretched it.
  list: {
    position: "relative",
    margin: 0,
    padding: 0,
    listStyle: "none",
    maxHeight: "32rem",
    overflowY: "auto",
    scrollbarWidth: "thin",
  },
  team: {
    position: "sticky",
    insetBlockStart: 0,
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space[3],
    minHeight: "2.75rem",
    paddingInline: space[4],
    backgroundColor: colors.muted,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  teamName: { flexGrow: 1, minWidth: 0 },
  // A team's name is the press that opens it: no box drawn round it.
  opener: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    flexGrow: 1,
    minWidth: 0,
    padding: 0,
    border: "none",
    background: "none",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outline: { ":focus-visible": "none" },
    textDecorationLine: { default: "none", ":focus-visible": "underline" },
  },
  person: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    minHeight: "3.25rem",
    paddingInline: space[4],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // The whole row ticks the box: the name, the job, the space between.
  pick: {
    display: "flex",
    alignItems: "center",
    gap: space[3],
    flexGrow: 1,
    minWidth: 0,
    cursor: "pointer",
  },
  words: { display: "grid", minWidth: 0 },
  grow: { flexGrow: 1 },
  out: { opacity: 0.55 },
  // A lead's mark always shows in full; anyone else's rests quieter, so the list stays calm, and
  // comes up to full as its row is pointed at or in focus. Never hidden: a team with no lead yet
  // still shows where to mark one, with a pointer that hovers and without.
  lead: {
    opacity: {
      default: 0.6,
      [stylex.when.ancestor(":hover", personRowMarker)]: 1,
      [stylex.when.ancestor(":focus-within", personRowMarker)]: 1,
    },
    transitionProperty: { default: "opacity", [media.reducedMotion]: "none" },
    transitionDuration: "200ms",
    transitionTimingFunction: "cubic-bezier(0.32, 0.72, 0, 1)",
  },
  leadOn: { opacity: 1 },
  more: { display: "flex", justifyContent: "center", padding: space[3] },
  // The address searched for, not on the list: a row like a person's, offering to add them.
  missingIcon: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarSm,
    height: size.avatarSm,
    // Under the avatars: past where a person's box stands, and the gap after it.
    marginInlineStart: `calc(${size.checkboxBox} + ${space[3]})`,
    borderRadius: "50%",
    color: colors.mutedForeground,
    backgroundColor: colors.muted,
  },
});

/** One person: ticked to take part, and marked as their team's lead. */
const PersonRow = ({
  person,
  taking,
  lead,
  teamName,
  onTaking,
  onLead,
}: {
  person: RosterPerson;
  taking: boolean;
  lead: boolean;
  /** Their team, while the list is searched and no longer by team. */
  teamName: string | null;
  onTaking: (on: boolean) => void;
  onLead: (on: boolean) => void;
}) => {
  const { t } = useLingui();
  const name = person.name === "" ? t`Erased` : person.name;
  const about = [person.title || person.email, teamName]
    .filter(Boolean)
    .join(" · ");
  return (
    <li {...stylex.props(personRowMarker, styles.person)}>
      <label {...stylex.props(styles.pick, !taking && styles.out)}>
        <Checkbox
          checked={taking}
          onCheckedChange={(on) => {
            onTaking(on === true);
          }}
        />
        <Avatar decorative name={name} size="sm">
          <AvatarFallback />
        </Avatar>
        <span {...stylex.props(styles.words)}>
          <Text as="span" color="default" truncate>
            {name}
          </Text>
          {about === "" ? null : (
            <Text as="span" color="muted" size="sm" truncate>
              {about}
            </Text>
          )}
        </span>
      </label>
      <span {...stylex.props(styles.lead, lead && styles.leadOn)}>
        <Toggle
          aria-label={t`${name} leads the team`}
          onPressedChange={onLead}
          pressed={lead}
          size="xs"
          variant="outline"
        >
          <LeadStar on={lead} />
          {t`Lead`}
        </Toggle>
      </span>
    </li>
  );
};

/** A team's box: ticked when everyone in it takes part, a dash when some do. */
const checkedOf = (taking: number, all: number): CheckedState => {
  if (taking === 0) {
    return false;
  }
  return taking === all ? true : "indeterminate";
};

/** One team: its box ticks everyone in it, its name opens it. */
const TeamRow = ({
  team,
  people,
  picks,
  open,
  searching,
  onOpen,
  onPicks,
}: {
  team: RosterTeam;
  people: RosterPerson[];
  picks: Picks;
  open: boolean;
  searching: boolean;
  onOpen: (open: boolean) => void;
  onPicks: (picks: Picks) => void;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const count = people.length;
  const taking = people.filter((person) => takesPart(picks, person)).length;
  // Its leads by name, the first first: "Sales · led by Ann and Bob" while closed.
  const leadNames = leadsOfTeam(team).flatMap((id) => {
    const lead = people.find((person) => person.id === id);
    return lead === undefined ? [] : [lead.name];
  });
  const { name } = team;
  const ledBy = formatList(leadNames);
  const counted = searching
    ? plural(count, { one: "# found", other: "# found" })
    : t`${taking} of ${count}`;
  const shown = all ? people : people.slice(0, rowsShown);
  return (
    <>
      <li {...stylex.props(styles.team)}>
        <Checkbox
          aria-label={t`Everyone in ${name}`}
          checked={checkedOf(taking, people.length)}
          onCheckedChange={(on) => {
            onPicks(
              withTaking(
                picks,
                new Set(people.map(({ id }) => id)),
                on === true
              )
            );
          }}
        />
        <button
          aria-expanded={open}
          onClick={() => {
            onOpen(!open);
          }}
          type="button"
          {...stylex.props(styles.opener)}
        >
          <span {...stylex.props(styles.teamName)}>
            <Text as="span" color="default" truncate weight="medium">
              {leadNames.length === 0 || open
                ? name
                : t`${name} · led by ${ledBy}`}
            </Text>
          </span>
          <Text as="span" color="subtle" size="sm">
            {counted}
          </Text>
          <Icon icon={open ? ChevronDownIcon : ChevronRightIcon} />
        </button>
      </li>
      {open
        ? shown.map((person) => (
            <PersonRow
              key={person.id}
              lead={leads(picks, person)}
              onLead={(on) => {
                onPicks(withLead(picks, person.id, on));
              }}
              onTaking={(on) => {
                onPicks(withTaking(picks, new Set([person.id]), on));
              }}
              person={person}
              taking={takesPart(picks, person)}
              teamName={null}
            />
          ))
        : null}
      {open && shown.length < people.length ? (
        <li {...stylex.props(styles.more)}>
          <Button
            onClick={() => {
              setAll(true);
            }}
            size="sm"
            variant="ghost"
          >
            {t`Show all ${count}`}
          </Button>
        </li>
      ) : null}
    </>
  );
};

/** The list: searched, everyone at once, and by team. */
const PeopleList = ({
  picks,
  onPicks,
  noTeam,
  onAddTyped,
}: {
  picks: Picks;
  onPicks: (picks: Picks) => void;
  noTeam: string;
  /** Adds the addresses searched for that aren't on the list, picking their team. */
  onAddTyped: (text: string) => void;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const searching = query.trim() !== "";
  const shown = found(picks, query);
  const foundCount = shown.length;
  // An address searched for that isn't on the list: offered to be added, right where it was looked for.
  const missing = unlisted(picks, query);
  const missingCount = missing.length;
  // The leads as a team was last opened stand first in it; marking another moves no row, so its
  // star plays where it was pressed. Opening or closing a team brings the leads up again.
  const leadsNow = (): ReadonlySet<string> => leadIdsOf(picks);
  const [first, setFirst] = useState(leadsNow);
  const rows = teamRowsOf(picks, shown, noTeamId, first);
  // A small company opens every team; a large one opens a team on its press. A search opens all it found.
  const openFirst = picks.people.length <= openUpTo || rows.length === 1;
  const isOpen = (id: string) =>
    searching || opened.has(id) || (openFirst && !closed.has(id));
  const taking = shown.filter((person) => takesPart(picks, person)).length;
  const { taking: allTaking, leads: allLeads, all } = countsOf(picks);
  const summary = searching
    ? plural(foundCount, {
        0: "Nobody found by that name",
        one: "# person found",
        other: "# people found",
      })
    : `${plural(allTaking, {
        one: `# of ${all} taking part`,
        other: `# of ${all} taking part`,
      })} · ${plural(allLeads, {
        one: "# lead",
        other: "# leads",
      })}`;
  return (
    <Card padding="none" style={styles.card}>
      {/* One child: the card parts its children by a few pixels, which showed as a strip over the first team. */}
      <div {...stylex.props(styles.inside)}>
        <div {...stylex.props(styles.toolbar)}>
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
          <div {...stylex.props(styles.all)}>
            <Checkbox
              aria-label={searching ? t`Everyone found` : t`Everyone`}
              checked={checkedOf(taking, shown.length)}
              disabled={shown.length === 0}
              onCheckedChange={(on) => {
                onPicks(
                  withTaking(
                    picks,
                    new Set(shown.map(({ id }) => id)),
                    on === true
                  )
                );
              }}
            />
            <Text as="span" color="muted" size="sm">
              {summary}
            </Text>
          </div>
        </div>
        <ul
          aria-label={t`People`}
          data-fills-room
          {...stylex.props(styles.list)}
        >
          {missing.length === 0 ? null : (
            <li {...stylex.props(styles.person)}>
              <span {...stylex.props(styles.missingIcon)}>
                <Icon icon={UserPlusIcon} />
              </span>
              <span {...stylex.props(styles.words, styles.grow)}>
                <Text as="span" color="default" truncate>
                  {missing.length === 1
                    ? (missing[0]?.email ?? "")
                    : formatList(missing.map(({ email }) => email))}
                </Text>
                <Text as="span" color="muted" size="sm">
                  {plural(missingCount, {
                    one: "Not on the list yet",
                    other: "# addresses not on the list yet",
                  })}
                </Text>
              </span>
              <Button
                onClick={() => {
                  onAddTyped(query);
                }}
                size="xs"
                variant="outline"
              >
                {t`Add`}
              </Button>
            </li>
          )}
          {rows.map(({ team, people }) => (
            <TeamRow
              key={team.id}
              onOpen={(open) => {
                const without = (set: ReadonlySet<string>) =>
                  new Set([...set].filter((id) => id !== team.id));
                setFirst(leadsNow());
                setOpened(
                  open ? new Set([...opened, team.id]) : without(opened)
                );
                setClosed(
                  open ? without(closed) : new Set([...closed, team.id])
                );
              }}
              onPicks={onPicks}
              open={isOpen(team.id)}
              people={people}
              picks={picks}
              searching={searching}
              team={team.id === noTeamId ? { ...team, name: noTeam } : team}
            />
          ))}
        </ul>
      </div>
    </Card>
  );
};

/** Nobody yet: no directory, and no list. The ways to add them stand in the middle. */
const NobodyYet = ({ onAdd }: { onAdd: () => void }) => {
  const { t } = useLingui();
  return (
    <Card padding="lg">
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t`Nobody on the list yet`}</EmptyTitle>
          <EmptyDescription>
            {t`Add people by email address, or share a staff list.`}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={onAdd} variant="outline">
            <Icon icon={UserPlusIcon} />
            {t`Add people`}
          </Button>
        </EmptyContent>
      </Empty>
    </Card>
  );
};

/** What the step says, and what Stephen says as it arrives, by where the people came from. */
const useWords = (from: "directory" | "list" | "nobody", signIn: string) => {
  const { t } = useLingui();
  if (from === "nobody") {
    return {
      title: t`Choose who to interview`,
      body: t`Add who should be interviewed, by email or with a staff list. Mark each team’s lead: leads are interviewed first.`,
      spoken: t`Now for the people I’ll be talking to. I don’t have anyone yet, so add them here by email, or drop in a staff list if you have one. Then mark who leads each team. I always start with the leads, so they hear about this before their team does.`,
    };
  }
  return {
    title: t`Choose who to interview`,
    body: t`Untick who shouldn’t be interviewed. Mark each team’s lead: leads are interviewed first.`,
    spoken:
      from === "directory"
        ? t`Now let’s decide who I’ll be talking to. Everyone from ${signIn} is already here—just untick anyone who shouldn’t be included, and mark each team’s leads, as many as it has. I always speak with leads first so they know what’s coming before their team does. Missing someone? Add them by email.`
        : t`Now for the people I’ll be talking to. Everyone from your staff list is already here. Untick anyone who shouldn’t take part, and mark who leads each team. I always start with the leads, so they hear about this before their team does. Someone missing? Add them by email.`,
  };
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
  let source: "directory" | "list" | "nobody" = "directory";
  if (roster === null) {
    source = "nobody";
  } else if (directory === null) {
    source = "list";
  }
  // By what core has, not by what the admin changes here: Stephen says the step once, as it arrives.
  const words = useWords(
    source,
    directory === null ? "" : suiteNames[directory]
  );
  const change = (next: Picks) => {
    setProblem(null);
    if (next.people.length > 0) {
      orgDraft.keep(from, next);
    }
    setPicks(next);
  };
  const { taking, leads: marked } = countsOf(picks);
  const answer = useAnswer([leadAnswer]);
  // A lead marked, or someone left out, as they do it in the list.
  const pick = (next: Picks) => {
    const now = countsOf(next);
    if (now.leads > marked) {
      answer(leadAnswer);
    } else if (now.leads < marked) {
      // A lead unmarked before he answered: nothing to answer.
      answer(null);
    }
    change(next);
  };
  let left: MessageDescriptor | null = null;
  if (picks.people.length === 0) {
    left = leadsLeft.nobody;
  } else if (marked > 0) {
    left = leadsLeft.leads;
  }
  useLeaving(left);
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
  return (
    <CalmStep
      body={words.body}
      fills
      end={
        nobody ? (
          <Button
            onClick={() => {
              void onward();
            }}
            size="lg"
            variant="outline"
          >
            {t`Skip for now`}
          </Button>
        ) : (
          <>
            <Button
              onClick={() => {
                void confirm();
              }}
              size="lg"
              status={busy || refreshing ? "loading" : "idle"}
            >
              {t`Continue`}
            </Button>
            <Button
              onClick={() => {
                setAdding(true);
              }}
              size="lg"
              variant="outline"
            >
              {t`Add people`}
            </Button>
          </>
        )
      }
      spoken={words.spoken}
      title={words.title}
    >
      <div {...stylex.props(styles.stack)}>
        {nobody ? (
          <NobodyYet
            onAdd={() => {
              setAdding(true);
            }}
          />
        ) : (
          <PeopleList
            noTeam={noTeam}
            onAddTyped={(text) => {
              setSearched(text);
              setAddKey(addKey + 1);
              setAdding(true);
            }}
            onPicks={pick}
            picks={picks}
          />
        )}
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
    </CalmStep>
  );
};
