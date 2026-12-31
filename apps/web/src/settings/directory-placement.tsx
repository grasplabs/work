import type {
  DirectoryMover,
  DirectoryPlacement,
  OrganizationTeam,
  PlacedMember,
  TeamName,
  TeamPin,
  UnplacedMember,
} from "@grasp-os/shared/members";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
  PaginationRange,
} from "@grasp-os/ui/components/pagination";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { useI18n } from "@grasp-os/ui/lib/i18n";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDate } from "../format.ts";
import { RowAlert, SettingsGroup } from "./section.tsx";
import { addTeamMember, removeTeamMember } from "./team-changes.ts";
import { useTeamChange } from "./use-team-change.ts";

// What the directory leaves for an admin to place, and what admins placed
// by hand (GRA-2056, slice 4; core's directory/placement.ts), under the
// teams in Settings › Members › Teams: members in no team, members still
// in a team the directory's read put them in that their department no
// longer fills (GRA-2135), and every hand pin. Placing and taking off go
// through the same team routes as anywhere else, which pin the pair;
// letting the directory decide again releases a pin. Each section shows
// only while it lists someone.

const styles = stylex.create({
  actions: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
  },
  add: { display: "flex", alignItems: "center", gap: space["2"] },
  // Across the card's foot: the range at its start, the steps at its end.
  pages: { flexGrow: 1 },
});

/** How many rows a page of a section holds, as Members has it. */
const pageSize = 20;

/**
 * A section of people to place: a compact card, a row each, a page at a
 * time as Members shows them. Each row holds controls of its own, so a
 * whole company's at once would freeze the page. Nothing while no one is
 * listed.
 */
const PlacementSection = <Person extends PlacedMember>({
  title,
  description,
  aside,
  people,
  unit,
  keyOf,
  failuresOf,
  children,
}: {
  title: string;
  description: string;
  aside?: ReactNode;
  /** Everyone it lists, on every page. */
  people: readonly Person[];
  /** What its pages count: items, unless given. */
  unit?: { one: string; other: string };
  keyOf: (person: Person) => string;
  /** Why the last changes from someone's row were refused. */
  failuresOf: (key: string) => readonly string[];
  /** Someone's row: an Item. */
  children: (person: Person, key: string) => ReactNode;
}) => {
  const { dataTable: words } = useI18n();
  const [asked, setAsked] = useState(1);
  const count = people.length;
  // Placing the last one on the last page leaves the page before it, and stays there if the list later grows.
  const page = Math.min(asked, Math.max(1, Math.ceil(count / pageSize)));
  if (asked !== page) {
    setAsked(page);
  }
  if (count === 0) {
    return null;
  }
  const start = (page - 1) * pageSize;
  // A refused change is said in its row, and over the rows while that is on another page.
  const elsewhere = people.flatMap((person, at) => {
    if (at >= start && at < start + pageSize) {
      return [];
    }
    const key = keyOf(person);
    // The same reason for two changes of one row is said once.
    return [...new Set(failuresOf(key))].map((failure) => (
      <RowAlert
        key={`${key} ${failure}`}
        title={person.name}
        variant="destructive"
      >
        {failure}
      </RowAlert>
    ));
  });
  return (
    <SettingsGroup
      aside={aside}
      description={description}
      flush
      footer={
        count > pageSize ? (
          <Pagination
            aria-label={words.pages(title)}
            onPageChange={setAsked}
            page={page}
            pageSize={pageSize}
            style={styles.pages}
            total={count}
            {...(unit === undefined ? {} : { unit })}
          >
            <PaginationRange />
            <PaginationContent>
              <PaginationItem>
                <PaginationPrevious />
              </PaginationItem>
              <PaginationItem>
                <PaginationNext />
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        ) : undefined
      }
      title={title}
    >
      {elsewhere}
      <ItemGroup aria-label={title} separated>
        {people.slice(start, start + pageSize).map((person) => {
          const key = keyOf(person);
          return <Fragment key={key}>{children(person, key)}</Fragment>;
        })}
      </ItemGroup>
    </SettingsGroup>
  );
};

