import { isRecord } from "@grasp-os/shared/json";
import { formatLimits } from "@grasp-os/workflow-schema/format";

import { numbered, recordName } from "./canvas/step-words.ts";
import { goingWith, isLaterRule } from "./choice-paths.ts";
import {
  StepEditError,
  allSteps,
  documentOf,
  isStepId,
  listAt,
  listPointerOf,
  listsIn,
  newStepId,
  own,
  ownFields,
  pointerOf,
  sourceOf,
  stepAt,
  stepIdIn,
  stepIdsOf,
  stepRecordAt,
  stepWithId,
  stepsIn,
  withExpressions,
} from "./draft-document.ts";
import type {
  InsertAt,
  Inserted,
  JsonRecord,
  NewStep,
  StepListAt,
} from "./draft-document.ts";
import { errorCodesOf, freshCodes } from "./error-codes.ts";
import { mentions, renamedIn } from "./expression-reads.ts";
import { dropLastUses } from "./step-bindings.ts";

// Edits a builder makes on the canvas to a draft's workflow/1 text:
// a step inserted into a list of steps, changed, duplicated or deleted.
// Pure: each takes the draft's text and answers the next text, which the
// draft saves as its next revision (`workflowResources.edit`), checked like
// any edit, so a step still to be filled in is saved with its problems.

/** The ID base of a new step of `type`: never a reserved word. */
const baseOf = (step: NewStep): string => {
  switch (step.type) {
    case "if": {
      return "branch";
    }
    case "try": {
      return "attempt";
    }
    case "forEach": {
      return "loop";
    }
    case "generate": {
      return "askAi";
    }
    case "decide": {
      return "approval";
    }
    case "raise": {
      return "stop";
    }
    case "end": {
      return "finish";
    }
    case "value": {
      return "prepareData";
    }
    case "call": {
      let name = "call";
      if (typeof step.action === "string") {
        name = step.action;
      } else if (typeof step.function === "string") {
        name = step.function;
      }
      return name.split(".").at(-1) ?? "call";
    }
    default: {
      return step.type;
    }
  }
};

/**
 * `source` with `step` inserted at `target` (at the list's end when the
 * index is past it), given a fresh ID unless it has one no step has.
 */
export const insertStep = (
  source: string,
  target: InsertAt,
  step: NewStep
): Inserted => {
  const document = documentOf(source);
  const list = listAt(document, target);
  const taken = stepIdsOf(document);
  const id =
    step.id !== undefined && isStepId(step.id) && !taken.has(step.id)
      ? step.id
      : newStepId(baseOf(step), taken);
  const { id: _id, ...fields } = step;
  const index = Math.max(0, Math.min(target.index, list.length));
  list.splice(index, 0, { id, ...fields });
  return {
    source: sourceOf(document),
    id,
    pointer: `${listPointerOf(target)}/${index}`,
  };
};

/**
 * `source` without the step at `pointer`, the steps it holds, and what was
 * declared for them alone (`dropLastUses`). A later rule of a choice goes with
 * its own path: the paths after it take its place.
 */
export const deleteStep = (source: string, pointer: string): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointer);
  const removed = goingWith(document, step);
  const stays: unknown = isLaterRule(document, step.id)
    ? own(step, "else")
    : undefined;
  list.splice(
    index,
    1,
    ...(Array.isArray(stays) ? stays.filter((each) => isRecord(each)) : [])
  );
  dropLastUses(document, removed);
  return sourceOf(document);
};

/**
 * `source` with the step at `pointer` changed: each field of `fields` set,
 * or removed where it is undefined. Its ID stays, whatever `fields` say.
 */
export const updateStep = (
  source: string,
  pointer: string,
  fields: Readonly<Record<string, unknown>>
): string => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointer);
  const next: JsonRecord = { ...step };
  for (const [key, value] of Object.entries(fields)) {
    if (key === "id") {
      continue;
    }
    if (value === undefined) {
      Reflect.deleteProperty(next, key);
    } else {
      next[key] = value;
    }
  }
  // The ID leads, as it did, and stays the step's own.
  list[index] = { ...next, id: step.id };
  return sourceOf(document);
};

