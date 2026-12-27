import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { ArrowLeftIcon, Icon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";

import { useFocusLanding } from "../focus-landing.ts";
import { formatSince } from "../format.ts";
import { useUnderFlow } from "./canvas/panel-place.ts";
import { ItemTestRuns } from "./item-test.tsx";
import { useWorkflowPeople } from "./people-names.ts";
import type { WorkflowPeople } from "./people-names.ts";
import { PeopleUnread } from "./person-field.tsx";
import { RunReadFailed } from "./run-detail.tsx";
import { endedLabel, endsUnseen, runStatusLabels } from "./run-status.ts";
import { asksPerson } from "./sample-values.ts";
import { useApprovalWords } from "./test-answers.tsx";
import { Outcome, useStanding, useTookWords } from "./test-outcome.tsx";
import { branchOf, otherWay } from "./test-paths.ts";
import { nameOf } from "./test-run.ts";
import type { On, Shown } from "./test-run.ts";
import {
  approvalAnswers,
  decisionsIn,
  startKey,
  usedParts,
} from "./test-samples.ts";
import type { ApprovalAnswer, TypedParts } from "./test-samples.ts";
import { PathChoice, Setup, useOtherWayWords } from "./test-start.tsx";
import { Rows, useTall, watchRoom } from "./test-window.tsx";
import { useTest } from "./use-test.ts";
import type { Test, TestProps } from "./use-test.ts";

// Testing a draft from its canvas (`workflowResources.startCandidateRun`,
// `startItemTest`): a window under the flow on the canvas, on which the
// steps a test reaches light up as it goes, or at its Test button where the
// two have no room together; on a phone, a sheet along the bottom, as
// starting a run is (start-run.tsx). It opens on an
// example that runs at a press, its one button that runs: first the value
// that decides the way it goes, to change where it stands, and under it,
// each in one line that opens to change it, what the run starts with and
// what each step that reaches outside answers (test-answers.tsx). Among
// what it starts with are the other inputs to test on: what recent runs
// started with, where that may be used, and where an email starts it, a
// sample email (sample-email.ts).
// Nothing is sent and nobody is asked: core answers every step with these,
// and skips every wait. Then it says what the draft did: what it would
// return, or the step it stopped at and why, and what was simulated on the
// way. The samples stay as the draft is edited, each kept while its step
// still asks for it (test-samples.ts), and a result of an earlier draft
// says so.

const styles = stylex.create({
  // Wider than a popover of a few fields, and as tall as the window lets it.
  window: {
    width: `min(26rem, 100vw - 2 * ${space.popupGutter})`,
    maxHeight: "var(--available-height, 90dvh)",
  },
  // As tall as the window less its padding: only what scrolls gives way.
  form: {
    display: "flex",
    flexDirection: "column",
    rowGap: space["4"],
    minWidth: 0,
    maxHeight: `calc(min(var(--test-most, 90dvh), var(--test-room, 90dvh)) - 2 * ${space.popoverPadding})`,
    outline: "none",
  },
  // On a phone, as tall as the sheet lets it: only what scrolls gives way,
  // and the whole of it where hardly any room is left.
  sheet: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
    overflowY: "auto",
    outline: "none",
  },
  /** Under the flow: no taller than leaves the canvas's foot free. */
  most: (height: number) => ({ "--test-most": `${String(height)}px` }),
  start: { marginInlineEnd: "auto" },
});

/** That the draft was changed since what shows was tested. */
const Stale = ({ test }: { test: Test }) => {
  const { t } = useLingui();
  return test.stale ? (
    <Alert variant="info">
      <AlertDescription>
        {t`The draft has changed since this test started. Test again to see how it does now.`}
      </AlertDescription>
    </Alert>
  ) : null;
};

/** Back to what is filled in, with what is there kept. */
const ChangeSamples = ({ test }: { test: Test }) => {
  const { t } = useLingui();
  const words: Record<On["kind"], string> = {
    example: t`Change example`,
    email: t`Change email`,
    recent: t`Change answers`,
  };
  return (
    <Button
      onClick={() => {
        test.handleSample();
      }}
      style={styles.start}
      type="button"
      variant="outline"
    >
      {words[test.on.kind]}
    </Button>
  );
};

