import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@grasp-os/ui/components/prompt-input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Stepper } from "@grasp-os/ui/components/stepper";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { PlayIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { chatPresence } from "../chat/chat-presence.ts";
import { formatNumber } from "../format.ts";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import type { ConditionProps } from "../workflows/canvas/condition-panel.tsx";
import { FlowCanvas } from "../workflows/canvas/flow-canvas.tsx";
import type { Collision } from "../workflows/canvas/flow-check.ts";
import { FlowGraph, useEdgesOf } from "../workflows/canvas/flow-graph.tsx";
import type {
  EdgeSpec,
  GraphInsertAt,
  PhaseBand,
  PhaseLook,
} from "../workflows/canvas/flow-graph.tsx";
import {
  chooseLayout,
  FlowLab,
  useCardLine,
} from "../workflows/canvas/flow-lab.tsx";
import type { Chosen, LaneLook } from "../workflows/canvas/flow-lab.tsx";
import { EDGE_ROOM } from "../workflows/canvas/flow-layouts.ts";
import type { LayoutName } from "../workflows/canvas/flow-layouts.ts";
import { FlowOverview } from "../workflows/canvas/flow-overview.tsx";
import type { FlowPhase } from "../workflows/canvas/flow-phases.tsx";
import { FlowPhases } from "../workflows/canvas/flow-phases.tsx";
import { FlowSpine } from "../workflows/canvas/flow-spine.tsx";
import { FlowTree } from "../workflows/canvas/flow-tree.tsx";
import {
  FlowViewport,
  useFlowView,
} from "../workflows/canvas/flow-viewport.tsx";
import type { FlowView, View } from "../workflows/canvas/flow-viewport.tsx";
import { FlowWrap } from "../workflows/canvas/flow-wrap.tsx";
import {
  labSampleOf,
  labSamples,
  sampleNameOf,
  wordsOf,
} from "../workflows/canvas/sample-lab.ts";
import type { SampleRule, StepDetail } from "../workflows/canvas/sample-lab.ts";
import { sampleRuns } from "../workflows/canvas/sample-runs.ts";
import type { SampleRun } from "../workflows/canvas/sample-runs.ts";
import {
  sampleOverview,
  samplePhases,
  sampleRun,
  sampleTasks,
} from "../workflows/canvas/sample.ts";
import {
  isKindName,
  scopeWordOf,
  stepKinds,
} from "../workflows/canvas/step-kinds.ts";
import type { StepKindName } from "../workflows/canvas/step-kinds.ts";
import {
  FloatingStepPanel,
  StepPanel,
  useStepRunWord,
  whenOf,
} from "../workflows/canvas/step-panel.tsx";
import type {
  StepNeighbour,
  StepPanelSeat,
} from "../workflows/canvas/step-panel.tsx";

// Concepts for the workflow canvas (concept/workflow-canvas only, never
// merged): one sample workflow drawn after Ruben's references, a concept
// a letter (`?c=a`), to choose from.

const styles = stylex.create({
  // Concept E's views in the bar: room for the fold's button at least.
  views: { minWidth: "8.5rem", flexShrink: 0 },
  // The lab's switches over its readout.
  lab: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
  },
  // Concept E's controls over its canvas: how phases show, and the filter.
  // Each switch wraps whole to the next line where the canvas narrows, never its words.
  controls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  // Concept B: Grasp's chat on the left, the canvas taking the rest.
  split: { display: "flex", flexGrow: 1, minHeight: 0 },
  chat: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "24rem",
    padding: space["4"],
    gap: space["4"],
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  thread: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: space["4"],
    overflowY: "auto",
  },
});

/** The concept's bar: its name, Live, and its few actions. */
const Bar = ({
  switcher,
  status,
  lean = false,
  name = "Client onboarding",
}: {
  switcher: ReactNode;
  /** The workflow's name: the sample's. */
  name?: string;
  status?: ReactNode;
  /** Concept E: Runs and Settings are on its Overview, not in the bar. */
  lean?: boolean;
}) => {
  const { t } = useLingui();
  const back = { label: t`Workflows`, to: "/workflows" } as const;
  return (
    <ItemBar
      actions={
        <>
          {switcher}
          {lean ? null : (
            <>
              <Button size="sm" variant="ghost">{t`Runs`}</Button>
              <Button size="sm" variant="ghost">{t`Settings`}</Button>
            </>
          )}
          <Button size="sm" variant="outline">
            <Icon icon={PlayIcon} />
            {t`Run`}
          </Button>
          <Button size="sm">{t`Publish`}</Button>
        </>
      }
      back={back}
      name={name}
      state={<Badge variant="success">{t`Live`}</Badge>}
      status={status}
    />
  );
};

