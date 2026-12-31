import { isRecord } from "@grasp-os/shared/json";

import { documentOf, listPathsOf } from "./draft-document.ts";

// What a step's fields may read where it stands, for its builders' Insert
// data: what the run started with (`args`), the settings that aren't
// sensitive (`params`), the state the workflow keeps (`state`), the
// results of the steps that ran before it (the generate step's fields one
// by one, where it names them), and inside a loop its item, inside a
// catch its failure. Each with the expression that reads it, as the
// format's check takes it (check.ts in @grasp-os/workflow-schema): a step
// sees the steps of its own list before it and of the lists around it
// before those, never one nested in an earlier step's lists, which may not
// have run; only a call, generate, decide, waitForEvent or value step has a
// result. Pure: it reads the draft's text and changes nothing.

type JsonRecord = Record<string, unknown>;

/** The steps that give a result, as the format's `resultStepTypes`. */
const resultTypes: ReadonlySet<string> = new Set([
  "call",
  "generate",
  "decide",
  "waitForEvent",
  "value",
]);

/** A name an expression reads with a dot; any other with brackets. */
const identifier = /^[A-Za-z_$][\w$]*$/u;

/** `name` of `root`, as an expression reads it: `args.email`, `args["e-mail"]`. */
const memberOf = (root: string, name: string): string =>
  identifier.test(name)
    ? `${root}.${name}`
    : `${root}[${JSON.stringify(name)}]`;

/** Where a value comes from: the run's start, its settings, its state, a step, a loop or a catch. */
export type ReadableSource =
  | { kind: "args" | "params" | "state" | "item" | "error" }
  | { kind: "step"; id: string; title: string | undefined };

/** A value a field may read where its step stands, and the expression that reads it. */
export interface Readable {
  source: ReadableSource;
  /** Its own name: a field's, a parameter's label; none for a step's whole result, an item or a failure. */
  name: string | undefined;
  /** Its kind, where the workflow says it (`string`, `number`). */
  kind: string | undefined;
  expression: string;
}

/** The kind a descriptor says, if it says one. */
const kindOf = (descriptor: unknown): string | undefined =>
  isRecord(descriptor) && typeof descriptor.kind === "string"
    ? descriptor.kind
    : undefined;

/** The fields of an object descriptor, in order: none for any other. */
const fieldsOf = (descriptor: unknown): [string, unknown][] => {
  if (!isRecord(descriptor) || descriptor.kind !== "object") {
    return [];
  }
  const { fields } = descriptor;
  return isRecord(fields) ? Object.entries(fields) : [];
};

/** The lists `step` holds, each with whether it is a loop's or a catch's. */
const listsOf = (
  step: JsonRecord
): { steps: unknown[]; item: boolean; error: boolean }[] =>
  listPathsOf(step.type).flatMap((path) => {
    const [first = "", second] = path.split("/");
    const holder = second === undefined ? step : step[first];
    const steps = isRecord(holder) ? holder[second ?? first] : undefined;
    return Array.isArray(steps)
      ? [{ steps, item: path === "do", error: path === "catch/do" }]
      : [];
  });

/** Where a step stands: the steps with a result that ran before it, and whether it is in a loop or a catch. */
interface Place {
  ran: JsonRecord[];
  item: boolean;
  error: boolean;
}

/** The place of step `id` in `steps`, entered with `around`; none where it isn't there. */
const placeOf = (
  steps: readonly unknown[],
  id: string,
  around: Place
): Place | undefined => {
  const ran = [...around.ran];
  for (const step of steps) {
    if (!isRecord(step)) {
      continue;
    }
    if (step.id === id) {
      return { ...around, ran };
    }
    for (const list of listsOf(step)) {
      const found = placeOf(list.steps, id, {
        ran,
        item: around.item || list.item,
        error: around.error || list.error,
      });
      if (found !== undefined) {
        return found;
      }
    }
    if (typeof step.type === "string" && resultTypes.has(step.type)) {
      ran.push(step);
    }
  }
  return undefined;
};

/** The names of the details a step prepares, in order; none where it prepares one value. */
export const preparedNames = (value: unknown): string[] | undefined =>
  isRecord(value) && !Object.hasOwn(value, "$expr")
    ? Object.keys(value)
    : undefined;

/** What a step that ran gives: a generate step's named fields and a prepared step's details one by one, else its whole result. */
const stepReadables = (step: JsonRecord): Readable[] => {
  const { id, title } = step;
  if (typeof id !== "string") {
    return [];
  }
  const source: ReadableSource = {
    kind: "step",
    id,
    title: typeof title === "string" && title.trim() !== "" ? title : undefined,
  };
  const prepared =
    step.type === "value" ? preparedNames(step.value) : undefined;
  if (prepared !== undefined) {
    // What each is, its value says (step-data.ts).
    return prepared.map((name) => ({
      source,
      name,
      kind: undefined,
      expression: memberOf(id, name),
    }));
  }
  const fields = step.type === "generate" ? fieldsOf(step.returns) : [];
  if (fields.length > 0) {
    return fields.map(([name, descriptor]) => ({
      source,
      name,
      kind: kindOf(descriptor),
      expression: memberOf(id, name),
    }));
  }
  return [
    {
      source,
      name: undefined,
      kind: step.type === "generate" ? kindOf(step.returns) : undefined,
      expression: id,
    },
  ];
};

