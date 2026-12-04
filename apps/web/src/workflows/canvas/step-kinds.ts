import type {
  DiagramScope,
  DiagramTask,
} from "@grasp-os/shared/workflow-diagrams";
import {
  ArrowRightIcon,
  BellIcon,
  CircleAlertIcon,
  ClockIcon,
  RepeatIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
  UserSparklesIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** A kind's colour: one accent per kind of step, rationed. */
export type FlowTone =
  | "neutral"
  | "info"
  | "warning"
  | "success"
  | "destructive"
  | "lavender"
  | "mint";

// What each kind of step is called on the canvas, its mark and its one
// accent: in the words a person uses, never the format's own
// (`waitForEvent`, `forEach`). Every step kind of grasp-workflow/2 is
// here, so each can be drawn and each can be added from the canvas.

export interface StepKind {
  word: MessageDescriptor;
  /** What adding one is called, in the canvas's add menu. */
  add: MessageDescriptor;
  icon: IconData;
  tone: FlowTone;
}

export const stepKinds = {
  call: {
    word: msg({
      message: "Action",
      context: "a workflow step that calls an app",
    }),
    add: msg`Do something in an app`,
    icon: ArrowRightIcon,
    tone: "lavender",
  },
  generate: {
    word: msg({ message: "AI", context: "a workflow step a model writes" }),
    add: msg`Let AI write or decide something`,
    icon: SparklesIcon,
    tone: "mint",
  },
  // An agent: AI that reads what it is given, may use apps, and answers in
  // a set shape. Concept only: grasp-workflow/2 has no such kind; its
  // nearest is `generate` (instructions, input, returns), which uses no
  // apps (step-panel.tsx marks what is not built).
  agent: {
    word: msg({ message: "Agent", context: "a workflow step an agent does" }),
    add: msg`Let an agent handle it`,
    icon: UserSparklesIcon,
    tone: "mint",
  },
  if: {
    word: msg({
      message: "Condition",
      context: "a workflow step that branches",
    }),
    add: msg`Only go on if…`,
    icon: SplitIcon,
    tone: "warning",
  },
  decide: {
    word: msg({
      message: "Approval",
      context: "a workflow step that asks people",
    }),
    add: msg`Ask someone to approve`,
    icon: UsersIcon,
    tone: "info",
  },
  forEach: {
    word: msg({ message: "Repeat", context: "a workflow step that loops" }),
    add: msg`Repeat for each item`,
    icon: RepeatIcon,
    tone: "neutral",
  },
  waitForEvent: {
    word: msg({
      message: "Wait for",
      context: "a workflow step that waits for an event",
    }),
    add: msg`Wait for something to happen`,
    icon: BellIcon,
    tone: "neutral",
  },
  wait: {
    word: msg({ message: "Wait", context: "a workflow step that pauses" }),
    add: msg`Wait a while`,
    icon: ClockIcon,
    tone: "neutral",
  },
  try: {
    word: msg({
      message: "Try",
      context: "a workflow step that handles a failure",
    }),
    add: msg`Try, and handle a failure`,
    icon: ShieldAlertIcon,
    tone: "neutral",
  },
  raise: {
    word: msg({
      message: "Stop",
      context: "a workflow step that ends with an error",
    }),
    add: msg`Stop with a reason`,
    icon: CircleAlertIcon,
    tone: "destructive",
  },
} as const satisfies Record<string, StepKind>;

export type StepKindName = keyof typeof stepKinds;

/** The order the add menu offers them: the most used first. */
export const addOrder: readonly StepKindName[] = [
  "call",
  "generate",
  "agent",
  "if",
  "decide",
  "forEach",
  "wait",
  "waitForEvent",
  "try",
  "raise",
];

/** Whether `kind` is a step kind the canvas knows. */
export const isKindName = (kind: string): kind is StepKindName =>
  kind in stepKinds;

/** A task's kind, or Action for a kind this release doesn't know. */
export const kindOf = (task: Pick<DiagramTask, "kind">): StepKind =>
  isKindName(task.kind) ? stepKinds[task.kind] : stepKinds.call;

/** What each kind of branch's line says. */
const scopeWords: ReadonlyMap<DiagramScope["kind"], MessageDescriptor> =
  new Map([
    ["then", msg({ message: "If true", context: "a workflow branch" })],
    ["else", msg({ message: "If false", context: "a workflow branch" })],
    ["try", msg({ message: "Try", context: "a workflow branch" })],
    ["catch", msg({ message: "If it fails", context: "a workflow branch" })],
    ["each", msg({ message: "For each", context: "a workflow branch" })],
  ]);

/** What a branch's line says. */
export const scopeWordOf = (kind: DiagramScope["kind"]): MessageDescriptor =>
  scopeWords.get(kind) ??
  msg({ message: "If true", context: "a workflow branch" });