/**
 * `source` with a copy of the step at `pointer` right after it: every
 * step of the copy given a fresh ID, and the copy's own expressions read
 * its own steps by their new IDs; a step of it that stops the run, a label
 * of its own (`freshCodes`); and each that has a title, the next of that name
 * no step has, so the two are told apart wherever they are moved.
 */
export const duplicateStep = (source: string, pointer: string): Inserted => {
  const document = documentOf(source);
  const { list, index, step } = stepAt(document, pointer);
  const copy = structuredClone(step);
  const taken = stepIdsOf(document);
  const renamed = new Map<string, string>();
  for (const each of stepsIn([copy])) {
    if (typeof each.id === "string") {
      const id = newStepId(each.id, taken);
      taken.add(id);
      renamed.set(each.id, id);
    }
  }
  const names = new Set(allSteps(document).map(recordName));
  for (const each of stepsIn([copy])) {
    const { title } = each;
    if (typeof title === "string" && title.trim() !== "") {
      // A copy of "Review 2" is "Review 3", where "Review" is a step's name.
      const stem = title.replace(/ \d+$/u, "");
      const name = numbered(
        // Room for the number, however long a title is.
        (names.has(stem) ? stem : title).slice(0, formatLimits.titleLength - 5),
        names
      );
      names.add(name);
      each.title = name;
    }
  }
  const renameIds = (value: unknown): unknown => {
    if (!isRecord(value)) {
      return value;
    }
    const lists = listsIn(value);
    for (const inner of lists) {
      for (const [position, each] of inner.entries()) {
        inner[position] = renameIds(each);
      }
    }
    const id = typeof value.id === "string" ? renamed.get(value.id) : undefined;
    return id === undefined ? value : { ...value, id };
  };
  freshCodes(copy, errorCodesOf(document));
  const fresh = withExpressions(renameIds(copy), (expression) =>
    renamedIn(expression, renamed)
  );
  list.splice(index + 1, 0, fresh);
  const parent = pointer.slice(0, pointer.lastIndexOf("/"));
  return {
    source: sourceOf(document),
    id: renamed.get(String(step.id)) ?? String(step.id),
    pointer: `${parent}/${index + 1}`,
  };
};

/**
 * `source` with each of its top-level keys in `fields` set, or removed
 * where it is undefined: the workflow's `result` and `returns`, which go
 * together. Every other key stays, in its order.
 */
export const updateTop = (
  source: string,
  fields: Readonly<Partial<Record<"args" | "result" | "returns", unknown>>>
): string => {
  const document = documentOf(source);
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) {
      Reflect.deleteProperty(document, key);
    } else {
      document[key] = value;
    }
  }
  return sourceOf(document);
};

/** `open` and the IDs of the other steps that go as what it opens is deleted; none once that is gone. */
export const stepIdsWithin = (source: string, open: string): string[] => {
  const document = documentOf(source);
  const step = stepWithId(document, stepIdIn(open));
  return step === undefined
    ? []
    : [
        open,
        ...goingWith(document, step, open).flatMap((each) =>
          typeof each.id === "string" && each.id !== step.id ? [each.id] : []
        ),
      ];
};

/**
 * Where an insert goes, by the IDs of the steps around it rather than an
 * index: the step that holds its list (null for the workflow's own), the
 * list's path, and the step it goes before or, at the list's end, after.
 * Made again on a draft that moved, it lands beside the same step.
 */
