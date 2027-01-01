import type { Member, OrganizationTeam } from "@grasp-os/shared/members";
import { Alert } from "@grasp-os/ui/components/alert";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import { Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { fewAtOnce } from "../core/few-at-once.ts";
import { useDrawn } from "../hooks/use-drawn.tsx";
import { addTeamMember, removeTeamMember, renameTeam } from "./team-changes.ts";
import { useTeamChange } from "./use-team-change.ts";

// A team's own dialog, as the library's Members pattern has it: its name,
// renamed in a field, and one field to find the organization's members and
// tick them; ticked means in the team. Who was in it as the dialog opened
// stands first, ticked, so ticking never moves a row. Save
// changes renames it and puts on and takes off whoever changed, through
// Better Auth's organization routes (team-changes.ts), then reads the
// teams again; a refused change keeps the dialog open with the requested
// ticks while showing the saved count and marking unsaved rows.

/** How many people are drawn at a time: a few lists' height, more as one scrolls. */
const step = 50;

const styles = stylex.create({
  fields: { display: "grid", gap: space["4"] },
  people: { display: "grid", gap: space["2"] },
  // The list scrolls inside the field, so the dialog keeps its size with
  // forty people. Its rows step out by Item's own inline room, so each
  // checkbox stands on the fields' start edge.
  list: {
    height: "16rem",
    marginInline: `calc(-1 * ${space.tableCellInline})`,
  },
  label: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  rows: { display: "grid", margin: 0, padding: 0, listStyle: "none" },
  // A hairline between rows, as the people's list has, the fields' width:
  // the rows step out by Item's inline room, the line steps back in.
  // One out of view isn't laid out or drawn, as an organization may have thousands.
  row: {
    position: "relative",
    contentVisibility: "auto",
    containIntrinsicSize: "auto 3.5rem",
  },
  line: {
    "::before": {
      content: "''",
      position: "absolute",
      top: 0,
      insetInline: space.tableCellInline,
      height: size.hairline,
      backgroundColor: colors.border,
    },
  },
  press: { display: "block", cursor: "pointer" },
  who: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  count: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
});

/** One of the organization's members, to tick into the team: the whole row is the checkbox's label. */
const PersonRow = ({
  member,
  chosen,
  pending,
  at,
  total,
  onTick,
  onFocusAt,
}: {
  member: Member;
  chosen: boolean;
  /** After a refused save, says when this row's checkbox differs from saved membership. */
  pending: string | undefined;
  /** Its place among the `total` people found, from 0. */
  at: number;
  total: number;
  /** The same function on every draw, so a tick draws only its own row again, however many are drawn. */
  onTick: (userId: string, on: boolean) => void;
  /** Called as its checkbox takes focus, so keyboard navigation draws ahead before reaching the end. */
  onFocusAt: (at: number) => void;
}) => {
  const id = useId();
  return (
    // Its place in the whole list, said by a screen reader: not all of it is drawn.
    <li
      aria-posinset={at + 1}
      aria-setsize={total}
      {...stylex.props(styles.row, at > 0 && styles.line)}
    >
      <label htmlFor={id} {...stylex.props(styles.press)}>
        <Item size="xs">
          <ItemMedia align="center">
            <span {...stylex.props(styles.who)}>
              <Checkbox
                checked={chosen}
                id={id}
                onCheckedChange={(on) => {
                  onTick(member.userId, on === true);
                }}
                onFocus={() => {
                  onFocusAt(at);
                }}
              />
              <Avatar decorative name={member.name} size="xs">
                <AvatarFallback />
              </Avatar>
            </span>
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{member.name}</ItemTitle>
            <ItemDescription>{member.email}</ItemDescription>
          </ItemContent>
          {pending === undefined ? null : (
            <ItemActions>
              <Badge size="sm" variant="warning">
                {pending}
              </Badge>
            </ItemActions>
          )}
        </Item>
      </label>
    </li>
  );
};

/** Whether `name` is another team's already, whatever its case. */
export const isTaken = (
  name: string,
  teams: readonly OrganizationTeam[],
  except?: string
): boolean => {
  const wanted = name.trim().toLocaleLowerCase();
  return teams.some(
    (team) => team.id !== except && team.name.toLocaleLowerCase() === wanted
  );
};

/** Whether `member` is who `query` names, by name or email. */
const matches = (member: Member, query: string): boolean => {
  const words = query.trim().toLocaleLowerCase();
  return (
    words === "" ||
    `${member.name} ${member.email}`.toLocaleLowerCase().includes(words)
  );
};

/** The members, the team's own first, each part by name. */
const teamFirst = (
  members: readonly Member[],
  inTeam: readonly string[]
): Member[] => {
  const ours = new Set(inTeam);
  const rank = (member: Member): number => (ours.has(member.userId) ? 0 : 1);
  return members.toSorted(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)
  );
};

/** Whom the person ticked into a team (true) or out of it (false), by user ID. */
type Ticks = ReadonlyMap<string, boolean>;

/** Renames `team` to `name` if it changed, and puts on and takes off whom `ticks` says, who aren't already. */
const saveTeam = async (
  team: OrganizationTeam,
  name: string,
  ticks: Ticks
): Promise<void> => {
  if (name !== team.name) {
    await renameTeam(team.id, name);
  }
  const inTeam = new Set(team.memberIds);
  await fewAtOnce(
    [...ticks].filter(([userId, on]) => on !== inTeam.has(userId)),
    async ([userId, on]) => {
      await (on ? addTeamMember : removeTeamMember)(team.id, userId);
    }
  );
};

