import { isRecord } from "@grasp-os/shared/json";
import type { StartPrefill } from "@grasp-os/shared/start-prefill";
import type {
  DiagramTask,
  WorkflowDiagram,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";
import { uncheckedProblemCode } from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowDraft,
  WorkflowDraftOutdated,
  WorkflowPublishedDiagram,
} from "@grasp-os/shared/workflow-resources";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon, LoaderIcon, RedoIcon, UndoIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactElement, ReactNode, RefObject } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import type { Unsaved } from "../drafts/unsaved-note.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { branchOnAnswer, partNoReply, underYes } from "./answer-branch.ts";
import {
  KeepUnsaved,
  RemovedText,
  stepPlace,
  stepPlacesOf,
} from "./autosave.tsx";
import type { HeldPlace, Keeper } from "./autosave.tsx";
import { typedIn } from "./canvas/canvas-behaviour.ts";
import { choiceOf, ruleKey, END_ID, START_ID } from "./canvas/canvas-layout.ts";
import { stepAppOf } from "./canvas/step-app.tsx";
import type { StepCatalog } from "./canvas/step-app.tsx";
import { stepDeciders, stepSummaries } from "./canvas/step-summaries.ts";
import type { StepSummaries } from "./canvas/step-summaries.ts";
import {
  diagramApart,
  everyTask,
  isNamed,
  pathName,
  recordName,
  stepName,
} from "./canvas/step-words.ts";
import { WorkflowCanvas } from "./canvas/workflow-canvas.tsx";
import { addPath, deleteFirstPath, movePath } from "./choice-paths.ts";
import {
  StepEditError,
  pointerOf,
  stepIdIn,
  stepRecordAt,
  documentOf,
  stepRecordsOf,
} from "./draft-document.ts";
import type { InsertAt } from "./draft-document.ts";
import { withEarlyEnds } from "./early-ends.ts";
import { EndInspector, useEndingWords } from "./end-inspector.tsx";
import type { EndFields, SaveEnd } from "./ending-field.tsx";
import { callableMembers, insertAction, lackFor } from "./insert-action.ts";
import { endsBefore, strandedBy } from "./never-runs.ts";
import type { CanvasAsk } from "./page-search.ts";
import {
  PanelHead,
  PanelTitle,
  problemsAt,
  useStepKind,
} from "./panel-frame.tsx";
import type { TestLink } from "./run-control.tsx";
import { askSoul, withAttachedFiles } from "./step-bindings.ts";
import type { ActionChoice } from "./step-bindings.ts";
import { jsonOf } from "./step-fields.tsx";
import { StepFacts, StepInspector } from "./step-inspector.tsx";
import {
  fieldReaders,
  referencingSteps,
  requireSameTarget,
  workflowResult,
} from "./step-readers.ts";
import { useCalledFrom } from "./test-calls.ts";
import type { Called } from "./test-calls.ts";
import { TestDraft } from "./test-draft.tsx";
import { emailFields } from "./trigger-inputs.ts";
import { TriggerInspector } from "./trigger-inspector.tsx";
import { useExpressionParser } from "./use-expression-parser.ts";
import { useWorkflowEditing } from "./use-workflow-editing.ts";
import type {
  ChangeOf,
  DraftChange,
  DraftStore,
  EditFailure,
  WorkflowEditing,
} from "./use-workflow-editing.ts";
import { ActionsProvider } from "./workflow-actions.ts";
import type { ActionSource } from "./workflow-actions.ts";
import {
  anchorOf,
  deleteStep,
  duplicateStep,
  insertAtOf,
  keptInOrder,
  moveStep,
  sideOf,
  stepIdsWithin,
  updateStep,
  updateTop,
} from "./workflow-edit.ts";

// A workflow's Flow (GRA-1402): its steps drawn on a canvas that pans and
// zooms (canvas/workflow-canvas.tsx), from what starts it through its
// steps, as core drew them. Its builders see the draft (the diagram core
// drew from it, while it has no problems); anyone else it is shared with
// sees the live version (`LiveFlow`), never the draft. A step pressed
// opens its panel, docked at the canvas's end edge, as the concept canvas
// has it: for anyone else, read only, what it is and where it goes; for
// its builders, its fields to change (step-inspector.tsx). Its builders
// change the draft by hand too, beside Grasp's chat: each change saved as
// the draft's next revision (use-workflow-editing.ts), none while the
// chat is changing it.

const styles = stylex.create({
  empty: { margin: "auto", maxWidth: size.emptyMeasure },
  caption: {
    display: "block",
    margin: 0,
    paddingInline: space["4"],
    paddingBlock: space["3"],
    color: colors.warning,
  },
  // It fills the room the page gives it. Its blocks, cards and panels take
  // their corners from one place (corners.stylex.ts).
  flow: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
  },
  // Nothing drawn yet: its words in the middle of the room.
  nothing: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: "24rem",
    backgroundColor: colors.muted,
  },
  // A read-only step's head and title, close together.
  top: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  // What is said of the draft, above the canvas: however much, it scrolls
  // and leaves the canvas most of the room.
  said: { flexShrink: 0, maxHeight: "40dvh", overflowY: "auto" },
  // What a step still needs, floating over the canvas's top as its other
  // notices do, so opening or closing a step never moves the canvas.
  // Its words at the start and Fill in at the end, on one line however
  // narrow: on a phone the words wrap beside the button, a short bar.
  unfinished: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    margin: 0,
    // As much room round its words as round its button, and as tall as the
    // canvas's tools beside it: an xs button's 28px and twice this, 40px.
    paddingBlock: `calc(${space["1"]} + ${space["1"]} / 2)`,
    paddingInline: space["3"],
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    color: colors.warning,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    pointerEvents: "auto",
    outlineWidth: { default: null, [media.forcedColors]: 1 },
    outlineStyle: { default: null, [media.forcedColors]: "solid" },
    outlineColor: { default: null, [media.forcedColors]: "CanvasText" },
  },
  fillIn: { flexShrink: 0 },
  // Why the last change didn't go through, over the canvas.
  banner: {
    width: "auto",
    marginInline: space["4"],
    marginBlock: space["3"],
  },
});

/**
 * The panel of the step open on the canvas, read only: its kind (the app
 * it acts in, else its kind's word) with Close, its name, its state, and
 * what it is and where it goes.
 */
