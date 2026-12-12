import type {
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type {
  WorkflowDraft,
  WorkflowDraftOutdated,
  WorkflowPublishedDiagram,
} from "@grasp-os/shared/workflow-resources";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import {
  SidePanel,
  SidePanelContent,
} from "@grasp-os/ui/components/side-panel";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowRightIcon,
  CircleHelpIcon,
  ClockIcon,
  HistoryIcon,
  Icon,
  RepeatIcon,
  SparklesIcon,
  UsersIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../format.ts";
import { HeadLogo, stepAppOf } from "./canvas/step-app.tsx";
import type { StepCatalog } from "./canvas/step-app.tsx";
import {
  stepName,
  useKindWords,
  useScopeWords,
  useStepLine,
  WorkflowCanvas,
} from "./canvas/workflow-canvas.tsx";
import type { RunFace } from "./start-run.tsx";
import { stepFieldsAt } from "./step-body.ts";

// A workflow's Flow (GRA-1402): its steps drawn on a canvas that pans and
// zooms (canvas/workflow-canvas.tsx), from what starts it through its
// steps, as core drew them. Its builders see the draft (the diagram core
// drew from it, while it has no problems); anyone else it is shared with
// sees the live version (`LiveFlow`), never the draft. A step pressed
// opens its panel, docked at the canvas's end edge, as the concept canvas
// has it, read only: what it is and where it goes, and, for its builders,
// its own fields as the draft holds them. People don't change it by hand:
// Grasp's chat beside it does.

const styles = stylex.create({
  empty: { margin: "auto", maxWidth: size.emptyMeasure },
  caption: {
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
  // A step's head in one row: its mark, its name over one line, its state, and close.
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  headWords: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  // Its name, the panel's heading, set as the words beside it are.
  name: {
    display: "flex",
    margin: 0,
    minWidth: 0,
    fontSize: "inherit",
    fontWeight: "inherit",
  },
  // The state keeps its words on one line, however long the name.
  state: { display: "flex", flexShrink: 0 },
  view: { display: "contents" },
});

/** A step's mark at the head of its panel, as the concept's panel draws it. */
const panelMarks: Record<string, IconData> = {
  generate: SparklesIcon,
  decide: UsersIcon,
  if: CircleHelpIcon,
  forEach: RepeatIcon,
  wait: ClockIcon,
  waitForEvent: ClockIcon,
  raise: HistoryIcon,
};

const panelMarkOf = (kind: string): IconData =>
  panelMarks[kind] ?? ArrowRightIcon;

/** Fields that place a step, not set it: drawn on the canvas, never listed. */
const placing = new Set(["id", "type", "title", "then", "else", "do", "try"]);

/** Fields read as how a step behaves, not what it does: its Settings. */
const behaving = new Set(["timeout", "state", "catch", "while", "if"]);

/** Each field's name, as a person reads it. */
const fieldNames: Record<string, MessageDescriptor> = {
  condition: msg`Condition`,
  instructions: msg`Instructions`,
  input: msg`Input`,
  returns: msg`Returns`,
  prompt: msg`Question`,
  recipients: msg`Who decides`,
  decision: msg`Decision`,
  connection: msg`Connection`,
  action: msg`Action`,
  files: msg`Files`,
  brain: msg`Brain`,
  app: msg`App`,
  function: msg`Function`,
  args: msg`Arguments`,
  items: msg`Items`,
  for: msg`Waits for`,
  until: msg`Waits until`,
  events: msg`Events`,
  eventType: msg`Event`,
  match: msg`Matches`,
  error: msg`Stops with`,
  timeout: msg`Gives up after`,
  state: msg`Keeps`,
  catch: msg`When it fails`,
  while: msg`While`,
  if: msg`Only when`,
};

/** A field's value as text: an expression as written, text as it is, the rest as compact JSON. */
const textOf = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "$expr" in value &&
    typeof value.$expr === "string"
  ) {
    return value.$expr;
  }
  if (Array.isArray(value) && value.every((each) => typeof each === "string")) {
    return value.join(", ");
  }
  return JSON.stringify(value) ?? "";
};

