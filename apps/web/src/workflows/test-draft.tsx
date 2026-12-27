import { isRecord } from "@grasp-os/shared/json";
import type {
  DiagramTask,
  TraceStep,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowCandidateRun,
  WorkflowDraft,
  WorkflowItemTest,
} from "@grasp-os/shared/workflow-resources";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverFooter,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Spinner } from "@grasp-os/ui/components/spinner";
import { Text } from "@grasp-os/ui/components/text";
import { useScrollEdges } from "@grasp-os/ui/hooks/use-scroll-edges";
import {
  ArrowLeftIcon,
  EyeIcon,
  Icon,
  PlayIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { scrollbarHidden, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useMatch } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useCoreRead } from "../apps/use-core-read.ts";
import { UnsavedNote } from "../drafts/unsaved-note.tsx";
import type { Unsaved } from "../drafts/unsaved-note.tsx";
import { ErrorText } from "../error-text.tsx";
import { codeText } from "../error-words.ts";
import { useFocusLanding } from "../focus-landing.ts";
import { formatList, formatSince } from "../format.ts";
import { fieldLabel } from "../inbox/json-fields.tsx";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { useAdmin } from "../use-admin.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { useNarrow } from "../use-narrow.ts";
import { useUnderFlow } from "./canvas/panel-place.ts";
import { stepName, stepTitle } from "./canvas/step-words.ts";
import { ItemTestRuns, useItemTest } from "./item-test.tsx";
import { holdsSubjectKey, useWorkflowPeople } from "./people-names.ts";
import type { WorkflowPeople } from "./people-names.ts";
import { PeopleUnread } from "./person-field.tsx";
import {
  failureOf,
  RunReadFailed,
  StartedWithout,
  WorkflowResult,
} from "./run-detail.tsx";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";
import { endedLabel, endsUnseen, runStatusLabels } from "./run-status.ts";
import { durationWords } from "./runs-view.ts";
import { SampleEmailFields } from "./sample-email-fields.tsx";
import { emailArgsOf, emailStartsOf } from "./sample-email.ts";
import type { EmailStart, SampleEmail } from "./sample-email.ts";
import { SampleFields, useSampleWords } from "./sample-fields.tsx";
import { asksPerson, sampleOf } from "./sample-values.ts";
import type { SampleDraft, SampleFault } from "./sample-values.ts";
import {
  SampleAnswers,
  ShortValue,
  Simulated,
  StartRow,
  useApprovalWords,
  useFieldName,
} from "./test-answers.tsx";
import { useCalled } from "./test-calls.ts";
import type { Called } from "./test-calls.ts";
import { branchOf, isCertain, otherWay, showingSteps } from "./test-paths.ts";
import type { Branch, OtherWay, Turned } from "./test-paths.ts";
import {
  approvalAnswers,
  asks,
  decisionsIn,
  fittedDrafts,
  repeats,
  sampleSender,
  settingsKey,
  startKey,
  testInputOf,
  testPartsOf,
  usedParts,
} from "./test-samples.ts";
import type {
  ApprovalAnswer,
  TestDrafts,
  TestInput,
  TestPart,
  TypedParts,
} from "./test-samples.ts";
import { filledIn, scopeOf } from "./test-values.ts";
import type { Scope } from "./test-values.ts";
import { numberText } from "./typed-number.ts";
import { documentOf, stepRecordAt } from "./workflow-edit.ts";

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

/** How far what is cut off at the window's foot fades out. */
const FADE = space["8"];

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
  // What scrolls, between the title and the buttons, which stay in place.
  scroll: {
    // Nothing in it, as while a test goes on: no room kept for it.
    display: { default: "block", ":has(> :empty)": "none" },
    minWidth: 0,
    // Where hardly any room is left, the whole window scrolls instead.
    flexShrink: 1,
    minHeight: "3rem",
    overflowY: "auto",
    overscrollBehavior: "contain",
    paddingBlock: space["1"],
  },
  scrollBeside: {
    // Room for a field's ring, and for a row that opens, whose fill stands
    // out of it, at the edge that clips them.
    marginInline: `calc(-1 * ${size.collapsiblePadding})`,
    paddingInline: size.collapsiblePadding,
    // More below fades out there (`useScrollEdges`), and what takes focus
    // stops clear of it.
    scrollPaddingBlockEnd: FADE,
    maskImage: {
      default: null,
      ":is([data-under-end])": {
        default: `linear-gradient(to bottom, black calc(100% - ${FADE}), transparent)`,
        [media.forcedColors]: "none",
      },
    },
  },
  // In the sheet, a line over the buttons while there is more below: its
  // rows are controls, which no fade washes out.
  scrollSheet: {
    marginBlockStart: space["4"],
    paddingInline: space["6"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: "transparent",
      ":is([data-under-end])": colors.border,
    },
  },
  content: { display: "grid", rowGap: space["5"], minWidth: 0 },
  // What is said by the buttons: rows of the window itself, and in the
  // sheet, whose parts each keep their own edges, a part of its own.
  notesBeside: { display: "contents" },
  notesSheet: {
    display: { default: "flex", ":empty": "none" },
    flexDirection: "column",
    flexShrink: 0,
    rowGap: space["3"],
    marginBlockStart: space["4"],
    paddingInline: space["6"],
  },
  // The lines that open, as one list.
  lines: {
    display: { default: "grid", ":empty": "none" },
    rowGap: space["2"],
    minWidth: 0,
  },
  section: { display: "grid", rowGap: space["2"], minWidth: 0 },
  heading: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
  },
  note: {
    backgroundColor: colors.muted,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  result: {
    minWidth: 0,
    padding: space["3"],
    backgroundColor: colors.muted,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // The title and Close, which stays at its first line however long it is.
  top: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space["2"],
    minWidth: 0,
  },
  title: { display: "flex", alignItems: "center", gap: space["2"] },
  start: { marginInlineEnd: "auto" },
  see: { alignSelf: "flex-start" },
  // The other inputs to test on: no room kept where there are none.
  others: {
    display: { default: "flex", ":empty": "none" },
    flexWrap: "wrap",
    gap: space["1"],
  },
});

