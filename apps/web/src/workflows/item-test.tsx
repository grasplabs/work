import type {
  WorkflowItemTest,
  WorkflowItemTestItem,
} from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";

import { useCore } from "../core/use-core.ts";
import { codeText } from "../errors/error-words.ts";
import { formatSince } from "../format.ts";
import { failureOf, RunStatusBadge } from "./run-detail.tsx";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";
import { endedLabel, endsUnseen } from "./run-status.ts";

// A test of the draft on recent real runs (GRA-513), as its test window
// shows it (test-draft.tsx): the draft runs once, at its revision, on what
// each of the builder's most recent runs started with, each a test run
// whose steps answer with the samples given, so nothing is sent. Read again
// each time one of its runs changed (run-reads.ts), newest first, as core
// keeps them; one that never started says why. A press on one opens how it
// went, and shows its way on the canvas.

const endedStatuses = new Set(["completed", "failed", "cancelled"]);

/** Whether every item of `test` is done: ended, refused, or removed. */
export const itemTestSettled = (test: WorkflowItemTest): boolean =>
  test.items.every(({ run }) => run === null || endedStatuses.has(run.status));

/**
 * The test on recent runs `started`, as it stands: followed until every
 * run of it ended, with why its last read failed and `retry`.
 */
export const useItemTest = (
  workflow: string,
  started: WorkflowItemTest | undefined
) => {
  const core = useCore();
  const [read, setRead] = useState<WorkflowItemTest>();
  const [failure, setFailure] = useState<string>();
  const retry = useRef<() => void>(undefined);
  const id = started?.id;
  const test = read !== undefined && read.id === id ? read : started;
  const settled = test === undefined || itemTestSettled(test);
  useEffect(() => {
    if (id === undefined || settled) {
      return () => {
        retry.current = undefined;
      };
    }
    const following = followRunReads(
      core,
      (last: WorkflowItemTest | undefined) =>
        new Map(
          (last?.items ?? []).flatMap(({ run }): [string, RunWatch][] =>
            run === null || endedStatuses.has(run.status)
              ? []
              : [
                  [
                    run.id,
                    async (session, onTold) =>
                      await session.workflowResources.watchCandidateRun(
                        workflow,
                        run.id,
                        onTold
                      ),
                  ],
                ]
          )
        ),
      async (session) => await session.workflowResources.itemTest(workflow, id),
      itemTestSettled,
      (next) => {
        setRead(next);
        setFailure(undefined);
      },
      setFailure
    );
    retry.current = following.retry;
    return following.stop;
  }, [core, id, settled, workflow]);
  return {
    test,
    settled,
    failure,
    retry: () => {
      retry.current?.();
    },
  };
};

/** One recent run, and how the draft did on what it started with. */
const ItemRow = ({
  item,
  onOpen,
}: {
  item: WorkflowItemTestItem;
  onOpen: (run: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const { run, refusal } = item;
  const when = formatSince(item.sourceCreatedAt);
  const why = refusal === null ? undefined : failureOf(refusal);
  const title = t({
    message: `With the input of ${when}`,
    context: "a test on what a real run started with, by when it started",
  });
  if (run === null) {
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription>
            {why === undefined
              ? t`Removed after a week`
              : t`Not tested: ${why}`}
          </ItemDescription>
        </ItemContent>
      </Item>
    );
  }
  return (
    <Item
      onClick={() => {
        onOpen(run.id);
      }}
      size="sm"
    >
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        {run.error === undefined ? null : (
          <ItemDescription>
            {codeText(run.error.code, run.error.message)}
          </ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        {endsUnseen(run) ? (
          <Badge size="sm">{i18n._(endedLabel)}</Badge>
        ) : (
          <RunStatusBadge status={run.status} />
        )}
      </ItemActions>
    </Item>
  );
};

/** The recent runs `test` tried the draft on, each opened by `onOpen`. */
export const ItemTestRuns = ({
  test,
  onOpen,
}: {
  test: WorkflowItemTest;
  onOpen: (run: string) => void;
}) => {
  const { t } = useLingui();
  return test.items.length === 0 ? (
    <Text color="muted" size="sm">
      {t`No recent run still keeps what it started with, so there was nothing to test on.`}
    </Text>
  ) : (
    <ItemGroup aria-label={t`Recent runs tested`} separated>
      {test.items.map((item) => (
        <ItemRow item={item} key={item.sourceRunId} onOpen={onOpen} />
      ))}
    </ItemGroup>
  );
};