/** What the button that starts a test on what was picked says. */
const useTestButtonWords = () => {
  const { t } = useLingui();
  return ({ on }: Test): string => {
    if (on.kind === "example") {
      return t`Run example`;
    }
    if (on.kind === "email") {
      return t`Test this email`;
    }
    return on.only === undefined ? t`Test recent inputs` : t`Retest this input`;
  };
};

/** Sends the window's form, which starts the test again. */
const Again = ({
  test,
  locked,
  label,
}: {
  test: Test;
  locked: boolean;
  label: string;
}) => {
  const { t } = useLingui();
  return (
    <Button disabled={test.busy || locked || test.reading} type="submit">
      <Icon icon={PlayIcon} />
      {test.busy ? t`Starting…` : label}
    </Button>
  );
};

/**
 * What to do after a test: see another way the draft may go, or test again
 * where it changed since, there is no other way, or it is one of recent
 * runs.
 */
const Next = ({
  test,
  shown,
  locked,
}: {
  test: Test;
  shown: Shown | undefined;
  locked: boolean;
}) => {
  const { t } = useLingui();
  const startWords = useTestButtonWords();
  const wayWords = useOtherWayWords();
  const { tested, on, stale } = test;
  const ended = shown?.run.status === "completed" || shown?.stop !== undefined;
  const other =
    tested === undefined || !ended || stale || on.kind === "recent"
      ? undefined
      : otherWay({
          source: tested.source,
          tasks: tested.tasks,
          parts: tested.given.parts,
          used: usedParts(
            tested.given.parts,
            shown.trace.steps.map((step) => step.task)
          ),
          drafts: tested.given.drafts,
        });
  if (other === undefined) {
    return (
      <Again
        label={on.kind === "recent" ? startWords(test) : t`Test again`}
        locked={locked}
        test={test}
      />
    );
  }
  return (
    <Button
      disabled={test.busy || locked || test.reading}
      onClick={() => {
        void test.tryOther(other.drafts);
      }}
      type="button"
    >
      <Icon icon={PlayIcon} />
      {test.busy ? t`Starting…` : wayWords(other)}
    </Button>
  );
};

/** The window before a test: what to fill in. */
const SetupRows = ({
  test,
  draft,
  tasks,
  locked,
  names,
}: {
  test: Test;
  draft: string;
  tasks: readonly DiagramTask[];
  locked: boolean;
  /** Whom a sample names. */
  names: WorkflowPeople;
}) => {
  const { t } = useLingui();
  const startWords = useTestButtonWords();
  const branch = branchOf(draft, tasks, test.used, test.drafts);
  const decides = test.parts.find(({ key }) => key === branch?.key);
  return (
    <Rows
      test={test}
      footer={
        <>
          {test.tested === undefined ? null : (
            <Button
              onClick={() => {
                test.showResult();
              }}
              style={styles.start}
              type="button"
              variant="outline"
            >
              {t`Last result`}
            </Button>
          )}
          <Button
            disabled={test.busy || locked || test.going || test.blocked}
            type="submit"
          >
            <Icon icon={PlayIcon} />
            {test.busy ? t`Starting…` : startWords(test)}
          </Button>
        </>
      }
      line={t`Safe to try: nothing is sent, and sample answers stand in for AI, Apps and people.`}
      title={t`Test this draft`}
    >
      <PeopleUnread names={names} />
      <Setup
        draft={draft}
        drafts={test.drafts}
        email={test.email}
        fault={test.fault}
        onChange={test.handleChange}
        onOpen={test.handleOpen}
        on={test.on}
        onPick={test.handlePick}
        onReveal={test.handleReveal}
        open={test.open}
        revealed={test.revealed}
        parts={test.parts}
        people={names.people}
        recent={test.recent}
        tasks={tasks}
        path={
          branch === undefined ||
          decides === undefined ||
          test.on.kind === "recent" ? null : (
            <PathChoice
              branch={branch}
              draft={test.drafts[branch.key] ?? ""}
              fault={
                test.fault?.key === branch.key ? test.fault.fault : undefined
              }
              onChange={(next) => {
                test.handleChange(branch.key, next);
              }}
              onTurn={test.handleTurn}
              part={decides}
              people={names.people}
              takesInput={test.parts.some(({ key }) => key === startKey)}
            />
          )
        }
      />
    </Rows>
  );
};

