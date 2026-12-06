import { draftErrors } from "@grasp-os/shared/drafts";
import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowDraft,
  WorkflowPublishedDiagram,
} from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { CodeIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { changeFailureText } from "../core-dropped-error.ts";
import { ErrorText } from "../error-text.tsx";
import { failureText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { useCore } from "../use-core.ts";
import {
  stepName,
  useNextWords,
  useScopeWords,
  useStepLine,
  WorkflowCanvas,
} from "./canvas/workflow-canvas.tsx";
import { stepFieldsAt } from "./step-body.ts";

// A workflow's Flow (GRA-1402): its steps drawn on a canvas that pans and
// zooms (canvas/workflow-canvas.tsx), from where it starts, through its
// steps, to where it ends, as core drew them. Its builders see the draft
// (the diagram core drew from it, while it has no problems); anyone else
// it is shared with sees the live version (`LiveFlow`), never the draft.
// A step opened from the canvas says what it is and where it goes; its
// builders change it there too (core's `define`, GRA-514), saved as the
// draft's next revision and checked like any edit; the JSON behind it
// stays one click away, in its Settings' Definition. Its sheet and its
// empty state are Damsko's.

/** How many lines a step's field shows before its text scrolls. */
const STEP_ROWS = 16;

const styles = stylex.create({
  empty: { margin: "auto", maxWidth: size.emptyMeasure },
  form: { display: "flex", flexDirection: "column", gap: space["4"] },
  conflict: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
  attention: { margin: 0, color: colors.warning },
  caption: {
    margin: 0,
    paddingInline: space["4"],
    paddingBlockEnd: space["3"],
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
  facts: { display: "flex", flexDirection: "column", gap: space["4"] },
});

/** What the last change of a step came to, when it didn't simply pass. */
type Outcome =
  | { kind: "conflict" }
  | { kind: "failing" }
  | { kind: "failed"; reason: string };

/** A step's fields as JSON, changed and saved as the draft's next revision. */
const StepForm = ({
  workflow,
  draft,
  task,
  fields,
  onDraft,
  onDone,
}: {
  workflow: string;
  draft: WorkflowDraft;
  task: DiagramTask;
  fields: Record<string, unknown>;
  onDraft: (draft: WorkflowDraft) => void;
  onDone: () => void;
}) => {
  const core = useCore();
  const { t } = useLingui();
  const [text, setText] = useState(() => JSON.stringify(fields, null, 2));
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();

  const save = async (): Promise<void> => {
    let changed: unknown;
    try {
      changed = JSON.parse(text);
    } catch {
      changed = undefined;
    }
    if (
      typeof changed !== "object" ||
      changed === null ||
      Array.isArray(changed)
    ) {
      setOutcome({ kind: "failed", reason: t`A step is a JSON object.` });
      return;
    }
    setBusy(true);
    setOutcome(undefined);
    let saved: WorkflowDraft;
    try {
      saved = await core.withSession(
        async (session) =>
          await session.workflowResources.define(workflow, {
            revision: draft.revision,
            edit: { kind: "change", pointer: task.pointer, step: changed },
          })
      );
    } catch (error) {
      setOutcome(
        draftErrors.codeOf(error) === "draft.conflict"
          ? { kind: "conflict" }
          : { kind: "failed", reason: changeFailureText(error) }
      );
      setBusy(false);
      return;
    }
    setBusy(false);
    onDraft(saved);
    if (saved.diagram === null) {
      setOutcome({ kind: "failing" });
    } else {
      onDone();
    }
  };

  // Someone saved the draft since it was read: read it again, and the
  // step is opened afresh on what they saved.
  const reload = async (): Promise<void> => {
    setBusy(true);
    try {
      const latest = await core.withSession(
        async (session) => await session.workflowResources.draft(workflow),
        undefined,
        { repeatable: true }
      );
      onDraft(latest);
      onDone();
    } catch (error) {
      setOutcome({ kind: "failed", reason: failureText(error) });
    }
    setBusy(false);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      {...stylex.props(styles.form)}
    >
      <Field>
        <FieldLabel>{t`The step, as JSON`}</FieldLabel>
        <Textarea
          autoResize={false}
          onValueChange={setText}
          rows={STEP_ROWS}
          spellCheck={false}
          value={text}
        />
      </Field>
      <div>
        <Button disabled={busy} type="submit">
          {busy ? t`Checking…` : t`Check and save`}
        </Button>
      </div>
      {/* Saved, and it doesn't pass: the sheet stays open. */}
      {outcome?.kind === "failing" ? (
        <p {...stylex.props(styles.attention)}>
          {t`Saved, but it doesn't pass yet: Definition says what to fix.`}
        </p>
      ) : null}
      {outcome?.kind === "conflict" ? (
        <div {...stylex.props(styles.conflict)}>
          <ErrorText>
            {t`Someone changed this draft since you read it. Read it again, then change the step.`}
          </ErrorText>
          <Button
            disabled={busy}
            onClick={() => {
              void reload();
            }}
            size="sm"
            variant="outline"
          >
            {t`Read it again`}
          </Button>
        </div>
      ) : null}
      <ErrorText>
        {outcome?.kind === "failed" ? outcome.reason : undefined}
      </ErrorText>
    </form>
  );
};

/** What a step is and where it goes, as core drew it: the same for anyone who reads the workflow. */
const StepFacts = ({ task }: { task: DiagramTask }) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const nextOf = useNextWords();
  const scopeOf = useScopeWords();
  const next = nextOf(task);
  const items: KeyValueItem[] = [
    {
      id: "does",
      label: t({ message: "What it does", context: "a workflow step" }),
      value: lineOf(task),
    },
  ];
  if (task.guarded) {
    items.push({
      id: "when",
      label: t({ message: "When", context: "a workflow step" }),
      value: t`Only if its condition holds`,
    });
  }
  if (next !== null) {
    items.push({
      id: "then",
      label: t({ message: "Then", context: "a workflow step" }),
      value: next,
    });
  }
  for (const scope of task.scopes) {
    items.push({
      id: `${scope.kind} ${scope.name ?? ""}`,
      label: scopeOf(scope),
      value:
        scope.tasks.length === 0
          ? t`No steps`
          : formatList(scope.tasks.map((inner) => stepName(inner))),
    });
  }
  return <KeyValueList items={items} />;
};

/**
 * The step opened from the canvas, beside it: what it is and where it
 * goes, for anyone; and, for its builders while the draft passes, its
 * fields to change (`change`).
 */
const StepSheet = ({
  task,
  change,
  onClose,
}: {
  task: DiagramTask | null;
  /** What its builders change of it, under what it is. */
  change?: ReactNode;
  onClose: () => void;
}) => (
  <Sheet
    onOpenChange={(open) => {
      if (!open) {
        onClose();
      }
    }}
    open={task !== null}
  >
    <SheetContent>
      <SheetHeader>
        <SheetTitle>{task === null ? "" : stepName(task)}</SheetTitle>
        <SheetDescription>{task?.id ?? ""}</SheetDescription>
      </SheetHeader>
      <SheetBody>
        {task === null ? null : (
          <div {...stylex.props(styles.facts)}>
            <StepFacts task={task} />
            {change}
          </div>
        )}
      </SheetBody>
    </SheetContent>
  </Sheet>
);

/** A step's fields to change, as the draft holds them; nothing where the draft has none at its place. */
const StepChange = ({
  workflow,
  draft,
  task,
  onDraft,
  onDone,
}: {
  workflow: string;
  draft: WorkflowDraft;
  task: DiagramTask;
  onDraft: (draft: WorkflowDraft) => void;
  onDone: () => void;
}) => {
  const fields = stepFieldsAt(draft.source, task.pointer);
  return fields === undefined ? null : (
    <StepForm
      draft={draft}
      fields={fields}
      // Each step, and each revision of it, opens afresh.
      key={`${task.pointer} ${String(draft.revision)}`}
      onDone={onDone}
      onDraft={onDraft}
      task={task}
      workflow={workflow}
    />
  );
};

/**
 * Why a step can't be changed, while the draft doesn't pass: the Flow
 * then still draws it as it last passed here.
 */
const Caption = () => {
  const { t } = useLingui();
  return (
    <p {...stylex.props(styles.caption)}>
      {t`The draft doesn't pass yet: fix it under Definition to change steps here. The Flow shows it as it last passed.`}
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
 * The diagram to draw: the draft's, or, while it has problems and none,
 * the one drawn last on this page.
 */
const useDrawn = (draft: WorkflowDraft): WorkflowDiagram | null => {
  const [drawn, setDrawn] = useState(draft.diagram);
  if (draft.diagram !== null && draft.diagram !== drawn) {
    setDrawn(draft.diagram);
  }
  return draft.diagram ?? drawn;
};

/** The step open on the canvas, kept by its ID so a new drawing finds it again. */
const useOpenStep = (diagram: WorkflowDiagram | null) => {
  const [open, setOpen] = useState<string | null>(null);
  const find = (tasks: readonly DiagramTask[]): DiagramTask | null => {
    for (const task of tasks) {
      if (task.id === open) {
        return task;
      }
      for (const scope of task.scopes) {
        const inner = find(scope.tasks);
        if (inner !== null) {
          return inner;
        }
      }
    }
    return null;
  };
  return {
    step: diagram === null ? null : find(diagram.tasks),
    open: (task: DiagramTask) => {
      setOpen(task.id);
    },
    close: () => {
      setOpen(null);
    },
  };
};

/**
 * The Flow of a workflow, drawn from its draft, for its builders:
 * `onDraft` takes each draft a change here saves.
 */
export const WorkflowFlow = ({
  workflow,
  draft,
  onDraft,
  onDefinition,
  onTriggers,
}: {
  workflow: string;
  draft: WorkflowDraft;
  onDraft: (draft: WorkflowDraft) => void;
  /** Shows the JSON behind it, in its Settings' Definition. */
  onDefinition: () => void;
  /** Shows what starts it, in its Settings' Triggers. */
  onTriggers: () => void;
}) => {
  const { t } = useLingui();
  const diagram = useDrawn(draft);
  const { step, open, close } = useOpenStep(diagram);
  // A step is changed on the draft it was drawn from: while the draft
  // doesn't pass, the drawing is of an earlier one, and stays as it is.
  const changeable = draft.diagram !== null;
  return (
    <div {...stylex.props(styles.flow)}>
      {diagram === null ? (
        // Nothing passed yet, as a new workflow starts: its builders
        // tell Grasp how the work runs, in its chat beside the Flow.
        <Nothing
          words={t`Nothing is drawn yet. Tell Grasp in the chat how this work runs and its steps come here.`}
        />
      ) : (
        <WorkflowCanvas
          chosen={step?.id ?? null}
          corner={
            <Button onClick={onDefinition} size="sm" variant="outline">
              <Icon icon={CodeIcon} />
              {t`Edit JSON`}
            </Button>
          }
          diagram={diagram}
          label={t`Diagram`}
          onStep={open}
          start={
            <Button onClick={onTriggers} size="xs" variant="ghost">
              {t`See what starts it`}
            </Button>
          }
        />
      )}
      {changeable ? null : <Caption />}
      <StepSheet
        change={
          changeable && step !== null ? (
            <StepChange
              draft={draft}
              onDone={close}
              onDraft={onDraft}
              task={step}
              workflow={workflow}
            />
          ) : null
        }
        onClose={close}
        task={step}
      />
    </div>
  );
};

/**
 * The Flow of a workflow's live version, for anyone it is shared with who
 * doesn't build it: read only, as core drew what runs (never the draft).
 */
export const LiveFlow = ({
  published,
}: {
  published: WorkflowPublishedDiagram | null;
}) => {
  const { t } = useLingui();
  const { step, open, close } = useOpenStep(published?.diagram ?? null);
  return (
    <div {...stylex.props(styles.flow)}>
      {published === null ? (
        <Nothing
          words={t`This workflow isn't live yet. Its steps show here once it's published.`}
        />
      ) : (
        <WorkflowCanvas
          chosen={step?.id ?? null}
          diagram={published.diagram}
          label={t`Diagram`}
          onStep={open}
        />
      )}
      <StepSheet onClose={close} task={step} />
    </div>
  );
};