/** What the window is made of beside its button, and as a sheet on a phone. */
const besideParts = {
  Header: PopoverHeader,
  Title: PopoverTitle,
  Description: PopoverDescription,
  Footer: PopoverFooter,
  Close: PopoverClose,
};
const sheetParts = {
  Header: DialogHeader,
  Title: DialogTitle,
  Description: DialogDescription,
  Footer: DialogFooter,
  Close: DialogClose,
};

/** The steps that wait, which a test goes past at once. */
const waitKinds: ReadonlySet<string> = new Set(["wait", "waitForEvent"]);

/**
 * What a test does otherwise than a run, for a draft it matters to alone:
 * a step that runs more than once gets one answer, and no wait takes time.
 */
const TestNotes = ({
  tasks,
  parts,
  source,
}: {
  tasks: readonly DiagramTask[];
  parts: readonly TestPart[];
  source: string;
}) => {
  const { t } = useLingui();
  const again = parts.flatMap((part) =>
    part.step !== undefined && asks(part) && repeats(source, tasks, part.step)
      ? [stepName(part.step)]
      : []
  );
  const waits = tasks.some(({ kind }) => waitKinds.has(kind));
  const repeated = formatList(again);
  const notes = [
    ...(again.length === 0
      ? []
      : [t`Runs more than once, with the same answer each time: ${repeated}.`]),
    ...(waits ? [t`Waits are skipped, however long they are.`] : []),
  ];
  return notes.length === 0 ? null : (
    <div {...stylex.props(styles.section)}>
      {notes.map((note) => (
        <Text color="muted" key={note} size="xs">
          {note}
        </Text>
      ))}
    </div>
  );
};

/** A recent run whose input a test takes, and when that run started. */
interface PastInput {
  run: string;
  /** Not known for one its page asked to test. */
  at?: string | undefined;
}

/** What a test starts on: the example typed here, a sample email to one of its email triggers, or what recent runs started with, all of them or one. */
type On =
  | { kind: "example" }
  | { kind: "email"; start: EmailStart }
  | { kind: "recent"; only?: PastInput | undefined };

/** What a test was started on: the draft's text, its steps and the samples then, whatever they became since. */
interface Tested {
  /** What was typed for it. */
  given: TypedParts;
  revision: number;
  source: string;
  tasks: readonly DiagramTask[];
  /** What its steps call. */
  called: Called;
  /** What its expressions read, as far as that is known here. */
  scope: Scope;
}

/** That a run ended at a stop step, as its draft says to, and which, where that is proven. */
interface Stop {
  step: DiagramTask | undefined;
}

/** A test run as read last, the steps it took, and the stop step it ended at, if it did. */
interface Shown {
  run: WorkflowCandidateRun;
  trace: WorkflowCandidateTrace;
  stop: Stop | undefined;
}

/** The stop steps that give the error `run` failed with. */
const stopsFor = (
  { error }: WorkflowCandidateRun,
  tasks: readonly DiagramTask[]
): DiagramTask[] =>
  tasks.filter(
    ({ kind, detail }) =>
      kind === "raise" && detail !== null && detail === error?.code
  );

/**
 * The steps whose own failure may be what failed `run`: core shows a
 * step's code where the platform defines it, any other as
 * `workflow.step_failed`. One that failed otherwise was recovered from, as
 * was one another step started after: a run goes one step at a time.
 */
const mayHaveFailed = (
  { error }: WorkflowCandidateRun,
  { steps }: WorkflowCandidateTrace
): TraceStep[] =>
  steps.filter(
    ({ state, errorCode, endedAt }) =>
      state === "failed" &&
      (errorCode === "workflow.step_failed" ||
        errorCode === (error?.code ?? null)) &&
      !steps.some(
        ({ startedAt }) =>
          endedAt !== null && Date.parse(startedAt) > Date.parse(endedAt)
      )
  );

/**
 * The stop that ended `run`, by the error it gave: the one step that gives
 * that code, or the one that gives it with those very words. Several that
 * give the same are never told apart: then only that one of them did. None
 * where a step's own failure may have given it instead, or a trace cut
 * short can't say.
 */
const stopOf = (
  run: WorkflowCandidateRun,
  trace: WorkflowCandidateTrace,
  { source, tasks }: Tested
): Stop | undefined => {
  const { error } = run;
  if (
    run.status !== "failed" ||
    trace.truncated ||
    mayHaveFailed(run, trace).length > 0
  ) {
    return undefined;
  }
  const raises = stopsFor(run, tasks);
  if (raises.length === 0) {
    return undefined;
  }
  const said =
    raises.length === 1
      ? raises
      : raises.filter(({ pointer }) => {
          const given = stepRecordAt(source, pointer)?.error;
          return isRecord(given) && given.message === error?.message;
        });
  return { step: said.length === 1 ? said[0] : undefined };
};

/** `trace` with the stop its run ended at, which leaves none of its own, so the canvas shows the way there. */
const withStop = ({ run, trace, stop }: Shown): WorkflowCandidateTrace =>
  stop?.step === undefined
    ? trace
    : {
        ...trace,
        steps: [
          ...trace.steps,
          {
            ordinal:
              Math.max(-1, ...trace.steps.map((step) => step.ordinal)) + 1,
            task: stop.step.id,
            item: null,
            state: "failed",
            attempts: 1,
            startedAt: run.endedAt ?? run.createdAt,
            endedAt: null,
            errorCode: run.error?.code ?? null,
          },
        ],
      };

/** Follows test run `id` until it ends, telling `onTrace` the steps it took. */
const useCandidateRun = (
  workflow: string,
  id: string | undefined,
  /** What it was started on. */
  tested: Tested,
  onTrace: TestProps["onTrace"]
) => {
  const core = useCore();
  const [read, setRead] = useState<Shown>();
  const [failure, setFailure] = useState<string>();
  const retry = useRef<() => void>(undefined);
  const onRead = useEffectEvent((next: Omit<Shown, "stop">) => {
    const shown = { ...next, stop: stopOf(next.run, next.trace, tested) };
    setFailure(undefined);
    setRead(shown);
    onTrace(withStop(shown), decisionsIn(tested.given));
  });
  useEffect(() => {
    if (id === undefined) {
      return () => {
        retry.current = undefined;
      };
    }
    const watch: RunWatch = async (session, told) =>
      await session.workflowResources.watchCandidateRun(workflow, id, told);
    const following = followRunReads(
      core,
      () => new Map([[id, watch]]),
      async (session) => ({
        run: await session.workflowResources.candidateRun(workflow, id),
        trace: await session.workflowResources.candidateRunTrace(workflow, id),
      }),
      ({ run }) => run.endedAt !== null,
      (next) => {
        onRead(next);
      },
      setFailure
    );
    retry.current = following.retry;
    return following.stop;
  }, [core, workflow, id]);
  return {
    // Another run's, until this one is read.
    shown: read?.run.id === id ? read : undefined,
    failure: id === undefined ? undefined : failure,
    retry: () => {
      retry.current?.();
    },
  };
};