const StepPanel = ({
  task,
  catalog,
  onClose,
}: {
  task: DiagramTask;
  catalog: StepCatalog;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useStepKind();
  const app = stepAppOf(task.app, catalog);
  return (
    <SidePanel aria-label={t`Step`} framed>
      <SidePanelContent>
        <div {...stylex.props(styles.top)}>
          <PanelHead
            extra={
              <Badge size="sm" variant="secondary">
                {t`Read only`}
              </Badge>
            }
            kind={kindOf(task, app)}
            onClose={onClose}
          />
          <PanelTitle title={stepName(task)} />
        </div>
        <StepFacts task={task} />
      </SidePanelContent>
    </SidePanel>
  );
};

/** Where the drawing comes from (`useDrawn`). */
type DrawnFrom = "draft" | "earlier" | "live" | "none";

/**
 * Why the drawing may be behind, while the draft has none: it doesn't
 * pass, or its check couldn't run just now, which is no fault of the
 * draft's (`onCheck` reads it again). The Flow then draws it as it last
 * passed here, or else its live version (`from`).
 */
const Caption = ({
  from,
  problems,
  onCheck,
  undo,
}: {
  from: DrawnFrom;
  problems: WorkflowDraft["problems"];
  onCheck: () => void;
  /** Undoes the builder's own last change, which may be what broke it. */
  undo?: () => void;
}) => {
  const { t } = useLingui();
  const unchecked = problems.some(({ code }) => code === uncheckedProblemCode);
  // One whole sentence for each case, as each language orders it.
  const words = unchecked
    ? {
        earlier: t`The draft couldn't be checked just now. Its steps show as they last passed.`,
        live: t`The draft couldn't be checked just now. Its live version shows meanwhile.`,
        none: t`The draft couldn't be checked just now.`,
      }
    : {
        earlier: t`The draft doesn't pass yet: ask Grasp in the chat to fix it. Its steps show as they last passed.`,
        live: t`The draft doesn't pass yet: ask Grasp in the chat to fix it. Its live version shows meanwhile.`,
        none: t`The draft doesn't pass yet: ask Grasp in the chat to fix it.`,
      };
  return (
    <output {...stylex.props(styles.caption)}>
      {words[from === "draft" ? "none" : from]}
      {unchecked ? (
        <>
          {" "}
          <Button onClick={onCheck} size="xs" variant="outline">
            {t`Check again`}
          </Button>
        </>
      ) : null}
      {undo === undefined ? null : (
        <>
          {" "}
          <Button onClick={undo} size="xs" variant="outline">
            {t`Undo`}
          </Button>
        </>
      )}
    </output>
  );
};

/**
 * Why the draft isn't the one its builders last saw: its live version is
 * in a format this Grasp no longer reads, so it starts from an empty
 * workflow (`outdated`). Shown whether it passes or not, apart from
 * `Caption`; nothing otherwise.
 */
const OutdatedNote = ({
  outdated,
}: {
  outdated: WorkflowDraftOutdated | undefined;
}) => {
  const { t } = useLingui();
  if (outdated === undefined) {
    return null;
  }
  return (
    <p {...stylex.props(styles.caption)}>
      {t`The live workflow was published with an older version of Grasp, so this draft starts empty. Ask Grasp in the chat to rebuild it.`}
    </p>
  );
};

/** Nothing to draw: `words`, in the middle of the room the canvas would take. */
const Nothing = ({ words }: { words: string }) => (
  <div {...stylex.props(styles.nothing)}>
    <Empty size="sm" style={styles.empty}>
      <EmptyHeader>
        <EmptyDescription>{words}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  </div>
);

/**
 * The diagram to draw and where it comes from: the draft's; while it has
 * none, the one drawn last on this page; before any was, its live
 * version's (`live`), so a workflow whose draft doesn't pass still shows
 * what runs.
 */
const useDrawn = (
  draft: WorkflowDraft,
  live: WorkflowPublishedDiagram | null | undefined
): { diagram: WorkflowDiagram | null; from: DrawnFrom } => {
  const [drawn, setDrawn] = useState(draft.diagram);
  if (draft.diagram !== null && draft.diagram !== drawn) {
    setDrawn(draft.diagram);
  }
  if (draft.diagram !== null) {
    return { diagram: draft.diagram, from: "draft" };
  }
  if (drawn !== null) {
    return { diagram: drawn, from: "earlier" };
  }
  return live === undefined || live === null
    ? { diagram: null, from: "none" }
    : { diagram: live.diagram, from: "live" };
};

/**
 * ⌘Z and ⇧⌘Z (or Ctrl+Y) undo and redo the builder's own changes, on the
 * canvas (`root`) or with nothing focused: never from a field, the chat
 * beside it or a dialog over it, nor while `locked` or `away`.
 */
const useUndoKeys = (
  editing: WorkflowEditing,
  locked: boolean,
  away: boolean | undefined,
  root: RefObject<HTMLDivElement | null>
): void => {
  const off = locked || away === true;
  useEffect(() => {
    if (off) {
      return () => {
        // Nothing to undo while the draft changes, or another view shows.
      };
    }
    const keys = (event: globalThis.KeyboardEvent) => {
      const { target } = event;
      if (!(event.metaKey || event.ctrlKey) || typedIn(target)) {
        return;
      }
      if (
        target instanceof Node &&
        target !== document.body &&
        root.current?.contains(target) !== true
      ) {
        return;
      }
      // Nor while the canvas is out of reach, under a panel in its place.
      if (root.current?.closest("[inert]") instanceof Element) {
        return;
      }
      const key = event.key.toLowerCase();
      const redo =
        (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey);
      if (key === "z" && !event.shiftKey && editing.canUndo) {
        event.preventDefault();
        void editing.undo();
      } else if (redo && editing.canRedo) {
        event.preventDefault();
        void editing.redo();
      }
    };
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("keydown", keys);
    };
  }, [off, editing, root]);
};

/**
 * Whether the builder changes the draft here (`store`, once the parser
 * loaded), and whether the parser failed to load.
 */
const useEditable = (
  store: DraftStore | undefined
): { edits: boolean; failed: boolean } => {
  const parser = useExpressionParser(store !== undefined);
  return {
    edits: store !== undefined && parser === "ready",
    failed: parser === "failed",
  };
};

/** Why the draft can't be changed here: the parser didn't load. */
const ParserFailed = ({ failed }: { failed: boolean }) => {
  const { t } = useLingui();
  return failed ? (
    <output {...stylex.props(styles.caption)}>
      {t`Changing it here couldn't load. Reload the page to try again.`}
    </output>
  ) : null;
};

/** Every task `diagram` draws, if there is one. */
const tasksIn = (diagram: WorkflowDiagram | null): DiagramTask[] =>
  diagram === null ? [] : everyTask(diagram.tasks);

/** Whether what `open` opens is of one of `ids`, each what opens it: a whole choice has its first path, which has only itself. */
const isOf = (open: string, ids: readonly string[]): boolean =>
  ids.includes(open) || ids.includes(stepIdIn(open));

/** What a link's `ask` opens: nothing when it opens Test on a run, else Start or a step. */
const openedBy = (ask: CanvasAsk | undefined): string | null => {
  if (ask?.testRun !== undefined) {
    return null;
  }
  return ask?.start === undefined ? (ask?.step ?? null) : START_ID;
};

/**
 * What is open on the canvas, kept by its ID so a new drawing finds it
 * again: a step, a choice's first path alone (`firstPathOf`), what starts it
 * (`START_ID`) or its End (`END_ID`). A link's
 * `ask` opens its step or its Start, once for each ask.
 */
