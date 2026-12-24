import { leadsOfTeam } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import type {
  Campaign,
  CampaignTeam,
  TeamHold,
} from "@grasp-os/shared/onboarding-campaign";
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
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Progress } from "@grasp-os/ui/components/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import type { TableSortDirection } from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import {
  changeFailureText,
  CoreDroppedError,
  droppedChangeText,
} from "../core-dropped-error.ts";
import { failureText } from "../error-words.ts";
import { formatDay, formatList } from "../format.ts";
import { RowAlert, SettingsGroup } from "../settings/section.tsx";
import { useCore } from "../use-core.ts";
import {
  everyoneTalked,
  isGrouped,
  rowName,
  runsToday,
  say,
  stillToTalk,
} from "./interview-rows.ts";
import { interviewStyles as styles } from "./interviews.styles.ts";

// Brain › Interviews › Teams: every team that takes part in one table,
// in numbers, never what anyone said. Its lead is named, as the staff
// list names them. The admin ticks teams and sends them Grasp's reminder
// in one press (`onboarding.nudge`, once per team): it goes to whoever in
// the team hasn't finished. Core takes one a day for a team; a team it
// would refuse can't be ticked, and what it refuses all the same is said
// per team.

/** One team as the table shows it. */
interface TeamRow {
  team: CampaignTeam;
  name: string;
  /** Its leads' names, as the staff list has them; none for an erased lead. */
  leads: string[];
  waiting: number;
  remindedToday: boolean;
  /** Why it can't be reminded now; undefined where it can. */
  refused: string | undefined;
}

/** The names of a team's leads, as the staff list has them; none for an erased lead. */
const leadNames = (view: OnboardingView, team: string): string[] => {
  const listed = view.roster?.teams.find(({ id }) => id === team);
  if (listed === undefined) {
    return [];
  }
  const names = new Map(
    view.roster?.people.map((person) => [person.id, person.name])
  );
  return leadsOfTeam(listed).flatMap((lead) => {
    const name = names.get(lead) ?? "";
    return name === "" ? [] : [name];
  });
};

/** The columns the rows sort by. */
type SortKey = "team" | "lead" | "asked" | "talked" | "waiting" | "progress";

interface Sort {
  key: SortKey;
  order: "ascending" | "descending";
}

/** What a row sorts by in a column; null where there is none. */
const sortValue = (row: TeamRow, key: SortKey): string | number | null => {
  const { team } = row;
  switch (key) {
    case "team": {
      return row.name;
    }
    case "lead": {
      return row.leads[0] ?? null;
    }
    case "asked": {
      return team.asked;
    }
    case "talked": {
      return team.talked;
    }
    case "waiting": {
      return row.waiting;
    }
    case "progress": {
      return team.asked === 0 ? null : team.talked / team.asked;
    }
    default: {
      return null;
    }
  }
};

/**
 * The rows in order: by the column, and a row with nothing in it (a team
 * without a lead, by lead; one nobody was asked in yet, by progress) last
 * either way. Of those, one with more asked stands before one with fewer;
 * the rest keep the staff list's order.
 */
const sorted = (rows: readonly TeamRow[], sort: Sort): TeamRow[] => {
  const turn = sort.order === "ascending" ? 1 : -1;
  return rows.toSorted((one, other) => {
    const a = sortValue(one, sort.key);
    const b = sortValue(other, sort.key);
    if (a === null || b === null) {
      if (a !== null) {
        return -1;
      }
      if (b !== null) {
        return 1;
      }
      return other.team.asked - one.team.asked;
    }
    if (typeof a === "string" || typeof b === "string") {
      return turn * String(a).localeCompare(String(b));
    }
    return turn * (a - b);
  });
};

/** A column's name, pressed to sort by it, and again to turn the order over. */
const SortHead = ({
  column,
  sort,
  onSort,
  align,
  children,
}: {
  column: SortKey;
  sort: Sort;
  onSort: (next: Sort) => void;
  align?: "end";
  children: string;
}) => {
  const direction: TableSortDirection =
    sort.key === column ? sort.order : "none";
  return (
    <TableHead
      {...(align === undefined ? {} : { align })}
      column={column}
      onSort={() => {
        onSort({
          key: column,
          order: direction === "ascending" ? "descending" : "ascending",
        });
      }}
      sortDirection={direction}
    >
      {children}
    </TableHead>
  );
};

