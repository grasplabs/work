import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { toast } from "@grasp-os/ui/components/toast";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  Icon,
  MessageCircleIcon,
  PanelLeftIcon,
  PlayIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  Link,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { chatPresence } from "../chat/chat-presence.ts";
import { formatNumber } from "../format.ts";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import { CommentPins } from "../workflows/canvas/comment-pins.tsx";
import type { CanvasComment } from "../workflows/canvas/comment-pins.tsx";
import type { ConditionProps } from "../workflows/canvas/condition-panel.tsx";
import type { Collision } from "../workflows/canvas/flow-check.ts";
import { useEdgesOf } from "../workflows/canvas/flow-graph.tsx";
import type {
  EdgeSpec,
  GraphInsertAt,
} from "../workflows/canvas/flow-graph.tsx";
import {
  chooseLayout,
  FlowLab,
  useCardLine,
} from "../workflows/canvas/flow-lab.tsx";
import type {
  Chosen,
  LaneLook,
  LineStyle,
} from "../workflows/canvas/flow-lab.tsx";
import { EDGE_ROOM } from "../workflows/canvas/flow-layouts.ts";
import type {
  LayoutName,
  LabPhase as FlowPhase,
} from "../workflows/canvas/flow-layouts.ts";
import { FlowOverview } from "../workflows/canvas/flow-overview.tsx";
import {
  FlowViewport,
  useFlowView,
} from "../workflows/canvas/flow-viewport.tsx";
import type { FlowView, View } from "../workflows/canvas/flow-viewport.tsx";
import { RunDrawer } from "../workflows/canvas/run-drawer.tsx";
import { sampleContent } from "../workflows/canvas/sample-content.ts";
import {
  labSampleOf,
  labSamples,
  sampleNameOf,
  wordsOf,
} from "../workflows/canvas/sample-lab.ts";
import type { SampleRule, StepDetail } from "../workflows/canvas/sample-lab.ts";
import { sampleRuns } from "../workflows/canvas/sample-runs.ts";
import type { SampleRun } from "../workflows/canvas/sample-runs.ts";
import { sampleOverview, sampleRun } from "../workflows/canvas/sample.ts";
import {
  isKindName,
  scopeWordOf,
  stepKinds,
} from "../workflows/canvas/step-kinds.ts";
import type { StepKindName } from "../workflows/canvas/step-kinds.ts";
import { appsOf, StepPalette } from "../workflows/canvas/step-palette.tsx";
import type { PaletteLook } from "../workflows/canvas/step-palette.tsx";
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

// The workflow canvas concept (concept/workflow-canvas only, never
// merged): concept E, the one Ruben goes on with; A to D are in git
// history (before this branch's round 16).

// The views' least width in the bar: its longest choice and the fold's button. Damsko has no
// token for a select's least width.
const VIEWS_MIN = "8.5rem";

const styles = stylex.create({
  // A workflow with nothing in it yet: what to do first, in the middle of the canvas.
  empty: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    pointerEvents: "none",
  },
  // Concept E's views in the bar: room for the fold's button at least (VIEWS_MIN).
  views: { minWidth: VIEWS_MIN, flexShrink: 0 },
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
});

