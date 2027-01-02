import type {
  DiagramTask,
  WorkflowCandidateTrace,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { sourceOf } from "@ui-sdk/core";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { useAskInChat } from "../../chat/global-chat.tsx";
import { firstPathOf } from "../choice-paths.ts";
import { scopePaths, topSteps } from "../draft-document.ts";
import type { StepListAt } from "../draft-document.ts";
import { canvasBehaviour } from "./canvas-behaviour.ts";
import { Lines, Loops, Stages, Ways } from "./canvas-drawing.tsx";
import { createHover } from "./canvas-hover.ts";
import { END_ID, START_ID, layoutOf, ruleKey } from "./canvas-layout.ts";
import type {
  Box,
  PlacedCard,
  CanvasLayout,
  InsertAt,
  LayoutOptions,
  PlacedBranch,
} from "./canvas-layout.ts";
import {
  BeyondEdges,
  Dots,
  Foot,
  Pane,
  Top,
  World,
  ROOM_ABOVE,
} from "./canvas-tools.tsx";
import { styles } from "./canvas.styles.ts";
import { thenOf } from "./drawn.ts";
import type { Adding, CanvasEditing, Drawn } from "./drawn.ts";
import {
  EdgeCard,
  EndCard,
  useStartLine,
  useStartWords,
} from "./edge-cards.tsx";
import type { FoundStep } from "./find-step.tsx";
import { useStepLine, useWayWords } from "./kind-words.ts";
import {
  DRAWER_OVER,
  DockContext,
  boxOf,
  panelIn,
  rectsOf,
  useDocked,
  useMakeRoom,
} from "./panel-place.ts";
import { ruleName } from "./path-control.tsx";
import { Adders } from "./step-adders.tsx";
import { stepAppOf } from "./step-app.tsx";
import type { StepCatalog } from "./step-app.tsx";
import { StepList } from "./step-list.tsx";
import { Mark, kindIconOf } from "./step-mark.tsx";
import { everyTask, isNamed, stepName } from "./step-words.ts";
import { testPathOf } from "./test-path.ts";
import type { TestPath } from "./test-path.ts";

// A workflow's canvas, read left to right in blocks (canvas-layout.ts):
// what starts it on a block of its own; then its steps, a few to a block,
// each on a card: its kind's mark (or the logo of the app it acts
// in), its name, and under it what it does, in the step's own words where
// the reader may know them (`summaries`). Cards stay plain: the flow
// is one green line from the start to the End, and a step's small mark has
// the colour of the group it is added from (step-tones.styles.ts). A step that branches holds
// its ways on its card, a row each with a port on the block's edge, and one
// curve joins each port to the block it goes on to. It ends at the End, at
// the far right, which every way that goes on joins; a step that always
// stops the run says so, with no line on.
//
// It opens at full size, or a little under, on the dotted ground: where the drawing runs past
// the frame, an arrow on that edge goes on, and pressing a way or a line
// goes where it leads. The canvas's tools stand on one bar in the middle of
// its foot: Undo and Redo, for its builders, then Find a step and its zoom.
// Its top holds nothing but what is happening to the draft, and its corners
// nothing: what tries the workflow, Test and Run, is in the page's own bar
// (run-control.tsx).
// A step pressed opens its panel floating over the frame's right edge, the
// canvas's whole height, the frame as wide as it was and the step's card
// brought into view clear of it; a narrow canvas has it as a sheet over its
// foot, whose tools go meanwhile, its card over it. A tool's window (Test) docks in
// the same place, and the two never stand there together. The page's way back and its
// actions float over its top (frame/canvas-bar.tsx): what it lays there
// itself stands clear of them. It pans and zooms on the UI SDK
// (canvas-behaviour.ts).
//
// Read only unless it is given `editing`, for a workflow's builders: then
// pointing at a card or a line makes the lines it joins heavier and quiets
// the rest (never the way a test's run went, which stays lit); each block that doesn't branch ends in a row that adds a step, a
// way with no steps has a `+` on its port, and each line and each gap
// between two cards a `+` while it is pointed at; each opens the picker of
// what to add (action-picker.tsx). Each card has a menu that moves,
// duplicates or deletes its step, and drags within its list.
//
// For a screen reader it is a list: the steps in the order the workflow
// reads, a step's ways as lists inside it, each named (a choice's paths as
// one list, in the order they are checked), and each step's card a button that says what it is and where it goes next. The blocks,
// the lines, the ports and the ways' rows are drawn for the eye alone.

/** The padding round the drawing's box, in canvas units. */
const ROOM = 28;

/** The longest rule sure to stand whole on one line of its control, in characters: a longer one takes two. */
const RULE_LINE = 24;

/** Every step of `tasks`, nested ones too, by its ID. */
const tasksById = (tasks: readonly DiagramTask[]): Map<string, DiagramTask> =>
  new Map(everyTask(tasks).map((task) => [task.id, task]));

/**
 * The step beside `id` in its list (the one before it, else after it),
 * else the step that holds it: where focus goes once it is deleted. Null
 * when it stood alone in the workflow's own steps.
 */
const neighbourOf = (
  list: readonly DiagramTask[],
  id: string,
  holder: string | null = null
): string | null => {
  const index = list.findIndex((task) => task.id === id);
  if (index !== -1) {
    return list[index - 1]?.id ?? list[index + 1]?.id ?? holder;
  }
  for (const task of list) {
    for (const scope of task.scopes) {
      const found = neighbourOf(scope.tasks, id, task.id);
      if (found !== null || scope.tasks.some((each) => each.id === id)) {
        return found;
      }
    }
  }
  return null;
};

/** What takes two lines for its own words: the card of a step that asks an AI or a person, and a branch's Yes with a long rule or a path no run takes, by what opens it. */
const tallOf = (
  tasks: ReadonlyMap<string, DiagramTask>,
  { summaries, covered }: Pick<Drawn, "summaries" | "covered">
): ReadonlySet<string> =>
  new Set(
    [...tasks.values()].flatMap((task) => {
      const said = summaries?.get(task.id);
      if (said === undefined) {
        return [];
      }
      if (task.kind === "if") {
        if (said.length <= RULE_LINE) {
          return [];
        }
        if (covered?.has(task.id) === true) {
          // Never a choice's first: its own ID opens it.
          return [task.id];
        }
        return isNamed(task) ? [] : [firstPathOf(task.id)];
      }
      return ["generate", "decide"].includes(task.kind) ? [task.id] : [];
    })
  );

/**
 * `diagram` laid out for the canvas, alongside the frame's ref: in a hook of
 * its own so React Compiler compiles and keeps the layout while only `chosen`
 * or `unsaved` changes, and treats it as frozen across the hooks below it.
 */
const useCanvasLayout = (
  diagram: WorkflowDiagram,
  options: LayoutOptions
): { layout: CanvasLayout; box: RefObject<HTMLElement | null> } => {
  const box = useRef<HTMLElement>(null);
  const layout = layoutOf(diagram, options);
  return { layout, box };
};

/** A place in the steps, to tell it from another. */
const placeKey = ({ step, path, index }: InsertAt): string =>
  JSON.stringify([step, path, index]);

/** Whether a step may go at a place: as the drawing has a `+` there, which it hasn't past what ends the run. */
const addable = ({
  adds,
  gaps,
  inserts,
}: CanvasLayout): ((at: InsertAt) => InsertAt | undefined) => {
  const places = new Set(
    [...adds, ...gaps, ...inserts].map(({ at }) => placeKey(at))
  );
  return (at) => (places.has(placeKey(at)) ? at : undefined);
};

/** Where each path of a choice stands in its order, by what opens it. */
const pathPlaces = ({ branches }: CanvasLayout): Drawn["paths"] => {
  const orders = new Map<string, string[]>();
  for (const { rule, step } of branches) {
    if (rule !== null) {
      orders.set(step, [...(orders.get(step) ?? []), ruleKey(rule, step)]);
    }
  }
  return new Map(
    [...orders].flatMap(([holder, keys]) =>
      keys.map((key, index) => [key, { holder, index, count: keys.length }])
    )
  );
};

/** The card of a found step in the canvas `box`. */
const cardIn = (
  box: HTMLElement | null,
  { id, task }: FoundStep
): HTMLElement | null =>
  [
    ...(box?.querySelectorAll<HTMLElement>(
      `[data-pointer="${CSS.escape(task.pointer)}"] > [data-slot="workflow-canvas-step"]`
    ) ?? []),
    // A choice's first path is on a row after its card.
  ].at(id === task.id ? 0 : -1) ?? null;

/** Every step drawn, as Find a step lists it: by its name, with the way it is on or else what it does. */
const useFoundSteps = (
  tasks: ReadonlyMap<string, DiagramTask>,
  { summaries, appOf }: Pick<Drawn, "summaries" | "appOf">
): ((layout: CanvasLayout) => FoundStep[]) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const lineOf = useStepLine();
  const onWay = (kind: string, detail: string) => t`${kind} · ${detail}`;
  return ({ cards, rules, stages }) => {
    const ways = new Map(stages.map(({ id, way }) => [id, way]));
    const found = [
      ...cards.map((card) => ({
        ...card,
        id: card.task.id,
        name: stepName(card.task),
      })),
      // A branch's Yes is no step to find beside the branch itself.
      ...rules
        .filter(({ task }) => isNamed(task))
        .map((rule) => ({
          ...rule,
          id: rule.key,
          name: ruleName(rule.task),
        })),
    ];
    return found.map(({ id, name, task, stage }) => {
      const way = ways.get(stage) ?? null;
      const holder = way === null ? undefined : tasks.get(way.step);
      const line = summaries?.get(task.id) ?? lineOf(task, appOf(task));
      return {
        task,
        id,
        name,
        icon: kindIconOf(task),
        where:
          way === null || holder === undefined
            ? line
            : onWay(wayOf(holder, way.scope), stepName(holder)),
        line,
      };
    });
  };
};