/** The name of the step `step` is of. */
const nameOf = (
  tasks: readonly DiagramTask[],
  step: TraceStep | undefined
): string | undefined => {
  if (step === undefined) {
    return undefined;
  }
  const task = tasks.find(({ id }) => id === step.task);
  return task === undefined ? stepTitle(step.task, null) : stepName(task);
};

/** How a test stands, as its window's title says it. */
const useStanding = () => {
  const { t } = useLingui();
  return (shown: Shown | undefined): string => {
    const run = shown?.run;
    if (run === undefined || run.endedAt === null) {
      return t`Testing the draft`;
    }
    if (run.status === "completed") {
      // To its end, whatever was decided on the way: what was says so below.
      return endsUnseen(run) ? t`The test ended` : t`The draft ran to its end`;
    }
    if (shown?.stop !== undefined) {
      return t`The draft stopped this run`;
    }
    return run.status === "cancelled"
      ? t`You stopped the test`
      : t`The test didn't finish`;
  };
};

/** Tucks the window away: its button, which says how the test went, brings it back as it was. */
const SeeSteps = ({
  Close,
}: {
  Close: typeof PopoverClose | typeof DialogClose;
}) => {
  const { t } = useLingui();
  return (
    <Close asChild>
      <Button size="sm" style={styles.see} type="button" variant="ghost">
        <Icon icon={EyeIcon} />
        {t`See the steps on the canvas`}
      </Button>
    </Close>
  );
};

/** What a test simulated on its way, in the order it did. */
const Used = ({
  shown,
  tested: { given, called, scope, source },
  people,
  onChange,
}: {
  shown: Shown;
  tested: Tested;
  /** Whom its samples name, once read. */
  people: PeopleAndTeams | null;
  /** Opens a sample to change it. */
  onChange: (key: string) => void;
}) => {
  const { t } = useLingui();
  const used = usedParts(
    given.parts,
    shown.trace.steps.map((step) => step.task)
  );
  const label = t`What was simulated`;
  return used.length === 0 ? null : (
    <div {...stylex.props(styles.section)}>
      <h3 {...stylex.props(styles.heading)}>{label}</h3>
      <Simulated
        given={given}
        label={label}
        onOpen={onChange}
        parts={used}
        people={people}
        sentTo={({ step, kind }) =>
          step !== undefined &&
          (kind === "teammate" ||
            (kind === "app" && called.get(step.id)?.readOnly === false))
            ? filledIn(
                stepRecordAt(source, step.pointer)?.args,
                scope,
                t`Worked out as it runs`
              )
            : undefined
        }
      />
    </div>
  );
};

/** How long a test took, and that it went past its waits, if it came to any. */
const useTookWords = () => {
  const { t, i18n } = useLingui();
  return ({ run, trace }: Shown, tasks: readonly DiagramTask[]): string => {
    const waited = tasks.some(
      ({ id, kind }) =>
        waitKinds.has(kind) && trace.steps.some((step) => step.task === id)
    );
    const took = durationWords(
      Date.parse(run.endedAt ?? run.createdAt) - Date.parse(run.createdAt),
      i18n.locale
    );
    return waited
      ? t`It ran in ${took}, with its waits skipped.`
      : t`It ran in ${took}.`;
  };
};

/** What one test run came to: what it returned, or where it stopped and why. */
const Outcome = ({
  shown,
  tested,
  reaches,
  people,
  onChange,
}: {
  shown: Shown;
  tested: Tested;
  /** Whether a live run would reach a connection or an App. */
  reaches: boolean;
  /** Whom its samples name, once read. */
  people: PeopleAndTeams | null;
  /** Opens a sample to change it. */
  onChange: (key: string) => void;
}) => {
  const { t } = useLingui();
  const { tasks } = tested;
  const { run, trace, stop } = shown;
  // Unnamed where a stop gives the same error: either may have ended it.
  const failed =
    stopsFor(run, tasks).length === 0
      ? mayHaveFailed(run, trace).at(-1)
      : undefined;
  const at =
    stop?.step === undefined ? nameOf(tasks, failed) : stepName(stop.step);
  let where = at === undefined ? t`Why it stopped` : t`It stopped at ${at}`;
  if (stop !== undefined && stop.step === undefined) {
    where = t`It reached a step that stops the run`;
  } else if (run.status === "completed") {
    // It ran to its end: core only keeps what it returned from the reader.
    where = t`You can't see its result`;
  }
  const { result } = run;
  return (
    <>
      {run.error === undefined ? null : (
        <Alert variant={stop === undefined ? "destructive" : "info"}>
          <AlertTitle>{where}</AlertTitle>
          <AlertDescription>
            {codeText(run.error.code, run.error.message)}
          </AlertDescription>
        </Alert>
      )}
      {run.error === undefined &&
      result === undefined &&
      run.status !== "cancelled" ? (
        <Text color="muted" size="sm">
          {t`What came of it can't be shown: it's no longer kept, or you don't have access to everything this workflow used.`}
        </Text>
      ) : null}
      {run.stateWithheld === undefined ? null : (
        <div {...stylex.props(styles.note)}>
          <StartedWithout run={run} />
        </div>
      )}
      {run.status === "completed" && result !== undefined ? (
        <div {...stylex.props(styles.section)}>
          <h3 {...stylex.props(styles.heading)}>{t`What it would return`}</h3>
          {result === null ? (
            <Text color="muted" size="sm">
              {t`Nothing, as the draft says.`}
            </Text>
          ) : (
            <div {...stylex.props(styles.result)}>
              {holdsSubjectKey(result) ? (
                <WorkflowResult
                  builder
                  value={result}
                  workflow={run.workflowId}
                />
              ) : (
                <ShortValue value={result} />
              )}
            </div>
          )}
          {reaches ? (
            <Text color="muted" size="xs">
              {t`It worked with samples. A live run also needs access to the apps and connections it uses.`}
            </Text>
          ) : null}
        </div>
      ) : null}
      <Used tested={tested} onChange={onChange} people={people} shown={shown} />
    </>
  );
};