/** The team's dialog: open while `team` is given. */
export const TeamDialog = ({
  team,
  teams,
  members,
  onClose,
  onChanged,
}: {
  team: OrganizationTeam | undefined;
  teams: readonly OrganizationTeam[];
  members: readonly Member[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  // Only what the person changed, over the team as it is now: a colleague's
  // new name for it, or someone they put on meanwhile, stays.
  const [typed, setTyped] = useState<string>();
  const name = typed ?? team?.name ?? "";
  const [ticks, setTicks] = useState<Ticks>(new Map());
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState<string>();
  const { failure, run } = useTeamChange(onChanged);
  // oxlint-disable-next-line react/hook-use-state -- fixed as the dialog opens, never set
  const [first] = useState(team?.memberIds ?? []);
  const inTeam = new Set(team?.memberIds);
  const isChosen = ({ userId }: Member): boolean =>
    ticks.get(userId) ?? inTeam.has(userId);
  const tick = (userId: string, on: boolean): void => {
    setTicks((all) => {
      const next = new Map(all);
      // Put back, it is no change.
      if (on === inTeam.has(userId)) {
        next.delete(userId);
      } else {
        next.set(userId, on);
      }
      return next;
    });
  };
  const found = teamFirst(members, first).filter((member) =>
    matches(member, query)
  );
  const { drawn, mark, drawFor, startOver } = useDrawn(found.length, step);
  // After a refused save, count who is actually in the team and how many ticks still wait.
  const count = members.filter((member) =>
    failure === undefined ? isChosen(member) : inTeam.has(member.userId)
  ).length;
  const unsaved =
    failure === undefined
      ? 0
      : members.filter(
          (member) => isChosen(member) !== inTeam.has(member.userId)
        ).length;
  const saved = t`${plural(count, { one: "# person in the team", other: "# people in the team" })}`;
  const status =
    unsaved === 0
      ? saved
      : t`${plural(unsaved, {
          one: `${saved} · # change not saved`,
          other: `${saved} · # changes not saved`,
        })}`;
  const pendingFor = (member: Member): string | undefined => {
    if (failure === undefined) {
      return undefined;
    }
    const chosen = isChosen(member);
    if (chosen === inTeam.has(member.userId)) {
      return undefined;
    }
    return chosen ? t`Not added` : t`Not removed`;
  };
  const save = async (): Promise<void> => {
    const trimmed = name.trim();
    if (team === undefined) {
      return;
    }
    if (trimmed === "") {
      setProblem(t`Give the team a name.`);
      throw new Error("The team needs a name.");
    }
    if (isTaken(trimmed, teams, team.id)) {
      setProblem(t`There is a team with this name already.`);
      throw new Error("The name is taken.");
    }
    const current = team.name;
    // Core's refusal, in words: the staff list's, or that only admins change teams.
    const refused = await run(
      async () => {
        await saveTeam(team, trimmed, ticks);
      },
      t`${current} couldn't be saved. Try again.`
    );
    if (refused !== undefined) {
      throw new Error(refused);
    }
    onClose();
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open={team !== undefined}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{team?.name ?? ""}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.fields)}>
            <Field data-invalid={problem !== undefined} name="team-name">
              <FieldLabel>{t`Name`}</FieldLabel>
              <Input
                onValueChange={(value) => {
                  // Put back, it is no change.
                  setTyped(value === team?.name ? undefined : value);
                  setProblem(undefined);
                }}
                value={name}
              />
              {problem === undefined ? null : (
                <FieldError match>{problem}</FieldError>
              )}
            </Field>
            <section aria-label={t`People`} {...stylex.props(styles.people)}>
              <p {...stylex.props(styles.label)}>{t`People`}</p>
              <InputGroup>
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t`Find people`}
                  onValueChange={(value) => {
                    setQuery(value);
                    startOver();
                  }}
                  placeholder={t`Find people`}
                  type="search"
                  value={query}
                />
              </InputGroup>
              {/* The list scrolls inside the field, so the dialog keeps its size with forty people. */}
              <ScrollArea aria-label={t`People to tick`} style={styles.list}>
                {found.length === 0 ? (
                  <Empty size="sm">
                    <EmptyHeader>
                      <EmptyTitle>{t`No one by that name`}</EmptyTitle>
                      <EmptyDescription>
                        {t`Invite them from the people list first.`}
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <>
                    <ul
                      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
                      role="list"
                      {...stylex.props(styles.rows)}
                    >
                      {found.slice(0, drawn).map((member, at) => (
                        <PersonRow
                          at={at}
                          chosen={isChosen(member)}
                          key={member.userId}
                          member={member}
                          onFocusAt={drawFor}
                          onTick={tick}
                          pending={pendingFor(member)}
                          total={found.length}
                        />
                      ))}
                    </ul>
                    {mark}
                  </>
                )}
              </ScrollArea>
              {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- not every screen reader treats <output> as a live region */}
              <p role="status" {...stylex.props(styles.count)}>
                {status}
              </p>
            </section>
            {failure === undefined ? null : (
              <Alert variant="destructive">{failure}</Alert>
            )}
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            errorText={t`Not saved`}
            loadingText={t`Saving`}
            onClick={save}
          >
            {t`Save changes`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
