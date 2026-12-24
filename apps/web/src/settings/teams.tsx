import type { Member, OrganizationTeam } from "@grasp-os/shared/members";
import { Alert } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { AvatarGroup } from "@grasp-os/ui/components/avatar";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import {
  EllipsisIcon,
  Icon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useRef, useState } from "react";
import type { Ref } from "react";

import { formatList } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { DirectoryPlacementSections } from "./directory-placement.tsx";
import { RowNote, SettingsGroup } from "./section.tsx";
import { createTeam, deleteTeam } from "./team-changes.ts";
import { isTaken, TeamDialog } from "./team-members-dialog.tsx";
import type { TeamsData } from "./teams-read.ts";
import { useTeamChange } from "./use-team-change.ts";

// Teams, for admins (GRA-1296): the organization's teams, each with how
// many are in it; making one, renaming it, deleting it, and who is in it.
// Everything that is shared with a team ("Chosen teams") picks from these,
// and so does the onboarding's staff list, which names these same teams
// (GRA-2055). Better Auth checks the role on every
// change and core on every read; only admins see this tab at all.

const styles = stylex.create({
  // The team's name opens it: a button that looks like the row's title.
  open: {
    margin: 0,
    padding: 0,
    appearance: "none",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    borderRadius: radius.sm,
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: "0.2em",
  },
  ends: { display: "flex", alignItems: "center", gap: space["3"] },
});