/** The window of a test on recent runs: each, and how the draft did on it. */
const RunsRows = ({ test, locked }: { test: Test; locked: boolean }) => {
  const { t } = useLingui();
  const { items, going } = test;
  return (
    <Rows
      test={test}
      footer={
        <>
          <ChangeSamples test={test} />
          {going ? null : (
            <Again
              label={t`Test recent inputs again`}
              locked={locked}
              test={test}
            />
          )}
        </>
      }
      going={going}
      line={t`These are tests: nothing is sent. Open one to see its result and the steps it took.`}
      title={going ? t`Testing on recent runs` : t`Tested on recent runs`}
    >
      <Stale test={test} />
      <RunReadFailed failure={items.failure} retry={items.retry} />
      {items.test === undefined ? null : (
        <ItemTestRuns onOpen={test.handleRun} test={items.test} />
      )}
    </Rows>
  );
};

/** The window of one test run: how it goes, then what it came to. */
const OutcomeRows = ({
  test,
  locked,
  names,
}: {
  test: Test;
  locked: boolean;
  /** Whom a sample names. */
  names: WorkflowPeople;
}) => {
  const { t } = useLingui();
  const standing = useStanding();
  const tookWords = useTookWords();
  const { one, followed, tested, going } = test;
  const { shown } = followed;
  const parts = tested?.given.parts ?? [];
  const at = one?.input?.at;
  const when = at === undefined ? "" : formatSince(at);
  let line =
    at === undefined
      ? t`Nothing was sent, and nobody was asked.`
      : t`On what the run of ${when} started with. Nothing was sent, and nobody was asked.`;
  if (going) {
    const step = nameOf(
      tested?.tasks ?? [],
      shown?.trace.steps.findLast(({ state }) => state !== "reached")
    );
    line =
      step === undefined ? t`Starting its first step.` : t`Now at ${step}.`;
  } else if (shown !== undefined) {
    line = `${line} ${tookWords(shown, tested?.tasks ?? [])}`;
  }
  return (
    <Rows
      compact
      test={test}
      footer={
        <>
          {test.items.test === undefined ? (
            <ChangeSamples test={test} />
          ) : (
            <Button
              onClick={() => {
                test.closeRun();
              }}
              style={styles.start}
              type="button"
              variant="outline"
            >
              <Icon icon={ArrowLeftIcon} />
              {t`All tests`}
            </Button>
          )}
          {going ? (
            <Button
              disabled={test.busy}
              onClick={() => {
                void test.stop();
              }}
              type="button"
              variant="outline"
            >
              {t`Stop test`}
            </Button>
          ) : (
            <Next locked={locked} shown={shown} test={test} />
          )}
        </>
      }
      going={going}
      line={line}
      title={standing(shown)}
    >
      <Stale test={test} />
      <RunReadFailed failure={followed.failure} retry={followed.retry} />
      {shown === undefined || tested === undefined || going ? null : (
        <Outcome
          onChange={test.handleSample}
          people={names.people}
          reaches={parts.some(({ kind }) => kind === "app")}
          shown={shown}
          tested={tested}
        />
      )}
    </Rows>
  );
};

/** What the window shows, with whom its samples name: read once each time it opens, where one names a person. */
const View = ({
  test,
  draft,
  tasks,
  locked,
  workflow,
  landing,
}: {
  test: Test;
  draft: string;
  tasks: readonly DiagramTask[];
  locked: boolean;
  workflow: string;
  /** Where focus goes when what had it goes: the window's form. */
  landing: () => HTMLElement | null;
}) => {
  const names = useWorkflowPeople(
    workflow,
    test.parts.some(({ shape }) => asksPerson(shape))
  );
  // Try again goes with the names it brought.
  useFocusLanding(names.regained, landing);
  switch (test.view) {
    case "setup": {
      return (
        <SetupRows
          draft={draft}
          locked={locked}
          names={names}
          tasks={tasks}
          test={test}
        />
      );
    }
    case "runs": {
      return <RunsRows locked={locked} test={test} />;
    }
    case "outcome": {
      return <OutcomeRows locked={locked} names={names} test={test} />;
    }
    default: {
      return test.view satisfies never;
    }
  }
};

