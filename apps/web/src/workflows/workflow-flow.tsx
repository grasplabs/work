import type {
  DiagramTask,
  WorkflowDiagram,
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
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import { Icon, LoaderIcon, RedoIcon, UndoIcon } from "@grasp-os/ui/lib/icons";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { canvasBar } from "../frame/canvas-bar.stylex.ts";
import { typedIn } from "./canvas/canvas-behaviour.ts";
import { stepAppOf } from "./canvas/step-app.tsx";
import type { StepCatalog } from "./canvas/step-app.tsx";
import {
  END_ID,
  START_ID,
  stepName,
  WorkflowCanvas,
} from "./canvas/workflow-canvas.tsx";
import type { RunFace } from "./start-run.tsx";
import {
  EndInspector,
  PanelHead,
  PanelTitle,
  StepFacts,
  StepInspector,
  TriggerInspector,
  problemsAt,
  useEndingWords,
  useStepKind,
} from "./step-inspector.tsx";
import { useWorkflowEditing } from "./use-workflow-editing.ts";
import type {
  DraftChange,
  DraftStore,
  EditFailure,
  WorkflowEditing,
} from "./use-workflow-editing.ts";
import {
  anchorOf,
  callableMembers,
  expressionParserLoaded,
  loadExpressionParser,
  deleteStep,
  duplicateStep,
  fieldReaders,
  insertAtOf,
  insertStep,
  lackFor,
  pointerOf,
  referencingSteps,
  requireSameTarget,
  stepFor,
  stepIdsWithin,
  stepRecordAt,
  updateStep,
  updateTop,
  workflowResult,
} from "./workflow-edit.ts";
import type { ActionChoice, InsertAt } from "./workflow-edit.ts";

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
  // It fills the room the page gives it.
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
  // What is said of the draft, above the canvas: clear of the page's way
  // back and actions, which float over its top (frame/canvas-bar.tsx).
  said: {
    flexShrink: 0,
    paddingBlockStart: {
      default: null,
      ":not(:empty)": {
        default: canvasBar.under,
        [media.maxLg]: canvasBar.underNarrow,
      },
    },
  },
  // Why the last change didn't go through, over the canvas.
  banner: { marginInline: space["4"], marginBlock: space["3"] },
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
 * Why the draft isn't the one its builders last saw: an older Grasp wrote
 * it, in a format this one no longer reads, so it starts from the live
 * version or an empty workflow (`outdated`). Shown whether it passes or
 * not, apart from `Caption`; nothing for a draft this Grasp wrote.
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
      {outdated === "live"
        ? t`This draft was made by an older version of Grasp, so it now starts from the live version. Ask Grasp in the chat to make your changes again.`
        : t`This draft was made by an older version of Grasp, so it now starts from an empty workflow. Ask Grasp in the chat to build it again.`}
    </p>
  );
};