/** A team's name, asked for in a dialog: for a new team, or a new name. */
const TeamNameDialog = ({
  open,
  onOpenChange,
  title,
  submit,
  initial,
  teams,
  except,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  submit: string;
  initial: string;
  teams: readonly OrganizationTeam[];
  /** The team being renamed, which may keep its own name. */
  except?: string;
  /** Saves the name; whether it went through, else why not. */
  onSave: (name: string) => Promise<string | undefined>;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const taken = isTaken(name, teams, except);
  const problem = taken ? t`There is a team with this name already.` : failure;
  const save = async (): Promise<void> => {
    if (taken) {
      return;
    }
    setBusy(true);
    const refused = await onSave(name.trim());
    setBusy(false);
    setFailure(refused);
    if (refused === undefined) {
      onOpenChange(false);
    }
  };
  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) {
          setName(initial);
          setFailure(undefined);
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Form
            aria-label={title}
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <Field data-invalid={problem !== undefined}>
              <FieldLabel>{t`Name`}</FieldLabel>
              <Input
                autoComplete="off"
                onValueChange={(value) => {
                  setName(value);
                  setFailure(undefined);
                }}
                required
                value={name}
              />
              <FieldError match="valueMissing">{t`Enter a name for the team.`}</FieldError>
              {problem === undefined ? null : (
                <FieldError match>{problem}</FieldError>
              )}
            </Field>
          </Form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button disabled={busy} form={formId} type="submit">
            {submit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The New team button, and its dialog. */
const NewTeamButton = ({
  ref,
  teams,
  onChanged,
}: {
  /** The button itself, where focus goes once the last team is deleted. */
  ref: Ref<HTMLButtonElement>;
  teams: readonly OrganizationTeam[];
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const { run } = useTeamChange(onChanged);
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
        ref={ref}
        size="sm"
        // Quiet and at the fields' height, as Invite beside the people.
        variant="outline"
      >
        <Icon icon={PlusIcon} />
        {t`New team`}
      </Button>
      <TeamNameDialog
        initial=""
        onOpenChange={setOpen}
        onSave={async (name) =>
          await run(
            async () => {
              await createTeam(name);
            },
            t`The team couldn't be created. Try again.`
          )
        }
        open={open}
        submit={t`Create team`}
        teams={teams}
        title={t`New team`}
      />
    </>
  );
};

/**
 * Who is in a team, said under its name: how many, or, where no dialog
 * opens to list them, who.
 */
const usePeopleSaid = (
  people: readonly { name: string }[],
  canChange: boolean
): string => {
  const { t } = useLingui();
  const count = people.length;
  if (count === 0) {
    return canChange ? t`No one yet: open it to add people` : t`No one yet`;
  }
  return canChange
    ? t`${plural(count, { one: "# person", other: "# people" })}`
    : formatList(people.map(({ name }) => name));
};

/**
 * One team: its name, which opens its dialog; how many are in it; its
 * people as a stack of faces; and a menu to rename it (in its dialog) or
 * delete it, which asks first in the list's one delete dialog. For someone
 * who can't change teams, its people by name instead.
 */
const TeamRow = ({
  canChange,
  team,
  members,
  nameRef,
  failure,
  onOpen,
  onDelete,
}: {
  canChange: boolean;
  team: OrganizationTeam;
  members: readonly Member[];
  /** The name's button, where focus lands when a team beside it is deleted. */
  nameRef: Ref<HTMLButtonElement>;
  /** Why core kept it, once its delete dialog is closed. */
  failure: string | undefined;
  onOpen: () => void;
  onDelete: () => void;
}) => {
  const { t } = useLingui();
  const { name } = team;
  // Only the organization's members count: someone removed is no longer in it.
  const byId = new Map(members.map((member) => [member.userId, member]));
  const people = team.memberIds.flatMap((userId) => {
    const member = byId.get(userId);
    return member === undefined ? [] : [{ name: member.name }];
  });
  const said = usePeopleSaid(people, canChange);
  return (
    <Item size="xs">
      <ItemContent>
        <ItemTitle>
          {/* The name opens the team: the row holds a menu, so it can't be one link. */}
          {canChange ? (
            <button
              onClick={onOpen}
              ref={nameRef}
              type="button"
              {...stylex.props(styles.open, focusRingText)}
            >
              {name}
            </button>
          ) : (
            name
          )}
        </ItemTitle>
        <ItemDescription>
          <RowNote failure={failure}>{said}</RowNote>
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <span {...stylex.props(styles.ends)}>
          {people.length > 0 ? (
            <AvatarGroup aria-label={t`People in ${name}`} items={people} />
          ) : null}
          {canChange ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  aria-label={t`Actions for ${name}`}
                  size="icon-sm"
                  variant="ghost"
                >
                  <Icon icon={EllipsisIcon} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem icon={PencilIcon} onSelect={onOpen}>
                  {t`Rename`}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  icon={TrashIcon}
                  onSelect={onDelete}
                  variant="destructive"
                >
                  {t`Delete`}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      </ItemActions>
    </Item>
  );
};

/** The team the delete dialog asks about, where it stood, whether it is open, and why core kept it. */
interface Asked {
  team: OrganizationTeam;
  at: number;
  open: boolean;
  failure?: string;
}

/** The organization's teams, once read: a second card under the people. */
const TeamsList = ({
  canChange,
  data,
  onChanged,
}: {
  canChange: boolean;
  data: TeamsData;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const { teams, members } = data;
  const [opened, setOpened] = useState<string>();
  const open = teams.find(({ id }) => id === opened);
  const [asked, setAsked] = useState<Asked>();
  const removal = useTeamChange(onChanged);
  const newTeam = useRef<HTMLButtonElement>(null);
  const names = useRef(new Map<string, HTMLButtonElement>());
  // The team as it is now: renamed meanwhile, its new name.
  const name =
    (teams.find(({ id }) => id === asked?.team.id) ?? asked?.team)?.name ?? "";
  const setOpen = (next: boolean) => {
    // Open for the whole delete, the list read again included: nothing closes it meanwhile.
    if (!removal.busy) {
      setAsked((was) => (was === undefined ? was : { ...was, open: next }));
    }
  };
  // Where focus goes as the dialog closes, from the list as it stands then: back to what opened
  // it while the team's row is there; else the team now where it stood (next, else previous),
  // else New team.
  const landing = (): HTMLElement | undefined => {
    if (asked === undefined || teams.some(({ id }) => id === asked.team.id)) {
      return undefined;
    }
    const here = teams[Math.min(asked.at, teams.length - 1)];
    return (
      (here === undefined ? undefined : names.current.get(here.id)) ??
      newTeam.current ??
      undefined
    );
  };
  const remove = async (team: OrganizationTeam): Promise<void> => {
    setAsked((was) => was && { ...was, failure: undefined });
    const refused = await removal.run(
      async () => {
        await deleteTeam(team.id);
      },
      t`${name} couldn't be deleted. Try again.`
    );
    setAsked(
      (was) => was && { ...was, open: refused !== undefined, failure: refused }
    );
    if (refused !== undefined) {
      throw new Error(refused);
    }
  };
  return (
    <>
      <SettingsGroup
        actions={
          canChange ? (
            <NewTeamButton onChanged={onChanged} ref={newTeam} teams={teams} />
          ) : undefined
        }
        description={
          canChange
            ? undefined
            : t`Only the company's own admins can change teams.`
        }
        flush={teams.length > 0}
        title={t`Teams`}
      >
        {teams.length === 0 ? (
          <Text color="muted">{t`No teams yet.`}</Text>
        ) : (
          <ItemGroup separated aria-label={t`Teams`}>
            {teams.map((team, at) => (
              <TeamRow
                canChange={canChange}
                failure={
                  asked?.team.id === team.id && !asked.open
                    ? asked.failure
                    : undefined
                }
                key={team.id}
                members={members}
                nameRef={(element) => {
                  if (element !== null) {
                    names.current.set(team.id, element);
                  }
                  return () => {
                    names.current.delete(team.id);
                  };
                }}
                onDelete={() => {
                  setAsked({ team, at, open: true });
                }}
                onOpen={() => {
                  setOpened(team.id);
                }}
                team={team}
              />
            ))}
          </ItemGroup>
        )}
        {/* A new dialog for each team opened, so it starts from that team's name and people. */}
        <TeamDialog
          key={open?.id ?? "closed"}
          members={members}
          onChanged={onChanged}
          onClose={() => {
            setOpened(undefined);
          }}
          team={open}
          teams={teams}
        />
        {/* Above the list, mounted with or without teams: its answer may empty the list. */}
        <AlertDialog
          dismissible={!removal.busy}
          onOpenChange={setOpen}
          open={asked?.open ?? false}
        >
          <AlertDialogContent finalFocus={landing}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t`Delete ${name}?`}</AlertDialogTitle>
              <AlertDialogDescription>
                {t`What is shared with this team stops being shared with its members through it, and the workflows it owns no longer have a team. Its members stay in the organization.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {/* Why core refused it, where the person is: the staff list's, or that only admins change teams. */}
            {asked?.failure === undefined ? null : (
              <Alert variant="destructive">{asked.failure}</Alert>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={removal.busy} />
              <Button
                errorText={t`Not deleted`}
                loadingText={t`Deleting`}
                onClick={async () => {
                  if (asked !== undefined) {
                    await remove(asked.team);
                  }
                }}
                variant="destructive"
              >
                {t`Delete`}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SettingsGroup>
      {/* Whom the directory leaves to place, and the hand pins: each only while it lists someone. */}
      <DirectoryPlacementSections
        canChange={canChange}
        onChanged={onChanged}
        placement={data.placement}
        teams={teams}
      />
    </>
  );
};

/**
 * The Teams tab, as its route read it (`readTeams`); `reread` has the
 * route read it again after each change, and waits for that. `canChange`
 * for the company's own admins: Better Auth takes no team change from
 * Grasp's staff, who are never members, so they see the teams as they are.
 */
export const TeamsPanel = ({
  canChange,
  loaded,
  reread,
}: {
  canChange: boolean;
  loaded: Loaded<TeamsData>;
  reread: () => Promise<void>;
}) => {
  const { t } = useLingui();
  return loaded.state === "ready" ? (
    <TeamsList canChange={canChange} data={loaded.data} onChanged={reread} />
  ) : (
    <SettingsGroup title={t`Teams`}>
      <NotLoadedState heading="h3" page={loaded} reread={reread} />
    </SettingsGroup>
  );
};