const useOpenStep = (diagram: WorkflowDiagram | null, ask?: CanvasAsk) => {
  const [open, setOpen] = useState<string | null>(openedBy(ask));
  // What a link asked besides: its Start filled in, a run to test the draft
  // on. Forgotten once something else is opened, so neither comes back.
  const [given, setGiven] = useState(ask);
  const [asked, setAsked] = useState(ask);
  const show = (id: string | null): void => {
    setOpen(id);
    setGiven(undefined);
  };
  if (ask !== asked) {
    setAsked(ask);
    setGiven(ask);
    const id = openedBy(ask);
    // A run to test on opens Test, which takes the open step's place.
    if (id !== null || ask?.testRun !== undefined) {
      setOpen(id);
    }
  }
  const step =
    diagram === null
      ? null
      : (everyTask(diagram.tasks).find(
          ({ id }) => open !== null && id === stepIdIn(open)
        ) ?? null);
  return {
    /** The run a link asks to test the draft on, if any. */
    testRun: given?.testRun,
    prefill: given?.start,
    // Named no more, a path is its step again.
    chosen: step === null || isNamed(step) ? open : step.id,
    step,
    open: (_task: DiagramTask, id: string) => {
      show(id);
    },
    openId: show,
    close: () => {
      show(null);
    },
    /** Closes it if it is of one of `ids`, whatever has opened since this was drawn. */
    closeOf: (ids: readonly string[]) => {
      setOpen((now) => (now !== null && isOf(now, ids) ? null : now));
    },
  };
};

/** What a delete is a change of (`ChangeOf`), before what opens its step or path. */
const deletion = "delete ";

