import type {
  DiagramTask,
  WorkflowCandidateTrace,
} from "@grasp-os/shared/workflow-diagrams";

import type { CallableMember } from "../insert-action.ts";
import type { ActionChoice } from "../step-bindings.ts";
import type { LackOf } from "./action-picker.tsx";
import type { HoverStore } from "./canvas-hover.ts";
import { endsRun } from "./canvas-layout.ts";
import type {
  InsertAt,
  PlacedAdd,
  PlacedBranch,
  PlacedCard,
  PlacedGroup,
  PlacedRule,
} from "./canvas-layout.ts";
import type { StepAppOf, StepCatalog } from "./step-app.tsx";
import { stepName } from "./step-words.ts";
import type { TestPath } from "./test-path.ts";

// What the parts of a workflow's canvas are told: the workflow as it is
// drawn, what a builder does on it, and what is being added.

/**
 * What a builder does on the canvas: adds a step where a `+` was
 * pressed (`onInsert`), duplicates or deletes one from its card's menu.
 * While `locked` (the draft is being changed elsewhere, or saved), nothing
 * does but a move by hand.
 */
export interface CanvasEditing {
  locked: boolean;
  /** What the workflow may call, for the picker's connected apps. */
  members: readonly CallableMember[];
  /** What the workflow lacks for a step of a kind to pass: the picker says so. */
  lackOf: LackOf;
  onInsert: (at: InsertAt, choice: ActionChoice) => void;
  onDuplicate: (task: DiagramTask) => void;
  onDelete: (task: DiagramTask) => void;
  /** Moves a step to where another of its list is: there while `locked` too, where a move may wait its turn; none while no step may move. */
  onMove?: ((task: DiagramTask, beside: DiagramTask) => void) | undefined;
  /** Adds a path to step `id`, which goes by a rule: before the way none of its paths leads to. */
  onAddPath?: ((id: string) => void) | undefined;
  /** Moves a path of choice `id` from its place in order to another, each from 0. */
  onMovePath?: ((id: string, from: number, to: number) => void) | undefined;
  /** The test's run of the draft as it is drawn, whose way shows on it. */
  trace?: WorkflowCandidateTrace;
}

/** What the reading order needs of each step: where it goes next, in words. */
type ThenOf = ReadonlyMap<string, string>;

/**
 * Each step's way on, in words, in reading order, of `tasks` and the
 * steps in them, into `ways`: the step after it in its list (`then` its
 * name), else what follows the step that holds the list (`after`; the next
 * item, `again`, in a loop), else the end; none for a step that ends the run
 * (its hint says so) or stands past one, as the canvas draws no line on from
 * it (`endsRun`).
 */
export const thenOf = (
  tasks: readonly DiagramTask[],
  after: string | undefined,
  then: (task: string) => string,
  again: (id: string) => string,
  ways = new Map<string, string>()
): ThenOf => {
  const end = tasks.findIndex(endsRun);
  for (const [index, current] of tasks.entries()) {
    const following = tasks[index + 1];
    const next = following === undefined ? after : then(stepName(following));
    const on = end !== -1 && index >= end ? undefined : next;
    if (on !== undefined) {
      ways.set(current.id, on);
    }
    for (const { kind, tasks: inner } of current.scopes) {
      thenOf(
        inner,
        kind === "each" ? again(current.id) : on,
        then,
        again,
        ways
      );
    }
  }
  return ways;
};

/** Where a path of a choice stands among those of `holder`, from 0, of `count`. */
export interface PathPlace {
  holder: string;
  index: number;
  count: number;
}

/** What the drawing needs to draw a step. */
export interface Drawn {
  siblings: Map<
    string,
    {
      before: DiagramTask | undefined;
      after: DiagramTask | undefined;
      /** Where a step goes right before it and right after it, where one may. */
      addBefore: InsertAt | undefined;
      addAfter: InsertAt | undefined;
    }
  >;
  cards: ReadonlyMap<string, PlacedCard>;
  /** The rules on the rows of their ways, by what opens them. */
  rules: ReadonlyMap<string, PlacedRule>;
  /** Where each of those stands in its choice's order. */
  paths: ReadonlyMap<string, PathPlace>;
  ways: ThenOf;
  appOf: StepAppOf;
  /** What each step says of itself, by its ID, where the reader may know it. */
  summaries: ReadonlyMap<string, string> | undefined;
  /** The paths no run takes, by their step's ID: what they say is a warning. */
  covered: ReadonlySet<string> | undefined;
  /** Who decides each step that asks for approval, by its ID, where the draft says. */
  deciders: ReadonlyMap<string, string> | undefined;
  /** How tall the card stands of each step that holds its ways too, by its ID. */
  groups: ReadonlyMap<string, number>;
  /** The rows that add a step after each step, by its ID. */
  adds: ReadonlyMap<string, PlacedAdd>;
  /** The rows that add a path, by the step they add it to. */
  addPaths: ReadonlyMap<string, PlacedGroup>;
  /** Each branching step's ways, by its ID. */
  branches: ReadonlyMap<string, PlacedBranch[]>;
  editing: Adding | undefined;
  /** What a test's run of it did, if one ran. */
  path: TestPath | undefined;
  hover: HoverStore;
}

/** What a builder does, and how Grasp is asked for a step at a place; none where its chat isn't there. */
export interface Adding extends CanvasEditing {
  /** The apps' names and logos, for the actions it lists. */
  catalog: StepCatalog;
  askFor: ((at: InsertAt) => void) | undefined;
}