/** What the directory says of someone's department, in one sentence. */
const DirectorySays = ({
  department,
  departmentTeam,
}: {
  department: string | null;
  departmentTeam: TeamName | null;
}) => {
  if (department === null) {
    return <Trans>Not in the directory.</Trans>;
  }
  if (department === "") {
    return <Trans>The directory gives no department.</Trans>;
  }
  if (departmentTeam === null) {
    return (
      <Trans>
        The directory gives the department “{department}”, which no team is
        linked to.
      </Trans>
    );
  }
  const team = departmentTeam.name;
  return (
    <Trans>
      The directory gives the department “{department}”, which is linked to{" "}
      {team}.
    </Trans>
  );
};

/** One person's row: who they are, what is said of them, and what to do. */
const PersonRow = ({
  person,
  children,
  actions,
}: {
  person: PlacedMember;
  children: ReactNode;
  actions: ReactNode;
}) => (
  <Item size="xs">
    <ItemMedia align="center">
      <Avatar decorative name={person.name} size="sm">
        <AvatarFallback />
      </Avatar>
    </ItemMedia>
    <ItemContent>
      <ItemTitle>{person.name}</ItemTitle>
      <ItemDescription>{person.email}</ItemDescription>
      <ItemDescription>{children}</ItemDescription>
    </ItemContent>
    <ItemActions>
      <div {...stylex.props(styles.actions)}>{actions}</div>
    </ItemActions>
  </Item>
);

/** Where one row's change stands: the team chosen in it, whether the change runs, and why the last try failed. */
interface RowState {
  chosen: string | null;
  busy: boolean;
  failure?: string | undefined;
}

const untouched: RowState = { chosen: null, busy: false };

/** One row's change, and what its control does with it. */
interface RowChange extends RowState {
  choose: (teamId: string | null) => void;
  /** Makes the change, then reads the teams again; `failed` says it didn't go through where core gives no reason. */
  run: (change: () => Promise<void>, failed: string) => Promise<void>;
}

/**
 * One kind of change a section's rows make, each under its row's key. Kept
 * by the section rather than the row: a row goes with its page, and a team
 * chosen or a change refused meanwhile must not go with it.
 */
const useRowChanges = (
  present: readonly string[],
  onChanged: () => Promise<void>
) => {
  const [rows, setRows] = useState<ReadonlyMap<string, RowState>>(new Map());
  const { run } = useTeamChange(onChanged);
  const kept = new Set(present);
  const hasStale = [...rows].some(([key, { busy }]) => !busy && !kept.has(key));
  if (hasStale) {
    setRows((was) => {
      const next = new Map<string, RowState>();
      for (const [key, value] of was) {
        if (value.busy || kept.has(key)) {
          next.set(key, value);
        }
      }
      return next;
    });
  }
  const set = (key: string, next: Partial<RowState>) => {
    setRows((was) =>
      new Map(was).set(key, { ...(was.get(key) ?? untouched), ...next })
    );
  };
  return {
    failuresOf: (key: string): readonly string[] => {
      const failure = rows.get(key)?.failure;
      return failure === undefined ? [] : [failure];
    },
    of: (key: string): RowChange => ({
      ...(rows.get(key) ?? untouched),
      choose: (chosen) => {
        set(key, { chosen });
      },
      run: async (change, failed) => {
        set(key, { busy: true, failure: undefined });
        const failure = await run(change, failed);
        set(key, {
          busy: false,
          failure,
          ...(failure === undefined ? { chosen: null } : {}),
        });
      },
    }),
  };
};

/**
 * Adding `person` to a team they aren't in, chosen from `teams`. A team
 * they are in already isn't offered: adding them again would only pin
 * that membership (auth.ts's before hook), not move them.
 */
