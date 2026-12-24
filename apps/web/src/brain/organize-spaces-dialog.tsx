import {
  teamGroupNameMax,
  teamGroupsMax,
  teamGroupTeamsMax,
} from "@grasp-os/shared/brain";
import type { Team, TeamGroup, Workspace } from "@grasp-os/shared/brain";
import { errorCodeOf } from "@grasp-os/shared/errors";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Input } from "@grasp-os/ui/components/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Icon,
  PlusIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { ErrorText } from "../error-text.tsx";
import { useCoreAction } from "../use-core-action.ts";

interface DraftSpace {
  key: string;
  id?: string;
  name: string;
}

const UNASSIGNED = "__unassigned__";

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  sectionHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  sectionTitle: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightSemibold,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    color: colors.mutedForeground,
  },
  spaceList: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  spaceRow: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
  },
  spaceInput: {
    flexGrow: 1,
    minWidth: 0,
  },
  rowError: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
  reload: { alignSelf: "flex-start" },
  spaceItem: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
  },
  rowActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  teamList: {
    display: "flex",
    flexDirection: "column",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.border,
    overflow: "hidden",
  },
  teamRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  teamRowLast: {
    borderBottomWidth: 0,
  },
  teamName: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  teamSelect: {
    flexShrink: 0,
    minWidth: "160px",
  },
  emptyHint: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

const initialDrafts = (groups: readonly TeamGroup[]): DraftSpace[] =>
  groups.map((group) => ({ key: group.id, id: group.id, name: group.name }));

const initialMembership = (
  groups: readonly TeamGroup[],
  teams: readonly Team[]
): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const team of teams) {
    map[team.id] = UNASSIGNED;
  }
  for (const group of groups) {
    for (const teamId of group.teamIds) {
      map[teamId] = group.id;
    }
  }
  return map;
};

/**
 * The editor itself, mounted afresh for each opening from the workspace as it was then (`opened`):
 * nothing a cancelled opening typed, and nothing from before a save, comes back. Its teams and
 * revision are the ones its draft was made from, and it saves in place of that set
 * (`teamGroupsRevision`): a newer revision never vouches for a draft made from an older one. When
 * someone changed the spaces since, it keeps the draft and offers to reload them.
 */