/** What else a test may start on, each at a press. */
const OtherInputs = ({
  on,
  recent,
  emailStart,
  onPick,
}: {
  on: On;
  /** Whether there are recent runs to take the input of. */
  recent: boolean;
  /** The email trigger a sample email comes in at first; none where it has none. */
  emailStart: EmailStart | undefined;
  onPick: (on: On) => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.others)}>
      {recent && (on.kind !== "recent" || on.only !== undefined) ? (
        <Button
          onClick={() => {
            onPick({ kind: "recent" });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t`Use recent inputs`}
        </Button>
      ) : null}
      {emailStart !== undefined && on.kind !== "email" ? (
        <Button
          onClick={() => {
            onPick({ kind: "email", start: emailStart });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t`Try a sample email`}
        </Button>
      ) : null}
      {on.kind === "example" ? null : (
        <Button
          onClick={() => {
            onPick({ kind: "example" });
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {t`Use an example`}
        </Button>
      )}
    </div>
  );
};

/** That a test starts on what recent runs did, all of them or the one of `only`. */
const RecentInputs = ({ only }: { only: PastInput | undefined }) => {
  const { t } = useLingui();
  const when = only?.at === undefined ? "" : formatSince(only.at);
  const admin = useAdmin();
  let words = admin
    ? t`Tests the draft on what everyone's most recent runs started with. Only that is real: steps still get sample answers.`
    : t`Tests the draft on what your most recent runs started with. Only that is real: steps still get sample answers.`;
  if (only !== undefined && only.at === undefined) {
    words = t`Tests the draft on what the run you came from started with. Only that is real: steps still get sample answers.`;
  } else if (only !== undefined) {
    words = t`Tests the draft on what the run of ${when} started with. Only that is real: steps still get sample answers.`;
  }
  return (
    <>
      <h3 {...stylex.props(styles.heading)}>
        {only === undefined ? t`Recent inputs` : t`One recent input`}
      </h3>
      <Text color="muted" size="sm">
        {words}
      </Text>
    </>
  );
};

/** A sample's value in a few words; none for one too long for a line. */
const useValueWords = () => {
  const { t, i18n } = useLingui();
  return (value: unknown): string | undefined => {
    if (typeof value === "boolean") {
      return value ? t`Yes` : t`No`;
    }
    if (typeof value === "number") {
      return numberText(value, i18n.locale);
    }
    return typeof value === "string" && value !== "" && value.length <= 40
      ? value
      : undefined;
  };
};

/** What the button that tries another way says: what it changes, in the rule's own terms. */
const useOtherWayWords = () => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  return (other: Pick<OtherWay, "way"> & { to?: Turned }): string => {
    switch (other.way) {
      case "approved": {
        return t`Try an approval`;
      }
      case "declined": {
        return t`Try a decline`;
      }
      case "unanswered": {
        return t`Try no answer`;
      }
      case "path": {
        const { is = "value", name: field, value: held } = other.to ?? {};
        const value = valueWords(held);
        if (field === undefined || value === undefined) {
          return t`Try the other path`;
        }
        const name = fieldLabel(field);
        return {
          over: t`Try ${name} above ${value}`,
          atLeast: t`Try ${name} from ${value}`,
          under: t`Try ${name} below ${value}`,
          atMost: t`Try ${name} up to ${value}`,
          value: t`Try ${name}: ${value}`,
        }[is];
      }
      default: {
        return other.way satisfies never;
      }
    }
  };
};

/** The way a branch goes with the samples now, and what sends it there. */
const useBranchWords = () => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  return ({ step, name: field, turn }: Branch): string => {
    const name = field === undefined ? undefined : fieldLabel(field);
    const value = valueWords(turn?.from.value);
    let words = t`A sample answer decides “${step}”.`;
    if (name !== undefined) {
      // Stays while its value is half typed: nothing under it moves.
      words = t`${name} decides “${step}”.`;
    }
    if (turn !== undefined) {
      words = turn.from.holds
        ? t`With these samples, “${step}” goes to Yes.`
        : t`With these samples, “${step}” goes to No.`;
    }
    if (turn !== undefined && name !== undefined && value !== undefined) {
      words = turn.from.holds
        ? t`${name} is ${value}, so “${step}” goes to Yes.`
        : t`${name} is ${value}, so “${step}” goes to No.`;
    }
    if (turn?.from.path !== undefined) {
      const path = turn.from.path ?? t`Otherwise`;
      words =
        name === undefined || value === undefined
          ? t`With these samples, “${step}” goes to “${path}”.`
          : t`${name} is ${value}, so “${step}” goes to “${path}”.`;
    }
    return words;
  };
};

