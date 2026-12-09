import type { Team, TeamGroup, Workspace } from "@grasp-os/shared/brain";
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
import { useState } from "react";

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
    flex: 1,
    minWidth: 0,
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
  groups.map((group, index) => ({
    key: group.id || `space-${index}`,
    id: group.id,
    name: group.name,
  }));

const initialMembership = (
  groups: readonly TeamGroup[],
  teams: readonly Team[]
): Record<string, string> => {
  const map: Record<string, string> = {};
  for (const team of teams) {
    map[team.id] = UNASSIGNED;
  }
  for (const [index, group] of groups.entries()) {
    const key = group.id || `space-${index}`;
    for (const teamId of group.teamIds) {
      map[teamId] = key;
    }
  }
  return map;
};

/**
 * Permission-gated dialog for admins to rename, reorder, add, or remove Brain
 * spaces and move teams between them. Persists directly to core and refreshes
 * the Brain sidebar, Overview, and 3D Map.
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
  const action = useCoreAction();
  const [spaces, setSpaces] = useState<DraftSpace[]>(() =>
    initialDrafts(workspace.teamGroups)
  );
  const [membership, setMembership] = useState<Record<string, string>>(() =>
    initialMembership(workspace.teamGroups, workspace.teams)
  );
  const [counter, setCounter] = useState(1);

  const resetDraft = () => {
    setSpaces(initialDrafts(workspace.teamGroups));
    setMembership(initialMembership(workspace.teamGroups, workspace.teams));
    action.clear();
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      resetDraft();
    }
    onOpenChange(next);
  };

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

  const addSpace = () => {
    const key = `new-space-${counter}`;
    setCounter((prev) => prev + 1);
    setSpaces((prev) => [...prev, { key, name: t`New space` }]);
  };

  const removeSpace = (key: string) => {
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
  };

  const assignTeam = (teamId: string, spaceKey: string) => {
    setMembership((prev) => ({ ...prev, [teamId]: spaceKey }));
  };

  const canSave =
    !action.busy && spaces.every((item) => item.name.trim().length > 0);

  const handleSave = async () => {
    if (!canSave) {
      return;
    }
    const payload = spaces.map((item) => ({
      ...(item.id === undefined ? {} : { id: item.id }),
      name: item.name.trim(),
      teamIds: workspace.teams
        .filter((team) => membership[team.id] === item.key)
        .map((team) => team.id),
    }));
    const saved = await action.run(
      async (session) => await session.brain.saveTeamGroups(payload)
    );
    if (saved !== undefined) {
      onOpenChange(false);
      await router.invalidate();
    }
  };

  const spaceOptions = [
    ...spaces.map((item) => ({
      value: item.key,
      label: item.name.trim() || t`Untitled space`,
    })),
    { value: UNASSIGNED, label: t`Other teams` },
  ];

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Organize Brain spaces`}</DialogTitle>
          <DialogDescription>
            {t`Rename spaces, change their order, or move teams into the space that fits how your organization works.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.body)}>
            <div {...stylex.props(styles.section)}>
              <div {...stylex.props(styles.sectionHead)}>
                <h3 {...stylex.props(styles.sectionTitle)}>{t`Spaces`}</h3>
                <Button onClick={addSpace} size="xs" variant="ghost">
                  <Icon icon={PlusIcon} />
                  {t`Add space`}
                </Button>
              </div>
              {spaces.length === 0 ? (
                <p {...stylex.props(styles.emptyHint)}>
                  {t`No spaces yet. Add a space to organize your teams.`}
                </p>
              ) : (
                <div {...stylex.props(styles.spaceList)}>
                  {spaces.map((item, index) => (
                    <div key={item.key} {...stylex.props(styles.spaceRow)}>
                      <div {...stylex.props(styles.spaceInput)}>
                        <Input
                          aria-label={t`Space name`}
                          onChange={(event) => {
                            renameSpace(item.key, event.target.value);
                          }}
                          placeholder={t`Space name`}
                          size="sm"
                          value={item.name}
                        />
                      </div>
                      <div {...stylex.props(styles.rowActions)}>
                        <Button
                          aria-label={t`Move up`}
                          disabled={index === 0}
                          onClick={() => {
                            moveSpace(index, -1);
                          }}
                          size="icon-xs"
                          variant="ghost"
                        >
                          <Icon icon={ArrowUpIcon} />
                        </Button>
                        <Button
                          aria-label={t`Move down`}
                          disabled={index === spaces.length - 1}
                          onClick={() => {
                            moveSpace(index, 1);
                          }}
                          size="icon-xs"
                          variant="ghost"
                        >
                          <Icon icon={ArrowDownIcon} />
                        </Button>
                        <Button
                          aria-label={t`Remove space`}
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
                  ))}
                </div>
              )}
            </div>

            {workspace.teams.length > 0 ? (
              <div {...stylex.props(styles.section)}>
                <h3 {...stylex.props(styles.sectionTitle)}>{t`Teams`}</h3>
                <div {...stylex.props(styles.teamList)}>
                  {workspace.teams.map((team, index) => (
                    <div
                      key={team.id}
                      {...stylex.props(
                        styles.teamRow,
                        index === workspace.teams.length - 1 &&
                          styles.teamRowLast
                      )}
                    >
                      <span {...stylex.props(styles.teamName)}>
                        {team.name}
                      </span>
                      <div {...stylex.props(styles.teamSelect)}>
                        <Select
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
      </DialogContent>
    </Dialog>
  );
};