/** A team's tick: out of use, with why, where no reminder can go to it now. */
const TeamTick = ({
  row,
  checked,
  onChange,
}: {
  row: TeamRow;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) => {
  const { t } = useLingui();
  const why = useId();
  const { name, refused } = row;
  if (refused === undefined) {
    return (
      <Checkbox
        aria-label={t`Select ${name}`}
        checked={checked}
        onCheckedChange={(next) => {
          onChange(next === true);
        }}
      />
    );
  }
  // The reason stands in the trigger, hidden, so the tick's own words say
  // it where no pointer rests on it; the tooltip shows the same.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span {...stylex.props(styles.inline)}>
          <Checkbox
            aria-describedby={why}
            aria-label={t`Select ${name}`}
            checked={false}
            disabled
          />
          <span id={why} {...stylex.props(visuallyHidden)}>
            {refused}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{refused}</TooltipContent>
    </Tooltip>
  );
};

/** Sends a team's links now: how many went, or why none could, as the admin is told it. */
const openTeamQuietly = async (
  core: ReturnType<typeof useCore>,
  team: string
): Promise<number | string> => {
  try {
    return await core.withSession(
      async (session) => await session.onboarding.openTeamLinks(team)
    );
  } catch (error) {
    return changeFailureText(error);
  }
};

/**
 * Sends a team's links now, without waiting for its lead (`onboarding.openTeamLinks`): its people
 * otherwise wait until the lead has talked and the team's work is mapped, or a few working days
 * (`CampaignTeam.held`).
 */
