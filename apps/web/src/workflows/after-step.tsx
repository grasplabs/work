import { isRecord } from "@grasp-os/shared/json";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SplitIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../format.ts";
import { answerWays, followingSteps } from "./after-approval.ts";
import { mayPartNoReply } from "./answer-branch.ts";
import { recordName, stepTitle } from "./canvas/step-words.ts";
import {
  documentOrEmpty,
  expressionOf,
  stepRecordsOf,
} from "./draft-document.ts";
import { expressionParserLoaded } from "./expression-reads.ts";
import { AddButton } from "./field-parts.tsx";
import type { After, FormState } from "./form-state.ts";
import { shortList } from "./kind-parts.tsx";
import { neverRuns } from "./never-runs.ts";
import { NamedRows, PanelRow } from "./panel-frame.tsx";
import { popup } from "./popup.styles.ts";
import { recordOf } from "./step-fields.tsx";
import type { StepRecord } from "./step-fields.tsx";
import { workflowResult } from "./step-readers.ts";

// What follows a step that asks for approval, or a branch: where each answer
// goes, and what runs whichever way it does.

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: space["2"] },
  // A field's name with what adds to it at the end, as words with data have
  // it; under it where one line hasn't the room.
  sectionHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
  },
});

/** The steps a way of a branch holds: none where it has no list yet. */
const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

/**
 * What each answer adds: the steps of a branch's way for it, less those
 * past one that ends the run there. What follows the branch for every
 * answer is none of theirs, so a way with nothing of its own says no more
 * than that.
 */
const useWays = (): ((
  step: StepRecord,
  branch: StepRecord | undefined
) => After["ways"]) => {
  const { t } = useLingui();
  const way = (name: string, steps: readonly unknown[]) => {
    const never = neverRuns({ steps });
    const run = steps
      .filter((each) => isRecord(each))
      .filter(({ id }) => !never.has(String(id)));
    return {
      name,
      says: shortList(run.map(recordName)) || t`No extra steps`,
    };
  };
  return (step, branch) => {
    if (branch === undefined) {
      return [];
    }
    const yes = way(
      t({ message: "Approved", context: "a person's answer" }),
      listOf(branch.then)
    );
    const declined = t({ message: "Declined", context: "a person's answer" });
    const no = listOf(branch.else);
    const [first, ...rest] = no;
    const inner = recordOf(first);
    const asks = expressionOf(inner?.condition) ?? "";
    // A branch on no reply first in its No: what follows that is for both.
    const isApart =
      inner?.type === "if" &&
      inner.if === undefined &&
      [".", "?."].some((link) =>
        answerWays.unanswered(String(step.id), link).includes(asks)
      );
    if (isApart) {
      return [
        yes,
        way(declined, [...listOf(inner.else), ...rest]),
        way(t({ message: "No reply", context: "a person's answer" }), [
          ...listOf(inner.then),
          ...rest,
        ]),
      ];
    }
    return [
      yes,
      way(
        step.timeout === undefined
          ? declined
          : t({
              message: "Declined or no reply",
              context: "a person's answer",
            }),
        no
      ),
    ];
  };
};

/** What follows a step that asks for approval, or a branch that always runs, as its panel says it: nothing after any other. */
export const useAfter = (): ((
  source: string,
  step: StepRecord,
  onUnderYes: () => void,
  offered: boolean
) => After) => {
  const { t } = useLingui();
  const waysOf = useWays();
  return (source, step, onUnderYes, offered) => {
    const follows =
      step.type === "decide" || (step.type === "if" && step.if === undefined);
    // Known once the format's parser is there, as who reads them is.
    if (!follows || !expressionParserLoaded()) {
      return {
        names: [],
        goesOn: follows,
        branched: false,
        readers: [],
        ways: [],
        partable: false,
        onUnderYes: undefined,
      };
    }
    const { steps, branched, goesOn, into, movable, readers } = followingSteps(
      source,
      String(step.id)
    );
    const records = stepRecordsOf(documentOrEmpty(source));
    const titles = new Map(records.map((each) => [each.id, each.title]));
    const loose = steps.filter(({ ruled }) => !ruled);
    return {
      names: loose.map((each) => stepTitle(each.id, each.title)),
      goesOn,
      branched,
      readers: readers.map((reader) => {
        const title = titles.get(reader);
        return reader === workflowResult
          ? t`the workflow's result`
          : stepTitle(reader, typeof title === "string" ? title : undefined);
      }),
      ways: waysOf(
        step,
        into === undefined ? undefined : records.find(({ id }) => id === into)
      ),
      partable:
        step.type === "decide" && mayPartNoReply(source, String(step.id)),
      onUnderYes: offered && movable ? onUnderYes : undefined,
    };
  };
};

/**
 * Adds a branch on an answer. Where there is a time after which none came,
 * its builder says whether that goes with a refusal or a way of its own;
 * else there is nothing to choose, and one press adds it.
 */