/** Which concept shows: A, B or C, for the comparison only. */
const Switcher = ({ concept }: { concept: string }) => {
  const navigate = useNavigate();
  return (
    <ToggleGroup
      aria-label="Concept"
      onValueChange={(next) => {
        const [value] = next;
        if (value !== undefined) {
          void navigate({ to: "/workflows/concept", search: { c: value } });
        }
      }}
      size="sm"
      value={[concept]}
    >
      <ToggleGroupItem value="a">A</ToggleGroupItem>
      <ToggleGroupItem value="b">B</ToggleGroupItem>
      <ToggleGroupItem value="c">C</ToggleGroupItem>
      <ToggleGroupItem value="d">D</ToggleGroupItem>
      <ToggleGroupItem value="e">E</ToggleGroupItem>
    </ToggleGroup>
  );
};

const starts = "When an email arrives at aanvragen@";

/** Concept B's chat: how the workflow was asked for, and the box to change it. */
const BuilderChat = () => (
  <aside aria-label="Chat" {...stylex.props(styles.chat)}>
    <div {...stylex.props(styles.thread)}>
      <Message align="end">
        <MessageContent>
          When a new client application comes in by email, set them up and send
          a welcome mail once Finance approves.
        </MessageContent>
      </Message>
      <Message status="done">
        <MessageContent>
          <MessageResponse>
            I made **Client onboarding** in three phases: *Intake* reads the
            email and checks a client is named, *Review* reads each document and
            asks Finance to approve, *Welcome* waits for the signed contract and
            sends the welcome email. The last run is waiting for the contract.
          </MessageResponse>
        </MessageContent>
      </Message>
    </div>
    <PromptInput aria-label="Change it">
      <PromptInputBody>
        <PromptInputTextarea
          aria-label="Change it"
          placeholder="Say what should change"
        />
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputSubmit />
      </PromptInputFooter>
    </PromptInput>
  </aside>
);

/** What a new step of each kind is set by, empty, for its panel. */
const newSettings: Readonly<Record<StepKindName, Record<string, string>>> = {
  call: { app: "", action: "" },
  generate: { instructions: "" },
  agent: { instructions: "" },
  if: { condition: "" },
  decide: { who: "", question: "" },
  forEach: { items: "" },
  waitForEvent: { event: "", timeout: "" },
  wait: { timeout: "" },
  try: {},
  raise: { reason: "" },
};

/** Every step, its branches' steps too. */
const allOf = (tasks: readonly DiagramTask[]): DiagramTask[] =>
  tasks.flatMap((task) => [
    task,
    ...allOf(task.scopes.flatMap((scope) => scope.tasks)),
  ]);

/** The steps with `id` changed by `change`, wherever it stands. */
const changed = (
  tasks: readonly DiagramTask[],
  id: string,
  change: (task: DiagramTask) => DiagramTask
): DiagramTask[] =>
  tasks.map((task) =>
    task.id === id
      ? change(task)
      : {
          ...task,
          scopes: task.scopes.map((scope) => ({
            ...scope,
            tasks: changed(scope.tasks, id, change),
          })),
        }
  );

/** The steps without `id`, wherever it stood. */
const without = (tasks: readonly DiagramTask[], id: string): DiagramTask[] =>
  tasks
    .filter((task) => task.id !== id)
    .map((task) => ({
      ...task,
      scopes: task.scopes.map((scope) => ({
        ...scope,
        tasks: without(scope.tasks, id),
      })),
    }));

/** The steps with `task` put in at `at`. */
const inserted = (
  tasks: readonly DiagramTask[],
  at: GraphInsertAt,
  task: DiagramTask
): DiagramTask[] =>
  at.parent === null
    ? tasks.toSpliced(at.index, 0, task)
    : changed(tasks, at.parent, (parent) => ({
        ...parent,
        scopes: parent.scopes.map((scope, index) =>
          index === at.scope
            ? { ...scope, tasks: scope.tasks.toSpliced(at.index, 0, task) }
            : scope
        ),
      }));

/**
 * The settings a step shows: the sample's, or its kind's, filled from what
 * its card says. A condition is never its title: the title names the
 * step, the condition says in words what must hold for it to go on.
 */
const settingsOf = (
  task: DiagramTask,
  given: Readonly<Record<string, string>> | undefined,
  detail: StepDetail | undefined
): Record<string, string> => {
  if (given !== undefined) {
    return given;
  }
  const empty = isKindName(task.kind) ? newSettings[task.kind] : {};
  const known: Record<string, string | undefined> = {
    app: detail?.app?.name,
    who: detail?.who === undefined ? undefined : wordsOf(detail.who),
    timeout: detail?.waits === undefined ? undefined : wordsOf(detail.waits),
    items: detail?.over === undefined ? undefined : wordsOf(detail.over),
  };
  return Object.fromEntries(
    Object.keys(empty).map((key) => [key, known[key] ?? empty[key] ?? ""])
  );
};

