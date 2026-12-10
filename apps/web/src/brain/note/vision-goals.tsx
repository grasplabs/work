import type { Goal } from "@grasp-os/shared/brain";
import { brainGoalNoticeMaxLength } from "@grasp-os/shared/brain-records";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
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
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  Icon,
  PencilIcon,
  PlusIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { ErrorText } from "../../error-text.tsx";
import { useCoreAction } from "../../use-core-action.ts";
import { listWorkflows } from "../../workflows/reads.ts";
import {
  newGoalRecords,
  relinkedRecords,
  rewordedRecords,
} from "../goal-records.ts";
import type { GoalWording } from "../goal-records.ts";

// The board's goals on the Vision page (decision 10 of the redesign): each
// goal, how the board would notice it, and how many of the company's
// workflows serve it, for everyone; for the company's admins also a new
// goal, a goal worded again (a new version: the old one stays in its
// history), and the workflows that serve each, linked and taken off. Each
// change is the brain's records (goal-records.ts), which core takes from
// admins alone and audits; the brain is read again after it.

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: space["5"] },
  list: { display: "flex", flexDirection: "column", gap: space["1"] },
  actions: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  rows: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-start",
    columnGap: space["4"],
    rowGap: space["2"],
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  goal: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    flexBasis: `calc(4 * ${space["16"]})`,
    minWidth: 0,
    overflowWrap: "break-word",
  },
  title: { fontWeight: font.weightMedium, color: colors.foreground },
  muted: { color: colors.mutedForeground },
  add: { alignSelf: "flex-start" },
});

/** Today in UTC, as the brain's records date a change: `YYYY-MM-DD`. */
const todayUtc = (): string => new Date().toISOString().slice(0, 10);

/** Longest a goal's title is, as the brain keeps it. */
const titleMaxLength = 200;

/** A goal's newest wording. */
const wordingOf = (goal: Goal): GoalWording => {
  const newest = goal.versions.at(-1);
  return {
    title: newest?.title ?? "",
    howWeNotice: newest?.howWeNotice ?? "",
  };
};

/** Whether `wording` says what `goal` already says. */
const sameWording = (goal: Goal | undefined, wording: GoalWording): boolean =>
  goal !== undefined &&
  wording.title.trim() === wordingOf(goal).title &&
  wording.howWeNotice.trim() === wordingOf(goal).howWeNotice;

/** The records that set `wording`: a new goal, or `goal` worded again. */
const wordingRecords = (goal: Goal | undefined, wording: GoalWording) => {
  const day = todayUtc();
  return goal === undefined
    ? newGoalRecords(wording, day)
    : rewordedRecords(goal.id, wording, day);
};

/** The records that link `chosen` of the `workflows` shown to `goal`. */
const linkRecords = (
  goal: Goal,
  workflows: readonly WorkflowSummary[],
  chosen: ReadonlySet<string>
) => {
  const picked = workflows
    .map(({ workflowId }) => workflowId)
    .filter((each) => chosen.has(each));
  // A linked workflow the list doesn't show (deleted since) stays linked.
  const shown = new Set<string>(workflows.map(({ workflowId }) => workflowId));
  const kept = goal.workflows.filter((each) => !shown.has(each));
  return relinkedRecords(goal, [...kept, ...picked], todayUtc());
};

/** `chosen` with `key` in or out. */
const toggled = (
  chosen: ReadonlySet<string>,
  key: string,
  checked: boolean
): ReadonlySet<string> => {
  const next = new Set(chosen);
  if (checked) {
    next.add(key);
  } else {
    next.delete(key);
  }
  return next;
};