/** What the last approval `shown` came to was answered, by what the test was given. */
const lastApproval = (
  { trace }: Shown,
  given: TypedParts | undefined
): ApprovalAnswer | undefined => {
  const decisions = given === undefined ? undefined : decisionsIn(given);
  const last = trace.steps
    .flatMap(({ task }) => decisions?.get(task) ?? [])
    .at(-1);
  return approvalAnswers.find((each) => each === last);
};

/**
 * Test, for a draft's builders: its button on the canvas's tools, and the
 * window it opens. `onTrace` takes the steps a test took, for the canvas;
 * none as another starts. Nothing starts while the draft is `locked`.
 */
export const TestDraft = ({
  locked: changing,
  onOpen,
  ...of
}: TestProps & { locked: boolean }) => {
  const { t, i18n } = useLingui();
  const { tasks } = of;
  const test = useTest(of);
  // Core refuses a draft with problems: said beside the button instead.
  const locked =
    changing || of.unsaved !== undefined || test.unfinished !== undefined;
  const { fault } = test;
  const { shown } = test.followed;
  const body = useRef<HTMLFormElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const handleOpened = (next: boolean): void => {
    if (next) {
      // Keep focus off `document.body` (e.g. Safari button clicks) so closing
      // an open step panel doesn't pull focus back onto its step card and
      // dismiss this popover.
      if (document.activeElement === document.body) {
        button.current?.focus();
      }
      onOpen?.();
    }
    test.handleOpened(next);
  };
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  const under = useUnderFlow(
    button,
    test.opened && !test.sheet,
    useTall(form, test.view)
  );
  // Its button went with what it stood on: focus stays in the window.
  useFocusLanding(test.at, () => body.current);
  // The field that can't be sent takes focus, once its part has opened.
  useEffect(() => {
    if (fault !== undefined) {
      body.current
        ?.querySelector<HTMLElement>(
          '[data-invalid] :is(input, textarea, select), [aria-invalid="true"]'
        )
        ?.focus();
    }
  }, [fault]);
  const approvalWords = useApprovalWords();
  let status: string | undefined;
  if (shown !== undefined && !test.stale) {
    const { run, stop } = shown;
    status = i18n._(
      endsUnseen(run)
        ? endedLabel
        : runStatusLabels[stop === undefined ? run.status : "cancelled"]
    );
    // Done says little where someone said no, or nobody answered.
    const decided = lastApproval(shown, test.tested?.given);
    if (
      run.status === "completed" &&
      decided !== undefined &&
      decided !== "approved"
    ) {
      status = approvalWords[decided];
    }
  }
  // The same in either.
  const trigger = (
    <Button ref={button} size="sm" variant="ghost">
      {test.going ? <Spinner /> : <Icon icon={PlayIcon} />}
      {status === undefined ? t`Test` : t`Test · ${status}`}
    </Button>
  );
  const window = (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void test.start();
      }}
      ref={(element) => {
        body.current = element;
        setForm(element);
        return element === null ? undefined : watchRoom(element);
      }}
      tabIndex={-1}
      {...stylex.props(
        test.sheet ? styles.sheet : styles.form,
        !test.sheet && under !== undefined && styles.most(under.most)
      )}
    >
      <View
        draft={of.draft.source}
        landing={() => body.current}
        locked={locked}
        tasks={tasks}
        test={test}
        workflow={of.workflow}
      />
    </form>
  );
  // Focus starts on the window, not on Close: what a test does is read as it
  // opens. It goes back to its button, though a browser gave it no focus as
  // it was pressed.
  return test.sheet ? (
    <Dialog onOpenChange={handleOpened} open={test.opened}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent finalFocus={() => button.current} initialFocus="content">
        {window}
      </DialogContent>
    </Dialog>
  ) : (
    <Popover onOpenChange={handleOpened} open={test.opened}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        // Under the flow where there is room, else at its button.
        anchor={under ?? null}
        finalFocus={() => button.current}
        initialFocus="content"
        side="bottom"
        style={styles.window}
      >
        {window}
      </PopoverContent>
    </Popover>
  );
};