/** The card furthest along the way a finished test's run took: where that way ends. */
const furthestOn = (
  cards: readonly PlacedCard[],
  path: TestPath | undefined
): PlacedCard | undefined => {
  let far: PlacedCard | undefined;
  for (const card of cards) {
    const on = path?.steps.has(card.task.id) === true;
    if (on && (far === undefined || card.x + card.width > far.x + far.width)) {
      far = card;
    }
  }
  return far;
};

/**
 * Brings the block a test's run last came to into view, clear of the window
 * docked over the frame: where it stopped short, or where the way it took
 * ends once it finished. Once, and again if that is known only later.
 */
const useTestedView = (
  { api }: PrimitiveHandle<typeof canvasBehaviour>,
  { cards, stages }: CanvasLayout,
  trace: WorkflowCandidateTrace | undefined,
  path: TestPath | undefined
): void => {
  const last = trace?.steps.at(-1)?.task;
  const ended = trace?.status === "completed";
  const on = (
    ended ? furthestOn(cards, path) : cards.find(({ task }) => task.id === last)
  )?.stage;
  const block = stages.find(({ id }) => id === on);
  const end =
    ended || trace?.status === "failed" || trace?.status === "cancelled"
      ? `${trace.runId} ${on ?? ""}`
      : null;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (end === null || block === undefined || end === shown.current) {
      return;
    }
    shown.current = end;
    api.show(boxOf(block));
  }, [api, block, end]);
};