/** Sets a new goal, or words `goal` again. */
const WordingDialog = ({
  goal,
  open,
  onOpenChange,
}: {
  /** The goal to word again; none to set a new one. */
  goal?: Goal;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const [wording, setWording] = useState<GoalWording>(() =>
    goal === undefined ? { title: "", howWeNotice: "" } : wordingOf(goal)
  );
  const canSave =
    wording.title.trim() !== "" && !sameWording(goal, wording) && !busy;
  /** Saves the wording; whether it was saved. */
  const saved = async (): Promise<boolean> => {
    const records = wordingRecords(goal, wording);
    const done = await run(
      async (session) => await session.brain.addRecords(records)
    );
    if (done === undefined) {
      return false;
    }
    await router.invalidate({ sync: true });
    return true;
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {goal === undefined ? t`New board goal` : t`Reword the goal`}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (canSave) {
                void (async () => {
                  if (await saved()) {
                    onOpenChange(false);
                  }
                })();
              }
            }}
            {...stylex.props(styles.form)}
          >
            <Field>
              <FieldLabel>{t`Goal`}</FieldLabel>
              <Input
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                disabled={busy}
                maxLength={titleMaxLength}
                onValueChange={(title) => {
                  setWording({ ...wording, title });
                }}
                placeholder={t`What does the board want to reach?`}
                value={wording.title}
              />
            </Field>
            <Field>
              <FieldLabel>{t`How we notice it`}</FieldLabel>
              <Textarea
                disabled={busy}
                maxLength={brainGoalNoticeMaxLength}
                onValueChange={(howWeNotice) => {
                  setWording({ ...wording, howWeNotice });
                }}
                placeholder={t`How will the company see that it is met?`}
                rows={3}
                value={wording.howWeNotice}
              />
            </Field>
            <ErrorText>{failure}</ErrorText>
          </form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            disabled={!canSave}
            errorText={t`Not saved`}
            loadingText={t`Saving`}
            onClick={async () => {
              if (!(await saved())) {
                // The dialog stays open, with core's reason above the buttons.
                throw new Error("The goal wasn't saved.");
              }
              onOpenChange(false);
            }}
          >
            {t`Save`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Links the company's workflows that serve `goal`, and takes others off. */
const WorkflowsDialog = ({
  goal,
  workflows,
  open,
  onOpenChange,
}: {
  goal: Goal;
  /** The workflows the admin may see. */
  workflows: readonly WorkflowSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(goal.workflows)
  );
  const { title } = wordingOf(goal);
  const save = async (): Promise<void> => {
    const records = linkRecords(goal, workflows, chosen);
    if (records.length === 0) {
      return;
    }
    const done = await run(
      async (session) => await session.brain.addRecords(records)
    );
    if (done === undefined) {
      // The dialog stays open, with core's reason above the buttons.
      throw new Error("The workflows weren't linked.");
    }
    await router.invalidate({ sync: true });
  };
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Workflows that serve ${title}`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {workflows.length === 0 ? (
            <Text color="muted">{t`There are no workflows to link yet.`}</Text>
          ) : (
            <div {...stylex.props(styles.list)}>
              {workflows.map((each) => {
                const key = each.workflowId;
                return (
                  <Field key={key} orientation="horizontal">
                    <Checkbox
                      checked={chosen.has(key)}
                      disabled={busy}
                      onCheckedChange={(checked) => {
                        setChosen(toggled(chosen, key, checked === true));
                      }}
                    />
                    <FieldLabel>{workflowLabel(each)}</FieldLabel>
                  </Field>
                );
              })}
            </div>
          )}
          <ErrorText>{failure}</ErrorText>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            disabled={busy}
            errorText={t`Not saved`}
            loadingText={t`Saving`}
            onClick={async () => {
              await save();
              onOpenChange(false);
            }}
          >
            {t`Save`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** What an admin changes of one goal, from its row. */
type Change = { goal: Goal; what: "wording" | "workflows" } | "new";

/** One goal's row: its newest wording, how many workflows serve it, and for an admin the ways to change it. */
const GoalRow = ({
  goal,
  busy,
  onChange,
}: {
  goal: Goal;
  busy: boolean;
  /** For an admin: opens a change of the goal. */
  onChange: ((change: Change) => void) | undefined;
}) => {
  const { t } = useLingui();
  const { title, howWeNotice } = wordingOf(goal);
  const count = goal.workflows.length;
  return (
    <li {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.goal)}>
        <span {...stylex.props(styles.title)}>
          <TextLink asChild variant="plain">
            <Link params={{ noteId: goal.id }} to="/brain/$noteId">
              {title}
            </Link>
          </TextLink>
        </span>
        {howWeNotice === "" ? null : (
          <span {...stylex.props(styles.muted)}>{howWeNotice}</span>
        )}
        <span {...stylex.props(styles.muted)}>
          {count === 0
            ? t`No workflow serves it yet`
            : t({
                message: plural(count, {
                  one: "# workflow serves it",
                  other: "# workflows serve it",
                }),
                comment: "How many workflows serve a board goal",
              })}
        </span>
      </span>
      {onChange === undefined ? null : (
        <span {...stylex.props(styles.actions)}>
          <Button
            aria-label={t`Reword ${title}`}
            onClick={() => {
              onChange({ goal, what: "wording" });
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={PencilIcon} />
            {t`Reword`}
          </Button>
          <Button
            aria-label={t`Workflows of ${title}`}
            disabled={busy}
            onClick={() => {
              onChange({ goal, what: "workflows" });
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={WorkflowIcon} />
            {t`Workflows`}
          </Button>
        </span>
      )}
    </li>
  );
};

/** Whether `change` is the given goal's change of `what`. */
const changeOf = (
  change: Change | undefined,
  what: "wording" | "workflows"
): Goal | undefined =>
  change !== undefined && change !== "new" && change.what === what
    ? change.goal
    : undefined;

/**
 * The board's goals, each a row, and for an admin (`canChange`) the ways
 * to change them and to add one: core refuses anyone else's change.
 */
export const VisionGoals = ({
  goals,
  canChange,
}: {
  goals: readonly Goal[];
  canChange: boolean;
}) => {
  const { t } = useLingui();
  const [change, setChange] = useState<Change>();
  const [workflows, setWorkflows] = useState<readonly WorkflowSummary[]>();
  const { busy, failure, run } = useCoreAction();
  const open = async (next: Change): Promise<void> => {
    if (
      next !== "new" &&
      next.what === "workflows" &&
      workflows === undefined
    ) {
      const listed = await run(listWorkflows);
      if (listed === undefined) {
        return;
      }
      setWorkflows(listed);
    }
    setChange(next);
  };
  const close = (isOpen: boolean): void => {
    if (!isOpen) {
      setChange(undefined);
      // Read again next time: a workflow may have changed meanwhile.
      setWorkflows(undefined);
    }
  };
  const rewording = changeOf(change, "wording");
  const linking = changeOf(change, "workflows");
  return (
    <>
      {goals.length === 0 ? (
        <Text color="muted" size="sm">
          {t`The board has set no goals yet.`}
        </Text>
      ) : (
        <ul aria-label={t`Board goals`} {...stylex.props(styles.rows)}>
          {goals.map((goal) => (
            <GoalRow
              busy={busy}
              goal={goal}
              key={goal.id}
              onChange={
                canChange
                  ? (next) => {
                      void open(next);
                    }
                  : undefined
              }
            />
          ))}
        </ul>
      )}
      {canChange ? (
        <Button
          onClick={() => {
            void open("new");
          }}
          size="sm"
          style={styles.add}
          variant="outline"
        >
          <Icon icon={PlusIcon} />
          {t`Add a goal`}
        </Button>
      ) : null}
      <ErrorText>{failure}</ErrorText>
      {change === "new" ? <WordingDialog onOpenChange={close} open /> : null}
      {rewording === undefined ? null : (
        <WordingDialog
          goal={rewording}
          key={rewording.id}
          onOpenChange={close}
          open
        />
      )}
      {linking === undefined || workflows === undefined ? null : (
        <WorkflowsDialog
          goal={linking}
          key={linking.id}
          onOpenChange={close}
          open
          workflows={workflows}
        />
      )}
    </>
  );
};
