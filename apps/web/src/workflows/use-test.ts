import type {
  DiagramTask,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowDraft,
  WorkflowItemTest,
} from "@grasp-os/shared/workflow-resources";
import { useMatch } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useCoreRead } from "../apps/use-core-read.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import type { Unsaved } from "../drafts/unsaved-note.tsx";
import { useAdmin } from "../hooks/use-admin.ts";
import { useNarrow } from "../hooks/use-narrow.ts";
import { useCanvasDock } from "./canvas/panel-place.ts";
import { stepName } from "./canvas/step-words.ts";
import { documentOf } from "./draft-document.ts";
import { useItemTest } from "./item-test.tsx";
import { failureOf } from "./run-detail.tsx";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";
import { emailArgsOf, emailStartsOf } from "./sample-email.ts";
import type { EmailStart, SampleEmail } from "./sample-email.ts";
import { useSampleWords } from "./sample-fields.tsx";
import { sampleOf } from "./sample-values.ts";
import type { SampleDraft, SampleFault } from "./sample-values.ts";
import { useCalled } from "./test-calls.ts";
import type { Called } from "./test-calls.ts";
import { isCertain, showingSteps } from "./test-paths.ts";
import { stopOf, withStop } from "./test-run.ts";
import type { On, PastInput, Shown, Tested } from "./test-run.ts";
import {
  decisionsIn,
  fittedDrafts,
  sampleSender,
  startKey,
  testInputOf,
  testPartsOf,
} from "./test-samples.ts";
import type {
  TestDrafts,
  TestInput,
  TestPart,
  TypedParts,
} from "./test-samples.ts";
import { scopeOf } from "./test-values.ts";

// The state of a draft's test (test-draft.tsx).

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

/** What a test's window works from. */
export interface TestProps {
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

/** Whether the window is a sheet, as on a phone: docked only in a rail beside the canvas's frame (`useCanvasDock`), not where the canvas has none, or there is no canvas. */
const useSheet = (): boolean => {
  const narrow = useNarrow();
  const dock = useCanvasDock();
  return narrow || dock?.docked !== true;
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

/**
 * What a test of the draft is given (`testPartsOf`), read from it again only
 * once it changed. In a hook of its own and marked: the React Compiler keeps
 * nothing that a hook is called after while it may still change, nor in a
 * hook that calls none, and a long workflow read at each render is felt.
 */
const useTestParts = (
  source: string,
  tasks: readonly DiagramTask[],
  called: Called
): readonly TestPart[] => {
  "use memo";
  return testPartsOf(source, tasks, called);
};

/** What the draft's test is given: what each part asks for and holds, kept while the draft is edited, and which of them show. */
const useSamples = (
  { source }: WorkflowDraft,
  tasks: readonly DiagramTask[],
  wanted: boolean
) => {
  const words = useSampleWords();
  const { called, reading } = useCalled(source, tasks, wanted);
  const parts = useTestParts(source, tasks, called);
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
export const useTest = ({
  draft,
  tasks,
  workflow,
  onTrace,
  unsaved,
  testRun,
}: TestProps) => {
  const { run, busy, failure, clear } = useCoreAction();
  const sheet = useSheet();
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

export type Test = ReturnType<typeof useTest>;