/** The steps `id` comes after and goes on to, by its lines: a repeat's bracket stands for its step. */
const neighboursOf = (
  id: string,
  edges: readonly EdgeSpec[],
  every: readonly DiagramTask[],
  start: string,
  done: string
): { before: StepNeighbour[]; after: StepNeighbour[] } => {
  const named = (key: string, via?: string): StepNeighbour => {
    const step = key.replace(/^group:/u, "");
    if (step === "start" || step === "end") {
      return { id: step, label: step === "start" ? start : done, via };
    }
    const task = every.find((each) => each.id === step);
    return { id: step, label: task?.label ?? step, via };
  };
  const along = edges.filter((edge) => edge.kind !== "loop");
  return {
    before: along
      .filter((edge) => edge.to === id)
      .map((edge) => named(edge.from)),
    after: along
      .filter((edge) => edge.from === id || edge.from === `group:${id}`)
      .map((edge) => named(edge.to, edge.label)),
  };
};

/**
 * Opening a run shows the step that matters: the one it waits on, its
 * panel open, or the one it failed at, scrolled into view at 100% (never
 * zoomed). Once the canvas has started, so the start doesn't undo it.
 */
const useRunFocus = (
  run: SampleRun | undefined,
  open: (id: string) => void,
  flow: FlowView,
  /** Counts the canvas's starts: the step is brought in after each, once the drawing stands. */
  started: number
): void => {
  const latest = useRef({ open, flow });
  useEffect(() => {
    latest.current = { open, flow };
  });
  const [key, how] =
    Object.entries(run?.steps ?? {}).find(
      ([, each]) => each.state === "waiting" || each.state === "failed"
    ) ?? [];
  const waiting = how?.state === "waiting";
  const id = run?.id;
  // The room settles its height after it starts (the chat's bar takes
  // the foot): the step is brought in again in the room it ends with.
  const { height } = flow.size;
  useEffect(() => {
    // Not before the canvas has started in a room it has measured.
    if (
      id === undefined ||
      key === undefined ||
      started === 0 ||
      height === 0
    ) {
      return;
    }
    // The canvas has started and been drawn where it opens: the step is
    // brought in from there.
    if (waiting) {
      latest.current.open(key);
    } else {
      latest.current.flow.reveal(`[data-node="${CSS.escape(key)}"]`);
    }
  }, [id, key, waiting, started, height]);
};

/** What a way out of a condition is called: its own name, or what its kind says. */
const useWayWord = () => {
  const { t, i18n } = useLingui();
  return (scope: DiagramScope): string =>
    scope.name ??
    (scope.kind === "else"
      ? t({ message: "Otherwise", context: "a workflow branch" })
      : i18n._(scopeWordOf(scope.kind)));
};

/** A sample's runs, and the one the address asks to show, if any. */
const runsOf = (sample: string, asked: string | undefined) => {
  const runs = sampleRuns[sample] ?? [];
  const shownRun = runs.find((each) => each.id === asked);
  return {
    runs,
    shownRun,
    /** How a step went in the run shown, if one is and it reached it. */
    stepIn: (id: string) => shownRun?.steps[id],
  };
};

/**
 * Which run the canvas shows, from the sample's runs, newest first: none
 * shows the workflow as it is drawn, to change.
 */