/** The sample that decides `branch`, to change where it stands, and the way that sends the test: nothing here runs it. */
const PathChoice = ({
  branch,
  part,
  draft,
  fault,
  people,
  takesInput,
  onChange,
  onTurn,
}: {
  branch: Branch;
  /** What it is a sample of. */
  part: TestPart;
  draft: SampleDraft;
  fault: SampleFault | undefined;
  /** Whom a sample that takes a person may name, once read. */
  people: PeopleAndTeams | null;
  /** Whether the test starts with something that could seem to change it. */
  takesInput: boolean;
  onChange: (draft: SampleDraft) => void;
  /** Takes the samples that send it the other way. */
  onTurn: (drafts: TestDrafts) => void;
}) => {
  const { t } = useLingui();
  const valueWords = useValueWords();
  const fieldName = useFieldName();
  const branchWords = useBranchWords();
  const { shape } = part;
  const { name: field, answered, turn } = branch;
  const turned =
    turn?.to.name === undefined ? undefined : fieldLabel(turn.to.name);
  const next = valueWords(turn?.sample);
  const from = part.step === undefined ? "" : stepName(part.step);
  const fixed = takesInput
    ? t`This is a fixed sample answer from “${from}”. Changing what the test starts with won’t change it.`
    : t`This is a fixed sample answer from “${from}”.`;
  return (
    <div {...stylex.props(styles.section, styles.result)}>
      <Text size="sm" weight="medium">
        {branchWords(branch)}
      </Text>
      <SampleFields
        draft={draft}
        examples
        fault={fault}
        name={fieldName(part)}
        onChange={onChange}
        people={people}
        shape={
          shape.kind === "group"
            ? {
                ...shape,
                fields: shape.fields.filter((each) => each.name === field),
              }
            : shape
        }
      />
      {/* A yes or no turns at its own switch. */}
      {turn === undefined || typeof turn.from.value === "boolean" ? null : (
        <div {...stylex.props(styles.others)}>
          <Button
            onClick={() => {
              onTurn(turn.drafts);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {turned === undefined || next === undefined
              ? t`Change to the other path`
              : t`Change ${turned} to ${next}`}
          </Button>
        </div>
      )}
      {answered ? (
        <Text color="muted" size="xs">
          {fixed}
        </Text>
      ) : null}
    </div>
  );
};

/**
 * What is filled in before a test: the sample that decides the first
 * branch, then what the test starts with and what each step answers, each
 * in one line that opens.
 */
const Setup = ({
  parts,
  drafts,
  tasks,
  draft,
  on,
  recent,
  email,
  people,
  revealed,
  open,
  fault,
  path,
  onPick,
  onReveal,
  onOpen,
  onChange,
}: {
  parts: readonly TestPart[];
  drafts: TestDrafts;
  tasks: readonly DiagramTask[];
  /** The draft's text. */
  draft: string;
  on: On;
  recent: boolean;
  email: Test["email"];
  /** Whom a sample that takes a person may name, once read. */
  people: PeopleAndTeams | null;
  /** Whether each sample answer shows, not only that there are some. */
  revealed: boolean;
  open: string | undefined;
  fault: { key: string; fault: SampleFault } | undefined;
  /** The first branch one sample decides, as it shows. */
  path: ReactNode;
  onPick: (on: On) => void;
  onReveal: (revealed: boolean) => void;
  onOpen: (key: string | undefined) => void;
  onChange: (key: string, draft: SampleDraft) => void;
}) => {
  const { t } = useLingui();
  const fieldName = useFieldName();
  const input = parts.find(({ key }) => key === startKey);
  const answers = parts.filter(
    (part) =>
      part.key === settingsKey || (part.step !== undefined && asks(part))
  );
  const others = (
    <OtherInputs
      emailStart={email.starts[0]}
      on={on}
      onPick={onPick}
      recent={recent}
    />
  );
  // Said where what a test starts with can be typed, as its AI steps read none of it.
  const fixed = answers.some(({ step }) => step !== undefined) ? (
    <Text color="muted" size="xs">
      {t`Steps get the same sample answers, whatever you change here.`}
    </Text>
  ) : null;
  let startsOn: ReactNode = null;
  if (input !== undefined && on.kind === "example") {
    const start = drafts[startKey] ?? "";
    startsOn = (
      <StartRow
        draft={start}
        onShow={(shown) => {
          onOpen(shown ? startKey : undefined);
        }}
        part={input}
        people={people}
        shown={open === startKey}
      >
        <SampleFields
          draft={start}
          examples
          fault={fault?.key === startKey ? fault.fault : undefined}
          name={fieldName(input)}
          onChange={(next) => {
            onChange(startKey, next);
          }}
          people={people}
          shape={input.shape}
        />
        {fixed}
        {others}
      </StartRow>
    );
  } else if (input !== undefined) {
    startsOn = (
      <section {...stylex.props(styles.section)}>
        {on.kind === "recent" ? <RecentInputs only={on.only} /> : null}
        {on.kind === "email" && email.given !== undefined ? (
          <>
            <SampleEmailFields
              email={email.sample}
              given={email.given}
              onChange={email.handleChange}
              onPick={(start) => {
                onPick({ kind: "email", start });
              }}
              start={on.start}
              starts={email.starts}
            />
            {fixed}
          </>
        ) : null}
        {others}
      </section>
    );
  }
  return (
    <>
      {path}
      <div {...stylex.props(styles.lines)}>
        {startsOn}
        {answers.length === 0 ? null : (
          <SampleAnswers
            drafts={drafts}
            fault={fault}
            onChange={onChange}
            onOpen={onOpen}
            onShow={(shown) => {
              onReveal(shown);
              const [only] = answers;
              if (shown && answers.length === 1) {
                onOpen(only?.key);
              }
            }}
            open={open}
            parts={answers}
            people={people}
            shown={revealed}
            tasks={tasks}
          />
        )}
      </div>
      <TestNotes parts={parts} source={draft} tasks={tasks} />
    </>
  );
};

/** That the draft can't run as it is, and which steps to finish; nothing where it can. */
const Unfinished = ({
  steps,
}: {
  /** Their names: none where what is wrong is no step's. */
  steps: readonly string[] | undefined;
}) => {
  const { t } = useLingui();
  if (steps === undefined) {
    return null;
  }
  const names = formatList(steps);
  return (
    <Alert variant="warning">
      <AlertTitle>{t`Not ready to test`}</AlertTitle>
      <AlertDescription>
        {steps.length === 0
          ? t`The draft has something to fix first. Publish shows what.`
          : t`Open these steps on the canvas and finish them first: ${names}.`}
      </AlertDescription>
    </Alert>
  );
};

/** Puts the window beside its button away, what is filled in and the last result kept; a test that goes on, goes on. */
const CloseTest = () => {
  const { t } = useLingui();
  return (
    <PopoverClose asChild>
      <Button
        aria-label={t`Close`}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </PopoverClose>
  );
};

/** What scrolls in the window, once it has less room than that takes. */
const Scroll = ({
  sheet,
  children,
}: {
  sheet: boolean;
  children: ReactNode;
}) => {
  const edges = useScrollEdges({ axis: "block" });
  return (
    <div
      data-slot="test-scroll"
      ref={edges}
      {...stylex.props(
        styles.scroll,
        sheet ? styles.scrollSheet : styles.scrollBeside,
        scrollbarHidden
      )}
    >
      <div {...stylex.props(styles.content)}>{children}</div>
    </div>
  );
};

/** The test window's rows: its title, what scrolls and its buttons. */
const Rows = ({
  title,
  line,
  going = false,
  test,
  compact = false,
  children,
  footer,
}: {
  title: string;
  line: string;
  /** Whether a test goes on: said beside the title. */
  going?: boolean;
  /** Why nothing starts, or what was pressed didn't go through: by the buttons, never scrolled away. */
  test: Pick<Test, "failure" | "sheet" | "unfinished" | "unsaved">;
  /** Whether it shows one test run, which the canvas shows too. */
  compact?: boolean;
  children: ReactNode;
  footer: ReactNode;
}) => {
  const { sheet, failure, unfinished, unsaved } = test;
  const { Header, Title, Description, Footer, Close } = sheet
    ? sheetParts
    : besideParts;
  const named = (
    <Title>
      <span {...stylex.props(styles.title)}>
        {going ? <Spinner /> : null}
        {title}
      </span>
    </Title>
  );
  return (
    <>
      <Header>
        {/* The sheet has a Close of its own, in its corner. */}
        {sheet ? (
          named
        ) : (
          <div {...stylex.props(styles.top)}>
            {named}
            <CloseTest />
          </div>
        )}
        <Description>{line}</Description>
      </Header>
      {/* Said as it changes: a heading is read only where one goes. */}
      <output {...stylex.props(visuallyHidden)}>{title}</output>
      <Scroll sheet={sheet}>{children}</Scroll>
      <div {...stylex.props(sheet ? styles.notesSheet : styles.notesBeside)}>
        {compact ? <SeeSteps Close={Close} /> : null}
        <UnsavedNote Close={Close} unsaved={unsaved} />
        {unsaved === undefined ? <Unfinished steps={unfinished} /> : null}
        <ErrorText>{failure}</ErrorText>
      </div>
      <Footer>{footer}</Footer>
    </>
  );
};

/**
 * Gives `form` the room its window has, kept as the window is placed anew:
 * the UI SDK measures it on the window alone (`--available-height`, which
 * nothing in it inherits), and the form needs it to keep its buttons in
 * sight while what is above them scrolls.
 */
const watchRoom = (form: HTMLFormElement): (() => void) => {
  const window = form.closest<HTMLElement>('[data-slot="popover-content"]');
  const take = (): void => {
    const room = window?.style.getPropertyValue("--available-height") ?? "";
    if (room !== form.style.getPropertyValue("--test-room")) {
      form.style.setProperty("--test-room", room);
    }
  };
  const observer = new MutationObserver(take);
  if (window !== null) {
    observer.observe(window, { attributeFilter: ["style"] });
  }
  take();
  return () => {
    observer.disconnect();
  };
};

/** How tall the window of `form` is with all it holds in sight, whatever room it has now; 0 before it shows. */
const wholeHeight = (form: HTMLFormElement): number => {
  const window = form.closest<HTMLElement>('[data-slot="popover-content"]');
  const height = window?.offsetHeight ?? 0;
  // What is cut off: where the form scrolls, and where the window does once hardly any room is left.
  const cut = [
    ...(window?.querySelectorAll(
      '[data-slot="popover-body"], [data-slot="test-scroll"]'
    ) ?? []),
  ].map(({ scrollHeight, clientHeight }) => scrollHeight - clientHeight);
  return height === 0 ? 0 : cut.reduce((sum, each) => sum + each, height);
};

/**
 * How tall the window is with all there is to fill in, read once as that
 * shows: a line opened since scrolls, and never moves the window. Undefined
 * until then; 0 for a test that goes or went, which may scroll so that the
 * steps it takes stay in sight.
 */
const useTall = (
  form: HTMLFormElement | null,
  view: Test["view"]
): number | undefined => {
  const [tall, setTall] = useState<number>();
  useEffect(() => {
    if (form === null || view !== "setup") {
      return () => {
        // Nothing watched.
      };
    }
    const sizes = new ResizeObserver(() => {
      const whole = wholeHeight(form);
      if (whole > 0) {
        setTall(whole);
        sizes.disconnect();
      }
    });
    sizes.observe(form);
    return () => {
      sizes.disconnect();
    };
  }, [form, view]);
  return view === "setup" ? tall : 0;
};

/** What a test's window works from. */
interface TestProps {
  draft: WorkflowDraft;
  tasks: readonly DiagramTask[];
  workflow: string;
  /** Takes the steps a test took, and what each decision or awaited event among its samples came to, by step. */
  onTrace: (
    trace?: WorkflowCandidateTrace,
    decisions?: ReturnType<typeof decisionsIn>
  ) => void;
  /** What of the builder's isn't in the draft yet: nothing starts meanwhile. */
  unsaved?: Unsaved;
  /** A real run to test the draft on what it started with: opens the window on it, and starts nothing. */
  testRun?: string | undefined;
  /** Called as the test window opens, so the canvas can close an open step panel. */
  onOpen?: () => void;
}

/** The steps `draft`'s problems are in, by name; none at all where it has no problems. */
const unfinishedSteps = (
  { problems }: WorkflowDraft,
  tasks: readonly DiagramTask[]
): string[] | undefined => {
  if (problems.length === 0) {
    return undefined;
  }
  // The innermost of those a problem stands in is the last drawn.
  const steps = problems.flatMap(
    ({ pointer }) =>
      tasks.findLast(
        (task) =>
          pointer === task.pointer || pointer.startsWith(`${task.pointer}/`)
      ) ?? []
  );
  return [...new Set(steps.map(stepName))];
};

/**
 * Whether `workflow` has a run whose input a test may take, as core picks
 * them: the person's own, or anyone's for an admin. Read as the window
 * opens for the `opens`th time, not at 0; none is offered until it is known.
 */
const useRecentInputs = (workflow: string, opens: number): boolean => {
  const admin = useAdmin();
  const me = useMatch({ from: "/_shell", shouldThrow: false })?.context.identity
    .userId;
  const runs = useCoreRead(
    `${workflow}:${String(opens)}`,
    async (session) =>
      opens === 0 ? [] : await session.workflowResources.runs(workflow),
    workflow
  );
  return (
    runs?.state === "ready" &&
    runs.data.some(({ principal }) => admin || principal === me)
  );
};

/**
 * The email triggers of `workflow` a sample email may come in at, read as
 * the window opens for the `opens`th time, not at 0; undefined until known.
 */
const useEmailStarts = (
  workflow: string,
  opens: number
): EmailStart[] | undefined => {
  const triggers = useCoreRead(
    `${workflow}:${String(opens)}`,
    async (session) =>
      opens === 0
        ? []
        : await session.workflowResources.triggers.list(workflow),
    workflow
  );
  return triggers?.state === "ready" ? emailStartsOf(triggers.data) : undefined;
};

/** `picked` as it can be now: an email trigger as it was read last, the example once it is gone. */
const standingOn = (picked: On, starts: EmailStart[] | undefined): On => {
  if (picked.kind !== "email" || starts === undefined) {
    return picked;
  }
  const start = starts.find(({ id }) => id === picked.start.id);
  return start === undefined ? { kind: "example" } : { kind: "email", start };
};

/**
 * What a test of the draft `source` starts on once `picked`, and the
 * sample email typed for it: the email triggers it may come in at, read
 * at the window's `opens`th opening, and what it gives the run to start with.
 */
const useSampleEmail = (
  workflow: string,
  source: string,
  opens: number,
  picked: On
) => {
  const words = useSampleWords();
  const starts = useEmailStarts(workflow, opens);
  const on = standingOn(picked, starts);
  const [typed, setTyped] = useState<SampleEmail>();
  const sample: SampleEmail = typed ?? {
    from: sampleSender,
    subject: words.text("subject"),
    message: words.text("message"),
    attachment: true,
  };
  return {
    on,
    starts: starts ?? [],
    sample,
    /** What it gives the run to start with, where the test starts on it. */
    given:
      on.kind === "email"
        ? emailArgsOf(
            documentOf(source).args,
            on.start.mapping,
            sample,
            words.now
          )
        : undefined,
    setSample: setTyped,
  };
};

/** Whether the window is open, how often it was, what it shows and what a test starts on: another `testRun` opens it on that run. */
const useWindow = (testRun: string | undefined) => {
  const [asked, setAsked] = useState<string>();
  const [opened, setOpened] = useState(false);
  const [opens, setOpens] = useState(0);
  const [picked, setPicked] = useState<On>({ kind: "example" });
  const [showing, setShowing] = useState<"setup" | "outcome">("setup");
  if (testRun !== asked) {
    setAsked(testRun);
    if (testRun !== undefined) {
      setOpened(true);
      setOpens(opens + 1);
      setPicked({ kind: "recent", only: { run: testRun } });
      setShowing("setup");
    }
  }
  return {
    opened,
    opens,
    picked,
    setPicked,
    showing,
    setShowing,
    handleOpened: (next: boolean): void => {
      setOpened(next);
      if (next) {
        setOpens((before) => before + 1);
      }
    },
  };
};

/** One test run that shows, what it was started on, and the recent run whose input it took, if any. */
interface OneRun {
  id: string;
  tested: Tested;
  input?: PastInput | undefined;
}

/** What the draft's test is given: what each part asks for and holds, kept while the draft is edited, and which of them show. */
const useSamples = (
  { source }: WorkflowDraft,
  tasks: readonly DiagramTask[],
  wanted: boolean
) => {
  const words = useSampleWords();
  const { called, reading } = useCalled(source, tasks, wanted);
  const parts = testPartsOf(source, tasks, called);
  const [typed, setTyped] = useState<TypedParts>();
  const fitted = fittedDrafts(parts, typed, words);
  const drafts =
    wanted && typed === undefined
      ? showingSteps(source, tasks, parts, fitted)
      : fitted;
  const [revealed, setRevealed] = useState(false);
  const [open, setOpen] = useState<string>();
  const [fault, setFault] = useState<{ key: string; fault: SampleFault }>();
  return {
    parts,
    drafts,
    called,
    reading,
    revealed,
    setRevealed,
    open,
    setOpen,
    fault,
    setFault,
    type: (next: TestDrafts): void => {
      // The examples shown are kept as they are from the first change on.
      setTyped({ parts, drafts: next });
      setFault(undefined);
    },
    /** Shows sample `key`, and what is wrong with it: a test may have come to one it couldn't use. */
    show: (key: string): void => {
      const part = parts.find((each) => each.key === key);
      const read =
        part === undefined
          ? undefined
          : sampleOf(part.shape, drafts[key] ?? "");
      if (key !== startKey) {
        setRevealed(true);
      }
      setOpen(key);
      setFault(read?.ok === false ? { key, fault: read } : undefined);
    },
  };
};

/** Whether the test that shows still goes on. */
const isGoing = (
  one: OneRun | undefined,
  shown: Shown | undefined,
  items: ReturnType<typeof useItemTest>
): boolean =>
  one === undefined
    ? items.test !== undefined && !items.settled
    : shown === undefined || shown.run.endedAt === null;

/**
 * A draft's test: what is filled in for it, kept while the draft is
 * edited, how the last one goes, on examples or on recent runs, and what
 * starts and stops it.
 */
const useTest = ({
  draft,
  tasks,
  workflow,
  onTrace,
  unsaved,
  testRun,
}: TestProps) => {
  const { run, busy, failure, clear } = useCoreAction();
  const sheet = useNarrow();
  const {
    opened,
    opens,
    picked,
    setPicked,
    showing,
    setShowing,
    handleOpened,
  } = useWindow(testRun);
  const samples = useSamples(draft, tasks, opens > 0);
  const { parts, drafts, called } = samples;
  const takesInput = parts.some(({ key }) => key === startKey);
  const recent = useRecentInputs(workflow, takesInput ? opens : 0);
  const { on, setSample, ...email } = useSampleEmail(
    workflow,
    draft.source,
    takesInput ? opens : 0,
    takesInput ? picked : { kind: "example" }
  );
  // What the example starts with counts for the example alone.
  const usedNow =
    on.kind === "example" ? parts : parts.filter(({ key }) => key !== startKey);
  const [refused, setRefused] = useState<string>();
  // The run that shows, and the test on recent runs it may be one of.
  const [one, setOne] = useState<OneRun>();
  const [batch, setBatch] = useState<{
    test: WorkflowItemTest;
    tested: Tested;
  }>();
  // Its steps as they were as it started: an edit since changes no result.
  const tested = one?.tested ?? batch?.tested;
  const now: Tested = {
    given: { parts, drafts },
    revision: draft.revision,
    source: draft.source,
    tasks,
    called,
    scope: {},
  };
  const followed = useCandidateRun(workflow, one?.id, tested ?? now, onTrace);
  const items = useItemTest(workflow, batch?.test);

  const forget = (): void => {
    clear();
    setRefused(undefined);
  };

  /** Starts `input`, made of what `from` holds, on what was picked: whether core took it. */
  const send = async (input: TestInput, from: Tested): Promise<boolean> => {
    const { args, ...answers } = input;
    const given = {
      revision: from.revision,
      ...answers,
      simulateWaits: true,
    };
    if (on.kind !== "recent") {
      const made = await run(
        async (session) =>
          await session.workflowResources.startCandidateRun(workflow, {
            ...given,
            args,
          })
      );
      if (made !== undefined) {
        setBatch(undefined);
        setOne({ id: made.runId, tested: from });
      }
      return made !== undefined;
    }
    const { only } = on;
    const test = await run(
      async (session) =>
        await session.workflowResources.startItemTest(workflow, {
          ...given,
          ...(only === undefined ? {} : { source: only.run }),
        })
    );
    if (test === undefined) {
      return false;
    }
    if (only === undefined) {
      setOne(undefined);
      setBatch({ test, tested: from });
      return true;
    }
    // One input again: the test on all of them stays as it was.
    const [item] = test.items;
    const id = item?.run?.id;
    if (id === undefined) {
      setRefused(failureOf(item?.refusal ?? "workflow.item_test_empty"));
      return false;
    }
    setOne({ id, tested: from, input: only });
    return true;
  };

  /** Starts a test on `next`, what is typed now unless another answer is tried. */
  const start = async (next: TestDrafts = drafts): Promise<void> => {
    forget();
    samples.setFault(undefined);
    if (email.given?.ok === false) {
      // Its fields say why.
      setShowing("setup");
      return;
    }
    const read = await testInputOf(
      usedNow,
      next,
      ({ step }) => step === undefined || isCertain(tasks, step)
    );
    if (!read.ok) {
      setShowing("setup");
      samples.show(read.key);
      return;
    }
    const input =
      email.given === undefined
        ? read.input
        : { ...read.input, args: email.given.args };
    const from: Tested = {
      ...now,
      given: { parts: usedNow, drafts: next },
      scope: scopeOf(draft.source, usedNow, input, on.kind !== "recent"),
    };
    if (await send(input, from)) {
      onTrace();
      setShowing("outcome");
    }
  };

  const { shown } = followed;
  return {
    busy,
    failure: failure ?? refused,
    unsaved,
    unfinished: unfinishedSteps(draft, tasks),
    opened,
    /** Whether its window is a sheet along the bottom, as on a phone: read here alone, so all of it changes at once. */
    sheet,
    parts,
    /** Those the test uses, as it starts on what was picked. */
    used: usedNow,
    drafts,
    /** Whether what its steps answer is still read: nothing starts before. */
    reading: samples.reading,
    /** Whether what is filled in can't start yet, as its fields say. After a test, a press leads back to them. */
    blocked: samples.reading || email.given?.ok === false,
    on,
    recent,
    email: {
      ...email,
      handleChange: (next: SampleEmail): void => {
        forget();
        setSample(next);
      },
    },
    revealed: samples.revealed,
    open: samples.open,
    fault: samples.fault,
    one,
    followed,
    items,
    going: isGoing(one, shown, items),
    tested,
    /** What the window shows: what to fill in, one test run, or those on recent runs. */
    view:
      showing === "outcome" && one === undefined ? ("runs" as const) : showing,
    /** Whether the draft was changed since the test started, one still going too. */
    stale: tested !== undefined && tested.revision !== draft.revision,
    /** What shows: as it changes, what was pressed may be gone. */
    at: `${showing} ${on.kind} ${one?.id ?? ""}`,
    start,
    /** Starts it again with another answer, kept as if it was typed. */
    tryOther: async (next: TestDrafts): Promise<void> => {
      samples.type(next);
      await start(next);
    },
    stop: async (): Promise<void> => {
      if (one !== undefined) {
        await run(
          async (session) =>
            await session.workflowResources.terminateCandidateRun(
              workflow,
              one.id
            )
        );
      }
    },
    handleChange: (key: string, next: SampleDraft): void => {
      forget();
      samples.type({ ...drafts, [key]: next });
    },
    /** Takes samples that send it another way, and starts nothing. */
    handleTurn: (next: TestDrafts): void => {
      forget();
      samples.type(next);
    },
    handleOpen: samples.setOpen,
    handleReveal: samples.setRevealed,
    handlePick: (next: On): void => {
      forget();
      setPicked(next);
    },
    handleOpened,
    /** Opens test run `id` of those on recent runs, whose input is then the one to test on. */
    handleRun: (id: string): void => {
      const item = items.test?.items.find((each) => each.run?.id === id);
      if (item === undefined || batch === undefined) {
        return;
      }
      const input = { run: item.sourceRunId, at: item.sourceCreatedAt };
      forget();
      setOne({ id, tested: batch.tested, input });
      setPicked({ kind: "recent", only: input });
    },
    /** Back to every test on recent runs. */
    closeRun: (): void => {
      forget();
      setOne(undefined);
      setPicked({ kind: "recent" });
      onTrace();
    },
    /** Back to what is filled in, at sample `key` where one is given. */
    handleSample: (key?: string): void => {
      forget();
      if (key !== undefined) {
        samples.show(key);
      }
      setShowing("setup");
    },
    showResult: (): void => {
      forget();
      setShowing("outcome");
    },
  };
};

type Test = ReturnType<typeof useTest>;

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
