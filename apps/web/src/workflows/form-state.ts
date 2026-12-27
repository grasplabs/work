import type { ShownData } from "./insert-data.tsx";
import type { Caret } from "./readable-data.ts";
import type { Soul } from "./souls.ts";
import type { FieldOf, StepRecord } from "./step-fields.tsx";

// What the parts of a step's panel are told: the step, what is typed in it,
// and what follows it.

/** What a form's fields share: the step, what is typed, what doesn't read, and what may be read. */
export interface FormState {
  step: StepRecord;
  edits: Readonly<Record<string, string>>;
  invalid: Readonly<Record<string, string>>;
  locked: boolean;
  /** What its fields may read where the step stands. */
  data: readonly ShownData[];
  document: Record<string, unknown>;
  workflow: string | undefined;
  onEdit: (key: string, text: string) => void;
  /** Saves at once: a choice, or Enter. */
  onSave: (also?: Readonly<Record<string, string>>) => void;
  /** Saves as a field is left. */
  onLeave: () => void;
  /** Whether steps read its result. */
  isRead: boolean;
  /** Adds a branch on its answer after it, no answer in time told from a refusal where asked (`apart`); none where nothing can. */
  onBranch: ((apart: boolean) => void) | undefined;
  /** Gives no answer in time a way of its own in the branch that is there; none where it has one, or none can come. */
  onPartNoReply: (() => void) | undefined;
  /** The name of the Soul it asks, as it was drawn. */
  soul: string | undefined;
  /** That Soul takes no work now. */
  soulRefused: boolean;
  /** Asks another Soul. */
  onSoul: (soul: Soul) => void;
  /** What follows it whichever way it goes. */
  after: After;
  /** The fields that show as text, by key. */
  written: ReadonlySet<string>;
  onWritten: (key: string, written: boolean) => void;
  /** Whether a field's row opens to show it. */
  isShown: (key: string) => boolean;
  /** Keeps `item` with what the step is given, and names it in `field`. */
  onKeep: (
    field: FieldOf,
    item: ShownData,
    caret: Caret | undefined
  ) => number | undefined;
}

/** What follows a step whichever way it goes, in its panel's words. */
export interface After {
  /** The steps right after it that run whatever a result says, by name. */
  names: readonly string[];
  /** Whether steps past the branches and loops it stands in run whatever its result says. */
  goesOn: boolean;
  /** Whether a branch on the result follows already: no second one is offered. */
  branched: boolean;
  /** What reads their results outside them, by name: they stay where they are. */
  readers: readonly string[];
  /** What each answer adds, once a branch on a yes stands right after it: none till then. */
  ways: readonly { name: string; says: string }[];
  /** Whether no answer in time may be told from a refusal in the branch on a yes that follows. */
  partable: boolean;
  /** Puts them under Yes; none where nothing can. */
  onUnderYes: (() => void) | undefined;
}