/** The workflow's bar: its name, Live, and Run and Publish; Runs and Settings are on its Overview. */
const Bar = ({
  status,
  name,
  onRun,
}: {
  /** Plays the workflow's newest run over the canvas. */
  onRun: () => void;
  name: string;
  status: ReactNode;
}) => {
  const { t } = useLingui();
  const back = { label: t`Workflows`, to: "/workflows" } as const;
  return (
    <ItemBar
      actions={
        <>
          <Button onClick={onRun} size="sm" variant="outline">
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

/** Where a step goes to stand right after `id`, wherever `id` stands. */
const whereAfter = (
  tasks: readonly DiagramTask[],
  id: string,
  parent: string | null = null,
  scope = 0
): GraphInsertAt | undefined => {
  const index = tasks.findIndex((task) => task.id === id);
  if (index !== -1) {
    return { parent, scope, index: index + 1 };
  }
  for (const task of tasks) {
    for (const [at, each] of task.scopes.entries()) {
      const found = whereAfter(each.tasks, id, task.id, at);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
};

/** The step `id`, wherever it stands. */
const findStep = (
  tasks: readonly DiagramTask[],
  id: string
): DiagramTask | undefined =>
  tasks.find((task) => task.id === id) ??
  tasks
    .flatMap((task) => task.scopes.map((scope) => findStep(scope.tasks, id)))
    .find(Boolean);

/** The steps with `id` taken from where it stood and put right after `after`; none when it can't stand there. */
const movedAfter = (
  tasks: readonly DiagramTask[],
  id: string,
  after: string
): DiagramTask[] | undefined => {
  const step = findStep(tasks, id);
  // A step can't follow itself, nor anything inside its own branches.
  if (
    step === undefined ||
    id === after ||
    findStep(
      step.scopes.flatMap((scope) => scope.tasks),
      after
    ) !== undefined
  ) {
    return undefined;
  }
  const rest = without(tasks, id);
  const at = whereAfter(rest, after);
  return at === undefined ? undefined : inserted(rest, at, step);
};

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

/**
 * Plays a run over the canvas, step by step, as a live run would come in:
 * each step running for a beat, then done with its time, the view gliding
 * to the one running; at the end the run stands as any run looked at.
 * The concept's way of showing what Run does; nothing runs.
 */
const usePlayback = (
  every: readonly DiagramTask[],
  glideTo: (selector: string) => void,
  onDone: (id: string) => void
) => {
  const [playing, setPlaying] = useState<{ run: SampleRun; at: number } | null>(
    null
  );
  const order =
    playing === null
      ? []
      : every
          .map((task) => task.id)
          .filter((id) => {
            const step = playing.run.steps[id];
            return step !== undefined && step.state !== "skipped";
          });
  const current = playing === null ? undefined : order[playing.at];
  const step = current === undefined ? undefined : playing?.run.steps[current];
  // At least 600ms a step, so the eye can follow the light; a slow step a little longer.
  const beat = Math.min(1200, Math.max(600, (step?.ms ?? 400) / 4));
  const latest = useRef({ glideTo, onDone });
  useEffect(() => {
    latest.current = { glideTo, onDone };
  });
  const id = playing?.run.id;
  useEffect(() => {
    if (id === undefined) {
      return () => {
        // Nothing plays.
      };
    }
    if (current !== undefined) {
      latest.current.glideTo(`[data-node="${CSS.escape(current)}"]`);
    }
    const timer = setTimeout(() => {
      if (current === undefined) {
        // Past its last step: the run stands as any run looked at.
        setPlaying(null);
        latest.current.onDone(id);
        return;
      }
      setPlaying((now) => (now === null ? null : { ...now, at: now.at + 1 }));
    }, beat);
    return () => {
      clearTimeout(timer);
    };
  }, [id, current, beat]);
  /** The run so far: the steps passed as they went, the current one running. */
  const sofar: SampleRun | undefined =
    playing === null
      ? undefined
      : {
          ...playing.run,
          state: "waiting",
          steps: Object.fromEntries(
            order.slice(0, playing.at + 1).flatMap((key, index) => {
              const own = playing.run.steps[key];
              if (own === undefined) {
                return [];
              }
              return [
                [
                  key,
                  index === playing.at
                    ? { ...own, state: "running" as const }
                    : own,
                ],
              ];
            })
          ),
        };
  return {
    sofar,
    play: (run: SampleRun) => {
      setPlaying({ run, at: 0 });
    },
  };
};

/** Whether a key press belongs to a field or a menu, not to the canvas. */
const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      "input, textarea, select, [role='menu'], [role='dialog']"
    ) !== null);

/**
 * The canvas's keys: the arrows follow the lines from the open step (down
 * or right to the next, up or left to the one before), A adds a step after
 * it, Delete removes it and ⌘Z or Ctrl+Z puts it back, ⇧1 shows the whole
 * workflow (+, − and 0 are the viewport's).
 */
const useCanvasKeys = (keys: {
  onNext: (forward: boolean) => void;
  onAdd: () => void;
  onRemove: () => void;
  onUndo: () => void;
  onFit: () => void;
}) => {
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    const onDown = (event: KeyboardEvent): void => {
      if (typing(event.target) || event.altKey) {
        return;
      }
      const now = latest.current;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        now.onUndo();
      } else if (event.metaKey || event.ctrlKey) {
        // Other shortcuts are the app's and the browser's.
      } else if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        now.onNext(true);
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        now.onNext(false);
      } else if (event.key.toLowerCase() === "a") {
        now.onAdd();
      } else if (event.key === "Delete" || event.key === "Backspace") {
        now.onRemove();
      } else if (event.key === "!") {
        now.onFit();
      }
    };
    window.addEventListener("keydown", onDown);
    return () => {
      window.removeEventListener("keydown", onDown);
    };
  }, []);
};