export interface InsertAnchor {
  readonly held: string | null;
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** `place` in `source`, anchored on its neighbours' IDs; undefined where no step holds its list. */
export const anchorOf = (
  source: string,
  place: InsertAt
): InsertAnchor | undefined => {
  const idAt = (pointer: string): string | null => {
    const id = stepRecordAt(source, pointer)?.id;
    return typeof id === "string" ? id : null;
  };
  const held = place.step === null ? null : idAt(place.step);
  if (place.step !== null && held === null) {
    return undefined;
  }
  const list = listPointerOf(place);
  return {
    held,
    path: place.path,
    before: idAt(`${list}/${place.index}`),
    after: place.index > 0 ? idAt(`${list}/${place.index - 1}`) : null,
  };
};

/**
 * The place `anchor` names in `source`, wherever its steps now stand:
 * before its step, else after the other, else the list's start. Refused
 * when the list's step is gone, or both neighbours left its list.
 */
export const insertAtOf = (source: string, anchor: InsertAnchor): InsertAt => {
  const list: StepListAt = {
    step: anchor.held === null ? null : pointerOf(source, anchor.held),
    path: anchor.path,
  };
  const indexOf = (id: string | null): number | undefined => {
    if (id === null) {
      return undefined;
    }
    const pointer = stepIdsOf(documentOf(source)).has(id)
      ? pointerOf(source, id)
      : "";
    const slash = pointer.lastIndexOf("/");
    return pointer.slice(0, slash) === listPointerOf(list)
      ? Number(pointer.slice(slash + 1))
      : undefined;
  };
  if (anchor.before === null && anchor.after === null) {
    return { ...list, index: 0 };
  }
  const before = indexOf(anchor.before);
  if (before !== undefined) {
    return { ...list, index: before };
  }
  const after = indexOf(anchor.after);
  if (after !== undefined) {
    return { ...list, index: after + 1 };
  }
  throw new StepEditError("The steps around the new one moved.");
};

/** The side of another step a moved one goes to, right beside it. */
export type MoveSide = "before" | "after";

/** Where a step moves from and to in their one list; refused where they are no longer in one. */
const movedIn = (
  document: JsonRecord,
  id: string,
  beside: string,
  side?: MoveSide
) => {
  const source = sourceOf(document);
  const from = stepAt(document, pointerOf(source, id));
  const to = stepAt(document, pointerOf(source, beside));
  if (from.list !== to.list) {
    throw new StepEditError("The steps have moved to separate branches.");
  }
  const earlier = to.index < from.index;
  const usual: MoveSide = earlier ? "before" : "after";
  // Its place once it is out of the list, which moves up those after it.
  const index =
    (earlier ? to.index : to.index - 1) + ((side ?? usual) === "after" ? 1 : 0);
  return { from, to: { ...to, index }, side: usual };
};

/** The side of `beside` that step `id` goes to when it takes its place in `source`: past it, from where it stands. */
export const sideOf = (source: string, id: string, beside: string): MoveSide =>
  movedIn(documentOf(source), id, beside).side;

/** A step that reads another's result, by their IDs: it runs after it. */
export interface RunsAfter {
  readonly reader: string;
  readonly read: string;
}

/**
 * What keeps step `id` from moving to where `beside` is: of the steps it
 * would pass, one it reads, or that reads it, themselves or by a step they
 * hold. What a step in a branch, a loop or a try gives is read in there
 * alone (the check's `workflow.unreadable`), so none outside reads it. Every
 * other move only changes the order they run in.
 */
export const keptInOrder = (
  source: string,
  id: string,
  beside: string,
  side?: MoveSide
): RunsAfter | undefined => {
  const { from, to } = movedIn(documentOf(source), id, beside, side);
  const earlier = to.index < from.index;
  const passed = from.list
    .slice(
      Math.min(from.index + 1, to.index),
      Math.max(from.index, to.index + 1)
    )
    .filter((step) => isRecord(step));
  for (const step of passed) {
    const [first, then] = earlier ? [step, from.step] : [from.step, step];
    const reader = stepsIn([then]).find((each) =>
      mentions(ownFields(each), ({ name }) => name === first.id)
    );
    if (reader !== undefined) {
      return { reader: String(reader.id), read: String(first.id) };
    }
  }
  return undefined;
};

/** Move a whole step, including its branches, inside its own list, to the place of `beside` or right on the given `side` of it; refused where it would run before what it reads (`keptInOrder`). */
export const moveStep = (
  source: string,
  id: string,
  beside: string,
  side?: MoveSide
): string => {
  if (keptInOrder(source, id, beside, side) !== undefined) {
    throw new StepEditError("A step would run before one it reads.");
  }
  const document = documentOf(source);
  const { from, to } = movedIn(document, id, beside, side);
  if (to.index === from.index) {
    return source;
  }
  from.list.splice(from.index, 1);
  from.list.splice(to.index, 0, from.step);
  return sourceOf(document);
};