const AddToTeam = ({
  person,
  teams,
  change: { chosen, busy, failure, choose, run },
}: {
  person: PlacedMember;
  teams: readonly OrganizationTeam[];
  change: RowChange;
}) => {
  const { t } = useLingui();
  const items = teams
    .filter((team) => !team.memberIds.includes(person.userId))
    .map((team) => ({ value: team.id, label: team.name }));
  const picked = items.some((item) => item.value === chosen) ? chosen : null;
  const who = person.name;
  if (items.length === 0) {
    return null;
  }
  return (
    <form
      {...stylex.props(styles.add)}
      onSubmit={(event) => {
        event.preventDefault();
        if (picked !== null) {
          void run(
            async () => {
              await addTeamMember(picked, person.userId);
            },
            t`${who} couldn't be added to the team. Try again.`
          );
        }
      }}
    >
      <Select items={items} onValueChange={choose} value={picked}>
        <SelectTrigger aria-label={t`Team for ${who}`} size="sm">
          <SelectValue placeholder={t`Choose a team`} />
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Button
        disabled={picked === null || busy}
        size="sm"
        type="submit"
        variant="outline"
      >
        {t`Add`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </form>
  );
};

/** Members who may act and are in no team. */
const Unplaced = ({
  canChange,
  people,
  teams,
  onChanged,
}: {
  canChange: boolean;
  people: readonly UnplacedMember[];
  teams: readonly OrganizationTeam[];
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const count = people.length;
  const adds = useRowChanges(
    people.map(({ userId }) => userId),
    onChanged
  );
  return (
    <PlacementSection
      aside={
        <Badge size="sm" variant="warning">
          {plural(count, { one: "# to place", other: "# to place" })}
        </Badge>
      }
      description={
        canChange
          ? t`Nothing shared with a team reaches them yet. Add each to one, and the directory keeps your choice.`
          : t`Nothing shared with a team reaches them yet.`
      }
      failuresOf={adds.failuresOf}
      keyOf={({ userId }) => userId}
      people={people}
      title={t`Not in a team`}
      unit={{ one: t`person`, other: t`people` }}
    >
      {(person, key) => (
        <PersonRow
          actions={
            canChange ? (
              <AddToTeam change={adds.of(key)} person={person} teams={teams} />
            ) : null
          }
          person={person}
        >
          <DirectorySays
            department={person.department}
            departmentTeam={person.departmentTeam}
          />
        </PersonRow>
      )}
    </PlacementSection>
  );
};

/** Taking `person` off `team` by hand. */
const TakeOff = ({
  person,
  team,
  change: { busy, failure, run },
}: {
  person: PlacedMember;
  team: TeamName;
  change: RowChange;
}) => {
  const { t } = useLingui();
  const who = person.name;
  const { name } = team;
  return (
    <>
      <Button
        disabled={busy}
        onClick={() => {
          void run(
            async () => {
              await removeTeamMember(team.id, person.userId);
            },
            t`${who} couldn't be taken off ${name}. Try again.`
          );
        }}
        size="sm"
        variant="outline"
      >
        {t`Take off ${name}`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </>
  );
};

/** A row's key in a list of people each beside a team: someone may stand in it twice. */
const pairKey = ({ userId, team }: DirectoryMover | TeamPin): string =>
  `${userId} ${team.id}`;

/** Members in a team the read made that their department no longer fills. */
const Movers = ({
  canChange,
  movers,
  teams,
  onChanged,
}: {
  canChange: boolean;
  movers: readonly DirectoryMover[];
  teams: readonly OrganizationTeam[];
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const count = movers.length;
  const keys = movers.map(pairKey);
  const takeOffs = useRowChanges(keys, onChanged);
  const adds = useRowChanges(keys, onChanged);
  return (
    <PlacementSection
      aside={
        <Badge size="sm" variant="warning">
          {plural(count, { one: "# to check", other: "# to check" })}
        </Badge>
      }
      description={
        canChange
          ? t`Their department in the directory no longer fills this team. They stay until you move them.`
          : t`Their department in the directory no longer fills this team.`
      }
      failuresOf={(key) => [
        ...takeOffs.failuresOf(key),
        ...adds.failuresOf(key),
      ]}
      keyOf={pairKey}
      people={movers}
      title={t`Team doesn’t match the directory`}
    >
      {(mover, key) => {
        const team = mover.team.name;
        return (
          <PersonRow
            actions={
              canChange ? (
                <>
                  <TakeOff
                    change={takeOffs.of(key)}
                    person={mover}
                    team={mover.team}
                  />
                  <AddToTeam
                    change={adds.of(key)}
                    person={mover}
                    teams={teams}
                  />
                </>
              ) : null
            }
            person={mover}
          >
            <Trans>In {team} from the directory.</Trans>{" "}
            <DirectorySays
              department={mover.department}
              departmentTeam={mover.departmentTeam}
            />
          </PersonRow>
        );
      }}
    </PlacementSection>
  );
};

/**
 * A pin, and what undoes it. Kept out: letting the directory decide again,
 * whose next read adds them where their department says. Kept in: taking
 * them off by hand, since the read never takes away a membership it didn't
 * make, so releasing it would change nothing.
 */
const PinRow = ({
  canChange,
  pin,
  change,
}: {
  canChange: boolean;
  pin: TeamPin;
  change: RowChange;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, run } = change;
  const team = pin.team.name;
  const date = formatDate(pin.pinnedAt);
  const who = pin.name;
  const release = (
    <>
      <Button
        disabled={busy}
        aria-label={t`Let the directory decide whether ${who} is in ${team}`}
        onClick={() => {
          void run(
            async () => {
              await core.withSession(
                async (session) =>
                  await session.members.releaseTeamPin(pin.userId, pin.team.id)
              );
            },
            t`The pin on ${who} couldn't be released. Try again.`
          );
        }}
        size="sm"
        variant="outline"
      >
        {t`Let the directory decide`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </>
  );
  const takeOff = canChange ? (
    <TakeOff change={change} person={pin} team={pin.team} />
  ) : null;
  return (
    <PersonRow actions={pin.kept ? takeOff : release} person={pin}>
      {pin.kept ? (
        <Trans>
          Kept in {team} by hand since {date}.
        </Trans>
      ) : (
        <Trans>
          Kept out of {team} by hand since {date}.
        </Trans>
      )}
    </PersonRow>
  );
};

/** A pin's row: another once it is turned round, as what was refused then no longer holds. */
const pinKey = (pin: TeamPin): string =>
  `${pairKey(pin)} ${pin.kept ? "in" : "out"}`;

/** Every hand pin on a member tied to the directory. */
const Pins = ({
  canChange,
  pins,
  onChanged,
}: {
  canChange: boolean;
  pins: readonly TeamPin[];
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const changes = useRowChanges(pins.map(pinKey), onChanged);
  return (
    <PlacementSection
      description={t`An admin set these by hand, and the directory leaves them as they are.`}
      failuresOf={changes.failuresOf}
      keyOf={pinKey}
      people={pins}
      title={t`Placed by hand`}
    >
      {(pin, key) => (
        <PinRow canChange={canChange} change={changes.of(key)} pin={pin} />
      )}
    </PlacementSection>
  );
};

/**
 * Who the directory leaves for an admin to place, and the hand pins, as
 * the Teams tab read them with its teams (and reads again after every
 * change): mounted there with one line.
 */
export const DirectoryPlacementSections = ({
  canChange,
  placement,
  teams,
  onChanged,
}: {
  /** Whether they may add people to teams and take them off. */
  canChange: boolean;
  placement: DirectoryPlacement;
  teams: readonly OrganizationTeam[];
  onChanged: () => Promise<void>;
}) => (
  <>
    <Unplaced
      canChange={canChange}
      onChanged={onChanged}
      people={placement.unplaced}
      teams={teams}
    />
    <Movers
      canChange={canChange}
      movers={placement.movers}
      onChanged={onChanged}
      teams={teams}
    />
    <Pins canChange={canChange} onChanged={onChanged} pins={placement.pins} />
  </>
);