/** A sample's runs, and the one the address asks to show, if any. */
const runsOf = (
  sample: string,
  asked: string | undefined,
  playing: SampleRun | undefined
) => {
  const runs = sampleRuns[sample] ?? [];
  const shownRun = playing ?? runs.find((each) => each.id === asked);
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
    // Edit mode: the picker names what it holds.
    { value: "none", label: t`Runs` },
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
const ConceptTabs = ({ tab }: { tab: string }) => {
  const { t } = useLingui();
  return (
    // Never narrower than its folded button: Damsko's fold lets that
    // button's words wrap where the bar squeezes the nav (proposed to
    // Damsko: `nowrap` on the fold's button, and the box no narrower).
    <TabsNav aria-label={t`Workflow`} style={styles.views}>
      <TabsLink asChild current={tab !== "overview"}>
        <Link search={{}} to="/workflows/concept">
          {t`Canvas`}
        </Link>
      </TabsLink>
      <TabsLink asChild current={tab === "overview"}>
        <Link search={{ tab: "overview" }} to="/workflows/concept">
          {t`Overview`}
        </Link>
      </TabsLink>
    </TabsNav>
  );
};

/** What the lab's address asks for. */
interface LabSearch {
  s?: string;
  /** Which way the flow reads: `down`, or phases side by side to the right (default). */
  l?: string;
  /** Compact cards, their heads only (`?k=compact`). */
  k?: string;
  /** How the lines look (`?ln=`): curve (default), hair, elbow, dots, glass. */
  ln?: string;
  /** Which step palette (`?pal=`): `list` (default) or `apps`. */
  pal?: string;
  panel?: string;
  lane?: string;
  run?: string;
}

/** The ways the flow reads that the lab offers (`?l=`), to choose from. */
const directions: readonly LayoutName[] = ["columns", "down"];

/** The line styles the lab offers (`?ln=`), the thin curve first. */
const lineStyles: readonly LineStyle[] = [
  "curve",
  "hair",
  "elbow",
  "dots",
  "glass",
];

/** The line style the address names: the thin curve unless it names another. */
const lineStyleOf = (value: string | undefined): LineStyle =>
  lineStyles.find((each) => each === value) ?? "curve";

/** The step palettes the lab offers (`?pal=`). */
const palettes: readonly PaletteLook[] = ["list", "apps"];

/** The palette the address names: the list unless it names the other. */
const paletteOf = (value: string | undefined): PaletteLook =>
  palettes.find((each) => each === value) ?? "list";

/** The way the address names: phases to the right unless it names another. */
const directionOf = (value: string | undefined): LayoutName =>
  directions.find((each) => each === value) ?? "columns";

/** How a phase's lane looks: a hairline with its name by default; `box` as round 3 drew it, `tint` a faint band. */
const laneOf = (value: string | undefined): LaneLook =>
  value === "box" || value === "tint" ? value : "rule";

/** Where an opened step shows: docked flat, floating beside its card, or in Damsko's cards. */
const panelOf = (value: string | undefined): StepPanelSeat =>
  value === "float" || value === "cards" ? value : "dock";

/** The lab's switches: the sample, the kinds' look, the step panel's seat, and what the layout came to. */
const LabControls = ({
  lab,
  chosen,
  collisions,
}: {
  lab: LabSearch;
  chosen: Chosen;
  /** What the drawn canvas's check found. */
  collisions: number;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const go = (change: LabSearch): void => {
    void navigate({
      to: "/workflows/concept",
      search: (held) => ({ ...held, ...change }),
    });
  };
  const directionNames: Record<LayoutName, string> = {
    columns: t`To the right`,
    down: t`Down`,
  };
  const lineNames: Record<LineStyle, string> = {
    curve: t({
      message: "Thin curve",
      context: "a style of the canvas's lines",
    }),
    hair: t({ message: "Hairline", context: "a style of the canvas's lines" }),
    elbow: t({
      message: "Soft corners",
      context: "a style of the canvas's lines",
    }),
    dots: t({ message: "Dotted", context: "a style of the canvas's lines" }),
    glass: t({ message: "Glass", context: "a style of the canvas's lines" }),
  };
  const paletteNames: Record<PaletteLook, string> = {
    list: t({ message: "Steps", context: "a step palette's look: a list" }),
    apps: t({
      message: "Steps and apps",
      context: "a step palette's look: kinds and the apps",
    }),
  };
  const { score } = chosen;
  const width = formatNumber(score.width);
  const height = formatNumber(score.height);
  const { crossings } = score;
  return (
    <span {...stylex.props(styles.controls)}>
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
      <ToggleGroup
        aria-label={t`Which way the flow reads`}
        onValueChange={(next) => {
          const [value] = next;
          if (value !== undefined) {
            go({ l: value === "columns" ? undefined : value });
          }
        }}
        size="sm"
        value={[directionOf(lab.l)]}
      >
        {directions.map((each) => (
          <ToggleGroupItem key={each} value={each}>
            {directionNames[each]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Toggle
        onPressedChange={(pressed) => {
          go({ k: pressed ? "compact" : undefined });
        }}
        pressed={lab.k === "compact"}
        size="sm"
      >
        {t({ message: "Compact", context: "cards that show only their head" })}
      </Toggle>
      <Select
        items={lineStyles.map((each) => ({
          value: each,
          label: lineNames[each],
        }))}
        onValueChange={(value) => {
          if (value !== null) {
            go({ ln: value === "curve" ? undefined : value });
          }
        }}
        value={lineStyleOf(lab.ln)}
      >
        <SelectTrigger aria-label={t`Lines`} size="sm" variant="ghost">
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Select
        items={palettes.map((each) => ({
          value: each,
          label: paletteNames[each],
        }))}
        onValueChange={(value) => {
          if (value !== null) {
            go({ pal: value === "list" ? undefined : value });
          }
        }}
        value={paletteOf(lab.pal)}
      >
        <SelectTrigger aria-label={t`Step palette`} size="sm" variant="ghost">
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
      {/* What the layout came to, on the badge's tooltip: the lab on one line. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant={collisions === 0 ? "success" : "destructive"}>
            {t`${plural(collisions, { one: "# collision", other: "# collisions" })}`}
          </Badge>
        </TooltipTrigger>
        <TooltipContent>
          {t`${width} by ${height} px · ${crossings} crossings`}
        </TooltipContent>
      </Tooltip>
    </span>
  );
};

/** Where the lanes' top stands from the canvas's top: as far as their left from its left. */
const START = 38;

/** The workflow placed for the room, and started again at 100% as the sample or the room changes. */
const useLab = (
  lab: LabSearch,
  tasks: readonly DiagramTask[],
  phases: readonly FlowPhase[],
  flow: FlowView,
  /** A step is open beside the canvas: the layout keeps the room it had. */
  inspecting: boolean
) => {
  const edgesOf = useEdgesOf();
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
  const layout = directionOf(lab.l);
  const cards = lab.k === "compact" ? "compact" : "rich";
  // Each card's height as last drawn: the layout places a card as tall as what it holds.
  const [lengths, setLengths] = useState<ReadonlyMap<string, number>>(
    new Map()
  );
  const onLengths = (next: ReadonlyMap<string, number>): void => {
    const same =
      next.size === lengths.size &&
      [...next].every(([key, value]) => lengths.get(key) === value);
    if (!same) {
      setLengths(next);
    }
  };
  const chosen = chooseLayout(tasks, phases, edges, layout, cards, lengths);
  // A new sample or room: back to the start, at 100%. A drawing narrower
  // than the room stands in its middle; a wider one starts at its left,
  // the rest to the right, to pan to.
  const drawn = chosen.placement.width + EDGE_ROOM * 2;
  const left = Math.max(0, (room.width - drawn) / 2);
  const fitKey = `${lab.s ?? ""}|${layout}|${cards}|${String(chosen.placement.width)}|${String(room.width)}|${String(room.height)}`;
  // How many times the canvas has started: what waits for the drawing to
  // stand where it opens (a run's step brought into view) follows it.
  const [started, setStarted] = useState(0);
  const startNow = useRef(() => {
    flow.start(START - EDGE_ROOM, left);
    setStarted((count) => count + 1);
  });
  useEffect(() => {
    startNow.current = () => {
      flow.start(START - EDGE_ROOM, left);
      setStarted((count) => count + 1);
    };
  });
  // What the canvas last started for: a new sample or room starts it again.
  const startedFor = useRef("");
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      startedFor.current = fitKey;
      startNow.current();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [fitKey]);
  return { edges, chosen, started, onLengths };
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
            search: (held) => ({ ...held, run: undefined }),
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

/** The canvas's own tools in its foot: the steps to add, and the cards back where the layout put them. */
const CanvasTools = ({
  palette,
  moved,
  commenting,
  onPalette,
  onReset,
  onComment,
}: {
  palette: boolean;
  moved: boolean;
  /** The comment tool is on: a press on the drawing places a pin. */
  commenting: boolean;
  onPalette: () => void;
  onReset: () => void;
  onComment: () => void;
}) => {
  const { t } = useLingui();
  return (
    <>
      {/* Icons, named for a screen reader, so the foot stays clear of the chat's bar. */}
      <Toggle
        aria-label={t`Steps`}
        onPressedChange={onPalette}
        pressed={palette}
        size="sm"
      >
        <Icon icon={PanelLeftIcon} />
      </Toggle>
      <Toggle
        aria-label={t`Comment`}
        onPressedChange={onComment}
        pressed={commenting}
        size="sm"
      >
        <Icon icon={MessageCircleIcon} />
      </Toggle>
      {moved ? (
        <Button
          aria-label={t`Reset layout`}
          onClick={onReset}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={UndoIcon} />
        </Button>
      ) : null}
    </>
  );
};

/**
 * What stands over concept E's canvas: the run looked at, and the lab's
 * switches, which give way to a docked step and to a run looked at.
 */
const CanvasTop = ({
  runs,
  docked,
  chosen,
  collisions,
  lab,
}: {
  runs: readonly SampleRun[];
  docked: boolean;
  chosen: Chosen;
  collisions: number;
  lab: LabSearch;
}) => (
  <span {...stylex.props(styles.controls)}>
    <RunPicker runs={runs} value={lab.run} />
    <RunWays shown={lab.run !== undefined && runs.length > 0} />
    {/* A run looked at is its own view: the lab's switches wait for the workflow. */}
    {docked || lab.run !== undefined ? null : (
      <LabControls chosen={chosen} collisions={collisions} lab={lab} />
    )}
  </span>
);

/** A workflow with nothing in it yet: what to do first, in the middle of the canvas. */
const EmptyCanvas = () => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.empty)}>
      <Empty>
        <EmptyHeader>
          <EmptyMedia illustration="nothing" />
          <EmptyTitle>{t`Add a trigger`}</EmptyTitle>
          <EmptyDescription>
            {t`Say what should start it and what it should do in the box below, and Grasp builds it. Or pick a step on the left.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </span>
  );
};

/**
 * Concept E: the workflow drawn with Damsko's parts, its phases side by
 * side to the right, its lines joined card to card, on a ground that pans
 * and zooms freely; a step opening beside it to change or to read how a
 * run went; and an Overview that explains the workflow to someone
 * opening it. Changes stay in the page's own state.
 */
const ConceptE = ({ tab, lab }: { tab: string; lab: LabSearch }) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const flow = useFlowView();
  const sample = labSampleOf(lab.s);
  const playback = usePlayback(allOf(sample.tasks), flow.glideTo, (id) => {
    void navigate({
      to: "/workflows/concept",
      search: (held) => ({ ...held, run: id }),
    });
  });
  const { runs, shownRun, stepIn } = runsOf(sample.id, lab.run, playback.sofar);
  const [tasks, setTasks] = useState<DiagramTask[]>(sample.tasks);
  const [phases, setPhases] = useState<FlowPhase[]>(sample.phases);
  const [settings, setSettings] = useState<
    Record<string, Record<string, string>>
  >(sample.settings);
  const [rules, setRules] = useState<Record<string, SampleRule>>(
    sample.rules ?? {}
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [made, setMade] = useState(0);
  // The steps to add beside the canvas: open until it is folded away.
  // Closed at the start, so the canvas has the room; its button in the foot opens it.
  const [palette, setPalette] = useState(false);
  // Comments pinned to the canvas, and whether a press places a new one.
  const [comments, setComments] = useState<CanvasComment[]>([]);
  const [commenting, setCommenting] = useState(false);
  // How far each card was dragged: the concept's own, until Reset.
  const [moved, setMoved] = useState<
    Readonly<Record<string, { dx: number; dy: number }>>
  >({});
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);
  const every = allOf(tasks);
  const open = every.find((task) => task.id === selected);
  const seat = panelOf(lab.panel);
  // The open step, in the seat it shows in.
  const floating = seat === "float" ? open : undefined;
  const docked = seat === "float" ? undefined : open;
  const lineOf = useCardLine();
  const { edges, chosen, started, onLengths } = useLab(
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
      ways: step.scopes.map((scope) => ({
        name: wayWord(scope),
        removable: scope.kind !== "else",
      })),
      onRemoveWay: (index) => {
        setTasks(
          changed(tasks, step.id, (task) => ({
            ...task,
            scopes: task.scopes.toSpliced(index, 1),
          }))
        );
      },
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
  /** What a step's card says beyond its own. */
  const factsOf = (task: DiagramTask) => {
    const detail = sample.details[task.id];
    const rule = rules[task.id];
    return {
      settings: settingsOf(task, settings[task.id], detail),
      agent: sample.agents?.[task.id],
      rule,
      content: sampleContent[sample.id]?.[task.id],
      ways: task.scopes.map((scope) => ({
        name: wayWord(scope),
        to: scope.tasks[0]?.label ?? "",
      })),
    };
  };
  // What a removal can be undone to: the steps and phases as they stood.
  const [undo, setUndo] = useState<
    { tasks: DiagramTask[]; phases: FlowPhase[] }[]
  >([]);
  const remove = (id: string): void => {
    setUndo([...undo, { tasks, phases }]);
    setTasks(without(tasks, id));
    setPhases(
      phases.map((phase) => ({
        ...phase,
        steps: phase.steps.filter((each) => each !== id),
      }))
    );
    setSelected(null);
  };
  /**
   * A line dragged out of `from`'s socket onto `to`: `to` moves to come
   * right after `from`. The workflow is a path with branches, not a free
   * graph, so a line can't go just anywhere: it moves the step it is
   * dropped on. Undone with ⌘Z, as a removal is.
   */
  const connect = (from: string, to: string): void => {
    const step = findStep(tasks, to);
    const next =
      from === "start" && step !== undefined
        ? [step, ...without(tasks, to)]
        : movedAfter(tasks, to, from);
    if (next === undefined || step === undefined) {
      return;
    }
    setUndo([...undo, { tasks, phases }]);
    setTasks(next);
    const first = from === "start" ? phases[0]?.id : undefined;
    setPhases(
      phases.map((phase) => {
        const steps = phase.steps.filter((each) => each !== to);
        const index = steps.indexOf(from);
        if (index !== -1) {
          return { ...phase, steps: steps.toSpliced(index + 1, 0, to) };
        }
        return phase.id === first
          ? { ...phase, steps: [to, ...steps] }
          : { ...phase, steps };
      })
    );
  };
  useCanvasKeys({
    onNext: (forward) => {
      if (open === undefined) {
        const [first] = tasks;
        if (first !== undefined) {
          onSelectStep(first);
        }
        return;
      }
      const near = neighboursOf(open.id, edges, every, "", "");
      const to = (forward ? near.after : near.before).find(
        (each) => each.id !== "start" && each.id !== "end"
      );
      const step = every.find((each) => each.id === to?.id);
      if (step !== undefined) {
        onSelectStep(step);
      }
    },
    onAdd: () => {
      const index = tasks.findIndex((each) => each.id === selected);
      onAdd("call", {
        parent: null,
        scope: 0,
        index: index === -1 ? tasks.length : index + 1,
      });
    },
    onRemove: () => {
      if (selected !== null) {
        remove(selected);
      }
    },
    onUndo: () => {
      const last = undo.at(-1);
      if (last !== undefined) {
        setTasks(last.tasks);
        setPhases(last.phases);
        setUndo(undo.slice(0, -1));
      }
    },
    onFit: flow.fit,
  });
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
        remove(step.id);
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
  return (
    <ItemShell
      bar={
        <Bar
          name={sample.name}
          onRun={() => {
            const [newest] = runs;
            if (newest === undefined) {
              toast(t`This workflow has no run to play yet.`);
              return;
            }
            playback.play(newest);
          }}
          status={<ConceptTabs tab={tab} />}
        />
      }
    >
      {tab === "overview" ? (
        <FlowOverview />
      ) : (
        <FlowViewport
          drawer={
            shownRun === undefined ? undefined : (
              <RunDrawer
                every={every}
                onRun={(id) => {
                  void navigate({
                    to: "/workflows/concept",
                    search: (held) => ({ ...held, run: id }),
                  });
                }}
                run={shownRun}
                runs={runs}
              />
            )
          }
          flow={flow}
          label={sample.name}
          side={
            palette && shownRun === undefined ? (
              <StepPalette
                apps={appsOf(sample)}
                look={paletteOf(lab.pal)}
                onAdd={(kind) => {
                  // After the open step where it stands on the main path, else at the end.
                  const index = tasks.findIndex((each) => each.id === selected);
                  onAdd(kind, {
                    parent: null,
                    scope: 0,
                    index: index === -1 ? tasks.length : index + 1,
                  });
                }}
                onClose={() => {
                  setPalette(false);
                }}
              />
            ) : undefined
          }
          tools={
            <CanvasTools
              commenting={commenting}
              moved={Object.keys(moved).length > 0}
              onComment={() => {
                setCommenting(!commenting);
              }}
              onPalette={() => {
                setPalette(!palette);
              }}
              onReset={() => {
                setMoved({});
              }}
              palette={palette}
            />
          }
          over={
            <>
              {tasks.length === 0 ? <EmptyCanvas /> : null}
              {floating === undefined ? null : (
                <FloatingStepPanel flow={flow} {...panelProps(floating)} />
              )}
            </>
          }
          top={
            // A docked step takes the lab's switches' room; the run looked at stays.
            docked !== undefined && runs.length === 0 ? undefined : (
              <CanvasTop
                chosen={chosen}
                collisions={collisions.length}
                docked={docked !== undefined}
                lab={lab}
                runs={runs}
              />
            )
          }
        >
          {tasks.length === 0 ? null : (
            <FlowLab
              factsOf={factsOf}
              moved={moved}
              onMove={(key, dx, dy) => {
                const was = moved[key] ?? { dx: 0, dy: 0 };
                setMoved({
                  ...moved,
                  [key]: { dx: was.dx + dx, dy: was.dy + dy },
                });
              }}
              run={shownRun}
              compact={lab.k === "compact"}
              laneLook={laneOf(lab.lane)}
              lineStyle={lineStyleOf(lab.ln)}
              startContent={sampleContent[sample.id]?.start}
              scale={flow.view.scale}
              details={sample.details}
              edges={edges}
              onCheck={setCollisions}
              onConnect={connect}
              onLengths={onLengths}
              overlay={
                <CommentPins
                  author="Sanne de Wit"
                  commenting={commenting}
                  comments={comments}
                  onChange={(next) => {
                    setComments(next);
                    setCommenting(false);
                  }}
                />
              }
              onAdd={onAdd}
              onSelect={onSelectStep}
              phases={phases}
              placement={chosen.placement}
              selected={selected}
              starts={sample.starts}
              startsIn={sample.startsIn}
              tasks={tasks}
            />
          )}
        </FlowViewport>
      )}
      {tab === "overview" || docked === undefined ? null : (
        <StepPanel {...panelProps(docked)} seat={seat} />
      )}
    </ItemShell>
  );
};

const ConceptPage = () => {
  const { tab, s, l, k, ln, pal, panel, lane, run } = Route.useSearch();
  return (
    <ConceptE
      key={s ?? "onboarding"}
      lab={{ s, l, k, ln, pal, panel, lane, run }}
      tab={tab ?? "canvas"}
    />
  );
};

export const Route = createFileRoute("/_shell/workflows/concept")({
  // The chat's bar at the canvas's foot; asked, the chat docks beside it.
  staticData: { chat: chatPresence.canvas },
  // `?v=lab` is the playground, a board of its own with no chat over it.
  beforeLoad: ({ search }) => {
    if (search.v === "lab") {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({ to: "/workflows/playground", replace: true });
    }
  },
  validateSearch: (search: Record<string, unknown>) => ({
    // `?c=` named a concept (A to E) while there were five; E is the one
    // left, so an old link's `c` is read as E and dropped.
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
    ...(typeof search.s === "string" ? { s: search.s } : {}),
    // Which way the flow reads: `down`, `rows`, or phases to the right.
    ...(typeof search.l === "string" ? { l: search.l } : {}),
    // The playground, a board of its own (`?v=lab`).
    ...(typeof search.v === "string" ? { v: search.v } : {}),
    // Compact cards, their heads only.
    ...(typeof search.k === "string" ? { k: search.k } : {}),
    // How the lines look.
    ...(typeof search.ln === "string" ? { ln: search.ln } : {}),
    // Which step palette.
    ...(typeof search.pal === "string" ? { pal: search.pal } : {}),
    // Where an opened step shows: `float`, `cards`, or docked.
    ...(typeof search.panel === "string" ? { panel: search.panel } : {}),
    // How a phase's lane looks: `box`, `rule`, or a faint band.
    ...(typeof search.lane === "string" ? { lane: search.lane } : {}),
    // A run laid over the canvas, by its id.
    ...(typeof search.run === "string" ? { run: search.run } : {}),
  }),
  component: ConceptPage,
});