const RunPicker = ({
  runs,
  value,
}: {
  runs: readonly SampleRun[];
  value: string | undefined;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const stepWord = useStepRunWord();
  if (runs.length === 0) {
    return null;
  }
  const items = [
    { value: "none", label: t`No run` },
    ...runs.map((each) => {
      const { word } = stepWord(each.state);
      const when = whenOf(each.startedAgo);
      return { value: each.id, label: t`${word} · ${when}` };
    }),
  ];
  return (
    <Select
      items={items}
      onValueChange={(next) => {
        void navigate({
          to: "/workflows/concept",
          search: (held) => ({
            ...held,
            c: "e",
            run: next === null || next === "none" ? undefined : next,
          }),
        });
      }}
      value={value ?? "none"}
    >
      <SelectTrigger aria-label={t`Run`} size="sm" variant="ghost">
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/** The tabs of concept E's page, each its own address. */
const ConceptTabs = ({ tab, look }: { tab: string; look: string }) => {
  const { t } = useLingui();
  return (
    // Never narrower than its folded button: Damsko's fold lets that
    // button's words wrap where the bar squeezes the nav (proposed to
    // Damsko: `nowrap` on the fold's button, and the box no narrower).
    <TabsNav aria-label={t`Workflow`} style={styles.views}>
      <TabsLink asChild current={tab !== "overview"}>
        <Link search={{ c: "e", p: Number(look) }} to="/workflows/concept">
          {t`Canvas`}
        </Link>
      </TabsLink>
      <TabsLink asChild current={tab === "overview"}>
        <Link
          search={{ c: "e", p: Number(look), tab: "overview" }}
          to="/workflows/concept"
        >
          {t`Overview`}
        </Link>
      </TabsLink>
    </TabsNav>
  );
};

/** The looks drawn in the drawing itself; the others stand over the canvas. */
const drawnLooks: ReadonlyMap<string, PhaseLook> = new Map([
  ["1", "strip"],
  ["2", "lanes"],
]);

/** The four ways concept E shows its phases, to compare. */
const phaseLooks = ["1", "2", "3", "4"] as const;

/** Which phase look shows: a strip of names over the steps, lanes behind them, a filter over the canvas, or steps at its foot. */
const PhaseLookSwitch = ({ look }: { look: string }) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const names: Record<(typeof phaseLooks)[number], string> = {
    "1": t`Strip`,
    "2": t`Lanes`,
    "3": t`Filter`,
    "4": t`Steps`,
  };
  return (
    <ToggleGroup
      aria-label={t`How phases show`}
      onValueChange={(next) => {
        const [value] = next;
        if (value !== undefined) {
          void navigate({
            to: "/workflows/concept",
            search: { c: "e", p: Number(value) },
          });
        }
      }}
      size="sm"
      value={[look]}
    >
      {phaseLooks.map((each) => (
        <ToggleGroupItem key={each} value={each}>
          {names[each]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** The phase at the middle of the view, by where its steps stand. */
const phaseAtCentre = (bands: readonly PhaseBand[], flow: FlowView): number => {
  const width = flow.room?.clientWidth ?? 0;
  const x = (width / 2 - flow.view.x) / flow.view.scale;
  let best = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const [at, band] of bands.entries()) {
    const away =
      x < band.left ? band.left - x : Math.max(0, x - band.left - band.width);
    if (away < distance) {
      distance = away;
      best = at;
    }
  }
  return best;
};

/** Concept E's fourth phase look: the phases as steps at the canvas's foot, the one in view marked. */
const PhaseRail = ({
  ordered,
  phases,
  flow,
  onShow,
}: {
  ordered: readonly PhaseBand[];
  phases: readonly FlowPhase[];
  flow: FlowView;
  onShow: (id: string | null) => void;
}) => {
  const { t } = useLingui();
  if (ordered.length === 0) {
    return null;
  }
  return (
    <Stepper
      aria-label={t`Phases`}
      onValueChange={(index) => {
        onShow(ordered[index]?.id ?? null);
      }}
      reached={ordered.length - 1}
      steps={phases.map((phase) => ({ label: phase.title }))}
      value={phaseAtCentre(ordered, flow)}
    />
  );
};

/** What the layout lab's address asks for. */
interface LabSearch {
  l?: string;
  s?: string;
  w?: number;
  k?: number;
  panel?: string;
  lane?: string;
  run?: string;
}

/** The layouts the lab shows: the two made for 100%, and Auto choosing between them. */
const layoutNames = ["auto", "fill", "phases"] as const;

/**
 * The lab's earlier layouts, judged by how small they fit rather than at
 * 100%: kept behind the address only (`?l=spine`, `rows`, `wrap`, `down`,
 * `columns`), to compare.
 */
const earlierLayouts = ["spine", "rows", "wrap", "down", "columns"] as const;

/** A layout the address names; Auto when it names none; none for `line`, concept E as round 2 left it. */
const layoutOf = (
  value: string | undefined
): LayoutName | "auto" | undefined => {
  if (value === "line") {
    return undefined;
  }
  return (
    layoutNames.find((name) => name === value) ??
    earlierLayouts.find((name) => name === value) ??
    "auto"
  );
};

/** How a phase's lane looks: a faint band by default; `box` as round 3 drew it, `rule` a hairline. */
const laneOf = (value: string | undefined): LaneLook =>
  value === "box" || value === "rule" ? value : "tint";

/** Where an opened step shows: docked flat, floating beside its card, or in Damsko's cards. */
const panelOf = (value: string | undefined): StepPanelSeat =>
  value === "float" || value === "cards" ? value : "dock";

/** The lab's switches: the layout, the sample and the step panel's seat, and what Auto chose. */
const LabControls = ({
  switcher,
  lab,
  chosen,
  collisions,
}: {
  /** Which concept shows, A to E: the lab's, not the page's bar's. */
  switcher: ReactNode;
  lab: LabSearch;
  chosen: Chosen | undefined;
  /** What the drawn canvas's check found; null with no layout chosen. */
  collisions: number | null;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const go = (change: LabSearch): void => {
    void navigate({
      to: "/workflows/concept",
      search: (held) => ({ ...held, c: "e", ...change }),
    });
  };
  const names: Record<LayoutName | "auto", string> = {
    auto: t`Auto`,
    fill: t`Fill`,
    phases: t`Phase rows`,
    spine: t`Spine`,
    rows: t`Phase rows, fitted`,
    wrap: t`Fit wrap`,
    down: t`Structure down`,
    columns: t`Phase columns`,
  };
  const score = chosen?.score;
  const rows = chosen?.placement.rows?.length ?? 1;
  return (
    <span {...stylex.props(styles.lab)}>
      <span {...stylex.props(styles.controls)}>
        {switcher}
        <ToggleGroup
          aria-label={t`Layout`}
          onValueChange={(next) => {
            const [value] = next;
            if (value !== undefined) {
              go({ l: value === "auto" ? undefined : value });
            }
          }}
          size="sm"
          value={[lab.l ?? "auto"]}
        >
          {layoutNames.map((name) => (
            <ToggleGroupItem key={name} value={name}>
              {names[name]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Select
          items={labSamples.map((each) => ({
            value: each.id,
            label: sampleNameOf(each),
          }))}
          onValueChange={(value) => {
            if (value !== null) {
              go({ s: value });
            }
          }}
          value={lab.s ?? "onboarding"}
        >
          <SelectTrigger aria-label={t`Sample`} size="sm" variant="ghost">
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
        <Select
          items={[
            { value: "dock", label: t`Docked` },
            { value: "float", label: t`Floating` },
            { value: "cards", label: t`Cards` },
          ]}
          onValueChange={(value) => {
            if (value !== null) {
              go({ panel: value === "dock" ? undefined : value });
            }
          }}
          value={panelOf(lab.panel)}
        >
          <SelectTrigger aria-label={t`Step panel`} size="sm" variant="ghost">
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
        {collisions === null ? null : (
          // What the layout came to, on the badge's tooltip: the lab on one line.
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant={collisions === 0 ? "success" : "destructive"}>
                {t`${plural(collisions, { one: "# collision", other: "# collisions" })}`}
              </Badge>
            </TooltipTrigger>
            {chosen === undefined || score === undefined ? null : (
              <TooltipContent>
                {t`${names[chosen.name]} · ${plural(rows, { one: "# row", other: "# rows" })} · ${formatNumber(score.height)} px tall · ${score.crossings} crossings`}
              </TooltipContent>
            )}
          </Tooltip>
        )}
      </span>
    </span>
  );
};

/** Where the first row's lane stands from the canvas's top when nothing is over it: as far as from its left. */
const START = 38;

/** The lab's layout for the room, placed, and the whole workflow fitted as it changes. */
const useLab = (
  lab: LabSearch,
  tasks: readonly DiagramTask[],
  phases: readonly FlowPhase[],
  flow: FlowView,
  /** A step is open beside the canvas: the layout keeps the room it had. */
  inspecting: boolean
) => {
  const edgesOf = useEdgesOf();
  const layout = layoutOf(lab.l);
  // The room, held while a step is open, so opening one never lays the
  // workflow out again under the pointer.
  const now = {
    width: flow.size.width,
    height: flow.size.height - flow.inset,
  };
  const [room, setRoom] = useState(now);
  if (!inspecting && (room.width !== now.width || room.height !== now.height)) {
    setRoom(now);
  }
  const edges = edgesOf(tasks);
  const chosen =
    layout === undefined
      ? undefined
      : chooseLayout(layout, tasks, phases, edges, room, lab.w === 1);
  // A new layout, sample or room: back to the start, at 100%.
  // The room's own width too: a canvas that settles wider or narrower
  // after its first paint (a band over it, a scrollbar, an emulated
  // window) starts again, centred in the room it has now.
  const fitKey = `${lab.l ?? ""}|${lab.s ?? ""}|${String(lab.w)}|${chosen?.name ?? ""}|${String(chosen?.placement.width ?? 0)}|${String(room.width)}`;
  // The latest view, so only a new layout starts again: never a pan, a
  // zoom, or the controls wrapping beside an opened step. Its lanes'
  // top stands under the controls, as far below them as their left edge
  // stands from the canvas's.
  // Its rows stand in the middle of the room's width, the same room left
  // and right of them.
  const drawn = (chosen?.placement.width ?? 0) + EDGE_ROOM * 2;
  const left = Math.max(0, (room.width - drawn) / 2);
  // How many times the canvas has started: what waits for the drawing to
  // stand where it opens (a run's step brought into view) follows it.
  const [started, setStarted] = useState(0);
  const startNow = useRef(() => {
    flow.start(Math.max(flow.inset, START) - EDGE_ROOM, left);
    setStarted((count) => count + 1);
  });
  useEffect(() => {
    startNow.current = () => {
      flow.start(Math.max(flow.inset, START) - EDGE_ROOM, left);
      setStarted((count) => count + 1);
    };
  });
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // Concept E as round 2 left it keeps its own first view.
      if (fitKey.startsWith("line|")) {
        return;
      }
      startNow.current();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [fitKey]);
  return { layout, edges, chosen, started };
};

/**
 * The ways out of a run looked at: back to the workflow to change it, and
 * every run in the Runs view. The concept's runs are samples, so All runs
 * opens the dev stack's own Client onboarding's Runs view (`vp run seed`).
 */
const RunWays = ({ shown }: { shown: boolean }) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  if (!shown) {
    return null;
  }
  return (
    <>
      <Button
        onClick={() => {
          void navigate({
            to: "/workflows/concept",
            search: (held) => ({ ...held, c: "e", run: undefined }),
          });
        }}
        size="sm"
        variant="outline"
      >
        {t`Edit workflow`}
      </Button>
      <Button asChild size="sm" variant="ghost">
        <Link
          params={{ workflow: sampleOverview.workflowId }}
          search={{ view: "runs" }}
          to="/workflows/$workflow"
        >
          {t`All runs`}
        </Link>
      </Button>
    </>
  );
};

/**
 * What stands over concept E's canvas: the run looked at, and the lab's
 * switches, which give way to a docked step; the run stays, to change
 * while a step's run is read. Nothing where neither shows.
 */
const CanvasTop = ({
  runs,
  docked,
  switcher,
  chosen,
  collisions,
  lab,
  look,
  filter,
}: {
  runs: readonly SampleRun[];
  docked: boolean;
  switcher: ReactNode;
  chosen: Chosen | undefined;
  collisions: number | null;
  lab: LabSearch;
  look: string;
  filter: ReactNode;
}) => {
  const line = collisions === null;
  return (
    <span {...stylex.props(styles.controls)}>
      <RunPicker runs={runs} value={lab.run} />
      <RunWays shown={lab.run !== undefined && runs.length > 0} />
      {/* A run looked at is its own view: the lab's switches wait for the workflow. */}
      {docked || lab.run !== undefined ? null : (
        <LabControls
          chosen={chosen}
          collisions={collisions}
          lab={lab}
          switcher={switcher}
        />
      )}
      {docked || !line ? null : <PhaseLookSwitch look={look} />}
      {docked || !line ? null : filter}
    </span>
  );
};

/**
 * Concept E: concept A's line, drawn with Damsko's parts, its lines
 * joined card to card, on a ground that pans and zooms freely; its
 * phases in one of four looks (`?p=`); a step opening beside it to
 * change; and an Overview that explains the workflow to someone opening
 * it. Changes stay in the page's own state.
 */
const ConceptE = ({
  switcher,
  tab,
  look,
  lab,
}: {
  switcher: ReactNode;
  tab: string;
  look: string;
  lab: LabSearch;
}) => {
  const { t, i18n } = useLingui();
  const flow = useFlowView();
  const sample = labSampleOf(lab.s);
  const { runs, shownRun, stepIn } = runsOf(sample.id, lab.run);
  const [tasks, setTasks] = useState<DiagramTask[]>(sample.tasks);
  const [phases, setPhases] = useState<FlowPhase[]>(sample.phases);
  const [settings, setSettings] = useState<
    Record<string, Record<string, string>>
  >(sample.settings);
  const [rules, setRules] = useState<Record<string, SampleRule>>(
    sample.rules ?? {}
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [bands, setBands] = useState<readonly PhaseBand[]>([]);
  const [made, setMade] = useState(0);
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);
  const every = allOf(tasks);
  const open = every.find((task) => task.id === selected);
  const seat = panelOf(lab.panel);
  // The open step, in the seat it shows in.
  const floating = seat === "float" ? open : undefined;
  const docked = seat === "float" ? undefined : open;
  const lineOf = useCardLine();
  const { layout, edges, chosen, started } = useLab(
    lab,
    tasks,
    phases,
    flow,
    selected !== null
  );
  const { before, after } =
    open === undefined
      ? { before: [], after: [] }
      : neighboursOf(open.id, edges, every, sample.starts, t`Done`);
  // The view as it stood before a step opened: closing it goes back there,
  // so the canvas is as the person left it, not where the panel moved it.
  const [before0, setBefore0] = useState<View | null>(null);
  const close = (): void => {
    setSelected(null);
    if (before0 !== null) {
      flow.setView(before0);
      setBefore0(null);
    }
  };
  const onSelectStep = (task: DiagramTask): void => {
    const next = task.id === selected ? null : task.id;
    if (next === null) {
      close();
      return;
    }
    setSelected(next);
    if (selected === null) {
      setBefore0(flow.view);
    }
    // Once the panel has taken its room (the canvas narrows by its
    // width; the layout keeps the room it had), the step and the steps
    // just before and after it stand in view, moved the least they must.
    const near = neighboursOf(next, edges, every, "", "");
    const keys = [
      next,
      ...[...near.before, ...near.after].map((each) => each.id),
    ];
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        flow.reveal(...keys.map((key) => `[data-node="${CSS.escape(key)}"]`));
      });
    });
  };
  useRunFocus(
    shownRun,
    (id) => {
      const step = every.find((each) => each.id === id);
      if (step === undefined) {
        return;
      }
      if (step.id === selected) {
        flow.reveal(`[data-node="${CSS.escape(step.id)}"]`);
      } else {
        onSelectStep(step);
      }
    },
    flow,
    started
  );
  // In bands' order, which is the phases' own.
  const ordered = phases.flatMap(
    (phase) => bands.find((band) => band.id === phase.id) ?? []
  );
  const showPhase = (id: string | null): void => {
    const band = ordered.find((each) => each.id === id);
    if (band === undefined) {
      flow.fit();
      return;
    }
    flow.fitBox(band);
  };
  const onAdd = (kind: StepKindName, at: GraphInsertAt): void => {
    const id = `new${String(made)}`;
    const task: DiagramTask = {
      id,
      pointer: `/new/${String(made)}`,
      kind,
      label: i18n._(stepKinds[kind].add),
      detail: null,
      guarded: false,
      next: { kind: "continue" },
      scopes: [],
    };
    setMade(made + 1);
    setTasks(inserted(tasks, at, task));
    setSettings({ ...settings, [id]: newSettings[kind] });
    if (at.parent === null) {
      // It joins the phase of the step it goes before, or the last one's.
      const beside = tasks[at.index] ?? tasks.at(-1);
      setPhases(
        phases.map((phase) => {
          const index =
            beside === undefined ? -1 : phase.steps.indexOf(beside.id);
          if (index === -1) {
            return phase;
          }
          const place = tasks[at.index] === undefined ? index + 1 : index;
          return { ...phase, steps: phase.steps.toSpliced(place, 0, id) };
        })
      );
    }
    setSelected(id);
  };
  const wayWord = useWayWord();
  /** A condition's rule and ways, where it has a rule. */
  const conditionOf = (step: DiagramTask): ConditionProps | undefined => {
    const rule = rules[step.id];
    if (rule === undefined) {
      return undefined;
    }
    return {
      rule,
      fields: sample.fields ?? [rule.field],
      ways: step.scopes.map((scope) => ({ name: wayWord(scope) })),
      onRule: (next) => {
        setRules({ ...rules, [step.id]: next });
      },
      onWayName: (index, name) => {
        setTasks(
          changed(tasks, step.id, (task) => ({
            ...task,
            scopes: task.scopes.map((scope, at) =>
              at === index ? { ...scope, name } : scope
            ),
          }))
        );
      },
      onAddWay: () => {
        const id = `new${String(made)}`;
        setMade(made + 1);
        // It stands before Otherwise, which stays last, and is named by its place.
        const at =
          step.scopes.at(-1)?.kind === "else"
            ? step.scopes.length - 1
            : step.scopes.length;
        const number = at + 1;
        const way: DiagramScope = {
          kind: "then",
          name: t`Way ${number}`,
          guarded: false,
          next: null,
          tasks: [
            {
              id,
              pointer: `/new/${String(made)}`,
              kind: "call",
              label: i18n._(stepKinds.call.add),
              detail: null,
              guarded: false,
              next: { kind: "continue" },
              scopes: [],
            },
          ],
        };
        setTasks(
          changed(tasks, step.id, (task) => ({
            ...task,
            scopes: task.scopes.toSpliced(at, 0, way),
          }))
        );
        setSettings({ ...settings, [id]: newSettings.call });
      },
    };
  };
  /** What the open step's panel shows and does, in any seat. */
  const panelProps = (step: DiagramTask) => {
    const detail = sample.details[step.id];
    return {
      task: step,
      detail,
      fact: lineOf(step, detail),
      agent: sample.agents?.[step.id],
      condition: conditionOf(step),
      run: stepIn(step.id),
      inRun: shownRun !== undefined,
      before,
      after,
      settings: settingsOf(step, settings[step.id], detail),
      state: sampleRun.get(step.id),
      onOpen: (id: string) => {
        const next = every.find((each) => each.id === id);
        if (next !== undefined) {
          onSelectStep(next);
        }
      },
      onClose: close,
      onRemove: () => {
        setTasks(without(tasks, step.id));
        setPhases(
          phases.map((phase) => ({
            ...phase,
            steps: phase.steps.filter((id) => id !== step.id),
          }))
        );
        setSelected(null);
      },
      onSetting: (key: string, value: string) => {
        setSettings({
          ...settings,
          [step.id]: {
            ...settingsOf(step, settings[step.id], detail),
            [key]: value,
          },
        });
      },
      onTitle: (title: string) => {
        setTasks(
          changed(tasks, step.id, (task) => ({ ...task, label: title }))
        );
      },
    };
  };
  const filter =
    look === "3" ? (
      <ToggleGroup
        aria-label={t`Phase`}
        onValueChange={(next) => {
          const [value] = next;
          const picked = value === undefined || value === "all" ? null : value;
          setFocus(picked);
          showPhase(picked);
        }}
        size="sm"
        value={[focus ?? "all"]}
      >
        <ToggleGroupItem value="all">{t`All phases`}</ToggleGroupItem>
        {phases.map((phase) => (
          <ToggleGroupItem key={phase.id} value={phase.id}>
            {phase.title}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    ) : null;
  const rail =
    look === "4" ? (
      <PhaseRail
        flow={flow}
        onShow={showPhase}
        ordered={ordered}
        phases={phases}
      />
    ) : undefined;
  return (
    <ItemShell
      bar={
        <Bar
          lean
          name={sample.name}
          status={<ConceptTabs look={look} tab={tab} />}
          // The lab's A to E and the run looked at stand over the canvas,
          // so the bar keeps room for the workflow's name.
          switcher={null}
        />
      }
    >
      {tab === "overview" ? (
        <FlowOverview />
      ) : (
        <FlowViewport
          flow={flow}
          foot={rail}
          label={sample.name}
          over={
            floating === undefined ? null : (
              <FloatingStepPanel flow={flow} {...panelProps(floating)} />
            )
          }
          top={
            // A docked step takes the lab's switches' room; the run looked at stays.
            docked !== undefined && runs.length === 0 ? undefined : (
              <CanvasTop
                chosen={chosen}
                collisions={layout === undefined ? null : collisions.length}
                docked={docked !== undefined}
                filter={filter}
                lab={lab}
                look={look}
                runs={runs}
                switcher={switcher}
              />
            )
          }
        >
          {chosen === undefined ? null : (
            <FlowLab
              card={lab.k ?? 2}
              run={shownRun}
              laneLook={laneOf(lab.lane)}
              layout={chosen.name}
              scale={flow.view.scale}
              details={sample.details}
              edges={edges}
              onCheck={setCollisions}
              onAdd={onAdd}
              onSelect={onSelectStep}
              phases={phases}
              placement={chosen.placement}
              selected={selected}
              starts={sample.starts}
              tasks={tasks}
            />
          )}
          {chosen === undefined ? (
            <FlowGraph
              focus={look === "3" ? focus : null}
              look={drawnLooks.get(look) ?? "none"}
              onAdd={onAdd}
              onBands={setBands}
              onSelect={onSelectStep}
              phases={phases}
              selected={selected}
              starts={sample.starts}
              tasks={tasks}
            />
          ) : null}
        </FlowViewport>
      )}
      {tab === "overview" || docked === undefined ? null : (
        <StepPanel {...panelProps(docked)} seat={seat} />
      )}
    </ItemShell>
  );
};

const ConceptPage = () => {
  const { c, tab, p, l, s, w, k, panel, lane, run } = Route.useSearch();
  const { t, i18n } = useLingui();
  const onAdd = (kind: keyof typeof stepKinds): void => {
    toast(i18n._(stepKinds[kind].add));
  };
  const switcher = <Switcher concept={c} />;
  if (c === "e") {
    return (
      <ConceptE
        key={s ?? "onboarding"}
        lab={{ l, s, w, k, panel, lane, run }}
        look={String(p ?? 1)}
        switcher={switcher}
        tab={tab ?? "canvas"}
      />
    );
  }
  if (c === "b") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <div {...stylex.props(styles.split)}>
          <BuilderChat />
          <FlowCanvas label={t`Client onboarding`}>
            <FlowPhases
              phases={samplePhases}
              starts={starts}
              states={sampleRun}
              tasks={sampleTasks}
            />
          </FlowCanvas>
        </div>
      </ItemShell>
    );
  }
  if (c === "d") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <FlowCanvas label={t`Client onboarding`}>
          <FlowWrap
            onAdd={onAdd}
            phases={samplePhases}
            starts={starts}
            tasks={sampleTasks}
          />
        </FlowCanvas>
      </ItemShell>
    );
  }
  if (c === "c") {
    return (
      <ItemShell bar={<Bar switcher={switcher} />}>
        <FlowCanvas label={t`Client onboarding`}>
          <FlowTree
            onAdd={onAdd}
            starts={starts}
            states={sampleRun}
            tasks={sampleTasks}
          />
        </FlowCanvas>
      </ItemShell>
    );
  }
  return (
    <ItemShell bar={<Bar switcher={switcher} />}>
      <FlowCanvas label={t`Client onboarding`}>
        <FlowSpine
          onAdd={onAdd}
          onStep={() => {
            // A step opens beside the canvas.
          }}
          starts={starts}
          states={sampleRun}
          tasks={sampleTasks}
        />
      </FlowCanvas>
    </ItemShell>
  );
};

export const Route = createFileRoute("/_shell/workflows/concept")({
  // The chat's bar at the canvas's foot; asked, the chat docks beside it.
  staticData: { chat: chatPresence.canvas },
  validateSearch: (search: Record<string, unknown>) => ({
    c: typeof search.c === "string" ? search.c : "a",
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
    // A number, as the router reads `?p=3`.
    ...(typeof search.p === "number" ? { p: search.p } : {}),
    // The layout lab: which layout, which sample, serpentine rows, which card.
    ...(typeof search.l === "string" ? { l: search.l } : {}),
    ...(typeof search.s === "string" ? { s: search.s } : {}),
    ...(typeof search.w === "number" ? { w: search.w } : {}),
    ...(typeof search.k === "number" ? { k: search.k } : {}),
    // Where an opened step shows: `float`, `cards`, or docked.
    ...(typeof search.panel === "string" ? { panel: search.panel } : {}),
    // How a phase's lane looks: `box`, `rule`, or a faint band.
    ...(typeof search.lane === "string" ? { lane: search.lane } : {}),
    // A run laid over the canvas, by its id.
    ...(typeof search.run === "string" ? { run: search.run } : {}),
  }),
  component: ConceptPage,
});