/**
 * `editing` for the cards, which stays the same while what they show of it
 * does: what it does is asked of the latest, so a page that draws again, as a
 * step opens, draws no card again for new functions of the same meaning.
 * `onInsert` stays the one the cards were drawn with: an app's action is
 * described by core before it is added, and its place is one of that drawing,
 * not of a later draft's.
 */
const useSteadyEditing = (
  editing: CanvasEditing | undefined
): CanvasEditing | undefined => {
  const latest = useRef(editing);
  useLayoutEffect(() => {
    latest.current = editing;
  });
  const { locked = false, members, lackOf, onInsert, trace } = editing ?? {};
  const moves = editing?.onMove !== undefined;
  const addsPaths = editing?.onAddPath !== undefined;
  const movesPaths = editing?.onMovePath !== undefined;
  if (members === undefined || lackOf === undefined || onInsert === undefined) {
    return undefined;
  }
  return {
    locked,
    members,
    lackOf,
    ...(trace === undefined ? {} : { trace }),
    onInsert,
    onDuplicate: (task) => {
      latest.current?.onDuplicate(task);
    },
    onDelete: (task) => {
      latest.current?.onDelete(task);
    },
    onMove: moves
      ? (task, beside) => {
          latest.current?.onMove?.(task, beside);
        }
      : undefined,
    onAddPath: addsPaths
      ? (id) => {
          latest.current?.onAddPath?.(id);
        }
      : undefined,
    onMovePath: movesPaths
      ? (id, from, to) => {
          latest.current?.onMovePath?.(id, from, to);
        }
      : undefined,
  };
};