const SpacesEditor = ({
  opened,
  onSaved,
  onReload,
}: {
  opened: Workspace;
  onSaved: () => Promise<void>;
  onReload: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const action = useCoreAction();
  const [spaces, setSpaces] = useState<DraftSpace[]>(() =>
    initialDrafts(opened.teamGroups)
  );
  const [membership, setMembership] = useState<Record<string, string>>(() =>
    initialMembership(opened.teamGroups, opened.teams)
  );
  const [counter, setCounter] = useState(1);
  const [stale, setStale] = useState(false);
  const [reloading, setReloading] = useState(false);
  // Where focus goes once the rows a change drew are there: a row's name,
  // or Add ("") when no row is left.
  const focusNext = useRef<string>(undefined);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const locked = action.busy || reloading;

  useEffect(() => {
    const key = focusNext.current;
    if (key === undefined) {
      return;
    }
    focusNext.current = undefined;
    const input = inputs.current.get(key);
    if (input === undefined) {
      addButton.current?.focus();
    } else {
      input.focus();
      input.select();
    }
  });

  const renameSpace = (key: string, name: string) => {
    setSpaces((prev) =>
      prev.map((spaceItem) =>
        spaceItem.key === key ? { ...spaceItem, name } : spaceItem
      )
    );
  };

  const moveSpace = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= spaces.length) {
      return;
    }
    setSpaces((prev) => {
      const next = [...prev];
      const current = next[index];
      const swapped = next[target];
      if (!current || !swapped) {
        return prev;
      }
      next[index] = swapped;
      next[target] = current;
      return next;
    });
  };

  const full = spaces.length >= teamGroupsMax;

  const addSpace = () => {
    if (full) {
      return;
    }
    const key = `new-space-${counter}`;
    setCounter((prev) => prev + 1);
    setSpaces((prev) => [...prev, { key, name: t`New space` }]);
    focusNext.current = key;
  };

  const removeSpace = (key: string) => {
    const index = spaces.findIndex((item) => item.key === key);
    const neighbour = spaces[index + 1] ?? spaces[index - 1];
    setSpaces((prev) => prev.filter((item) => item.key !== key));
    setMembership((prev) => {
      const next = { ...prev };
      for (const [teamId, spaceKey] of Object.entries(next)) {
        if (spaceKey === key) {
          next[teamId] = UNASSIGNED;
        }
      }
      return next;
    });
    // To the next row's name, else the one before; with none left, to Add space.
    focusNext.current = neighbour?.key ?? "";
  };

  const assignTeam = (teamId: string, spaceKey: string) => {
    setMembership((prev) => ({ ...prev, [teamId]: spaceKey }));
  };

  const unnamed = (item: DraftSpace) => item.name.trim().length === 0;
  const teamsOf = (item: DraftSpace) =>
    opened.teams.filter((team) => membership[team.id] === item.key);
  const crowded = (item: DraftSpace) =>
    teamsOf(item).length > teamGroupTeamsMax;
  const canSave =
    !locked && !stale && !spaces.some(unnamed) && !spaces.some(crowded);

  const handleSave = async () => {
    if (!canSave) {
      return;
    }
    const payload = spaces.map((item) => ({
      ...(item.id === undefined ? {} : { id: item.id }),
      name: item.name.trim(),
      teamIds: teamsOf(item).map((team) => team.id),
    }));
    let changed = false;
    const saved = await action.run(async (session) => {
      try {
        return await session.brain.saveTeamGroups(
          opened.teamGroupsRevision,
          payload
        );
      } catch (error) {
        changed = errorCodeOf(error) === "brain.spaces_changed";
        throw error;
      }
    });
    setStale(changed);
    if (saved !== undefined) {
      await onSaved();
    }
  };

  const reload = async () => {
    setReloading(true);
    // A reload that fails leaves the editor open to try again.
    await onReload().finally(() => {
      setReloading(false);
    });
  };

  const spaceOptions = [
    ...spaces.map((item) => ({
      value: item.key,
      label: item.name.trim() || t`Untitled space`,
    })),
    { value: UNASSIGNED, label: t`Other teams` },
  ];

  return (
    <>
      <DialogBody>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.section)}>
            <div {...stylex.props(styles.sectionHead)}>
              <h3 {...stylex.props(styles.sectionTitle)}>{t`Spaces`}</h3>
              <Button
                disabled={locked || full}
                onClick={addSpace}
                ref={addButton}
                size="xs"
                variant="ghost"
              >
                <Icon icon={PlusIcon} />
                {t`Add space`}
              </Button>
            </div>
            {full ? (
              <p {...stylex.props(styles.emptyHint)}>
                {t`You can have up to ${teamGroupsMax} spaces. Remove one to add another.`}
              </p>
            ) : null}
            {spaces.length === 0 ? (
              <p {...stylex.props(styles.emptyHint)}>
                {t`No spaces yet. Add a space to organize your teams.`}
              </p>
            ) : (
              <div {...stylex.props(styles.spaceList)}>
                {spaces.map((item, index) => {
                  const name = item.name.trim() || t`Untitled space`;
                  const position = index + 1;
                  const errorId = `${item.key}-error`;
                  const invalid = unnamed(item) || crowded(item);
                  return (
                    <div key={item.key} {...stylex.props(styles.spaceItem)}>
                      <div {...stylex.props(styles.spaceRow)}>
                        <Input
                          aria-describedby={invalid ? errorId : undefined}
                          aria-invalid={invalid}
                          aria-label={t`Name of space ${position}`}
                          disabled={locked}
                          maxLength={teamGroupNameMax}
                          onChange={(event) => {
                            renameSpace(item.key, event.target.value);
                          }}
                          placeholder={t`Space name`}
                          ref={(element) => {
                            if (element === null) {
                              inputs.current.delete(item.key);
                            } else {
                              inputs.current.set(item.key, element);
                            }
                          }}
                          size="sm"
                          style={styles.spaceInput}
                          value={item.name}
                        />
                        <div {...stylex.props(styles.rowActions)}>
                          <Button
                            aria-label={t`Move space ${position}, ${name}, up`}
                            disabled={locked || index === 0}
                            onClick={() => {
                              moveSpace(index, -1);
                            }}
                            size="icon-xs"
                            variant="ghost"
                          >
                            <Icon icon={ArrowUpIcon} />
                          </Button>
                          <Button
                            aria-label={t`Move space ${position}, ${name}, down`}
                            disabled={locked || index === spaces.length - 1}
                            onClick={() => {
                              moveSpace(index, 1);
                            }}
                            size="icon-xs"
                            variant="ghost"
                          >
                            <Icon icon={ArrowDownIcon} />
                          </Button>
                          <Button
                            aria-label={t`Remove space ${position}, ${name}`}
                            disabled={locked}
                            onClick={() => {
                              removeSpace(item.key);
                            }}
                            size="icon-xs"
                            variant="ghost"
                          >
                            <Icon icon={TrashIcon} />
                          </Button>
                        </div>
                      </div>
                      {unnamed(item) ? (
                        <p id={errorId} {...stylex.props(styles.rowError)}>
                          {t`Give space ${position} a name.`}
                        </p>
                      ) : null}
                      {!unnamed(item) && crowded(item) ? (
                        <p id={errorId} {...stylex.props(styles.rowError)}>
                          {t`Space ${position} can hold up to ${teamGroupTeamsMax} teams. Move some to another space.`}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {opened.teams.length > 0 ? (
            <div {...stylex.props(styles.section)}>
              <h3 {...stylex.props(styles.sectionTitle)}>{t`Teams`}</h3>
              <div {...stylex.props(styles.teamList)}>
                {opened.teams.map((team, index) => (
                  <div
                    key={team.id}
                    {...stylex.props(
                      styles.teamRow,
                      index === opened.teams.length - 1 && styles.teamRowLast
                    )}
                  >
                    <span {...stylex.props(styles.teamName)}>{team.name}</span>
                    <div {...stylex.props(styles.teamSelect)}>
                      <Select
                        disabled={locked}
                        items={spaceOptions}
                        onValueChange={(value) => {
                          if (typeof value === "string") {
                            assignTeam(team.id, value);
                          }
                        }}
                        value={membership[team.id] ?? UNASSIGNED}
                      >
                        <SelectTrigger
                          aria-label={t`Space for ${team.name}`}
                          size="sm"
                          variant="ghost"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent />
                      </Select>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {action.failure === undefined ? null : (
            <ErrorText>{action.failure}</ErrorText>
          )}
          {stale ? (
            <Button
              disabled={reloading}
              onClick={() => {
                void reload();
              }}
              size="sm"
              style={styles.reload}
              variant="outline"
            >
              {t`Reload spaces`}
            </Button>
          ) : null}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button disabled={action.busy} variant="outline">
            {t`Cancel`}
          </Button>
        </DialogClose>
        <Button
          disabled={!canSave}
          onClick={() => {
            void handleSave();
          }}
        >
          {action.busy ? t`Saving…` : t`Save changes`}
        </Button>
      </DialogFooter>
    </>
  );
};

/**
 * Permission-gated dialog for admins to rename, reorder, add, or remove Brain
 * spaces and move teams between them. Persists directly to core and refreshes
 * the Brain sidebar and Overview.
 */
export const OrganizeSpacesDialog = ({
  open,
  onOpenChange,
  workspace,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspace: Workspace;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  // Each opening, and each reload, mounts its own editor from the workspace as it is then, kept
  // while it is open whatever the route reads meanwhile.
  const [round, setRound] = useState(0);
  const [opened, setOpened] = useState(workspace);
  const [wasOpen, setWasOpen] = useState(open);
  const [reloaded, setReloaded] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setRound(round + 1);
      setOpened(workspace);
    }
  }
  if (reloaded) {
    setReloaded(false);
    setRound(round + 1);
    setOpened(workspace);
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Organize Brain spaces`}</DialogTitle>
          <DialogDescription>
            {t`Rename spaces, change their order, or move teams into the space that fits how your organization works.`}
          </DialogDescription>
        </DialogHeader>
        <SpacesEditor
          key={round}
          onReload={async () => {
            await router.invalidate();
            setReloaded(true);
          }}
          onSaved={async () => {
            onOpenChange(false);
            await router.invalidate();
          }}
          opened={opened}
        />
      </DialogContent>
    </Dialog>
  );
};