const OpenTeam = ({
  team,
  name,
  why,
  onChanged,
}: {
  team: string;
  /** The team's name, as the table shows it. */
  name: string;
  /** What the rest of the team waits for, as core says it. */
  why: "lead" | "map";
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [busy, setBusy] = useState(false);
  // Sent from this page: the row says so, as the campaign's numbers don't until tomorrow.
  const [sent, setSent] = useState(false);
  if (sent) {
    return <Text as="span" color="muted" size="xs">{t`Links sent`}</Text>;
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          disabled={busy}
          size="xs"
          style={styles.start}
          variant="outline"
        >
          {t`Send their links now`}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Send ${name}’s links now?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {why === "lead"
              ? t`Everyone in the team gets their link now, without waiting for their lead. Stephen then asks each of them what work they do. This can’t be undone.`
              : t`Everyone in the team gets their link now, before Grasp has prepared the team’s interviews. Stephen then asks each of them what work they do. This can’t be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t`Cancel`}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              setBusy(true);
              void (async () => {
                const went = await openTeamQuietly(core, team);
                if (typeof went === "string") {
                  toast.error(went);
                } else {
                  setSent(true);
                  toast.success(
                    went === 0
                      ? t`Nobody in this team was still waiting.`
                      : plural(went, {
                          one: "# link sent.",
                          other: "# links sent.",
                        })
                  );
                  await onChanged();
                }
                setBusy(false);
              })();
            }}
          >
            {t`Send links`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * Why the rest of a team still waits for its lead, as core says it, and the day their links go out
 * by themselves at the latest. Nothing while no link goes out at all: the page says why above the
 * tables (`Notices`).
 */
const HeldLine = ({ held }: { held: TeamHold }) => {
  const { t } = useLingui();
  if (held.why === "stopped") {
    return null;
  }
  const date = formatDay(held.until);
  return (
    <Text as="span" color="muted" size="xs">
      {held.why === "lead"
        ? t`The rest of the team gets their links once the lead has talked, on ${date} at the latest.`
        : t`The lead has talked, and Grasp is preparing the team’s interviews. Their links go out on ${date} at the latest.`}
    </Text>
  );
};

/**
 * A team's lead by name, and that they haven't talked yet where they haven't. While the rest of the
 * team waits for the lead, why, and the button that sends their links now.
 */
const LeadCell = ({
  row,
  onChanged,
}: {
  row: TeamRow;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const { team, leads } = row;
  const { held } = team;
  if (!team.led) {
    return <Text as="span" color="muted" size="sm">{t`No lead`}</Text>;
  }
  // The numbers move once a day; core's word that the lead has talked holds from the moment it is so.
  const talked = team.leadTalked || held?.why === "map";
  return (
    <span {...stylex.props(styles.lead)}>
      {leads.length === 0 ? null : <span>{formatList(leads)}</span>}
      {talked ? null : (
        <Text as="span" color="muted" size="xs">
          {t`Hasn’t talked yet`}
        </Text>
      )}
      {held === null ? null : <HeldLine held={held} />}
      {held === null || held.why === "stopped" ? null : (
        <OpenTeam
          name={row.name}
          onChanged={onChanged}
          team={team.id}
          why={held.why}
        />
      )}
    </span>
  );
};

/** A team's numbers, each in its column. */
const NumberCells = ({ row }: { row: TeamRow }) => {
  const { t } = useLingui();
  const { team, name, waiting } = row;
  const { asked, talked } = team;
  return (
    <>
      <TableCell align="end">{asked}</TableCell>
      <TableCell align="end">{talked}</TableCell>
      <TableCell align="end">{waiting}</TableCell>
      <TableCell>
        <Progress
          aria-label={t`How many of ${name} talked`}
          getAriaValueText={() => t`${talked} of ${asked}`}
          max={Math.max(asked, 1)}
          size="sm"
          style={styles.bar}
          value={talked}
          variant={talked >= asked ? "success" : "default"}
        />
      </TableCell>
    </>
  );
};

/** Where a team stands, in one badge, or none. */
const StatusBadge = ({ row }: { row: TeamRow }) => {
  const { t } = useLingui();
  if (everyoneTalked(row.team)) {
    return <Badge size="sm" variant="success">{t`Everyone talked`}</Badge>;
  }
  if (row.remindedToday) {
    return <Badge size="sm" variant="secondary">{t`Reminded today`}</Badge>;
  }
  return row.team.quiet ? (
    <Badge size="sm" variant="warning">{t`Quiet`}</Badge>
  ) : null;
};

/** What became of a press on Send reminder. */
interface Outcome {
  /** How many people were mailed, in how many teams. */
  mailed: number;
  teams: number;
  /** The teams whose reminder didn't go through, or may not have, each with what the admin reads. */
  refusals: { id: string; said: string }[];
}

/** What a press did, said once: who was mailed, then each team that got none. */
const OutcomeLines = ({ outcome }: { outcome: Outcome }) => {
  const { t } = useLingui();
  const { mailed, teams } = outcome;
  return (
    <>
      {teams === 0 ? null : (
        <RowAlert variant="success">
          {t`${plural(mailed, {
            one: "Your reminder went to # person",
            other: "Your reminder went to # people",
          })} ${plural(teams, {
            one: "in # team.",
            other: "in # teams.",
          })}`}
        </RowAlert>
      )}
      {outcome.refusals.map(({ id, said }) => (
        <RowAlert key={id} variant="warning">
          {said}
        </RowAlert>
      ))}
    </>
  );
};

/** Every team that takes part: its numbers, its lead, and the reminder to those ticked. */
export const InterviewTeams = ({
  campaign,
  view,
  onChanged,
}: {
  campaign: Campaign;
  view: OnboardingView;
  onChanged: () => Promise<void>;
}) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const [sort, setSort] = useState<Sort>({
    key: "waiting",
    order: "descending",
  });
  const [ticked, setTicked] = useState<readonly string[]>([]);
  // The teams this page reminded: core says so again only for a quiet team.
  const [reminded, setReminded] = useState<readonly string[]>([]);
  const [outcome, setOutcome] = useState<Outcome>();
  const grouped = isGrouped(campaign);
  const runs = runsToday(campaign);
  const rows = campaign.teams.map((team): TeamRow => {
    const remindedToday =
      reminded.includes(team.id) ||
      campaign.asks.some(
        (ask) => ask.kind === "quiet" && ask.team === team.id && ask.nudged
      );
    let refused: string | undefined;
    if (!runs) {
      refused = t`A reminder goes only on the days the interviews run.`;
    } else if (team.asked === 0) {
      // Counted as of the start of today: a team asked today shows no one yet.
      refused = t`Nobody has been asked yet.`;
    } else if (everyoneTalked(team)) {
      refused = t`Everyone in this team has talked.`;
    } else if (remindedToday) {
      refused = t`This team got your reminder today. The next one can go tomorrow.`;
    }
    return {
      team,
      name: say(i18n, rowName(team, grouped)),
      leads: leadNames(view, team.id),
      waiting: stillToTalk(team),
      remindedToday,
      refused,
    };
  });
  const open = rows.filter((row) => row.refused === undefined);
  const chosen = open.filter((row) => ticked.includes(row.team.id));
  const count = chosen.length;
  let all: boolean | "indeterminate" = false;
  if (count > 0) {
    all = count === open.length ? true : "indeterminate";
  }
  const send = async (): Promise<void> => {
    const done: Outcome = { mailed: 0, teams: 0, refusals: [] };
    const went: string[] = [];
    // One team after the other: each is its own mail run and its own audit event.
    for (const { team, name } of chosen) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- in order, so a refusal never races the next team
        const sent = await core.withSession(
          async (session) => await session.onboarding.nudge(team.id)
        );
        done.mailed += sent.mailed;
        done.teams += 1;
        went.push(team.id);
      } catch (error) {
        done.refusals.push({
          id: team.id,
          // The connection dropped under it: the reminder may have gone all the same.
          said:
            error instanceof CoreDroppedError
              ? t`${name}: ${droppedChangeText()}`
              : t`${name} got no reminder. ${failureText(error)}`,
        });
      }
    }
    setOutcome(done);
    setReminded([...reminded, ...went]);
    setTicked([]);
    await onChanged();
  };
  return (
    <SettingsGroup
      actions={
        // Grasp's reminder is an email: none to send where it sends none.
        view.mailSends ? (
          <Button
            disabled={count === 0}
            // The press empties the selection: the button keeps the focus all the same.
            focusableWhenDisabled
            loadingText={t`Sending`}
            onClick={send}
            size="sm"
          >
            {count === 0
              ? t`Send reminder`
              : plural(count, {
                  one: "Send reminder to # team",
                  other: "Send reminder to # teams",
                })}
          </Button>
        ) : undefined
      }
      description={
        view.mailSends
          ? t`Tick teams to send Grasp’s reminder to everyone in them who hasn’t finished, once a day at most.`
          : t`Grasp sends no email here, so you send any reminder yourself.`
      }
      flush
      info={t`Nobody here sees what anyone said.`}
      title={t`Teams`}
    >
      {outcome === undefined ? null : <OutcomeLines outcome={outcome} />}
      <Table aria-label={t`Teams`}>
        <TableHeader>
          <TableRow>
            {/* Ticks choose whom Grasp's reminder goes to: none where it sends no email. */}
            {view.mailSends ? (
              <TableHead>
                <Checkbox
                  aria-label={t`Select every team a reminder can go to`}
                  checked={all}
                  disabled={open.length === 0}
                  onCheckedChange={(next) => {
                    setTicked(
                      next === true ? open.map(({ team }) => team.id) : []
                    );
                  }}
                />
              </TableHead>
            ) : null}
            <SortHead column="team" onSort={setSort} sort={sort}>
              {t`Team`}
            </SortHead>
            <SortHead column="lead" onSort={setSort} sort={sort}>
              {t`Lead`}
            </SortHead>
            <SortHead align="end" column="asked" onSort={setSort} sort={sort}>
              {t({
                message: "Asked",
                context: "how many people were asked to talk",
              })}
            </SortHead>
            <SortHead align="end" column="talked" onSort={setSort} sort={sort}>
              {t`Talked`}
            </SortHead>
            <SortHead align="end" column="waiting" onSort={setSort} sort={sort}>
              {t`Still to talk`}
            </SortHead>
            <SortHead column="progress" onSort={setSort} sort={sort}>
              {t`Progress`}
            </SortHead>
            <TableHead>{t`Status`}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted(rows, sort).map((row) => {
            const { id } = row.team;
            const isTicked = row.refused === undefined && ticked.includes(id);
            return (
              <TableRow key={id} selected={isTicked}>
                {view.mailSends ? (
                  <TableCell>
                    <TeamTick
                      checked={isTicked}
                      onChange={(next) => {
                        setTicked(
                          next
                            ? [...ticked, id]
                            : ticked.filter((each) => each !== id)
                        );
                      }}
                      row={row}
                    />
                  </TableCell>
                ) : null}
                <TableCell rowHeader>{row.name}</TableCell>
                {/* Why the rest of a team waits is a sentence: it wraps, and leaves the numbers be. */}
                <TableCell wrap>
                  <LeadCell onChanged={onChanged} row={row} />
                </TableCell>
                <NumberCells row={row} />
                <TableCell>
                  <StatusBadge row={row} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </SettingsGroup>
  );
};