/** What a `+` says it does where it stands, and a question to Grasp for a step there. */
const useInsertWords = (
  diagram: WorkflowDiagram,
  tasks: ReadonlyMap<string, DiagramTask>,
  layout: CanvasLayout
) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const ask = useAskInChat();
  /** Where `at` stands: the step it goes before or after, else the way it starts. */
  const placeAt = (at: InsertAt) => {
    const holder =
      at.step === null
        ? undefined
        : [...tasks.values()].find(({ pointer }) => pointer === at.step);
    const scope = holder?.scopes.find(
      ({ kind }) => scopePaths[kind] === at.path
    );
    const list = at.step === null ? diagram.tasks : (scope?.tasks ?? []);
    return {
      before: list[at.index],
      after: list[at.index - 1],
      way:
        holder === undefined
          ? undefined
          : wayOf(
              holder,
              layout.branches.find(
                ({ add }) => add?.step === at.step && add?.path === at.path
              )?.scope ??
                scope ??
                null
            ),
      holder,
    };
  };
  /** What a `+` at `at` says it does: where the step goes. */
  const insertWords = (at: InsertAt): string => {
    const { before, after, way } = placeAt(at);
    if (before !== undefined) {
      const name = stepName(before);
      return t`Add a step before ${name}`;
    }
    if (after !== undefined) {
      const name = stepName(after);
      return t`Add a step after ${name}`;
    }
    return way === undefined ? t`Add the first step` : t`Add a step to ${way}`;
  };
  /** Starts a question to Grasp for a step at `at`, for its builder to finish and send. */
  const askFor = (at: InsertAt) => {
    if (ask === undefined) {
      return;
    }
    const { before, after, way, holder } = placeAt(at);
    const words = insertWords(at);
    if (before !== undefined) {
      const { id } = before;
      const name = stepName(before);
      ask(t`Add a step before “${name}” (${id}) that `, words);
    } else if (after !== undefined) {
      const { id } = after;
      const name = stepName(after);
      ask(t`Add a step after “${name}” (${id}) that `, words);
    } else if (way !== undefined && holder !== undefined) {
      const { id } = holder;
      const name = stepName(holder);
      ask(t`Add a step to “${way}” of “${name}” (${id}) that `, words);
    } else {
      ask(t`Add a first step that `, words);
    }
  };
  return { insertWords, askFor: ask === undefined ? undefined : askFor };
};

/**
 * `diagram` on the canvas, named `label`. `onStep` opens a step and
 * `chosen` is the one open, whose `panel` docks over the frame, at
 * its right edge where the canvas is `DOCK_LEAST` wide, else over its foot.
 * `trigger` is what starts it, its first trigger's kind (null: by hand),
 * unset where the reader isn't told. `catalog` names the apps steps act in
 * and has their logos (none while it isn't read). `ending` says what the
 * End gives back. With `onTrigger` and `onEnd` what starts it and its
 * End open too, chosen as `START_ID` and `END_ID`. With `editing`, for its
 * builders, it offers to add a step wherever one can go and to duplicate
 * or delete each; without, it is read only.
 */
