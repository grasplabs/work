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

/** How many are in a team, said under its name. */
const useCounted = (count: number): string => {
  const { t } = useLingui();
  return count === 0
    ? t`No one yet: open it to add people`
    : t`${plural(count, { one: "# person", other: "# people" })}`;
};

/**
 * One team: its name, which opens its dialog; how many are in it; its
 * people as a stack of faces; and a menu to rename it (in its dialog) or
 * delete it, which asks first in the list's one delete dialog.
 */
const TeamRow = ({
  team,
  members,
  nameRef,
  busy,
  failure,
  onOpen,
  onDelete,
}: {
  team: OrganizationTeam;
  members: readonly Member[];
  /** The name's button, where focus lands when a team beside it is deleted. */
  nameRef: Ref<HTMLButtonElement>;
  /** Being deleted: its menu is off until the teams are read again. */
  busy: boolean;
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
  const counted = useCounted(people.length);
  return (
    <Item size="xs">
      <ItemContent>
        <ItemTitle>
          {/* The name opens the team: the row holds a menu, so it can't be one link. */}
          <button
            onClick={onOpen}
            ref={nameRef}
            type="button"
            {...stylex.props(styles.open, focusRingText)}
          >
            {name}
          </button>
        </ItemTitle>
        <ItemDescription>
          <RowNote failure={failure}>{counted}</RowNote>
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <span {...stylex.props(styles.ends)}>
          {people.length > 0 ? (
            <AvatarGroup aria-label={t`People in ${name}`} items={people} />
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={t`Actions for ${name}`}
                disabled={busy}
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
        </span>
      </ItemActions>
    </Item>
  );
};

/** The team the delete dialog asks about, whether it is open, and why core kept it. */
interface Deleting {
  team: OrganizationTeam;
  open: boolean;
  failure?: string;
}

/**
 * The list's one delete dialog. It stays mounted whether or not any team is
 * left, so its answer can take the team's row away and focus still lands
 * where `finalFocus` names.
 */
const DeleteTeamDialog = ({
  deleting,
  onOpenChange,
  onDelete,
  finalFocus,
}: {
  deleting: Deleting | undefined;
  onOpenChange: (open: boolean) => void;
  /** Deletes the team; throws when core kept it, so the button says so. */
  onDelete: (team: OrganizationTeam) => Promise<void>;
  finalFocus: () => HTMLElement | undefined;
}) => {
  const { t } = useLingui();
  const name = deleting?.team.name ?? "";
  return (
    <AlertDialog onOpenChange={onOpenChange} open={deleting?.open ?? false}>
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Delete ${name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`What is shared with this team stops being shared with its members through it, and the workflows it owns no longer have a team. Its members stay in the organization.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {/* Why core refused it, where the person is: the staff list's, or that only admins change teams. */}
        {deleting?.failure === undefined ? null : (
          <Alert variant="destructive">{deleting.failure}</Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            errorText={t`Not deleted`}
            loadingText={t`Deleting`}
            onClick={async () => {
              if (deleting !== undefined) {
                await onDelete(deleting.team);
              }
            }}
            variant="destructive"
          >
            {t`Delete`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** The organization's teams, once read: a second card under the people. */
const TeamsList = ({
  data,
  onChanged,
}: {
  data: TeamsData;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const { teams, members } = data;
  const [opened, setOpened] = useState<string>();
  const open = teams.find(({ id }) => id === opened);
  const [deleting, setDeleting] = useState<Deleting>();
  const removal = useTeamChange(onChanged);
  const newTeam = useRef<HTMLButtonElement>(null);
  const names = useRef(new Map<string, HTMLButtonElement>());
  // Where focus goes once a team is deleted: the name of the team after it
  // (else before it), or New team once none is left. Unset, the dialog
  // gives focus back to what opened it.
  const landing = useRef<HTMLElement>(undefined);
  const remove = async (team: OrganizationTeam): Promise<void> => {
    const { name } = team;
    const at = teams.findIndex(({ id }) => id === team.id);
    const beside = teams[at + 1] ?? teams[at - 1];
    const refused = await removal.run(
      async () => {
        await deleteTeam(team.id);
        // Closed before the teams are read again, which takes the row
        // that opened it away.
        landing.current =
          (beside === undefined
            ? newTeam.current
            : names.current.get(beside.id)) ?? undefined;
        setDeleting({ team, open: false });
      },
      t`${name} couldn't be deleted. Try again.`
    );
    if (refused !== undefined) {
      setDeleting((was) =>
        was?.team.id === team.id ? { ...was, failure: refused } : was
      );
      throw new Error(refused);
    }
  };
  return (
    <>
      <SettingsGroup
        actions={
          <NewTeamButton onChanged={onChanged} ref={newTeam} teams={teams} />
        }
        flush={teams.length > 0}
        title={t`Teams`}
      >
        {teams.length === 0 ? (
          <Text color="muted">{t`No teams yet.`}</Text>
        ) : (
          <ItemGroup separated aria-label={t`Teams`}>
            {teams.map((team) => (
              <TeamRow
                busy={removal.busy && deleting?.team.id === team.id}
                failure={
                  deleting?.team.id === team.id && !deleting.open
                    ? deleting.failure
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
                  landing.current = undefined;
                  setDeleting({ team, open: true });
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
        <DeleteTeamDialog
          deleting={deleting}
          finalFocus={() => landing.current}
          onDelete={remove}
          onOpenChange={(next) => {
            setDeleting((was) =>
              was === undefined ? was : { ...was, open: next }
            );
          }}
        />
      </SettingsGroup>
      {/* Whom the directory leaves to place, and the hand pins: each only while it lists someone. */}
      <DirectoryPlacementSections
        onChanged={onChanged}
        placement={data.placement}
        teams={teams}
      />
    </>
  );
};

/**
 * The Teams tab, as its route read it (`readTeams`); `reread` has the
 * route read it again after each change, and waits for that.
 */
export const TeamsPanel = ({
  loaded,
  reread,
}: {
  loaded: Loaded<TeamsData>;
  reread: () => Promise<void>;
}) => {
  const { t } = useLingui();
  return loaded.state === "ready" ? (
    <TeamsList data={loaded.data} onChanged={reread} />
  ) : (
    <SettingsGroup title={t`Teams`}>
      <NotLoadedState heading="h3" page={loaded} reread={reread} />
    </SettingsGroup>
  );
};
