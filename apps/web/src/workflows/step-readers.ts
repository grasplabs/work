import { goingWith } from "./choice-paths.ts";
import {
  StepEditError,
  allSteps,
  documentOf,
  own,
  ownFields,
  stepIdIn,
  stepWithId,
} from "./draft-document.ts";
import type { JsonRecord } from "./draft-document.ts";
import { expressionParserLoaded, mentions } from "./expression-reads.ts";
import type { RootRead } from "./expression-reads.ts";

// Which steps read what another step or the run's reply address gives, so
// what would break them is said before it is done; and that an edit made again
// still finds what its builder saw.

/** What `referencingSteps` and `fieldReaders` name the workflow's result by: its pointer, which no step ID can be. */
export const workflowResult = "/result";

/**
 * The steps of `document` but `skipped` with an expression that has a
 * root read `reads` takes, by ID, then `workflowResult` when the
 * workflow's result has one.
 */
export const readersWhere = (
  document: JsonRecord,
  reads: (read: RootRead) => boolean,
  skipped: ReadonlySet<JsonRecord>
): string[] => {
  const readers = allSteps(document)
    .filter((each) => !skipped.has(each) && mentions(ownFields(each), reads))
    .flatMap((each) => (typeof each.id === "string" ? [each.id] : []));
  if (mentions(own(document, "result"), reads)) {
    readers.push(workflowResult);
  }
  return readers;
};

/**
 * What reads the step `open` opens, or a step it holds, by an expression: the
 * IDs of those steps outside it, then `workflowResult` when the
 * workflow's result does. What would break if it were deleted.
 */
export const referencingSteps = (source: string, open: string): string[] => {
  const document = documentOf(source);
  const step = stepWithId(document, stepIdIn(open));
  if (step === undefined) {
    return [];
  }
  const inside = goingWith(document, step, open);
  const ids = new Set(
    inside.flatMap((each) => (typeof each.id === "string" ? [each.id] : []))
  );
  return readersWhere(document, ({ name }) => ids.has(name), new Set(inside));
};

/**
 * The steps that give the run's own reply address of event binding
 * `alias` to what they call: whose mail a wait on it hears replies to.
 */
export const replyAddressSteps = (
  document: JsonRecord,
  alias: string
): JsonRecord[] =>
  expressionParserLoaded()
    ? allSteps(document).filter(
        (step) =>
          step.type === "call" &&
          mentions(
            ownFields(step),
            ({ name, member }) => name === "inbox" && member === alias
          )
      )
    : [];

/**
 * A retry may follow an ID to a new position, but may only overwrite
 * values the builder saw. Deleting a step also deletes all its children
 * and can break readers that weren't there when the builder agreed.
 */
export const requireSameTarget = (
  original: string,
  source: string,
  target:
    | { id: string; fields?: readonly string[] }
    | { id: null; fields: readonly string[] }
): void => {
  if (original === source) {
    return;
  }
  const { id, fields } = target;
  const record = (text: string): JsonRecord => {
    const document = documentOf(text);
    if (id === null) {
      return document;
    }
    const [step, ...more] = allSteps(document).filter(
      (each) => each.id === stepIdIn(id)
    );
    if (step === undefined || more.length > 0) {
      throw new StepEditError("The step is missing or ambiguous.");
    }
    if (id === step.id) {
      return step;
    }
    // A choice's first path: those after it are no part of it.
    const { else: _else, ...path } = step;
    return path;
  };
  const before = record(original);
  const now = record(source);
  const changed =
    fields === undefined
      ? JSON.stringify(before) !== JSON.stringify(now)
      : (id === null ? fields : ["type", ...fields]).some(
          (key) =>
            JSON.stringify(own(before, key)) !== JSON.stringify(own(now, key))
        );
  if (changed) {
    throw new StepEditError("The draft changed at the edit.");
  }
  if (
    id !== null &&
    (fields === undefined ||
      fields.some(
        (key) => key === "returns" || key === "value" || key === "collect"
      ))
  ) {
    const seen = new Set(referencingSteps(original, id));
    if (referencingSteps(source, id).some((reader) => !seen.has(reader))) {
      throw new StepEditError("Another step now reads this step.");
    }
  }
};

/**
 * What reads field `field` of step `stepId`'s result by its name
 * (`ask.brief`): the IDs of those steps, then `workflowResult` when the
 * workflow's result does. What renaming or removing the field would break.
 */
export const fieldReaders = (
  source: string,
  stepId: string,
  field: string
): string[] =>
  readersWhere(
    documentOf(source),
    ({ name, member }) => name === stepId && member === field,
    new Set()
  );