export const WorkflowCanvas = ({
  diagram,
  label,
  catalog,
  chosen,
  onStep,
  onTrigger,
  moreTriggers,
  startsBlocked,
  onEnd,
  ending,
  trigger,
  summaries,
  covered,
  deciders,
  unsaved,
  panel,
  editing,
  tools,
  toolWindow,
  notice,
  barOver = false,
  away = false,
}: {
  diagram: WorkflowDiagram;
  label: string;
  catalog: StepCatalog;
  chosen: string | null;
  /** Opens a step, by `id`: its own, or a choice's first path (`firstPathOf`). */
  onStep: (task: DiagramTask, id: string) => void;
  trigger?: TriggerKind | null;
  /** How many other triggers start it too. */
  moreTriggers?: number;
  /** Whether it is published and none of its triggers can start it. */
  startsBlocked?: boolean;
  /** What each step says of itself, by its ID (step-summaries.ts): for its builders, who may read the draft. */
  summaries?: ReadonlyMap<string, string>;
  /** The paths no run takes, whose summaries warn of it, by their step's ID (step-summaries.ts). */
  covered?: ReadonlySet<string>;
  /** Who decides each step that asks for approval, and for how long, by its ID (step-summaries.ts): under its question, where `summaries` has that. */
  deciders?: ReadonlyMap<string, string>;
  /** What holds something typed that isn't saved, its panel closed: steps by their ID, `START_ID` and `END_ID`. */
  unsaved?: readonly string[];
  /** The open step's panel, and how it closes: Escape in it or on its step, or its own close. */
  panel?: { content: ReactNode; onClose: () => void };
  /** Opens what starts it. */
  onTrigger?: () => void;
  /** Opens what it gives back, at its End. */
  onEnd?: () => void;
  /** What the End says it gives back. */
  ending?: string;
  /** For its builders: what adding, duplicating and deleting a step do. */
  editing?: CanvasEditing;
  /** Its builders' tools, first on the bar at its foot: Undo and Redo. */
  tools?: ReactNode;
  /** A tool's window, docked in the open step's place (`useCanvasDock`): Test's. */
  toolWindow?: ReactNode;
  /** A word over its top, in the middle: what is happening to the draft. */
  notice?: ReactNode;
  /** Whether the page's own bar floats over its top: an open step's panel then stands under it. */
  barOver?: boolean;
  /** Whether another view of the page shows in its place. */
  away?: boolean;
}) => {
  const { t } = useLingui();
  const help = useId();
  const startOf = useStartWords();
  const lineOf = useStartLine();
  const starts = startOf(trigger);
  const startTitle = lineOf(starts.title, moreTriggers, startsBlocked);
  // oxlint-disable-next-line react/hook-use-state -- one store for the canvas's life, never set
  const [hover] = useState(createHover);
  // Worked out here, not in a hook of its own, so the compiler keeps it
  // while the drawing and the language are the same.
  const tasks = tasksById(diagram.tasks);
  const again = (id: string) =>
    tasks.get(id)?.kind === "repeat" ? t`Next turn` : t`Next item`;
  const ways = thenOf(
    diagram.tasks,
    t`Ends the workflow`,
    (task) => t`Then ${task}`,
    again
  );
  // What is asked of an AI or a person takes a sentence, and a rule may.
  // Before the next hook: across one, the compiler keeps neither, and every
  // render would lay the drawing out anew.
  const tall = tallOf(tasks, { summaries, covered });
  const { layout, box: canvasBox } = useCanvasLayout(diagram, {
    adding: editing !== undefined,
    pathing: editing?.onAddPath !== undefined,
    tall,
  });
  const path = testPathOf(layout, editing?.trace);
  const cards = new Map(layout.cards.map((card) => [card.task.id, card]));
  const rules = new Map(layout.rules.map((rule) => [rule.key, rule]));
  const rects = rectsOf(layout, onTrigger !== undefined, onEnd !== undefined);
  // A step deleted from its row's menu: where focus goes once it is gone.
  const refocus = useRef<{ gone: string; to: string | null } | null>(null);
  const handle = usePrimitive(canvasBehaviour, {
    rects,
    bounds: {
      left: layout.bounds.left - ROOM,
      top: layout.bounds.top,
      right: layout.bounds.right + ROOM,
      bottom: layout.bounds.bottom + ROOM,
    },
    roomAbove: ROOM_ABOVE,
    dockWidth: DRAWER_OVER,
    chosen,
    unsaved,
    onOpen: (id: string) => {
      if (id === START_ID) {
        onTrigger?.();
        return;
      }
      if (id === END_ID) {
        onEnd?.();
        return;
      }
      const card = cards.get(id) ?? rules.get(id);
      if (card !== undefined) {
        // Only a named path opens apart from its step.
        onStep(card.task, isNamed(card.task) ? id : card.task.id);
      }
    },
    zoomWords: (zoom: number) => {
      const percent = Math.round(zoom * 100);
      return t`Zoom ${percent}%`;
    },
  });
  const branches = new Map<string, PlacedBranch[]>();
  for (const branch of layout.branches) {
    branches.set(branch.step, [...(branches.get(branch.step) ?? []), branch]);
  }
  const siblings: Drawn["siblings"] = new Map();
  const mayAdd = addable(layout);
  const collect = (list: DiagramTask[], owner: StepListAt) => {
    for (const [index, task] of list.entries()) {
      siblings.set(task.id, {
        before: list[index - 1],
        after: list[index + 1],
        addBefore: mayAdd({ ...owner, index }),
        addAfter: mayAdd({ ...owner, index: index + 1 }),
      });
      for (const { kind, tasks: inner } of task.scopes) {
        collect(inner, { step: task.pointer, path: scopePaths[kind] });
      }
    }
  };
  collect(diagram.tasks, topSteps);
  const { insertWords, askFor } = useInsertWords(diagram, tasks, layout);
  const changes = useSteadyEditing(editing);
  const adding: Adding | undefined =
    changes === undefined
      ? undefined
      : {
          ...changes,
          askFor,
          catalog,
        };
  const drawn: Drawn = {
    siblings,
    cards,
    rules,
    ways,
    appOf: (task) => stepAppOf(task.app, catalog),
    summaries,
    covered,
    deciders,
    groups: new Map(layout.groups.map(({ step, height }) => [step, height])),
    adds: new Map(layout.adds.map((add) => [add.after, add])),
    addPaths: new Map(layout.addPaths.map((add) => [add.step, add])),
    paths: pathPlaces(layout),
    branches,
    editing:
      adding === undefined
        ? undefined
        : {
            ...adding,
            onDelete: (task) => {
              refocus.current = {
                gone: task.id,
                to: neighbourOf(diagram.tasks, task.id),
              };
              adding.onDelete(task);
            },
          },
    path,
    hover,
  };
  const startable = onTrigger !== undefined;
  // A new drawing: nothing on it is pointed at yet, though a step being
  // carried still is, as when the move before it lands; and a step deleted
  // from its menu hands focus to the one beside it, or what starts it.
  useEffect(() => {
    const carried = hover.get()?.carried;
    hover.set(
      carried !== undefined && tasksById(diagram.tasks).has(carried)
        ? { carried }
        : null
    );
    const held = refocus.current;
    refocus.current = null;
    if (held === null) {
      return;
    }
    const ids = new Set(tasksById(diagram.tasks).keys());
    if (ids.has(held.gone)) {
      // Not deleted: asked first, or refused.
      return;
    }
    const to = held.to !== null && ids.has(held.to) ? held.to : undefined;
    if (to !== undefined) {
      handle.api.roving.focus(to);
    } else if (startable) {
      handle.api.roving.focus(START_ID);
    }
  }, [diagram, hover, handle, startable, refocus]);
  useTestedView(handle, layout, editing?.trace, path);
  const foundIn = useFoundSteps(tasks, drawn);
  /** What `id` names, as a line does: a block, a loop's end, or the End. */
  const blockOf = (id: string): Box =>
    [layout.start, ...layout.stages, ...layout.loops].find(
      (box) => box.id === id
    ) ??
    layout.end ??
    layout.start;
  const show = (box: Box) => handle.api.show(boxOf(box));
  // The open step's panel docks by it, not modal: Escape closes it only when
  // pressed in the panel or on the open step's row, and only once nothing
  // in there has taken the key. Anywhere else, Escape stays the page's.
  const panelBox = useRef<HTMLDivElement>(null);
  // Where the open step's panel, or a tool's window, docks.
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const stepOpen = panel !== undefined;
  const docked = useDocked(canvasBox, away);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { target } = event;
    if (
      panel === undefined ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      !(target instanceof HTMLElement)
    ) {
      return;
    }
    const onOpenStep =
      target.dataset.slot === "workflow-canvas-step" &&
      target.getAttribute("aria-pressed") === "true";
    if (onOpenStep || panelBox.current?.contains(target) === true) {
      event.preventDefault();
      panel.onClose();
    }
  };
  // Once its panel closes, focus goes back to the step it was opened from;
  // when that step is gone (Grasp took it out), to the first step left, or
  // the frame. Only focus that went with the panel or its step: never
  // pulled from elsewhere, as Fit, which closed it, or the chat beside it
  // while the person types.
  const opened = useRef<string | null>(null);
  useMakeRoom(
    handle,
    panel === undefined ? null : chosen,
    rects,
    canvasBox,
    panelBox
  );
  useEffect(() => {
    if (chosen !== null) {
      opened.current = chosen;
      return;
    }
    const last = opened.current;
    opened.current = null;
    const at = document.activeElement;
    if (last === null || (at !== null && at !== document.body)) {
      return;
    }
    if (rects.has(last)) {
      handle.api.roving.focus(last);
      return;
    }
    handle.api.focusFirst();
  }, [chosen, handle, rects, opened]);
  const frame = usePart(
    handle,
    "root",
    {},
    {
      // With no step to take focus, the frame takes it, for the zoom keys.
      ...(diagram.tasks.length === 0 ? { tabIndex: 0 } : {}),
      ...stylex.props(styles.frame),
      children: (
        <>
          <Dots />
          <Pane>
            <World>
              <Stages stages={layout.stages} tasks={tasks} />
              <Ways
                chosen={chosen}
                editing={editing !== undefined}
                layout={layout}
                path={path}
                onOpen={(task) => {
                  onStep(task, task.id);
                }}
                onShow={(box) => {
                  show(box);
                }}
                tasks={tasks}
              />
              <Loops again={again} loops={layout.loops} />
              <Lines
                hover={editing === undefined ? undefined : hover}
                layout={layout}
                onGo={({ from, to }) => {
                  // Where it leads, or back where it comes from.
                  if (!show(blockOf(to))) {
                    show(blockOf(from));
                  }
                }}
                path={path}
              />
              <EdgeCard
                box={layout.start}
                chosen={chosen === START_ID}
                id={START_ID}
                label={t`What starts it: ${startTitle}`}
                // Its panel says more; nothing where this reader isn't told how.
                line={trigger === undefined ? undefined : startTitle}
                mark={
                  <Mark hint={starts.hint} icon={starts.icon} tone="start" />
                }
                pressable={startable}
                title={t({
                  message: "Start",
                  context: "where a workflow's run starts",
                })}
                unsaved={unsaved}
              />
              <EndCard
                chosen={chosen === END_ID}
                ending={ending}
                layout={layout}
                path={path}
                pressable={onEnd !== undefined}
                unsaved={unsaved}
              />
              <StepList
                drawn={drawn}
                label={t({
                  message: "Steps",
                  context: "a workflow's steps, drawn as a flow",
                })}
                tasks={diagram.tasks}
              />
              {adding === undefined ? null : (
                <Adders
                  adding={adding}
                  blank={diagram.tasks.length === 0}
                  hover={hover}
                  layout={layout}
                  wordsOf={insertWords}
                />
              )}
            </World>
          </Pane>
        </>
      ),
    },
    "div"
  );
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- its steps and panel take the keys; Escape bubbles here
    <section
      aria-describedby={help}
      aria-label={label}
      onKeyDown={onKeyDown}
      onPointerMove={() => {
        // No pointer moves while a step is carried: one carried still was
        // let go of after its card was drawn anew, which hears no end.
        if (hover.get()?.carried !== undefined) {
          hover.set(null);
        }
      }}
      ref={canvasBox}
      {...stylex.props(styles.canvas, stylex.defaultMarker())}
    >
      <p id={help} {...stylex.props(visuallyHidden)}>
        {t`Each step is a button: the arrow keys go to the nearest step that way, and Enter opens it. Plus and minus zoom, 0 goes back to full size. Drag the ground or scroll to move around.`}
      </p>
      {frame}
      {/* Right after the steps, so Tab reaches it before the bar at its foot. */}
      <div
        data-canvas-dock=""
        ref={setDock}
        {...stylex.props(styles.dock, barOver && styles.dockUnder)}
      >
        {panel === undefined ? null : (
          <div ref={panelBox} {...stylex.props(styles.stepPanel)}>
            {panel.content}
          </div>
        )}
      </div>
      <BeyondEdges canvas={handle} docked={docked} stepOpen={stepOpen} />
      <DockContext value={{ dock, docked, stepOpen, hold: handle.api.hold }}>
        {toolWindow}
      </DockContext>
      <Top notice={notice} />
      {/* The whole drawing, nothing over it: the open step closes, as by its own Close. */}
      <Foot
        canvas={handle}
        docked={docked}
        find={{
          steps: foundIn(layout),
          onStep,
          focusOn: (found) =>
            // As pressing its card does: on into its panel from the keyboard.
            sourceOf() === "keyboard"
              ? panelIn(panelBox.current)
              : cardIn(canvasBox.current, found),
        }}
        onFit={panel?.onClose}
        stepOpen={stepOpen}
        tools={tools}
      />
    </section>
  );
};
