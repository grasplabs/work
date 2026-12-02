import type {
  DiagramTask,
  TraceState,
} from "@grasp-os/shared/workflow-diagrams";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  CodeBlock,
  CodeBlockContent,
} from "@grasp-os/ui/components/code-block";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Input } from "@grasp-os/ui/components/input";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Link } from "@grasp-os/ui/components/link";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon, TrashIcon, WandSparklesIcon } from "@grasp-os/ui/lib/icons";
import { duration, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";

import { formatDuration, formatSince, formatTime } from "../../format.ts";
import { PagePanel } from "../../frame/page-panel.tsx";
import { RuleSection, WaysSection } from "./condition-panel.tsx";
import type { ConditionProps } from "./condition-panel.tsx";
import type { FlowView } from "./flow-viewport.tsx";
import { wordsOf } from "./sample-lab.ts";
import type { AgentSpec, StepDetail } from "./sample-lab.ts";
import { rawOf } from "./sample-runs.ts";
import type { StepRun, StepRunState } from "./sample-runs.ts";
import { kindOf } from "./step-kinds.ts";

// Concept E's step panel (concept/workflow-canvas only). Pressing a step
// opens it to read and change: its name, written where it stands; what it
// needs to run (an app with no account says so first, with the way to
// connect one); its settings in the person's words; where it stands in
// the flow, the steps it comes after and goes on to, each a press away;
// and how the last run left it. On the concept it changes the sample in
// the page's own state; a real one would write the draft
// (`use-workflow-draft.ts`) or ask Grasp's chat to.
//
// Three seats, to compare (`?panel=`):
// - dock: one continuous surface, flush at the page's end from the bar
//   down (the frame's page panel), its sections on the panel's own ground
//   with a hairline between them, no card in it (SidePanelSection `flat`).
// - float: the same, a sheet that grows from the pressed card and stands
//   beside it over the canvas, so nothing of the canvas moves; it follows
//   the card as the canvas pans.
// - cards: Damsko's Inspector as it is, a card a section, for comparison.

export type StepPanelSeat = "dock" | "float" | "cards";

/** A step the open one comes after or goes on to. */
export interface StepNeighbour {
  id: string;
  label: string;
  /** Its words on the line between them, a branch's ("If true"). */
  via?: string;
}

/** What each field of a step's settings is called, and whether it takes a few lines. */
const useFields = () => {
  const { t } = useLingui();
  const fields: Readonly<
    Record<string, { label: string; long: boolean } | undefined>
  > = {
    app: { label: t`App`, long: false },
    action: { label: t`What it does there`, long: false },
    condition: { label: t`Go on when`, long: true },
    instructions: { label: t`Instructions for AI`, long: true },
    reason: { label: t`What it says when it stops`, long: true },
    items: { label: t`Repeat for`, long: false },
    who: { label: t`Who approves`, long: false },
    question: { label: t`What they are asked`, long: false },
    event: { label: t`Waits until`, long: false },
    timeout: { label: t`Gives up after`, long: false },
  };
  return fields;
};

/** How the last run left a step: its word and the status it is. */
const useRunWord = () => {
  const { t } = useLingui();
  return (state: TraceState | undefined) => {
    if (state === "reached") {
      return { word: t`Done`, variant: "success" } as const;
    }
    if (state === "failed") {
      return { word: t`Failed`, variant: "destructive" } as const;
    }
    if (state === "waiting") {
      return { word: t`Waiting`, variant: "warning" } as const;
    }
    if (state === "running") {
      return { word: t`Running`, variant: "info" } as const;
    }
    return { word: t`Not reached`, variant: "default" } as const;
  };
};

const grow = stylex.keyframes({
  from: { opacity: 0, transform: `scale(${size.popupFromScale})` },
  to: { opacity: 1, transform: "scale(1)" },
});

const styles = stylex.create({
  // The floating sheet: over the canvas, beside the pressed card.
  float: {
    position: "absolute",
    zIndex: 3,
    display: "flex",
    width: size.sidePanelWidth,
    maxWidth: `calc(100% - ${space["8"]})`,
    animationName: { default: grow, [media.reducedMotion]: "none" },
    animationDuration: duration.popup,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  // A field's own action and what it says of it, on one line under it.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The panel measures its own width inside (inline-size containment): it takes the sheet's.
  sheet: { width: "100%", maxHeight: "100%" },
});

const at = stylex.create({
  float: (left: number, top: number, height: number, origin: string) => ({
    left,
    top,
    maxHeight: height,
    transformOrigin: origin,
  }),
});

interface StepPanelProps {
  task: DiagramTask;
  settings: Readonly<Record<string, string>>;
  /** What the card says of it: its app, and whether that has an account. */
  detail: StepDetail | undefined;
  /** Its one line, as its card says it ("Action in Exact"). */
  fact: string;
  before: readonly StepNeighbour[];
  after: readonly StepNeighbour[];
  /** How the last run left it. */
  state: TraceState | undefined;
  /** An agent step's own settings: what it reads, its answer, its apps, its model, its last runs. */
  agent?: AgentSpec | undefined;
  /** How it went in the run looked at, when a run is looked at: none for a step the run did not reach. */
  run?: StepRun | undefined;
  /** A run is looked at. */
  inRun?: boolean;
  /** A condition's rule and ways, to read and change. */
  condition?: ConditionProps | undefined;
  onTitle: (title: string) => void;
  onSetting: (key: string, value: string) => void;
  onOpen: (id: string) => void;
  onRemove: () => void;
  onClose: () => void;
}

/** The steps it comes after or goes on to, each a press away. */
const Neighbours = ({
  steps,
  onOpen,
}: {
  steps: readonly StepNeighbour[];
  onOpen: (id: string) => void;
}) =>
  steps.map((step) => {
    const words =
      step.via === undefined ? step.label : `${step.via}: ${step.label}`;
    return step.id === "start" || step.id === "end" ? (
      <Text key={step.id} size="sm">
        {words}
      </Text>
    ) : (
      <Text key={step.id} size="sm">
        <Link asChild>
          <button
            onClick={() => {
              onOpen(step.id);
            }}
            type="button"
          >
            {words}
          </button>
        </Link>
      </Text>
    );
  });

/**
 * When something began, `ago` minutes before now, as the page's language
 * says it: its day in words where it has one ("Vandaag", "Yesterday"),
 * else its date, then its time.
 */
export const whenOf = (ago: number): string => {
  const began = new Date(Date.now() - ago * 60_000);
  const days = Math.round(
    (new Date(began.toDateString()).getTime() -
      new Date(new Date().toDateString()).getTime()) /
      86_400_000
  );
  const time = formatTime(began);
  if (days < -1) {
    return formatSince(began);
  }
  const day = new Intl.RelativeTimeFormat(i18n.locale, {
    numeric: "auto",
  }).format(days, "day");
  return `${day.charAt(0).toLocaleUpperCase(i18n.locale)}${day.slice(1)}, ${time}`;
};

/** How long a step took: under a second in milliseconds, else in its largest unit. */
const formatTook = (ms: number): string =>
  ms < 1000
    ? new Intl.NumberFormat(i18n.locale, {
        style: "unit",
        unit: "millisecond",
        unitDisplay: "short",
      }).format(ms)
    : formatDuration(ms);

/** What a step's run state is called, and its status. */
export const useStepRunWord = () => {
  const { t } = useLingui();
  const runWord = useRunWord();
  return (state: StepRunState) =>
    state === "skipped"
      ? ({ word: t`Skipped`, variant: "default" } as const)
      : runWord(state);
};

/**
 * Why a step failed and the ways on, in one alert: connect the app it
 * needs, and try again from the step. The concept says what retrying
 * would do; nothing runs.
 */
const RunFailure = ({ notConnected }: { notConnected: string | undefined }) => {
  const { t } = useLingui();
  return (
    <Alert variant="destructive">
      <AlertTitle>{t`This step failed`}</AlertTitle>
      <AlertDescription>
        {notConnected === undefined
          ? t`Retry it: the run goes on from this step.`
          : t`${notConnected} is not connected, so this step could not run. Connect it, then retry: the run goes on from this step.`}
      </AlertDescription>
      <AlertAction>
        {notConnected === undefined ? null : (
          <Button asChild size="xs" variant="outline">
            <RouterLink to="/connectors">{t`Connect`}</RouterLink>
          </Button>
        )}
        <Button
          onClick={() => {
            toast(t`The run goes on from this step`);
          }}
          size="xs"
          variant="outline"
        >
          {t`Retry`}
        </Button>
      </AlertAction>
    </Alert>
  );
};

/**
 * How the step went in the run looked at, at the panel's top: in plain
 * words what it was given and gave back, how long it took, an agent's
 * calls to apps in order, and why it failed with the way to go on; what
 * a developer reads, everything as the run keeps it, under Technical.
 */
const ThisRun = ({
  id,
  step,
  agent,
  flat,
}: {
  id: string;
  step: StepRun;
  agent: boolean;
  flat: boolean;
}) => {
  const { t } = useLingui();
  const stepWord = useStepRunWord();
  const ran = stepWord(step.state);
  const itemsOf = (done: number, total: number) => t`${done} of ${total}`;
  const callLabel = (number: number, app: string) => t`${number}. ${app}`;
  const failed = step.state === "failed";
  const facts = [
    // A failed step says so in its alert, once.
    ...(failed
      ? []
      : [
          {
            id: "state",
            label: t`State`,
            value: (
              <Badge size="sm" variant={ran.variant}>
                {ran.word}
              </Badge>
            ),
          },
        ]),
    ...(step.ms === undefined
      ? []
      : [{ id: "took", label: t`Took`, value: formatTook(step.ms) }]),
    ...(step.total === undefined
      ? []
      : [
          {
            id: "items",
            label: t`Items`,
            value: itemsOf(step.done ?? 0, step.total),
          },
        ]),
  ];
  return (
    <SidePanelSection flat={flat} title={t`This run`}>
      <FieldGroup>
        {failed ? <RunFailure notConnected={step.error?.notConnected} /> : null}
        <KeyValueList items={facts} orientation="horizontal" />
        {step.input === undefined ? null : (
          <>
            <Text size="sm" weight="medium">
              {t`It was given`}
            </Text>
            <KeyValueList
              items={step.input.map((fact, index) => ({
                id: `in:${String(index)}`,
                label: wordsOf(fact.label),
                value: wordsOf(fact.value),
              }))}
              orientation="horizontal"
            />
          </>
        )}
        {step.output === undefined ? null : (
          <>
            <Text size="sm" weight="medium">
              {t`It gave back`}
            </Text>
            <KeyValueList
              items={step.output.map((fact, index) => ({
                id: `out:${String(index)}`,
                label: wordsOf(fact.label),
                value: wordsOf(fact.value),
              }))}
              orientation="horizontal"
            />
          </>
        )}
        {agent && step.tools !== undefined ? (
          <>
            <Text size="sm" weight="medium">
              {t`What it did, in order`}
            </Text>
            <KeyValueList
              items={step.tools.map((call, index) => ({
                id: `tool:${String(index)}`,
                label: callLabel(index + 1, call.app),
                value: wordsOf(call.what),
              }))}
              orientation="horizontal"
            />
          </>
        ) : null}
        <Collapsible>
          <CollapsibleTrigger>{t`Technical`}</CollapsibleTrigger>
          <CollapsibleContent>
            <CodeBlock language="json">
              <CodeBlockContent>{rawOf(id, step)}</CodeBlockContent>
            </CodeBlock>
          </CollapsibleContent>
        </Collapsible>
      </FieldGroup>
    </SidePanelSection>
  );
};

/** What is not built yet, said where it stands. */
const NotYet = () => {
  const { t } = useLingui();
  return <Badge size="sm">{t`Not available yet`}</Badge>;
};

/**
 * An agent step's sections, in the order a builder reads them: what it
 * is told, what it reads, what it answers with, what it may use, its
 * model, how it is checked and how its last runs went. Instructions,
 * what it reads and its answer are grasp-workflow/2's `generate` step
 * today (`instructions`, `input`, `returns`); a model is the workflow's
 * own (`permissions.ai`). Apps an agent may use, a model of its own,
 * evals and improving the instructions with Grasp are not built, and
 * say so.
 */
const AgentSections = ({
  agent,
  instructions,
  onInstructions,
  flat,
  readOnly,
}: {
  /** A run looked at: the instructions as it used them, to read. */
  readOnly: boolean;
  agent: AgentSpec;
  instructions: string;
  onInstructions: (next: string) => void;
  flat: boolean;
}) => {
  const { t } = useLingui();
  const runWord = useRunWord();
  const { model } = agent;
  return (
    <>
      <SidePanelSection flat={flat} title={t`Instructions`}>
        {readOnly ? (
          <Text size="sm">{instructions}</Text>
        ) : (
          <FieldGroup>
            <Field name="instructions">
              <Textarea
                aria-label={t`Instructions`}
                autoResize
                onValueChange={onInstructions}
                rows={4}
                value={instructions}
              />
            </Field>
            <span {...stylex.props(styles.row)}>
              <Button disabled size="sm" variant="outline">
                <Icon icon={WandSparklesIcon} />
                {t`Improve with Grasp`}
              </Button>
              <NotYet />
            </span>
          </FieldGroup>
        )}
      </SidePanelSection>
      <SidePanelSection flat={flat} title={t`Reads`}>
        <KeyValueList
          items={agent.reads.map((each) => ({
            id: each.from,
            label: each.from,
            value: each.what,
          }))}
          orientation="horizontal"
        />
      </SidePanelSection>
      <SidePanelSection flat={flat} title={t`Answers with`}>
        <KeyValueList
          items={agent.answers.map((each) => ({
            id: each.name,
            label: each.name,
            value: each.what,
          }))}
          orientation="horizontal"
        />
      </SidePanelSection>
      <SidePanelSection action={<NotYet />} flat={flat} title={t`Can use`}>
        <KeyValueList
          items={agent.uses.map((each) => ({
            id: each.app,
            label: each.app,
            value: each.what,
          }))}
          orientation="horizontal"
        />
      </SidePanelSection>
      <SidePanelSection
        action={<NotYet />}
        flat={flat}
        title={t`Model, advanced`}
      >
        <Text color="muted" size="sm">
          {t`It uses the workflow's model, ${model}. A model of its own per step comes later.`}
        </Text>
      </SidePanelSection>
      <SidePanelSection action={<NotYet />} flat={flat} title={t`Evals`}>
        <Text color="muted" size="sm">
          {t`Examples its answers are checked against before each publish.`}
        </Text>
      </SidePanelSection>
      <SidePanelSection flat={flat} title={t`Last runs`}>
        <KeyValueList
          items={agent.runs.map((run) => {
            const ran = runWord(run.state);
            return {
              id: String(run.ago),
              label: whenOf(run.ago),
              value: (
                <span {...stylex.props(styles.row)}>
                  <Badge size="sm" variant={ran.variant}>
                    {ran.word}
                  </Badge>
                  {run.what}
                </span>
              ),
            };
          })}
          orientation="vertical"
        />
      </SidePanelSection>
    </>
  );
};

/**
 * A step's settings, in its words: fields to change, or, in a run looked
 * at, the values as the run used them, which a run never changes.
 */
const SettingsSection = ({
  shown,
  flat,
  readOnly,
  onSetting,
}: {
  shown: readonly (readonly [string, string])[];
  flat: boolean;
  readOnly: boolean;
  onSetting: (key: string, value: string) => void;
}) => {
  const { t } = useLingui();
  const fields = useFields();
  if (readOnly) {
    return (
      <SidePanelSection flat={flat} title={t`Settings`}>
        <KeyValueList
          items={shown.map(([key, value]) => ({
            id: key,
            label: fields[key]?.label ?? key,
            value,
          }))}
          orientation="vertical"
        />
      </SidePanelSection>
    );
  }
  return (
    <SidePanelSection flat={flat} title={t`Settings`}>
      <FieldGroup>
        {shown.map(([key, value]) => {
          const field = fields[key];
          if (field === undefined) {
            return null;
          }
          return (
            <Field key={key} name={key}>
              <FieldLabel>{field.label}</FieldLabel>
              {field.long ? (
                <Textarea
                  autoResize
                  onValueChange={(next) => {
                    onSetting(key, next);
                  }}
                  rows={2}
                  value={value}
                />
              ) : (
                <Input
                  onValueChange={(next) => {
                    onSetting(key, next);
                  }}
                  value={value}
                />
              )}
            </Field>
          );
        })}
      </FieldGroup>
    </SidePanelSection>
  );
};

/** The open step: its name, what it needs, its settings, where it stands and how it last ran. */
const StepBody = ({
  flat,
  task,
  settings,
  detail,
  fact,
  before,
  after,
  state,
  agent,
  run,
  inRun = false,
  condition,
  onTitle,
  onSetting,
  onOpen,
  onRemove,
  onClose,
}: StepPanelProps & { flat: boolean }) => {
  const { t } = useLingui();
  const fields = useFields();
  const runWord = useRunWord();
  const kind = kindOf(task);
  const ran = runWord(state);
  const name = task.label ?? task.id;
  // A condition with a rule says it as one; its sentence is not asked twice.
  const shown = Object.entries(settings).filter(
    ([key]) =>
      fields[key] !== undefined &&
      !(condition !== undefined && key === "condition")
  );
  return (
    <>
      <SidePanelHeader
        actions={
          inRun ? undefined : (
            // Removing is rare and cannot be undone here: in a quiet menu, not a loud word in the bar.
            <DropdownMenuMore
              aria-label={t`More for this step`}
              items={[
                {
                  label: t`Remove step`,
                  icon: TrashIcon,
                  variant: "destructive",
                  onSelect: onRemove,
                },
              ]}
            />
          )
        }
        description={fact}
        icon={<IconTile icon={kind.icon} />}
        onClose={onClose}
        // Its name is said once, in the head, and renamed there.
        // A run looked at changes nothing.
        rename={inRun ? undefined : { label: t`Step name`, onSubmit: onTitle }}
        title={name}
      />
      <SidePanelContent>
        {run === undefined ? null : (
          <ThisRun
            agent={agent !== undefined}
            flat={flat}
            id={task.id}
            step={run}
          />
        )}
        {inRun && run === undefined ? (
          <SidePanelSection flat={flat} title={t`This run`}>
            <Text color="muted" size="sm">
              {t`The run has not reached this step.`}
            </Text>
          </SidePanelSection>
        ) : null}
        {!inRun && detail?.missing === true && detail.app !== undefined ? (
          <Alert variant="warning">
            <AlertTitle>{t`${detail.app.name} is not connected`}</AlertTitle>
            <AlertDescription>
              {t`This step can't run until someone connects an account.`}
            </AlertDescription>
            <AlertAction>
              <Button asChild size="xs" variant="outline">
                <RouterLink to="/connectors">{t`Connect`}</RouterLink>
              </Button>
            </AlertAction>
          </Alert>
        ) : null}
        {agent === undefined ? null : (
          <AgentSections
            agent={agent}
            flat={flat}
            readOnly={inRun}
            instructions={settings.instructions ?? ""}
            onInstructions={(next) => {
              onSetting("instructions", next);
            }}
          />
        )}
        {condition === undefined ? null : (
          <>
            <RuleSection condition={condition} flat={flat} readOnly={inRun} />
            <WaysSection condition={condition} flat={flat} readOnly={inRun} />
          </>
        )}
        {shown.length === 0 || agent !== undefined ? null : (
          <SettingsSection
            flat={flat}
            onSetting={onSetting}
            readOnly={inRun}
            shown={shown}
          />
        )}
        <SidePanelSection flat={flat} title={t`In the flow`}>
          <KeyValueList
            items={[
              {
                id: "before",
                label: t`Comes after`,
                value: <Neighbours onOpen={onOpen} steps={before} />,
              },
              {
                id: "after",
                label: t`Goes on to`,
                value: <Neighbours onOpen={onOpen} steps={after} />,
              },
            ]}
            orientation="vertical"
          />
        </SidePanelSection>
        {/* An agent says its last runs above; a run looked at, its own. */}
        {agent === undefined && !inRun ? (
          <SidePanelSection flat={flat} title={t`Last run`}>
            <KeyValueList
              items={[
                {
                  id: "status",
                  label: t`This step`,
                  value: (
                    <Badge size="sm" variant={ran.variant}>
                      {ran.word}
                    </Badge>
                  ),
                },
              ]}
              orientation="horizontal"
            />
          </SidePanelSection>
        ) : null}
      </SidePanelContent>
    </>
  );
};

/** Docked: beside the canvas, flush at the page's end, in the frame's page panel. */
export const StepPanel = (props: StepPanelProps & { seat: StepPanelSeat }) => {
  const { t } = useLingui();
  const label = t`Step`;
  return (
    <PagePanel
      label={label}
      onOpenChange={(open) => {
        if (!open) {
          props.onClose();
        }
      }}
      open
    >
      <SidePanel aria-label={label}>
        <StepBody {...props} flat={props.seat === "dock"} />
      </SidePanel>
    </PagePanel>
  );
};

/** Where the floating sheet stands in the room: beside the card, on whichever side has room. */
interface Anchor {
  left: number;
  top: number;
  height: number;
  origin: string;
}

/** The room kept round the sheet, and between it and its card. */
const AROUND = 16;
/** The sheet's width as Damsko's side panel has it, to choose a side by. */
const SHEET = 420;

/** Where the sheet beside the card `id` stands for goes, read from the canvas as drawn now, so it follows the card as the canvas moves. */
const anchorOf = (flow: FlowView, id: string): Anchor | null => {
  const { room, drawing } = flow;
  const card = drawing?.querySelector(`[data-node="${CSS.escape(id)}"]`);
  if (room === null || card === null || card === undefined) {
    return null;
  }
  const frame = room.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  const width = room.clientWidth;
  const height = room.clientHeight;
  let left = box.right - frame.left + AROUND;
  let origin = "left top";
  if (left + SHEET > width - AROUND) {
    left = box.left - frame.left - AROUND - SHEET;
    origin = "right top";
  }
  if (left < AROUND) {
    left = width - SHEET - AROUND;
  }
  const top = Math.min(
    Math.max(box.top - frame.top, AROUND),
    Math.max(AROUND, height / 3)
  );
  // The sheet stands in the canvas's section, the room under its top band.
  return {
    left,
    top: top + room.offsetTop,
    height: height - top - AROUND,
    origin,
  };
};

/** Floating: a sheet beside the pressed card, over the canvas, following it as the canvas moves. */
export const FloatingStepPanel = ({
  flow,
  ...props
}: StepPanelProps & { flow: FlowView }) => {
  const { t } = useLingui();
  const anchor = anchorOf(flow, props.task.id);
  if (anchor === null) {
    return null;
  }
  return (
    <div
      // A new step grows from its own card.
      key={props.task.id}
      {...stylex.props(
        styles.float,
        at.float(anchor.left, anchor.top, anchor.height, anchor.origin)
      )}
    >
      <SidePanel aria-label={t`Step`} framed style={styles.sheet}>
        <StepBody {...props} flat />
      </SidePanel>
    </div>
  );
};
