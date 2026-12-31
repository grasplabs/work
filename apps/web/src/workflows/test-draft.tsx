import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Dialog, DialogContent } from "@grasp-os/ui/components/dialog";
import { ArrowLeftIcon, Icon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { formatSince } from "../format.ts";
import { useCanvasDock } from "./canvas/panel-place.ts";
import { useFocusLanding } from "./focus-landing.ts";
import { ItemTestRuns } from "./item-test.tsx";
import { useWorkflowPeople } from "./people-names.ts";
import type { WorkflowPeople } from "./people-names.ts";
import { PeopleUnread } from "./person-field.tsx";
import type { TestLink, TestStanding } from "./run-control.tsx";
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
import { CloseContext, DockedWindow, Rows } from "./test-window.tsx";
import { useTest } from "./use-test.ts";
import type { Test, TestProps } from "./use-test.ts";

// Testing a draft from its canvas (`workflowResources.startCandidateRun`,
// `startItemTest`): a window docked beside the canvas's frame, in the open
// step's place, whose panel it closes (canvas/panel-place.ts `useCanvasDock`),
// so the steps a test reaches light up beside it as it goes; on a phone, a
// sheet along the bottom, as starting a run is (start-run.tsx). It opens on an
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
  // As tall as its place less its padding: only what scrolls gives way.
  form: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    rowGap: space["4"],
    minWidth: 0,
    minHeight: 0,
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
      return t`Run test`;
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
 * What opens and closes the window from the bar's button (`TestLink`), and
 * tells it how the test stands. Asked for from another view (`away`), it
 * waits for the canvas to show: only then is there a frame to dock by, and
 * a window to take focus.
 */
const useLink = (
  { onStanding, toggle }: TestLink,
  away: boolean,
  { opened, going, status }: TestStanding,
  onToggle: (open: boolean) => void
): void => {
  const asked = useRef(false);
  useImperativeHandle(toggle, () => () => {
    if (away) {
      asked.current = true;
    } else {
      onToggle(!opened);
    }
  });
  const show = useEffectEvent(() => {
    if (asked.current) {
      asked.current = false;
      onToggle(true);
    }
  });
  useLayoutEffect(() => {
    if (!away) {
      show();
    }
  }, [away]);
  useLayoutEffect(() => {
    onStanding({ opened, going, status });
  }, [onStanding, opened, going, status]);
  useLayoutEffect(
    () => () => {
      onStanding(null);
    },
    [onStanding]
  );
};

/** How the test shown went, in a word for its button: none before one, or for an earlier draft. */
const useTestStatus = (test: Test): string | undefined => {
  const { i18n } = useLingui();
  const approvalWords = useApprovalWords();
  const { shown } = test.followed;
  if (shown === undefined || test.stale) {
    return undefined;
  }
  const { run, stop } = shown;
  // Done says little where someone said no, or nobody answered.
  const decided = lastApproval(shown, test.tested?.given);
  if (
    run.status === "completed" &&
    decided !== undefined &&
    decided !== "approved"
  ) {
    return approvalWords[decided];
  }
  return i18n._(
    endsUnseen(run)
      ? endedLabel
      : runStatusLabels[stop === undefined ? run.status : "cancelled"]
  );
};

/**
 * Test's window, for a draft's builders, opened by its button in the page's
 * bar (`link`, run-control.tsx): docked by the canvas's frame in the open
 * step's place (`useCanvasDock`), it closes that step's panel as it opens,
 * and closes as a step opens. `onTrace` takes the steps a test took, for the
 * canvas; none as another starts. Nothing starts while the draft is `locked`.
 */
export const TestDraft = ({
  locked: changing,
  link,
  away = false,
  onOpen,
  ...of
}: TestProps & {
  locked: boolean;
  /** The bar's button, and what it is told. */
  link: TestLink;
  /** Another view of the page shows in the canvas's place. */
  away?: boolean;
}) => {
  const { button } = link;
  const { tasks } = of;
  const test = useTest(of);
  const canvas = useCanvasDock();
  // Core refuses a draft with problems: said beside the button instead.
  const locked =
    changing || of.unsaved !== undefined || test.unfinished !== undefined;
  const { fault } = test;
  const body = useRef<HTMLFormElement>(null);
  const handleOpened = (next: boolean): void => {
    if (next) {
      // Keep focus off `document.body` (e.g. Safari button clicks) so closing
      // an open step panel doesn't pull focus back onto its step card.
      if (document.activeElement === document.body) {
        button.current?.focus();
      }
      onOpen?.();
    }
    test.handleOpened(next);
  };
  const docked = !test.sheet && test.opened;
  // A step opened gives its panel the window's place.
  const stepOpen = canvas?.stepOpen ?? false;
  const [stepWas, setStepWas] = useState(stepOpen);
  if (stepOpen !== stepWas) {
    setStepWas(stepOpen);
    if (stepOpen && docked) {
      test.handleOpened(false);
    }
  }
  // Docked, focus goes into it, which it reads first, and the canvas reserves
  // the overlay's right edge so the view stays put and tested paths pan clear.
  const hold = canvas?.hold;
  useLayoutEffect(() => {
    if (!docked) {
      return () => {
        // Nothing docked.
      };
    }
    hold?.(true);
    body.current?.focus({ preventScroll: true });
    return () => {
      hold?.(false);
    };
  }, [docked, hold]);
  // Closed from inside, its button takes focus back, as from the sheet.
  const close = (): void => {
    if (body.current?.contains(document.activeElement) === true) {
      button.current?.focus({ preventScroll: true });
    }
    test.handleOpened(false);
  };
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
  const status = useTestStatus(test);
  useLink(
    link,
    away,
    { opened: test.opened, going: test.going, status },
    (open) => {
      if (!open) {
        close();
        return;
      }
      handleOpened(true);
      // Open since before another view showed: focus goes into it again.
      body.current?.focus({ preventScroll: true });
    }
  );
  const window = (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void test.start();
      }}
      ref={body}
      tabIndex={-1}
      {...stylex.props(test.sheet ? styles.sheet : styles.form)}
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
  if (test.sheet) {
    return (
      <CloseContext value={close}>
        <Dialog onOpenChange={handleOpened} open={test.opened}>
          <DialogContent
            finalFocus={() => button.current}
            initialFocus="content"
          >
            {window}
          </DialogContent>
        </Dialog>
      </CloseContext>
    );
  }
  const place = canvas?.dock ?? null;
  return docked && place !== null ? (
    <CloseContext value={close}>
      <DockedWindow onClose={close} place={place}>
        {window}
      </DockedWindow>
    </CloseContext>
  ) : null;
};