/** A step's own fields, each its name over its value; nothing to set says so. */
const FieldList = ({ fields }: { fields: [string, unknown][] }) => {
  const { t, i18n } = useLingui();
  if (fields.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{t`Nothing to set here`}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ItemGroup>
      {fields.map(([key, value]) => {
        const name = fieldNames[key];
        return (
          <Item key={key} size="sm">
            <ItemContent>
              <ItemTitle>{name === undefined ? key : i18n._(name)}</ItemTitle>
              <ItemDescription>{textOf(value)}</ItemDescription>
            </ItemContent>
          </Item>
        );
      })}
    </ItemGroup>
  );
};

/**
 * What a step is, as core drew it: what it does, when it runs, what its
 * ways hold. The same for anyone who reads the workflow. As the concept's
 * panel, no row of where it goes next: the canvas draws that.
 */
const StepFacts = ({ task }: { task: DiagramTask }) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const scopeOf = useScopeWords();
  const items: KeyValueItem[] = [
    {
      id: "does",
      label: t({ message: "What it does", context: "a workflow step" }),
      value: task.detail ?? lineOf(task),
    },
  ];
  if (task.guarded) {
    items.push({
      id: "when",
      label: t({ message: "When", context: "a workflow step" }),
      value: t`Only if its condition holds`,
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
 * The panel of the step open on the canvas, read only: its mark (the logo
 * of the app it acts in, else its kind's), name and kind (with the app's
 * name) in one row with its state and close; what it is and where it goes;
 * and, where its fields are known (its builders, from the draft), how it
 * is set up and how it behaves, a tab each.
 */
const StepPanel = ({
  task,
  fields,
  catalog,
  onClose,
}: {
  task: DiagramTask;
  fields: Record<string, unknown> | undefined;
  catalog: StepCatalog;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const kindOf = useKindWords();
  const lineOf = useStepLine();
  const app = stepAppOf(task.app, catalog);
  const own =
    fields === undefined
      ? undefined
      : Object.entries(fields).filter(([key]) => !placing.has(key));
  const head = (
    <div {...stylex.props(styles.head)}>
      {app?.logo === undefined ? (
        <IconTile icon={panelMarkOf(task.kind)} />
      ) : (
        <HeadLogo app={app} icon={panelMarkOf(task.kind)} />
      )}
      <div {...stylex.props(styles.headWords)}>
        <h2 {...stylex.props(styles.name)}>
          <Text as="span" truncate weight="medium">
            {stepName(task)}
          </Text>
        </h2>
        <Text as="div" color="muted" size="sm" truncate>
          {app === undefined ? kindOf(task.kind).kind : lineOf(task, app)}
        </Text>
      </div>
      <span {...stylex.props(styles.state)}>
        <Badge size="sm" variant="secondary">
          {t`Read only`}
        </Badge>
      </span>
      <Button
        aria-label={t`Close`}
        onClick={onClose}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </div>
  );
  // Where its fields aren't known (someone who uses it: core sends them
  // the drawing alone), what it is and where it goes, with no tabs.
  if (own === undefined) {
    return (
      <SidePanel aria-label={t`Step`} framed>
        <SidePanelContent>
          {head}
          <StepFacts task={task} />
        </SidePanelContent>
      </SidePanel>
    );
  }
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Tabs defaultValue="overview">
        <SidePanelContent>
          {head}
          <TabsList
            aria-label={t({
              message: "What the step shows",
              context: "a workflow step's tabs",
            })}
            fullWidth
          >
            <TabsTrigger value="overview">{t`Overview`}</TabsTrigger>
            <TabsTrigger value="setup">{t`Setup`}</TabsTrigger>
            <TabsTrigger value="settings">
              {t({ message: "Settings", context: "a workflow step's tab" })}
            </TabsTrigger>
          </TabsList>
          <TabsContent style={styles.view} value="overview">
            <StepFacts task={task} />
          </TabsContent>
          <TabsContent style={styles.view} value="setup">
            <FieldList fields={own.filter(([key]) => !behaving.has(key))} />
          </TabsContent>
          <TabsContent style={styles.view} value="settings">
            <FieldList fields={own.filter(([key]) => behaving.has(key))} />
          </TabsContent>
        </SidePanelContent>
      </Tabs>
    </SidePanel>
  );
};

/**
 * Why the drawing may be behind, while the draft doesn't pass: the Flow
 * then still draws it as it last passed here, when it has (`drawn`).
 */
const Caption = ({ drawn }: { drawn: boolean }) => {
  const { t } = useLingui();
  return (
    <p {...stylex.props(styles.caption)}>
      {t`The draft doesn't pass yet: ask Grasp in the chat to fix it.`}
      {drawn ? ` ${t`Its steps show as they last passed.`}` : null}
    </p>
  );
};

/**
 * Why the draft isn't the one its builders last saw: an older Grasp wrote
 * it, in a format this one no longer reads, so it starts from the live
 * version or an empty workflow (`outdated`). Shown whether it passes or
 * not, apart from `Caption`.
 */
const OutdatedNote = ({ outdated }: { outdated: WorkflowDraftOutdated }) => {
  const { t } = useLingui();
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
 * The Flow of a workflow, drawn from its draft, for its builders, with
 * `trigger`, the kind of its first trigger (null: by hand); `catalog`
 * names the apps its steps act in.
 */
export const WorkflowFlow = ({
  draft,
  trigger,
  run,
  catalog,
}: {
  draft: WorkflowDraft;
  trigger: TriggerKind | null | undefined;
  /** Run, which starts its live version by hand, in the face asked for; none before one is live. */
  run?: (face: RunFace) => ReactNode;
  catalog: StepCatalog;
}) => {
  const { t } = useLingui();
  const diagram = useDrawn(draft);
  const { step, open, close } = useOpenStep(diagram);
  return (
    <div {...stylex.props(styles.flow)}>
      {draft.outdated === undefined ? null : (
        <OutdatedNote outdated={draft.outdated} />
      )}
      {draft.diagram === null ? <Caption drawn={diagram !== null} /> : null}
      {diagram === null ? (
        // Nothing passed yet, as a new workflow starts: its builders
        // tell Grasp how the work runs, in its chat beside the canvas.
        <Nothing
          run={run?.("words")}
          words={t`Nothing is drawn yet. Tell Grasp in the chat how this work runs and its steps come here.`}
        />
      ) : (
        <WorkflowCanvas
          catalog={catalog}
          chosen={step?.id ?? null}
          diagram={diagram}
          label={t`Diagram`}
          onStep={open}
          panel={
            step === null
              ? undefined
              : {
                  content: (
                    <StepPanel
                      catalog={catalog}
                      // From the text the drawing came from: while the
                      // draft doesn't pass, the drawing is an earlier one.
                      fields={
                        draft.diagram === null
                          ? undefined
                          : stepFieldsAt(draft.source, step.pointer)
                      }
                      // Each step opens afresh.
                      key={step.pointer}
                      onClose={close}
                      task={step}
                    />
                  ),
                  onClose: close,
                }
          }
          run={run?.("icon")}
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
  const { step, open, close } = useOpenStep(published?.diagram ?? null);
  return (
    <div {...stylex.props(styles.flow)}>
      {published === null ? (
        <Nothing
          words={t`This workflow isn't live yet. Its steps show here once it's published.`}
        />
      ) : (
        <WorkflowCanvas
          catalog={catalog}
          chosen={step?.id ?? null}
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
                      fields={undefined}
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