/** Why the last change didn't go through, with Try again and Refresh. */
const FailureBanner = ({
  failure,
  locked,
  onRetry,
  onRefresh,
}: {
  failure: EditFailure;
  locked: boolean;
  onRetry: () => Promise<void>;
  onRefresh: () => void;
}) => {
  const { t } = useLingui();
  const moved = failure.kind !== "failed";
  let words = t`Grasp or someone else wrote it at the same time, so your undo would undo theirs. Refresh to see the draft as it is now.`;
  if (failure.kind === "failed") {
    words = failure.text;
  } else if (failure.kind === "changed") {
    words = t`The draft changed where you were editing. Refresh to review the latest draft, then make your change again.`;
  } else if (failure.retry) {
    words = t`Grasp or someone else wrote it at the same time. Your change is kept: make it again on the draft as it is now, or refresh to see theirs.`;
  }
  return (
    <Alert style={styles.banner} variant={moved ? "warning" : "destructive"}>
      <AlertTitle>
        {moved
          ? t`The draft changed meanwhile`
          : t`Your change didn't go through`}
      </AlertTitle>
      <AlertDescription>{words}</AlertDescription>
      <AlertAction>
        {failure.retry ? (
          <Button
            disabled={locked}
            focusableWhenDisabled
            onClick={() => {
              void onRetry();
            }}
            size="xs"
          >
            {t`Try again`}
          </Button>
        ) : null}
        <Button onClick={onRefresh} size="xs" variant="outline">
          {t`Refresh`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/** The codes core gives what a step can't do without and isn't given yet, a call's input, a Soul at work or what an early finish gives back: it is drawn all the same, to be given it. */
const missingCodes: ReadonlySet<string> = new Set([
  "call.missing_input",
  "call.invalid_address",
  "end.missing_result",
  "workflow.teammate_unavailable",
]);

/** The steps of `tasks` that still need something filled in. */
const unfinishedIn = (
  tasks: readonly DiagramTask[],
  problems: WorkflowDraft["problems"]
): DiagramTask[] => {
  const missing = problems.filter(({ code }) => missingCodes.has(code));
  return tasks.filter(
    ({ pointer }) =>
      problemsAt(missing, [
        `${pointer}/args`,
        `${pointer}/result`,
        `${pointer}/teammate`,
      ]).length > 0
  );
};

/** The first step that still needs something before the draft can be tested or published, which `onShow` opens. */
const Unfinished = ({
  draft,
  onShow,
}: {
  draft: WorkflowDraft;
  onShow: (id: string) => void;
}) => {
  const { t } = useLingui();
  const [first] = unfinishedIn(
    draft.diagram === null ? [] : tasksIn(diagramApart(draft.diagram)),
    draft.problems
  );
  if (first === undefined) {
    return null;
  }
  const name = stepName(first);
  return (
    <output {...stylex.props(styles.unfinished)}>
      {t`“${name}” needs a few details before you can test or publish.`}{" "}
      <Button
        onClick={() => {
          onShow(first.id);
        }}
        size="xs"
        style={styles.fillIn}
        variant="outline"
      >
        {t`Fill in`}
      </Button>
    </output>
  );
};

/**
 * What floats over the canvas's top: that Grasp is changing the draft, else,
 * for who changes it here, what a step still needs while none is open (an
 * open step's panel says that itself). Over the canvas, never above it, so
 * opening or closing a step never moves it.
 */
const DraftNotice = ({
  busy,
  draft,
  edits,
  opened,
  onShow,
}: {
  busy: boolean;
  draft: WorkflowDraft;
  edits: boolean;
  opened: boolean;
  onShow: (id: string) => void;
}) => {
  const { t } = useLingui();
  if (busy) {
    return (
      <Badge icon={LoaderIcon} variant="info">
        {t`Grasp is updating the draft…`}
      </Badge>
    );
  }
  return edits && !opened ? <Unfinished draft={draft} onShow={onShow} /> : null;
};

/**
 * What is said of the draft above its canvas: that an older Grasp wrote
 * it, that it can't be changed here, why the last change didn't go
 * through, and why the drawing may be behind.
 */
const DraftWords = ({
  editing,
  from,
  locked,
  parserFailed,
  onRetry,
  onFresh,
}: {
  editing: WorkflowEditing;
  from: DrawnFrom;
  locked: boolean;
  parserFailed: boolean;
  /** Makes the last change again. */
  onRetry: () => Promise<void>;
  /** Drops what still waits to be made, as Refresh shows the draft anew. */
  onFresh: () => void;
}) => {
  const { draft, failure } = editing;
  return (
    <div {...stylex.props(styles.said)}>
      <OutdatedNote outdated={draft.outdated} />
      <ParserFailed failed={parserFailed} />
      <RemovedText style={styles.banner} />
      {failure === null ? null : (
        <FailureBanner
          failure={failure}
          locked={locked}
          onRefresh={() => {
            void editing.refresh(onFresh);
          }}
          onRetry={onRetry}
        />
      )}
      {draft.diagram === null ? (
        <Caption
          from={from}
          onCheck={() => {
            void editing.check();
          }}
          problems={draft.problems}
          undo={
            editing.canUndo && !locked
              ? () => {
                  void editing.undo();
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
};

/** Undo and Redo, first on the bar at the canvas's foot. */
const HistoryTools = ({
  editing,
  locked,
}: {
  editing: ReturnType<typeof useWorkflowEditing>;
  locked: boolean;
}) => {
  const { t } = useLingui();
  return (
    <>
      <Button
        aria-label={t`Undo`}
        disabled={!editing.canUndo || locked}
        focusableWhenDisabled
        onClick={() => {
          void editing.undo();
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={UndoIcon} />
      </Button>
      <Button
        aria-label={t`Redo`}
        disabled={!editing.canRedo || locked}
        focusableWhenDisabled
        onClick={() => {
          void editing.redo();
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={RedoIcon} />
      </Button>
    </>
  );
};

const summariesOf = (
  { source, diagram, problems }: WorkflowDraft,
  called: Called,
  words: I18n
): StepSummaries | undefined => {
  if (diagram === null) {
    return undefined;
  }
  const { summaries: said, covered } = stepSummaries(source, diagram, called);
  const summaries = new Map(said);
  for (const { id } of unfinishedIn(tasksIn(diagram), problems)) {
    summaries.set(id, words._(msg`Fill in its details`));
  }
  return { summaries, covered };
};

/**
 * What each step says of itself, on the draft's own drawing: first what it
 * still needs, if anything. None on an earlier one, nor for who can't change
 * it. The same while the draft is, so a step opened draws no other again:
 * asked of the compiler in words, which passes over a hook that calls no
 * other than Lingui's.
 */
const useSummaries = (
  draft: WorkflowDraft,
  called: Called,
  edits: boolean
): StepSummaries | undefined => {
  "use memo";
  const { i18n } = useLingui();
  return edits ? summariesOf(draft, called, i18n) : undefined;
};

/** Who decides each step of `source`, in the reader's language: the same while both are, as `useSummaries` is. */
const useDeciders = (source: string): ReadonlyMap<string, string> => {
  "use memo";
  const { i18n } = useLingui();
  return stepDeciders(source, i18n);
};

/** The test's trace while the draft is still the one it tested. */
const traceOf = (
  trace: WorkflowCandidateTrace | undefined,
  { revision }: WorkflowDraft
): WorkflowCandidateTrace | undefined =>
  trace?.draftRevision === revision ? trace : undefined;

/** Whether `task`, one of `tasks`, is the rule of a choice's path after its first. */
const isLaterPath = (
  task: DiagramTask,
  tasks: readonly DiagramTask[]
): boolean =>
  tasks.some((each) =>
    choiceOf(each)
      .slice(1)
      .some(({ id }) => id === task.id)
  );

/** Every named path of `source` in order, by its rule's ID and its name. */
const pathsIn = (source: string): string =>
  JSON.stringify(
    stepRecordsOf(documentOf(source)).flatMap(({ id, type, case: path }) =>
      type === "if" && path !== undefined ? [[id, path]] : []
    )
  );

/** `task` as the panel `open` shows it, only to be read: a path of a choice as that alone, whether the choice runs at all being the choice's to say. */
const shownBy = (
  open: string,
  task: DiagramTask,
  tasks: readonly DiagramTask[]
): DiagramTask =>
  open !== task.id || isLaterPath(task, tasks)
    ? {
        ...task,
        label: pathName(task) ?? task.label,
        guarded: false,
        scopes: task.scopes.filter(({ kind }) => kind === "then"),
      }
    : task;

/** The problems of what the panel `open` shows of `task`: of a choice, those of its title and of whether it runs; of a path, its own alone, as each has a panel. */
const problemsOf = (
  open: string,
  problems: WorkflowDraft["problems"],
  task: DiagramTask,
  tasks: readonly DiagramTask[]
): WorkflowDraft["problems"][number][] => {
  const opensChoice = isNamed(task) && !isLaterPath(task, tasks);
  const whole = opensChoice
    ? problemsAt(problems, [`${task.pointer}/title`, `${task.pointer}/if`])
    : [];
  if (opensChoice && open === task.id) {
    return whole;
  }
  const [, next] = choiceOf(task);
  const others = new Set([
    ...whole,
    ...(next === undefined ? [] : problemsAt(problems, [next.pointer])),
  ]);
  return problemsAt(problems, [task.pointer]).filter(
    (each) => !others.has(each)
  );
};

/** The place (autosave.tsx) of the panel open for `id`, and what a place opens. */
const placeOf = (
  id: string | null,
  record: ReturnType<typeof stepRecordAt>
): string | undefined => {
  if (id === START_ID) {
    return "/args";
  }
  if (id === END_ID) {
    return "/result";
  }
  return record === undefined || id === null
    ? undefined
    : stepPlace(record, id);
};

const idAt = (place: string): string => {
  if (place === "/args") {
    return START_ID;
  }
  return place === "/result" ? END_ID : place.slice(place.indexOf(":") + 1);
};

/** Whether a run may come to the End of `source`: one that doesn't read stops nothing before it. */
const isEndReached = (source: string): boolean => {
  const document = jsonOf(source)?.value;
  return !isRecord(document) || !endsBefore(document);
};

/**
 * What of the builder's isn't in the draft yet, and the panel that holds
 * it, if one does: what is theirs to put right first, then what is typed in
 * the panel at `open`, then what saves by itself. A change of the canvas's
 * own that can be made again counts as well; one of a panel is the panel's
 * to keep or throw away.
 */
const unsavedIn = (
  held: readonly HeldPlace[],
  { failures, saving }: WorkflowEditing,
  open: string | undefined,
  queued: number
): { state: Unsaved["state"]; place?: string } | undefined => {
  const stuck = held.find(({ state }) => state === "stuck");
  if (stuck !== undefined) {
    return { state: "stuck", place: stuck.place };
  }
  if (failures.some(({ of, retry }) => retry && of?.inPanel !== true)) {
    return { state: "stuck" };
  }
  const typing = held.find(
    ({ place, state }) => state === "typing" && place === open
  );
  if (typing !== undefined) {
    return { state: "typing", place: typing.place };
  }
  return saving || held.length + queued > 0 ? { state: "saving" } : undefined;
};

/**
 * Tells the page (`onUnsaved`) what isn't in the draft yet, each time that
 * changes, and none once it is gone: in the same turn, as the editor hears
 * it (autosave.tsx), so no key is lost to the page drawing again.
 */
const useTellUnsaved = (
  unsaved: Unsaved | undefined,
  place: string | undefined,
  onUnsaved: ((unsaved: Unsaved | undefined) => void) | undefined
): void => {
  const state = unsaved?.state;
  const tell = useEffectEvent((there: boolean) => {
    onUnsaved?.(there ? unsaved : undefined);
  });
  useLayoutEffect(() => {
    tell(true);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- both say when to tell again
  }, [state, place]);
  useEffect(
    () => () => {
      tell(false);
    },
    []
  );
};

/**
 * What the panels hold that the draft doesn't, as `KeepUnsaved` tells it
 * (`onHeld`), with the panel at `open`: what of it isn't saved yet, told to
 * the page (`onUnsaved`) too, and the panels closed with something still to
 * save (`closing`). `onShow` opens what a panel is of.
 */
const useUnsaved = (
  editing: WorkflowEditing,
  open: string | undefined,
  queued: number,
  onShow: (id: string) => void,
  onUnsaved: ((unsaved: Unsaved | undefined) => void) | undefined
) => {
  const [held, setHeld] = useState<readonly HeldPlace[]>([]);
  const missing = unsavedIn(held, editing, open, queued);
  const unsaved: Unsaved | undefined =
    missing === undefined
      ? undefined
      : {
          state: missing.state,
          onShow: () => {
            if (missing.place !== undefined) {
              onShow(idAt(missing.place));
            }
          },
        };
  useTellUnsaved(unsaved, missing?.place, onUnsaved);
  return {
    unsaved,
    /** What a closed panel is of that holds what can't be, or wasn't, saved. */
    unsavedIds: held.flatMap(({ place, state }) =>
      place !== open && state === "stuck" ? [idAt(place)] : []
    ),
    closing: held.flatMap(({ place, state }) =>
      place !== open && (state === "waiting" || state === "typing")
        ? [place]
        : []
    ),
    /** Whether the panel of `id`, open or closed, holds what isn't in the draft. */
    holds: (id: string): boolean =>
      held.some(({ place }) => idAt(place) === id),
    onHeld: (now: readonly HeldPlace[]): void => {
      setHeld(now);
      editing.keepPanels(new Set(now.map(({ place }) => place)));
    },
  };
};

/**
 * Whether no step moves for now: Grasp's chat changes the draft (`busy`), or
 * a change of the canvas didn't go through. Not for what a panel couldn't
 * save, which it keeps itself; nor for a change whose step is gone, which
 * can't be made again.
 */
const stopsMoves = (busy: boolean, failures: readonly EditFailure[]): boolean =>
  busy ||
  failures.some(({ kind, of }) => kind !== "changed" && of?.inPanel !== true);

/**
 * Changes of the draft asked for while it can't take one, as a panel's own
 * save is on its way: each made in turn with `change`, as it is by then, on
 * the draft as it then is, once nothing is `locked`. `later` takes one
 * whenever it is called, however old the page that made it. A move
 * (`isMove`) is to where it was dropped after those before it: once one
 * change of the canvas didn't go through (`stopped`), those already asked for
 * wait for its Try again, and none is offered. `drop` lets go of them all,
 * for Refresh: they were asked for on the drawing it leaves.
 */
const useLater = (
  locked: boolean,
  stopped: boolean,
  change: (each: DraftChange) => Promise<boolean>
): {
  queued: number;
  later: (each: DraftChange, isMove?: boolean, onDone?: () => void) => void;
  drop: () => void;
} => {
  const [queue, setQueue] = useState<
    readonly { change: DraftChange; isMove: boolean; onDone?: () => void }[]
  >([]);
  const next = locked
    ? undefined
    : queue.find(({ isMove }) => !(isMove && stopped));
  const onFree = useEffectEvent(async (): Promise<void> => {
    if (next === undefined) {
      return;
    }
    setQueue((now) => now.filter((each) => each !== next));
    let tried = false;
    const ok = await change((source) => {
      tried = true;
      return next.change(source);
    });
    if (!tried) {
      // Another change went first: this one is still to come.
      setQueue((now) => [next, ...now]);
    } else if (ok) {
      next.onDone?.();
    }
  });
  useEffect(() => {
    let there = true;
    const look = async (): Promise<void> => {
      await Promise.resolve();
      if (there) {
        await onFree();
      }
    };
    void look();
    return () => {
      there = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- both say when to look again
  }, [next, queue]);
  return {
    queued: queue.length,
    later: (each, isMove, onDone) => {
      setQueue((now) => [
        ...now,
        { change: each, isMove: isMove ?? false, onDone },
      ]);
    },
    drop: () => {
      setQueue([]);
    },
  };
};

/** What the panel of its Start tells of the draft it stands on. */
export interface StartAt {
  revision: number;
  /** Has a draft that takes nothing in take in what an email brings; none while it isn't changed here. */
  onTakeIn: (() => Promise<boolean>) | undefined;
  /** A way to start it that a link filled in, to check, finish and add: never added by itself. */
  prefill: StartPrefill | undefined;
  /** Hears whether one is being set up, as the fields under them then wait. */
  onSettingUp: (settingUp: boolean) => void;
}

/** What draws the starts in the Start's panel, which says when one is being set up; none where the reader can't set them. */
const startsWithin = (
  renderStarts: ((at: StartAt) => ReactElement | null) | undefined,
  at: Omit<StartAt, "onSettingUp">
): ((onSettingUp: StartAt["onSettingUp"]) => ReactElement | null) | undefined =>
  renderStarts === undefined
    ? undefined
    : (onSettingUp) => renderStarts({ ...at, onSettingUp });

/** `fields` written over step `id` of `source`, its files attached. */
const withStep = (
  source: string,
  id: string,
  fields: Readonly<Record<string, unknown>>
): string =>
  withAttachedFiles(updateStep(source, pointerOf(source, id), fields), id);

/** The workflow a test runs, once its draft has a drawing. */
const workflowForTest = (draft: WorkflowDraft, workflow?: string) =>
  draft.diagram === null ? undefined : workflow;
/**
 * The Flow of a workflow, drawn from its draft, for its builders, with
 * `trigger`, the kind of its first trigger (null: by hand); `catalog`
 * names the apps its steps act in. Its builders change it here too: add a
 * step where a `+` is pressed, change one on its panel, duplicate or
 * delete it, undo and redo; nothing while Grasp's chat changes the draft
 * (`busy`).
 */
export const WorkflowFlow = ({
  workflow,
  store,
  actions,
  draft: given,
  live,
  trigger,
  test,
  catalog,
  busy = false,
  moreTriggers,
  startsBlocked,
  renderStarts,
  away,
  ask,
  onUnsaved,
}: {
  /** Where a change of the draft is saved: none, and it is read only. */
  workflow?: string;
  store?: DraftStore;
  /** What its steps may call, as core has it: none, and the picker offers the workflow's own steps and what it calls already. */
  actions?: ActionSource;
  draft: WorkflowDraft;
  /** Its live version drawn, shown while the draft has no drawing yet; null before one is live. */
  live?: WorkflowPublishedDiagram | null;
  trigger: TriggerKind | null | undefined;
  /** The bar's Test, whose window docks by the canvas: none, and it isn't tested here. */
  test?: TestLink;
  catalog: StepCatalog;
  /** Grasp's chat is changing the draft: nothing changes it here meanwhile. */
  busy?: boolean;
  /** How many other triggers start it too. */
  moreTriggers?: number;
  /** Whether it is published and none of its triggers can start it. */
  startsBlocked?: boolean;
  /** What starts it, to set in its Start's panel: none, and its Start doesn't open. */
  renderStarts?: (at: StartAt) => ReactElement | null;
  /** Another view of the page shows instead: its keys do nothing here. */
  away?: boolean;
  /** What a link asks of it: a step to open, a run to test the draft on. */
  ask?: CanvasAsk | undefined;
  /** Hears what of the builder's isn't in the draft yet, each time that changes. */
  onUnsaved?: (unsaved: Unsaved | undefined) => void;
}) => {
  const { t, i18n } = useLingui();
  const [trace, setTrace] = useState<WorkflowCandidateTrace>();
  const editing = useWorkflowEditing(store, given);
  // Changed by hand only once the format's parser has loaded: who reads a
  // step comes from it.
  const { edits, failed } = useEditable(store);
  const root = useRef<HTMLDivElement>(null);
  const { draft } = editing;
  const { diagram, from } = useDrawn(draft, live);
  const { chosen, step, open, openId, close, closeOf, testRun, prefill } =
    useOpenStep(diagram, ask);
  const endingOf = useEndingWords();
  const locked = busy || editing.saving || !edits;
  // The drawing is the draft's own: the pointers it holds name its steps.
  const current = draft.diagram !== null;
  const testableWorkflow = workflowForTest(draft, workflow);
  const tasks = tasksIn(diagram);
  // As cards and words say them; a panel has its step's own title, to change.
  const named = diagram === null ? [] : everyTask(diagramApart(diagram).tasks);
  // What its calls answer, for the steps after them: read once for each
  // action, where its builder may read them, as the panel's own fields are.
  const { called } = useCalledFrom(actions, draft.source, named, edits);
  const nameOf = (id: string): string => {
    if (id === workflowResult) {
      return t`the workflow's result`;
    }
    const task = named.find((each) => each.id === id);
    return task === undefined ? id : stepName(task);
  };
  // What opens the step or path whose delete waits for its builder's yes: other steps read it.
  const [confirming, setConfirming] = useState<string | null>(null);
  /** Makes `change`, then opens the step it made; nothing while it is locked. */
  const change = async (each: DraftChange, of?: ChangeOf): Promise<boolean> => {
    if (locked) {
      return false;
    }
    const { ok, made } = await editing.change(each, of);
    if (made !== undefined) {
      openId(made);
    }
    return ok;
  };
  /** `made` of `source`, unless it leaves a step behind what always stops the run, where it would never run: said, by the name of that. */
  const unlessStranding = (
    source: string,
    made: ReturnType<DraftChange>
  ): ReturnType<DraftChange> => {
    const by = strandedBy(source, made.source);
    if (by === undefined) {
      return made;
    }
    const stop = recordName(by);
    toast.warning(t`Nothing can run after “${stop}”`, {
      description:
        by.type === "raise" || by.type === "end"
          ? t`It always ends the run. Put it last or in a branch, or add a rule under More options first.`
          : t`Every path ends the workflow. Leave one path open or move this step to the end.`,
    });
    return { source };
  };
  // Each change finds its step by ID in the text it is made from: made
  // again on a draft that moved, it never changes another step there.
  const stopped = stopsMoves(busy, editing.failures);
  const { queued, later, drop } = useLater(locked, stopped, change);
  const insert = (at: InsertAt, choice: ActionChoice) => {
    const anchor = anchorOf(draft.source, at);
    if (anchor === undefined) {
      return;
    }
    // As it comes: an app's action is picked, then described by core, and
    // the draft may have moved, or be saving, by the time it is.
    later((source) => {
      const made = insertAction(
        source,
        insertAtOf(source, anchor),
        choice,
        i18n
      );
      return unlessStranding(source, {
        // Early, a run gives back what its End does.
        source:
          choice.kind === "end"
            ? withEarlyEnds(made.source, made.source, called)
            : made.source,
        made: made.id,
      });
    });
  };
  const duplicate = (task: DiagramTask) => {
    later((source) => {
      const made = duplicateStep(source, pointerOf(source, task.id));
      return unlessStranding(source, { source: made.source, made: made.id });
    });
  };
  /**
   * Moves `task` right past `beside`, to the side of it the drawing shows it
   * carried to, once what is still saving has. Worked out on the draft as it
   * then is, whose steps go as they are, so it writes over nobody's change.
   * One that would run before what it reads, or leave a step where it
   * never runs, stays: said, by their names.
   */
  const move = (task: DiagramTask, beside: DiagramTask) => {
    const side = sideOf(draft.source, task.id, beside.id);
    later((source) => {
      const kept = keptInOrder(source, task.id, beside.id, side);
      if (kept === undefined) {
        return unlessStranding(source, {
          source: moveStep(source, task.id, beside.id, side),
        });
      }
      const reader = nameOf(kept.reader);
      const read = nameOf(kept.read);
      toast.warning(t`“${reader}” has to come after “${read}”`, {
        description: t`It uses what “${read}” gives, so the steps stay in the order they were.`,
      });
      return { source };
    }, true);
  };
  // What the panels hold, for what a card or a delete does to its step.
  const keeper = useRef<Keeper>(null);
  /**
   * Deletes the step or path `id` opens and what it holds with `make`, at once
   * or by Try again: once it is gone, so are its panel, what was typed in it
   * and the question whether to. The panels are told as their builder asks,
   * each time: only while it is asked for is a step that goes theirs to
   * delete, not someone else's.
   */
  const deleting = async <T extends { ok: boolean }>(
    id: string,
    make: () => Promise<T>
  ): Promise<T> => {
    const within = stepIdsWithin(draft.source, id);
    const places = stepRecordsOf(documentOf(draft.source))
      .flatMap(stepPlacesOf)
      .filter((place) => isOf(idAt(place), within));
    keeper.current?.deletes(places);
    const result = await make();
    if (result.ok) {
      const own = places.find((place) => idAt(place) === id);
      if (own !== undefined) {
        keeper.current?.forget(own);
      }
      setConfirming((now) => (now === id ? null : now));
      closeOf([id, ...within]);
    } else {
      keeper.current?.deletes([]);
    }
    return result;
  };
  /** Makes the change that didn't go through again, and opens the step it made. */
  const retry = async (): Promise<void> => {
    const what = editing.failure?.of?.what;
    const { made } =
      what?.startsWith(deletion) === true
        ? await deleting(what.slice(deletion.length), editing.retry)
        : await editing.retry();
    if (made !== undefined) {
      openId(made);
    }
  };
  /** Deletes the step `id` opens, or a choice's first path alone. */
  const removeNow = async (id: string) => {
    await deleting(id, async () => ({
      ok: await change(
        (source) => {
          if (stepIdsWithin(source, id).length === 0) {
            // Someone else took it out first: it is gone, as asked.
            return { source };
          }
          requireSameTarget(draft.source, source, { id });
          const holder = stepIdIn(id);
          return {
            source:
              holder === id
                ? deleteStep(source, pointerOf(source, id))
                : deleteFirstPath(source, holder),
          };
        },
        { what: `${deletion}${id}`, inPanel: false }
      ),
    }));
  };
  /** Deletes `task`, once its builder says yes where other steps read it. */
  const remove = (task: DiagramTask) => {
    if (referencingSteps(draft.source, task.id).length > 0) {
      openId(task.id);
      setConfirming(task.id);
      return;
    }
    void removeNow(task.id);
  };
  useUndoKeys(editing, locked, away, root);
  const recordOf = (task: DiagramTask | undefined) =>
    task === undefined ? undefined : stepRecordAt(draft.source, task.pointer);
  const openPlace = placeOf(chosen, recordOf(step ?? undefined));
  const { unsaved, unsavedIds, closing, holds, onHeld } = useUnsaved(
    editing,
    openPlace,
    queued,
    openId,
    onUnsaved
  );
  /**
   * Does `action` once what is typed in the panels at `places` is saved. What
   * can't be, or wasn't, opens its panel, to put right first.
   */
  const onceSaved = (
    [place, ...rest]: readonly string[],
    action: () => void
  ): void => {
    if (place === undefined) {
      action();
      return;
    }
    const comes = keeper.current?.ask(place, () => {
      onceSaved(rest, action);
    });
    if (comes === false) {
      openId(idAt(place));
    }
  };
  /** The places of the panels of `task`: a choice's and its first path's, for one. */
  const placesOf = (task: DiagramTask | undefined): string[] => {
    const record = recordOf(task);
    return record === undefined ? [] : stepPlacesOf(record);
  };
  /** Each path of the choice step `id` opens, by what opens it and its panel's place. */
  const pathsOf = (id: string): { opens: string; place: string }[] =>
    tasks
      .filter((each) => each.id === id)
      .flatMap(choiceOf)
      .flatMap((each) => {
        const opens = ruleKey(each, id);
        const place = placeOf(opens, recordOf(each));
        return place === undefined ? [] : [{ opens, place }];
      });
  /** Deletes what `id` opens, once what is typed in the path that takes a first one's place, and with it another step, is saved. */
  const removeOpen = (id: string) => {
    const [, next] = id === stepIdIn(id) ? [] : pathsOf(stepIdIn(id));
    onceSaved(next === undefined ? [] : [next.place], () => {
      void removeNow(id);
    });
  };
  /** Duplicates `task` once what is typed in its panels is saved, but for the one at `asking`, which saw to that. */
  const duplicateOnceSaved = (task: DiagramTask, asking?: string) => {
    onceSaved(
      placesOf(task).filter((place) => place !== asking),
      () => {
        duplicate(task);
      }
    );
  };
  /** Adds a path to the choice step `id` opens, or makes a branch one, and opens it for its rule. */
  const addPathTo = (id: string) => {
    onceSaved(placesOf(tasks.find((each) => each.id === id)), () => {
      later((source) => {
        const made = addPath(source, id, i18n);
        return { source: made.source, made: made.id };
      });
    });
  };
  /** Screen-reader announcement after reordering a choice's paths. */
  const [movedPath, setMovedPath] = useState("");
  /**
   * Moves a path of the choice step `id` opens. The first path's rule is the
   * choice's own step, so a path may go to another step: what is typed in any
   * of them is saved first, and the panel open on one closes, not the whole
   * choice's. Its places count only while the draft's paths are those they
   * were counted on.
   */
  const movePathOf = (id: string, at: number, to: number) => {
    const choice = tasks.find((each) => each.id === id);
    const rules = choice === undefined ? [] : choiceOf(choice);
    const moving = rules[at];
    const paths = pathsOf(id);
    const counted = pathsIn(draft.source);
    const places = paths.map(({ place }) => place);
    onceSaved(places, () => {
      closeOf(paths.map(({ opens }) => opens));
      later(
        (source) => {
          if (pathsIn(source) !== counted) {
            throw new StepEditError("The paths changed since they were shown.");
          }
          return { source: movePath(source, id, at, to) };
        },
        true,
        () => {
          if (moving !== undefined && rules.length > 0) {
            const name = pathName(moving) ?? stepName(moving);
            const position = to + 1;
            const total = rules.length;
            setMovedPath(t`${name}, path ${position} of ${total}`);
          }
        }
      );
    });
  };
  /** Saves `args` as what a run starts with. */
  const saveArgs = async (args: unknown): Promise<boolean> =>
    await change(
      (source) => {
        requireSameTarget(draft.source, source, { id: null, fields: ["args"] });
        return { source: updateTop(source, { args }) };
      },
      { what: "/args", inPanel: true }
    );
  /**
   * Saves what the workflow returns and End's result, in the panel at
   * `place`, End's or Finish step `id`'s, which keeps what didn't go
   * through: every Finish step takes them on. That step's own fields go in
   * the same change, first, so one save is one revision and one Undo.
   */
  const saveEndAt =
    (place: string, id?: string): SaveEnd =>
    async (fields: EndFields, renames, own = {}): Promise<boolean> =>
      await change(
        (source) => {
          requireSameTarget(draft.source, source, {
            id: null,
            fields: Object.keys(fields),
          });
          let stepped = source;
          if (id !== undefined && Object.keys(own).length > 0) {
            requireSameTarget(draft.source, source, {
              id,
              fields: Object.keys(own),
            });
            stepped = withStep(source, id, own);
          }
          return {
            source: withEarlyEnds(
              updateTop(stepped, fields),
              stepped,
              called,
              renames
            ),
          };
        },
        { what: place, inPanel: true }
      );
  const says = useSummaries(draft, called, edits);
  const deciders = useDeciders(draft.source);
  const members = callableMembers(draft.source);
  const lackOf = (choice: ActionChoice) => lackFor(draft.source, choice);
  /** The panel of what `id` names: a step, what starts it or its End. */
  const panelOf = (id: string | null, onClose: () => void): ReactNode => {
    const task = tasks.find((each) => id !== null && each.id === stepIdIn(id));
    const record = recordOf(task);
    if (id === START_ID) {
      return (
        <TriggerInspector
          onClose={onClose}
          locked={locked}
          onSave={edits ? saveArgs : undefined}
          source={draft.source}
          renderStarts={startsWithin(renderStarts, {
            prefill,
            revision: draft.revision,
            onTakeIn: edits
              ? async () =>
                  await saveArgs({ kind: "object", fields: emailFields })
              : undefined,
          })}
          trigger={trigger}
        />
      );
    }
    if (id === END_ID) {
      // No run comes to an End where every way stops before it: it isn't
      // drawn. What was typed in it before that and isn't saved still opens
      // it, to save or discard.
      return edits && (isEndReached(draft.source) || holds(END_ID)) ? (
        <EndInspector
          calls={called}
          locked={locked}
          onClose={onClose}
          onSave={saveEndAt("/result")}
          problems={problemsAt(draft.problems, ["/result", "/returns"])}
          revision={draft.revision}
          source={draft.source}
        />
      ) : undefined;
    }
    if (task === undefined || id === null) {
      return undefined;
    }
    // Its fields from the draft, where the drawing still names this step
    // there: while the draft doesn't pass, the drawing is an earlier one.
    if (!edits || record?.id !== task.id || record.type !== task.kind) {
      return (
        <StepPanel
          catalog={catalog}
          onClose={onClose}
          task={shownBy(id, task, tasks)}
        />
      );
    }
    const place = stepPlace(record, id);
    return (
      <StepInspector
        calls={called}
        catalog={catalog}
        covered={
          says?.covered.has(task.id) === true
            ? says.summaries.get(task.id)
            : undefined
        }
        edits={{
          locked,
          readers: referencingSteps(draft.source, id).map(nameOf),
          fieldReaders: (field) =>
            fieldReaders(draft.source, task.id, field).map(nameOf),
          save: async (fields) =>
            await change(
              (source) => {
                requireSameTarget(draft.source, source, {
                  id: task.id,
                  fields: Object.keys(fields),
                });
                return { source: withStep(source, task.id, fields) };
              },
              // A name keeps itself where it is typed (title-edit.tsx).
              {
                what: place,
                inPanel: !("title" in fields || "case" in fields),
              }
            ),
          duplicate: () => {
            duplicateOnceSaved(task, place);
          },
          branch: (title, noReply) => {
            later((source) => {
              const made = branchOnAnswer(source, task.id, title, noReply);
              return { source: made.source, made: made.id };
            });
          },
          partNoReply: (title) => {
            later((source) => {
              const made = partNoReply(source, task.id, title);
              return { source: made.source, made: made.id };
            });
          },
          askSoul: (soul) => {
            later((source) => ({ source: askSoul(source, task.id, soul) }));
          },
          underYes: (moving, title) => {
            later((source) => {
              const made = underYes(source, task.id, moving, title);
              return { source: made.source, made: made.id };
            });
          },
          remove: () => {
            removeOpen(id);
          },
          confirming: confirming === id,
          onConfirming: (asking) => {
            setConfirming(asking ? id : null);
          },
          saveEnd:
            record.type === "end" ? saveEndAt(place, task.id) : undefined,
        }}
        // Each step opens afresh.
        key={id}
        onClose={onClose}
        // A branch's panel opens each of its paths.
        onOpen={openId}
        // What it isn't given yet, its fields say (connected-action.tsx).
        open={id}
        problems={problemsOf(id, draft.problems, task, tasks).filter(
          ({ code }) => !missingCodes.has(code)
        )}
        revision={draft.revision}
        soulRefused={
          problemsAt(draft.problems, [`${task.pointer}/teammate`]).length > 0
        }
        source={draft.source}
        step={record}
        summaries={says?.summaries}
        task={task}
        workflow={workflow}
      />
    );
  };
  const content = panelOf(chosen, close);
  return (
    // Here rather than in a panel: what couldn't be saved outlives the panel
    // it was typed in, and goes with the workflow.
    <KeepUnsaved
      key={workflow}
      onHeld={onHeld}
      ref={keeper}
      source={draft.source}
    >
      <ActionsProvider value={actions}>
        {/* Closed with something still to save: drawn once more, out of
        sight, it saves over the draft as it now is, and goes. */}
        {closing.map((place) => (
          <div hidden inert key={place}>
            {panelOf(idAt(place), () => {
              // Nobody sees it to close it.
            })}
          </div>
        ))}
        <div ref={root} {...stylex.props(styles.flow)}>
          <output aria-live="polite" {...stylex.props(visuallyHidden)}>
            {movedPath}
          </output>
          <DraftWords
            editing={editing}
            from={from}
            locked={locked}
            onFresh={drop}
            onRetry={retry}
            parserFailed={failed}
          />
          {diagram === null ? (
            // Nothing passed yet, as a new workflow starts: its builders
            // tell Grasp how the work runs, in its chat beside the canvas.
            <Nothing
              words={t`Nothing is drawn yet. Tell Grasp in the chat how this work runs and its steps come here.`}
            />
          ) : (
            <WorkflowCanvas
              catalog={catalog}
              // An End that goes with the last of what it held is open no more.
              chosen={content === undefined ? null : chosen}
              diagram={diagramApart(diagram)}
              editing={
                current && edits
                  ? {
                      locked,
                      members,
                      lackOf,
                      // While its own change saves too: a move waits its turn.
                      ...(stopped
                        ? {}
                        : { onMove: move, onMovePath: movePathOf }),
                      trace: traceOf(trace, draft),
                      onInsert: insert,
                      onDuplicate: duplicateOnceSaved,
                      onDelete: remove,
                      onAddPath: addPathTo,
                    }
                  : undefined
              }
              ending={endingOf(draft.source)}
              label={t`Diagram`}
              notice={
                <DraftNotice
                  busy={busy}
                  draft={draft}
                  edits={edits}
                  onShow={openId}
                  opened={step !== null}
                />
              }
              onEnd={
                edits
                  ? () => {
                      openId(END_ID);
                    }
                  : undefined
              }
              onStep={open}
              onTrigger={
                renderStarts === undefined
                  ? undefined
                  : () => {
                      openId(START_ID);
                    }
              }
              panel={
                content === undefined ? undefined : { content, onClose: close }
              }
              deciders={deciders}
              {...says}
              unsaved={unsavedIds}
              tools={
                // There from the start, out of use until it can be changed.
                store === undefined ? undefined : (
                  <HistoryTools editing={editing} locked={locked} />
                )
              }
              toolWindow={
                !edits ||
                test === undefined ||
                testableWorkflow === undefined ? undefined : (
                  <TestDraft
                    away={away}
                    draft={draft}
                    key={testableWorkflow}
                    link={test}
                    locked={locked}
                    onOpen={close}
                    onTrace={setTrace}
                    tasks={named}
                    testRun={testRun}
                    unsaved={unsaved}
                    workflow={testableWorkflow}
                  />
                )
              }
              away={away}
              trigger={trigger}
              moreTriggers={moreTriggers}
              startsBlocked={startsBlocked}
            />
          )}
        </div>
      </ActionsProvider>
    </KeepUnsaved>
  );
};

/**
 * The Flow of the draft the page has (`latest`), read as it loaded
 * (`loaded`) or since; why there is none until one came.
 */
export const DraftFlow = ({
  loaded,
  latest,
  ...flow
}: Omit<ComponentProps<typeof WorkflowFlow>, "draft"> & {
  loaded: Loaded<WorkflowDraft>;
  latest: WorkflowDraft | undefined;
}) => {
  const draft = latest ?? (loaded.state === "ready" ? loaded.data : undefined);
  if (draft !== undefined) {
    return <WorkflowFlow {...flow} draft={draft} />;
  }
  return loaded.state === "ready" ? null : <NotLoadedState page={loaded} />;
};

/**
 * The Flow of a workflow's live version, for anyone it is shared with who
 * doesn't build it: read only, as core drew what runs (never the draft,
 * nor its steps' fields, which can hold a sensitive default). `catalog`
 * names the apps its steps act in.
 */
export const LiveFlow = ({
  published,
  catalog,
}: {
  published: WorkflowPublishedDiagram | null;
  catalog: StepCatalog;
}) => {
  const { t } = useLingui();
  const { chosen, step, open, close } = useOpenStep(published?.diagram ?? null);
  return (
    <div {...stylex.props(styles.flow)}>
      {published === null ? (
        <Nothing
          words={t`This workflow isn't live yet. Its steps show here once it's published.`}
        />
      ) : (
        <WorkflowCanvas
          barOver
          catalog={catalog}
          chosen={chosen}
          diagram={diagramApart(published.diagram)}
          label={t`Diagram`}
          onStep={open}
          panel={
            step === null
              ? undefined
              : {
                  content: (
                    <StepPanel
                      catalog={catalog}
                      key={chosen}
                      onClose={close}
                      task={shownBy(
                        chosen ?? step.id,
                        step,
                        tasksIn(published.diagram)
                      )}
                    />
                  ),
                  onClose: close,
                }
          }
        />
      )}
    </div>
  );
};