/** Nothing to draw: `words`, in the middle of the room the canvas would take. */
const Nothing = ({ words, run }: { words: string; run?: ReactNode }) => (
  <div {...stylex.props(styles.nothing)}>
    <Empty size="sm" style={styles.empty}>
      <EmptyHeader>
        <EmptyDescription>{words}</EmptyDescription>
      </EmptyHeader>
      {/* Run stays at hand with no drawing to carry its bar. */}
      {run === undefined ? null : <EmptyContent>{run}</EmptyContent>}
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
 * The format's expression parser for a builder's changes (`wanted`):
 * loaded once, after the page draws, as only changing the draft needs it.
 */
const useExpressionParser = (
  wanted: boolean
): "loading" | "ready" | "failed" => {
  const [state, setState] = useState<"loading" | "ready" | "failed">(() =>
    expressionParserLoaded() ? "ready" : "loading"
  );
  useEffect(() => {
    if (!wanted || state !== "loading") {
      return () => {
        // Nothing loads.
      };
    }
    let mounted = true;
    const load = async (): Promise<void> => {
      let loaded: "ready" | "failed" = "ready";
      try {
        await loadExpressionParser();
      } catch {
        loaded = "failed";
      }
      if (mounted) {
        setState(loaded);
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [wanted, state]);
  return state;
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

/** Every step of `tasks`, nested ones too, in order. */
const allTasks = (tasks: readonly DiagramTask[]): DiagramTask[] =>
  tasks.flatMap((task) => [
    task,
    ...task.scopes.flatMap((scope) => allTasks(scope.tasks)),
  ]);

/**
 * What is open on the canvas, kept by its ID so a new drawing finds it
 * again: a step, what starts it (`START_ID`) or its End (`END_ID`).
 */
const useOpenStep = (diagram: WorkflowDiagram | null) => {
  const [open, setOpen] = useState<string | null>(null);
  const step =
    diagram === null
      ? null
      : (allTasks(diagram.tasks).find(({ id }) => id === open) ?? null);
  return {
    chosen: open,
    step,
    open: (task: DiagramTask) => {
      setOpen(task.id);
    },
    openId: (id: string) => {
      setOpen(id);
    },
    close: () => {
      setOpen(null);
    },
  };
};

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
  onMade,
}: {
  editing: WorkflowEditing;
  from: DrawnFrom;
  locked: boolean;
  parserFailed: boolean;
  /** Opens the step a change made, once made again. */
  onMade: (id: string) => void;
}) => {
  const { draft, failure } = editing;
  return (
    <div {...stylex.props(styles.said)}>
      <OutdatedNote outdated={draft.outdated} />
      <ParserFailed failed={parserFailed} />
      {failure === null ? null : (
        <FailureBanner
          failure={failure}
          locked={locked}
          onRefresh={() => {
            void editing.refresh();
          }}
          onRetry={async () => {
            const { made } = await editing.retry();
            if (made !== undefined) {
              onMade(made);
            }
          }}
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

/** Undo and Redo, over the canvas's top left corner. */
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

/**
 * The Flow of a workflow, drawn from its draft, for its builders, with
 * `trigger`, the kind of its first trigger (null: by hand); `catalog`
 * names the apps its steps act in. Its builders change it here too: add a
 * step where a `+` is pressed, change one on its panel, duplicate or
 * delete it, undo and redo; nothing while Grasp's chat changes the draft
 * (`busy`).
 */
export const WorkflowFlow = ({
  store,
  draft: given,
  live,
  trigger,
  run,
  catalog,
  busy = false,
  onTriggers,
  away,
  backOver = false,
}: {
  /** Where a change of the draft is saved: none, and it is read only. */
  store?: DraftStore;
  draft: WorkflowDraft;
  /** Its live version drawn, shown while the draft has no drawing yet; null before one is live. */
  live?: WorkflowPublishedDiagram | null;
  trigger: TriggerKind | null | undefined;
  /** Run, which starts its live version by hand, in the face asked for; none before one is live. */
  run?: (face: RunFace) => ReactNode;
  catalog: StepCatalog;
  /** Grasp's chat is changing the draft: nothing changes it here meanwhile. */
  busy?: boolean;
  /** Opens its triggers, in its settings. */
  onTriggers?: () => void;
  /** Another view of the page shows instead: its keys do nothing here. */
  away?: boolean;
  /** The page's way back floats over the canvas's top left corner. */
  backOver?: boolean;
}) => {
  const { t } = useLingui();
  const editing = useWorkflowEditing(store, given);
  // Changed by hand only once the format's parser has loaded: who reads a
  // step comes from it.
  const { edits, failed } = useEditable(store);
  const root = useRef<HTMLDivElement>(null);
  const { draft } = editing;
  const { diagram, from } = useDrawn(draft, live);
  const { chosen, step, open, openId, close } = useOpenStep(diagram);
  const endingOf = useEndingWords();
  const locked = busy || editing.saving || !edits;
  // The drawing is the draft's own: the pointers it holds name its steps.
  const current = draft.diagram !== null;
  const tasks = diagram === null ? [] : allTasks(diagram.tasks);
  const nameOf = (id: string): string => {
    if (id === workflowResult) {
      return t`the workflow's result`;
    }
    const task = tasks.find((each) => each.id === id);
    return task === undefined ? id : stepName(task);
  };
  // The step whose delete waits for its builder's yes: other steps read it.
  const [confirming, setConfirming] = useState<string | null>(null);
  /** Makes `change`, then opens the step it made; nothing while it is locked. */
  const change = async (each: DraftChange): Promise<boolean> => {
    if (locked) {
      return false;
    }
    const { ok, made } = await editing.change(each);
    if (made !== undefined) {
      openId(made);
    }
    return ok;
  };
  // Each change finds its step by ID in the text it is made from: made
  // again on a draft that moved, it never changes another step there.
  const insert = (at: InsertAt, choice: ActionChoice) => {
    const anchor = anchorOf(draft.source, at);
    if (anchor === undefined) {
      return;
    }
    void change((source) => {
      const made = insertStep(
        source,
        insertAtOf(source, anchor),
        stepFor(source, choice)
      );
      return { source: made.source, made: made.id };
    });
  };
  const duplicate = (task: DiagramTask) => {
    void change((source) => {
      const made = duplicateStep(source, pointerOf(source, task.id));
      return { source: made.source, made: made.id };
    });
  };
  /** Deletes `task` and what it holds; its panel closes once it is gone. */
  const removeNow = async (task: DiagramTask) => {
    const within = stepIdsWithin(draft.source, task.id);
    const ok = await change((source) => {
      requireSameTarget(draft.source, source, { id: task.id });
      return { source: deleteStep(source, pointerOf(source, task.id)) };
    });
    if (ok) {
      setConfirming(null);
      if (chosen !== null && within.includes(chosen)) {
        close();
      }
    }
  };
  /** Deletes `task`, once its builder says yes where other steps read it. */
  const remove = (task: DiagramTask) => {
    if (referencingSteps(draft.source, task.id).length > 0) {
      openId(task.id);
      setConfirming(task.id);
      return;
    }
    void removeNow(task);
  };
  useUndoKeys(editing, locked, away, root);
  const record =
    step === null ? undefined : stepRecordAt(draft.source, step.pointer);
  const panelOf = (): ReactNode => {
    if (chosen === START_ID) {
      return (
        <TriggerInspector
          onClose={close}
          onTriggers={onTriggers}
          source={draft.source}
          trigger={trigger}
        />
      );
    }
    if (chosen === END_ID && !edits) {
      return undefined;
    }
    if (chosen === END_ID) {
      return (
        <EndInspector
          locked={locked}
          onClose={close}
          onSave={async (fields) =>
            await change((source) => {
              requireSameTarget(draft.source, source, {
                id: null,
                fields: Object.keys(fields),
              });
              return { source: updateTop(source, fields) };
            })
          }
          problems={problemsAt(draft.problems, ["/result", "/returns"])}
          revision={draft.revision}
          source={draft.source}
        />
      );
    }
    if (step === null) {
      return undefined;
    }
    // Its fields from the draft, where the drawing still names this step
    // there: while the draft doesn't pass, the drawing is an earlier one.
    if (!edits || record?.id !== step.id || record.type !== step.kind) {
      return <StepPanel catalog={catalog} onClose={close} task={step} />;
    }
    return (
      <StepInspector
        catalog={catalog}
        edits={{
          locked,
          readers: referencingSteps(draft.source, step.id).map(nameOf),
          fieldReaders: (field) =>
            fieldReaders(draft.source, step.id, field).map(nameOf),
          save: async (fields) =>
            await change((source) => {
              requireSameTarget(draft.source, source, {
                id: step.id,
                fields: Object.keys(fields),
              });
              return {
                source: updateStep(source, pointerOf(source, step.id), fields),
              };
            }),
          duplicate: () => {
            duplicate(step);
          },
          remove: () => {
            void removeNow(step);
          },
          confirming: confirming === step.id,
          onConfirming: (asking) => {
            setConfirming(asking ? step.id : null);
          },
        }}
        // Each step opens afresh.
        key={step.id}
        onClose={close}
        problems={problemsAt(draft.problems, [step.pointer])}
        revision={draft.revision}
        source={draft.source}
        step={record}
        task={step}
      />
    );
  };
  const content = panelOf();
  return (
    <div ref={root} {...stylex.props(styles.flow)}>
      <DraftWords
        editing={editing}
        from={from}
        locked={locked}
        onMade={openId}
        parserFailed={failed}
      />
      {diagram === null ? (
        // Nothing passed yet, as a new workflow starts: its builders
        // tell Grasp how the work runs, in its chat beside the canvas.
        <Nothing
          run={run?.("words")}
          words={t`Nothing is drawn yet. Tell Grasp in the chat how this work runs and its steps come here.`}
        />
      ) : (
        <WorkflowCanvas
          backOver={backOver}
          catalog={catalog}
          chosen={chosen}
          diagram={diagram}
          editing={
            current && edits
              ? {
                  locked,
                  members: callableMembers(draft.source),
                  lackOf: (choice) => lackFor(draft.source, choice),
                  onInsert: insert,
                  onDuplicate: duplicate,
                  onDelete: remove,
                }
              : undefined
          }
          ending={endingOf(draft.source)}
          label={t`Diagram`}
          notice={
            busy ? (
              <Badge icon={LoaderIcon} variant="info">
                {t`Grasp is updating the draft…`}
              </Badge>
            ) : undefined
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
            onTriggers === undefined
              ? undefined
              : () => {
                  openId(START_ID);
                }
          }
          panel={
            content === undefined ? undefined : { content, onClose: close }
          }
          run={run?.("icon")}
          tools={
            edits ? (
              <HistoryTools editing={editing} locked={locked} />
            ) : undefined
          }
          trigger={trigger}
        />
      )}
    </div>
  );
};

/**
 * The Flow of a workflow's live version, for anyone it is shared with who
 * doesn't build it: read only, as core drew what runs (never the draft,
 * nor its steps' fields, which can hold a sensitive default). `catalog`
 * names the apps its steps act in.
 */
export const LiveFlow = ({
  published,
  run,
  catalog,
}: {
  published: WorkflowPublishedDiagram | null;
  /** Run, which starts it by hand, in the face asked for. */
  run?: (face: RunFace) => ReactNode;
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
          catalog={catalog}
          chosen={chosen}
          diagram={published.diagram}
          label={t`Diagram`}
          onStep={open}
          run={run?.("icon")}
          panel={
            step === null
              ? undefined
              : {
                  content: (
                    <StepPanel
                      catalog={catalog}
                      key={step.pointer}
                      onClose={close}
                      task={step}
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
