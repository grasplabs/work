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
import { useState } from "react";
import type { ReactNode } from "react";

import { ErrorText } from "../error-text.tsx";
import { formatDate } from "../format.ts";
import { useCore } from "../use-core.ts";
import { RowAlert, SettingsGroup } from "./section.tsx";
import { addTeamMember, removeTeamMember } from "./team-changes.ts";
import { useTeamChange } from "./use-team-change.ts";

// What the directory leaves for an admin to place, and what admins placed
// by hand (GRA-2056, slice 4; core's directory-placement.ts), under the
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

/** How many people without a team a page holds, as Members has it. */
const pageSize = 20;

/** A section of people to place: a compact card, a row each. */
const PlacementSection = ({
  title,
  description,
  aside,
  footer,
  notice,
  label,
  children,
}: {
  title: string;
  description: string;
  aside?: ReactNode;
  footer?: ReactNode;
  /** Over its rows: what went wrong with someone not among them. */
  notice?: ReactNode;
  label: string;
  /** Its rows, an Item each. */
  children: ReactNode;
}) => (
  <SettingsGroup
    aside={aside}
    description={description}
    flush
    footer={footer}
    title={title}
  >
    {notice}
    <ItemGroup aria-label={label} separated>
      {children}
    </ItemGroup>
  </SettingsGroup>
);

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

/** Where adding one person stands: the team chosen, whether it runs, and why the last try failed. */
interface Adding {
  chosen: string | null;
  busy: boolean;
  failure?: string | undefined;
}

const notAdding: Adding = { chosen: null, busy: false };

/**
 * A section's adds, each under its row's key. Kept by the section rather
 * than the row: a row goes with its page, and a team chosen or an add
 * refused meanwhile must not go with it.
 */
const useAdds = (
  present: readonly string[],
  onChanged: () => Promise<void>
) => {
  const { t } = useLingui();
  const [adds, setAdds] = useState<ReadonlyMap<string, Adding>>(new Map());
  const { run } = useTeamChange(onChanged);
  const kept = new Set(present);
  const hasStale = [...adds].some(([key, { busy }]) => !busy && !kept.has(key));
  if (hasStale) {
    setAdds((was) => {
      const next = new Map<string, Adding>();
      for (const [key, value] of was) {
        if (value.busy || kept.has(key)) {
          next.set(key, value);
        }
      }
      return next;
    });
  }
  const change = (key: string, next: Partial<Adding>) => {
    setAdds((was) =>
      new Map(was).set(key, { ...(was.get(key) ?? notAdding), ...next })
    );
  };
  return {
    of: (key: string): Adding => adds.get(key) ?? notAdding,
    choose: (key: string, chosen: string | null) => {
      change(key, { chosen });
    },
    add: async (
      key: string,
      person: PlacedMember,
      teamId: string
    ): Promise<void> => {
      const who = person.name;
      change(key, { busy: true, failure: undefined });
      const failure = await run(
        async () => {
          await addTeamMember(teamId, person.userId);
        },
        t`${who} couldn't be added to the team. Try again.`
      );
      change(key, {
        busy: false,
        failure,
        ...(failure === undefined ? { chosen: null } : {}),
      });
    },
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
  adding: { chosen, busy, failure },
  onChoose,
  onAdd,
}: {
  person: PlacedMember;
  teams: readonly OrganizationTeam[];
  adding: Adding;
  onChoose: (teamId: string | null) => void;
  onAdd: (teamId: string) => void;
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
          onAdd(picked);
        }
      }}
    >
      <Select items={items} onValueChange={onChoose} value={picked}>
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

/**
 * Members who may act and are in no team, a page at a time as Members
 * shows them: each row holds a picker of its own, so a whole company's at
 * once would freeze the page.
 */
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
  const { dataTable: words } = useI18n();
  const [asked, setAsked] = useState(1);
  const count = people.length;
  // Placing the last one on the last page leaves the page before it, and stays there if the list later grows.
  const page = Math.min(asked, Math.max(1, Math.ceil(count / pageSize)));
  if (asked !== page) {
    setAsked(page);
  }
  const adds = useAdds(
    people.map(({ userId }) => userId),
    onChanged
  );
  if (count === 0) {
    return null;
  }
  const start = (page - 1) * pageSize;
  const name = t`Not in a team`;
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
      footer={
        count > pageSize ? (
          <Pagination
            aria-label={words.pages(name)}
            onPageChange={setAsked}
            page={page}
            pageSize={pageSize}
            style={styles.pages}
            total={count}
            unit={{ one: t`person`, other: t`people` }}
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
      label={name}
      // A refused add is said in its row, and here while that is on another page.
      notice={people.flatMap(({ userId, name: who }, at) => {
        const { failure } = adds.of(userId);
        const here = at >= start && at < start + pageSize;
        return failure === undefined || here
          ? []
          : [
              <RowAlert key={userId} title={who} variant="destructive">
                {failure}
              </RowAlert>,
            ];
      })}
      title={name}
    >
      {people.slice(start, start + pageSize).map((person) => (
        <PersonRow
          key={person.userId}
          actions={
            canChange ? (
              <AddToTeam
                adding={adds.of(person.userId)}
                onAdd={(teamId) => {
                  void adds.add(person.userId, person, teamId);
                }}
                onChoose={(teamId) => {
                  adds.choose(person.userId, teamId);
                }}
                person={person}
                teams={teams}
              />
            ) : null
          }
          person={person}
        >
          <DirectorySays
            department={person.department}
            departmentTeam={person.departmentTeam}
          />
        </PersonRow>
      ))}
    </PlacementSection>
  );
};

/** Taking `person` off `team` by hand. */
const TakeOff = ({
  person,
  team,
  onChanged,
}: {
  person: PlacedMember;
  team: TeamName;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useTeamChange(onChanged);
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
  const adds = useAdds(
    movers.map((mover) => `${mover.userId} ${mover.team.id}`),
    onChanged
  );
  const count = movers.length;
  if (count === 0) {
    return null;
  }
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
      label={t`Team doesn’t match the directory`}
      title={t`Team doesn’t match the directory`}
    >
      {movers.map((mover) => {
        const team = mover.team.name;
        const key = `${mover.userId} ${mover.team.id}`;
        return (
          <PersonRow
            key={key}
            actions={
              canChange ? (
                <>
                  <TakeOff
                    onChanged={onChanged}
                    person={mover}
                    team={mover.team}
                  />
                  <AddToTeam
                    adding={adds.of(key)}
                    onAdd={(teamId) => {
                      void adds.add(key, mover, teamId);
                    }}
                    onChoose={(teamId) => {
                      adds.choose(key, teamId);
                    }}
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
      })}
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
  onChanged,
}: {
  canChange: boolean;
  pin: TeamPin;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, run } = useTeamChange(onChanged);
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
    <TakeOff onChanged={onChanged} person={pin} team={pin.team} />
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
  if (pins.length === 0) {
    return null;
  }
  return (
    <PlacementSection
      description={t`An admin set these by hand, and the directory leaves them as they are.`}
      label={t`Placed by hand`}
      title={t`Placed by hand`}
    >
      {pins.map((pin) => (
        <PinRow
          canChange={canChange}
          key={`${pin.userId} ${pin.team.id}`}
          onChanged={onChanged}
          pin={pin}
        />
      ))}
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