/** The run's own values: what it started with, its settings that aren't sensitive, its state. */
const runReadables = (document: JsonRecord): Readable[] => {
  const args = fieldsOf(document.args).map(([name, descriptor]): Readable => ({
    source: { kind: "args" },
    name,
    kind: kindOf(descriptor),
    expression: memberOf("args", name),
  }));
  const params = Object.entries(
    isRecord(document.params) ? document.params : {}
  ).flatMap(([name, param]): Readable[] =>
    isRecord(param) && param.sensitive === false
      ? [
          {
            source: { kind: "params" },
            name: typeof param.label === "string" ? param.label : name,
            kind: kindOf(param.type),
            expression: memberOf("params", name),
          },
        ]
      : []
  );
  const state = Object.entries(
    isRecord(document.state) ? document.state : {}
  ).map(([name, descriptor]): Readable => ({
    source: { kind: "state" },
    name,
    kind: kindOf(descriptor),
    expression: memberOf("state", name),
  }));
  return [...args, ...params, ...state];
};

/** The document `source` holds, or is where it was read already; none while it doesn't read. */
export const readDocument = (
  source: string | JsonRecord
): JsonRecord | undefined => {
  try {
    return typeof source === "string" ? documentOf(source) : source;
  } catch {
    return undefined;
  }
};

/**
 * What a field of step `stepId` may read, in `source`'s workflow; with
 * `stepId` null, what the workflow's result may: every top step that
 * gives one, as it reads them all once they have run. None for a step
 * the draft doesn't hold.
 */
export const readablesAt = (
  source: string | JsonRecord,
  stepId: string | null
): Readable[] => {
  const document = readDocument(source);
  const steps = document?.steps;
  if (document === undefined || !Array.isArray(steps)) {
    return [];
  }
  const start: Place = { ran: [], item: false, error: false };
  const place =
    stepId === null
      ? {
          ...start,
          ran: steps.filter(
            (step): step is JsonRecord =>
              isRecord(step) &&
              typeof step.type === "string" &&
              resultTypes.has(step.type)
          ),
        }
      : placeOf(steps, stepId, start);
  if (place === undefined) {
    return [];
  }
  return [
    ...runReadables(document),
    ...(place.item
      ? [
          {
            source: { kind: "item" },
            name: undefined,
            kind: undefined,
            expression: "item",
          } satisfies Readable,
        ]
      : []),
    ...(place.error
      ? [
          {
            source: { kind: "error" },
            name: undefined,
            kind: "string",
            expression: "error.message",
          } satisfies Readable,
        ]
      : []),
    ...place.ran.flatMap((step) => stepReadables(step)),
  ];
};

/** A name for what `expression` reads, to keep it under in an object: its last part (`invoice.total` → `total`). */
export const keyFor = (
  expression: string,
  taken: ReadonlySet<string>
): string => {
  const last = /[.[]"?(?<name>[^."[\]]+)"?\]?$/u.exec(expression)?.groups?.name;
  const base = last ?? expression;
  let key = base;
  for (let count = 2; taken.has(key); count += 1) {
    key = `${base}${String(count)}`;
  }
  return key;
};

/** Where a field's caret stood, or what was selected in it. */
export interface Caret {
  start: number;
  end: number;
}

/**
 * `text` with `words` where the caret stood, in place of what was
 * selected; with no caret, at its end, a space before them where the
 * text doesn't end in one. With where the caret then stands.
 */
export const insertAt = (
  text: string,
  words: string,
  caret?: Caret
): { text: string; caret: number } => {
  if (caret === undefined) {
    const gap = text === "" || /\s$/u.test(text) ? "" : " ";
    const next = `${text}${gap}${words}`;
    return { text: next, caret: next.length };
  }
  const start = Math.min(Math.max(caret.start, 0), text.length);
  const end = Math.min(Math.max(caret.end, start), text.length);
  return {
    text: `${text.slice(0, start)}${words}${text.slice(end)}`,
    caret: start + words.length,
  };
};

/** `text` read as JSON, or none where it isn't. */
const parsed = (text: string): { value: unknown } | undefined => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
};

/**
 * The JSON object `text` holds (nothing for none), with what `expression`
 * reads kept under a name of its own (`{ "total": { "$expr":
 * "invoice.total" } }`), and that name; none where `text` holds anything
 * but a plain object (a list, an expression, words that aren't JSON).
 */
export const withEntry = (
  text: string,
  expression: string
): { text: string; key: string } | undefined => {
  const read = text.trim() === "" ? { value: {} } : parsed(text);
  const value = read?.value;
  if (!isRecord(value) || Object.hasOwn(value, "$expr")) {
    return undefined;
  }
  const key = keyFor(expression, new Set(Object.keys(value)));
  return {
    text: JSON.stringify({ ...value, [key]: { $expr: expression } }, null, 2),
    key,
  };
};