const BranchButton = ({
  prominent = false,
  timed,
  locked,
  onBranch,
}: {
  /** It mends what an alert says, in it. */
  prominent?: boolean;
  timed: boolean;
  locked: boolean;
  onBranch: (apart: boolean) => void;
}) => {
  const { t } = useLingui();
  const words = t`Branch on the answer`;
  const press = timed
    ? {}
    : {
        onClick: () => {
          onBranch(false);
        },
      };
  const button = prominent ? (
    <Button
      {...press}
      disabled={locked}
      size="xs"
      type="button"
      variant="outline"
    >
      <Icon icon={SplitIcon} />
      {words}
    </Button>
  ) : (
    <AddButton {...press} disabled={locked} icon={SplitIcon} inline>
      {words}
    </AddButton>
  );
  return timed ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={locked}>
        {button}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" style={popup.compact}>
        <DropdownMenuItem
          onSelect={() => {
            onBranch(false);
          }}
        >
          {t`Approved · Declined or no reply`}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            onBranch(true);
          }}
        >
          {t`Approved · Declined · No reply`}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    button
  );
};

/**
 * What a "no" changes, only where it matters: said in one line where steps
 * run whatever people answer, with the one change that mends it. Those
 * right after it go under Yes, as its builder asks and Undo takes back;
 * where they can't, or only steps past the branch or loop it stands in
 * follow, a branch says what comes of each answer. One there already is no
 * safeguard for what follows it, unless one of its ways ends the run. With
 * nothing after it and nothing reading it, it says that every answer goes on
 * the same way and offers a branch; once one is there, `AnswerWays` says
 * where each answer goes.
 */
export const AfterAnswer = ({
  isRead,
  timed,
  after: { names, goesOn, branched, readers: outside, onUnderYes },
  locked,
  onBranch,
}: Pick<FormState, "isRead" | "after" | "locked" | "onBranch"> & {
  /** Whether it waits for an answer no longer than a time. */
  timed: boolean;
}) => {
  const { t } = useLingui();
  if (names.length === 0 && !goesOn) {
    // Something reads the answer: it matters already.
    return isRead || branched || onBranch === undefined ? null : (
      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.sectionHead)}>
          <Text as="div" color="default" size="sm" weight="medium">
            {t({ message: "What happens next", context: "a person's answer" })}
          </Text>
          <BranchButton locked={locked} onBranch={onBranch} timed={timed} />
        </div>
        <Text color="muted" size="sm">
          {timed
            ? t`The workflow continues the same way whether it's approved, declined or not answered in time.`
            : t`The workflow continues the same way whether it's approved or declined.`}
        </Text>
      </div>
    );
  }
  const [name = ""] = names;
  const count = names.length;
  const others = formatList([...outside]);
  const branch =
    onBranch !== undefined && !branched ? (
      <BranchButton
        locked={locked}
        onBranch={onBranch}
        prominent
        timed={timed}
      />
    ) : null;
  const action =
    onUnderYes === undefined ? (
      branch
    ) : (
      <Button
        disabled={locked}
        onClick={onUnderYes}
        size="xs"
        type="button"
        variant="outline"
      >
        {t`Run only after a yes`}
      </Button>
    );
  return (
    <Alert appearance="subtle" variant="warning">
      <AlertDescription>
        {count === 0
          ? t`The workflow continues even if it isn't approved.`
          : plural(count, {
              one: `“${name}” runs even if it isn't approved.`,
              other: "# later steps run even if it isn't approved.",
            })}
        {outside.length === 0 ? null : (
          <div>{t`Running later steps only after a yes could leave ${others} without data.`}</div>
        )}
      </AlertDescription>
      {action === null ? null : <AlertAction>{action}</AlertAction>}
    </Alert>
  );
};

/** Where each answer goes, a row that opens: settled, so out of the way; and a way of its own for no reply, which goes with a refusal till then. */
export const AnswerWays = ({
  ways,
  last,
  locked,
  onPartNoReply,
}: Pick<After, "ways"> &
  Pick<FormState, "locked" | "onPartNoReply"> & { last: boolean }) => {
  const { t } = useLingui();
  const count = ways.length;
  return count === 0 ? null : (
    <PanelRow
      label={t({ message: "What happens next", context: "a person's answer" })}
      last={last}
      summary={plural(count, { one: "# path", other: "# paths" })}
    >
      <div {...stylex.props(styles.section)}>
        <NamedRows rows={ways} />
        {onPartNoReply === undefined ? null : (
          <AddButton disabled={locked} icon={SplitIcon} onClick={onPartNoReply}>
            {t`Separate no reply from declined`}
          </AddButton>
        )}
      </div>
    </PanelRow>
  );
};

/** What runs after a branch whose Yes is still empty, whichever way it went; and the one change that makes it Yes's. */
export const AfterBranch = ({
  after: { names, onUnderYes },
  locked,
}: {
  after: After;
  locked: boolean;
}) => {
  const { t } = useLingui();
  const [name = ""] = names;
  const count = names.length;
  return onUnderYes === undefined ? null : (
    <Alert appearance="subtle">
      <AlertDescription>
        {plural(count, {
          one: `“${name}” runs after both Yes and No.`,
          other: "# later steps run after both Yes and No.",
        })}
      </AlertDescription>
      <AlertAction>
        <Button
          disabled={locked}
          onClick={onUnderYes}
          size="xs"
          type="button"
          variant="outline"
        >
          {t`Run only on Yes`}
        </Button>
      </AlertAction>
    </Alert>
  );
};
