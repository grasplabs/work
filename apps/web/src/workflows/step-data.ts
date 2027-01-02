import { canonicalText, isRecord } from "@grasp-os/shared/json";
import { loopRoot, stepHasResult } from "@grasp-os/workflow-schema/format";

import { calculationIn } from "./calculations.ts";
import { namesApart, recordName } from "./canvas/step-words.ts";
import { stepAncestors, stepRecordsOf, stepWithId } from "./draft-document.ts";
import { expressionShape, templateReads } from "./expression-reads.ts";
import { readablesAt, readDocument, stepReadables } from "./readable-data.ts";
import type { Readable, ReadableSource } from "./readable-data.ts";
import { shapeOfSchema } from "./sample-values.ts";
import type { SampleShape } from "./sample-values.ts";
import { emailReplyContract } from "./step-bindings.ts";
import { noneCalled } from "./test-calls.ts";
import type { Called } from "./test-calls.ts";

// The data a step's controls offer where it stands: what readable-data.ts
// lists, with what a control needs to write a read that passes core's typed
// check. A person's answer and an event wait each result in one of two
// shapes (`{ timedOut: true }`, or the answer), so nothing of the answer may
// be read before `timedOut` is; a step its own condition may skip is null.
// Each item says so once, here, in its expression, and `also` lists the
// other ways a draft Grasp wrote may read the same, so a control shows those
// as the same data. What an app's action or an App's function answers is
// what core says it does (`Called`), detail by detail; until that is known,
// or where it says nothing, only its whole result is there. Pure: it reads
// the draft's text and changes nothing.

type JsonRecord = Record<string, unknown>;

/** Where an item comes from: a readable's source, or an address of the run's own. */
export type StepDataSource = ReadableSource | { kind: "inbox"; alias: string };

/** Data the page has words for, as its own name says nothing to a person. */
export type KnownData =
  | "approved"
  | "comment"
  | "unanswered"
  | "decision"
  | "arrival"
  | "replyText"
  | "replySubject"
  | "replyFrom"
  | "eventData"
  | "replyAddress"
  /** The one value a step prepares. */
  | "value";

/** Data a control may put in a value, compare in a rule, or both. */
export interface StepData extends Omit<Readable, "source"> {
  source: StepDataSource;
  known?: KnownData;
  /** Other expressions that read the same. */
  also: readonly string[];
  /**
   * Those of `also` that never fail where `expression` doesn't, so a rule may
   * ask of them too: the rest read past what may be missing unguarded, which
   * only what is asked before them makes safe.
   */
  safe?: readonly string[];
  /** What it is, as the format's descriptor, where the workflow says it. */
  type: JsonRecord | undefined;
  /** It may be missing (`undefined` or `null`) as the step reads it. */
  maybe: boolean;
  /** For a guarded step's field, whether it may be missing even when the step runs. */
  maybeWhenRun?: boolean;
  /** Only a value, or only what a rule asks about; both where it isn't said. */
  only?: "value" | "rule";
  /** Its details or items may hold more than `type` says. */
  loose?: true;
}

export const kindIn = (type: unknown): string | undefined =>
  isRecord(type) && typeof type.kind === "string" ? type.kind : undefined;

export const fieldsIn = (type: unknown): JsonRecord =>
  isRecord(type) && type.kind === "object" && isRecord(type.fields)
    ? type.fields
    : {};

/** Whether a value of `type` may be missing where it is read. */
export const mayMiss = (type: unknown): boolean =>
  isRecord(type) &&
  (type.nullable === true ||
    (type.optional === true && !Object.hasOwn(type, "default")));

const known = (
  source: StepDataSource,
  name: KnownData,
  expression: string,
  also: readonly string[],
  type: JsonRecord | undefined,
  rest: Partial<StepData> = {}
): StepData => ({
  source,
  name: undefined,
  known: name,
  kind: kindIn(type),
  expression,
  also,
  type,
  maybe: mayMiss(type),
  ...rest,
});

const text = { kind: "string" };
const maybeText = { kind: "string", nullable: true };

/** What a person's answer gives: whether it was yes, that none came, and their comment. */
const decisionData = (source: ReadableSource, id: string): StepData[] => {
  // A step its own condition skips is null: read it with `?.` first.
  const answered = `${id}.timedOut === false`;
  return [
    known(source, "decision", id, [], undefined, {
      kind: "decision",
      only: "rule",
    }),
    known(
      source,
      "approved",
      `${answered} && ${id}.approved`,
      [`!${id}.timedOut && ${id}.approved`, `${id}.approved`],
      { kind: "boolean" },
      { only: "value" }
    ),
    known(
      source,
      "comment",
      `${answered} ? ${id}.payload?.comment : null`,
      [`${id}.payload?.comment`, `${id}.payload.comment`],
      maybeText,
      { safe: [`${id}.payload?.comment`] }
    ),
    known(
      source,
      "unanswered",
      `${id}.timedOut`,
      [],
      { kind: "boolean" },
      { only: "value" }
    ),
  ];
};

/** What an event wait gives: whether it came in time, and what it holds. */
const eventData = (
  source: ReadableSource,
  id: string,
  mail: boolean
): StepData[] => {
  const part = (name: KnownData, path: string, type: JsonRecord): StepData =>
    known(
      source,
      name,
      `${id}.timedOut === false ? ${id}.event.${path} : null`,
      [`${id}.event.${path}`],
      type,
      { maybe: true }
    );
  return [
    known(source, "arrival", id, [], undefined, {
      kind: "event",
      only: "rule",
    }),
    ...(mail
      ? [
          part("replyText", "data.text", maybeText),
          part("replySubject", "data.subject", maybeText),
          part("replyFrom", "data.from.address", maybeText),
        ]
      : [part("eventData", "data", { kind: "json" })]),
  ];
};

/** `item` read from a step that may have been skipped: `ask?.brief` for `ask.brief`. */
const optionally = (item: StepData, id: string): StepData => {
  // Only the first read needs it: past `?.timedOut === false` it is there.
  const first = item.expression.startsWith(`!${id}`)
    ? `!${id}`.length
    : id.length;
  const rest = item.expression.slice(first);
  if (!rest.startsWith(".") && !rest.startsWith("[")) {
    return { ...item, maybe: true };
  }
  const link = rest.startsWith(".") ? `?${rest}` : `?.${rest}`;
  return {
    ...item,
    expression: `${item.expression.slice(0, first)}${link}`,
    also: [item.expression, ...item.also],
    safe: [],
    maybe: true,
    maybeWhenRun: item.maybe,
  };
};

const aliasesOf = (document: JsonRecord): [string, unknown][] => {
  const { bindings } = document;
  const events = isRecord(bindings) ? bindings.events : undefined;
  return isRecord(events) ? Object.entries(events) : [];
};

/** The event bindings of `document` that take replies to the run's own mail, by alias. */
export const replyAliases = (document: JsonRecord): string[] =>
  aliasesOf(document).flatMap(([alias, binding]) =>
    isRecord(binding) && binding.contract === emailReplyContract ? [alias] : []
  );

/** The descriptor of what a readable of the run's own names, by its expression's last part. */
const declaredType = (
  document: JsonRecord,
  readable: Readable
): JsonRecord | undefined => {
  const holders: Partial<Record<ReadableSource["kind"], unknown>> = {
    args: fieldsIn(document.args),
    params: document.params,
    state: document.state,
  };
  const holder = holders[readable.source.kind];
  if (!isRecord(holder)) {
    return undefined;
  }
  const root = readable.source.kind;
  const found = Object.entries(holder).find(
    ([name]) =>
      readable.expression === `${root}.${name}` ||
      readable.expression === `${root}[${JSON.stringify(name)}]`
  )?.[1];
  const type = root === "params" && isRecord(found) ? found.type : found;
  return isRecord(type) ? type : undefined;
};

/** A name after `root`, as an expression reads it. */
export const memberOf = (root: string, name: string): string =>
  /^[A-Za-z_$][\w$]*$/u.test(name)
    ? `${root}.${name}`
    : `${root}[${JSON.stringify(name)}]`;

/** What a JSON Schema's shape is as the format's descriptor, never narrower than it; none where it says nothing. */
const typeOfShape = (shape: SampleShape): JsonRecord | undefined => {
  let type: JsonRecord;
  switch (shape.kind) {
    // A person is an opaque ID here: only a run's own may be asked to decide.
    case "text":
    case "person": {
      type = { kind: "string" };
      break;
    }
    case "date": {
      type = { kind: shape.as === "milliseconds" ? "timestamp" : "string" };
      break;
    }
    case "number":
    case "money": {
      type = { kind: shape.kind };
      break;
    }
    case "yes": {
      type = { kind: "boolean" };
      break;
    }
    case "choice": {
      type = { kind: "enum", values: [...shape.values] };
      break;
    }
    case "list": {
      const item = typeOfShape(shape.item) ?? { kind: "json" };
      type = { kind: "array", item };
      break;
    }
    case "group": {
      const fields = shape.fields.map(({ name, shape: field }) => [
        name,
        typeOfShape(field) ?? { kind: "json" },
      ]);
      type = { kind: "object", fields: Object.fromEntries(fields) };
      break;
    }
    case "fixed":
    case "any": {
      return undefined;
    }
    default: {
      return shape satisfies never;
    }
  }
  // One left out may be empty as well: its shape keeps only the first.
  return {
    ...type,
    ...(shape.spare === "absent" ? { optional: true } : {}),
    ...(shape.spare === undefined ? {} : { nullable: true }),
  };
};

/** `name` of what `item` reads, past where that may be missing. */
const partOf = (item: StepData, name: string, field: unknown): StepData => {
  const plain = memberOf(item.also.at(-1) ?? item.expression, name);
  const own = memberOf("", name);
  const link = own.startsWith(".") ? "?" : "?.";
  const expression = `${item.expression}${item.maybe ? link : ""}${own}`;
  return {
    ...item,
    name: item.name === undefined ? name : `${item.name}.${name}`,
    kind: kindIn(field) === "json" ? undefined : kindIn(field),
    expression,
    also: plain === expression ? [] : [plain],
    type: isRecord(field) ? field : undefined,
    maybe: item.maybe || mayMiss(field),
  };
};

/** The details of `item`, one by one, those inside another in its place. */
const detailsOf = (item: StepData): StepData[] =>
  Object.entries(fieldsIn(item.type)).flatMap(([name, field]) => {
    const part = partOf(item, name, field);
    const inside = detailsOf(part);
    return inside.length === 0 ? [part] : inside;
  });

/** What a call answers, by `output`, its JSON Schema: its details one by one, then the whole. */
const answerData = (
  base: StepData,
  output: unknown,
  kept: boolean
): StepData[] => {
  const type = typeOfShape(shapeOfSchema(output));
  if (type === undefined) {
    return [base];
  }
  const whole: StepData = {
    ...base,
    kind: kindIn(type),
    type,
    maybe: mayMiss(type),
    loose: true,
  };
  // Kept as a file, what it held is that file's, not the answer's.
  const inside = detailsOf(whole).filter(
    ({ name }) => !kept || !["content", "encoding"].includes(name ?? "")
  );
  return [...inside, whole];
};

/** What a Soul answers: the draft it began, and its page's address. */
const draftOutput = {
  type: "object",
  properties: { id: { type: "string" }, url: { type: "string" } },
  required: ["id", "url"],
};

/** What `expression` reads, where it is one of `data` as it stands. */
export const dataOf = <Item extends StepData>(
  data: readonly Item[],
  expression: string
): Item | undefined => {
  const values = data.filter(({ only }) => only !== "rule");
  const direct = values.find((item) => item.expression === expression);
  if (direct !== undefined) {
    return direct;
  }
  const shape = expressionShape(expression);
  return shape === undefined
    ? undefined
    : values.find((item) =>
        [item.expression, ...item.also].some(
          (each) => expressionShape(each) === shape
        )
      );
};

/** The descriptor a workflow's result gives `type` by: as it is, without what only an input has. */
export const givenType = (
  item: Pick<StepData, "type" | "maybe" | "loose"> | undefined
): JsonRecord => {
  if (item?.type === undefined || item.type.kind === "json") {
    return { kind: "json" };
  }
  const { default: _default, ...said } = item.type;
  let type = said;
  if (item.loose === true && said.kind === "object") {
    return { kind: "json" };
  }
  if (item.loose === true && said.kind === "array") {
    type = { ...said, item: { kind: "json" } };
  }
  return item.maybe && type.nullable !== true
    ? { ...type, optional: true }
    : type;
};

/** What `value`, which a step prepares, is as a descriptor, and whether it may be missing; `before` is what it could read. */
const preparedType = (
  value: unknown,
  before: readonly StepData[]
): Pick<StepData, "type" | "maybe" | "loose"> => {
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") {
    return { type: { kind }, maybe: false };
  }
  if (Array.isArray(value)) {
    return { type: { kind: "array", item: { kind: "json" } }, maybe: false };
  }
  if (!isRecord(value)) {
    return { type: undefined, maybe: true };
  }
  const source = value.$expr;
  if (typeof source !== "string") {
    const fields = Object.entries(value).map(([name, each]) => [
      name,
      givenType(preparedType(each, before)),
    ]);
    return {
      type: { kind: "object", fields: Object.fromEntries(fields) },
      maybe: false,
    };
  }
  const reads = (expression: string): StepData | undefined =>
    dataOf(before, expression);
  const item = reads(source);
  if (item !== undefined) {
    return item;
  }
  // Generate and Prepare data offer named fields individually. A formula
  // can also read the whole object by its step ID.
  const fields: [string, JsonRecord][] = [];
  let guarded = false;
  for (const field of before) {
    if (
      field.source.kind === "step" &&
      field.source.id === source &&
      field.name !== undefined
    ) {
      // A skipped step gives null for the whole object. Only the
      // field's own optionality matters once that object is present.
      guarded ||= field.maybeWhenRun !== undefined;
      const maybe = field.maybeWhenRun ?? field.maybe;
      fields.push([field.name, givenType({ ...field, maybe })]);
    }
  }
  if (fields.length > 0) {
    return {
      type: { kind: "object", fields: Object.fromEntries(fields) },
      maybe: guarded,
    };
  }
  if (calculationIn(source, reads) !== undefined) {
    return { type: { kind: "number" }, maybe: false };
  }
  const isWords = templateReads(source) !== undefined;
  return { type: isWords ? text : undefined, maybe: false };
};

/** Offer the whole loop value, each top-level field and any nested details. */
const loopFields = (whole: StepData): StepData[] => [
  ...Object.entries(fieldsIn(whole.type)).flatMap(([name, field]) => {
    const part = partOf(whole, name, field);
    return [part, ...detailsOf(part)];
  }),
  whole,
];

/** Keep the starting field names as hints even when a later turn can change their shape. */
const cursorData = (
  initial: StepData,
  next: unknown,
  before: readonly StepData[]
): StepData[] => {
  if (next === undefined || (isRecord(next) && next.$expr === "current")) {
    return loopFields(initial);
  }
  // The outer cursor is shadowed. Body results and other unknown formulas
  // cannot guarantee the starting shape on subsequent turns.
  const following = preparedType(
    next,
    before.filter((item) => item.source.kind !== "current")
  );
  const same = (first: StepData, later: StepData | undefined) =>
    first.type !== undefined &&
    canonicalText(first.type) === canonicalText(later?.type);
  const later = {
    ...initial,
    type: following.type,
    kind: kindIn(following.type),
    maybe: following.maybe,
  };
  if (!later.maybe && same(initial, later)) {
    return loopFields(following.loose ? { ...initial, loose: true } : initial);
  }
  const fields = new Map(loopFields(later).map((item) => [item.name, item]));
  return loopFields({ ...initial, maybe: true }).map((item) => {
    const field = fields.get(item.name);
    return same(item, field)
      ? item
      : {
          ...item,
          type: undefined,
          kind: item.kind === field?.kind ? item.kind : undefined,
        };
  });
};

/** A loop's local value, including the fields known from its list or starting value. */
const loopData = (
  loop: JsonRecord | undefined,
  before: readonly StepData[]
): StepData[] => {
  const list = isRecord(loop?.items) ? loop.items.$expr : undefined;
  const read = typeof list === "string" ? dataOf(before, list) : undefined;
  const item = isRecord(read?.type?.item) ? read.type.item : undefined;
  const root = loopRoot(loop?.type) ?? "item";
  const { type, maybe, loose } =
    root === "current"
      ? preparedType(loop?.initial, before)
      : { type: item, maybe: mayMiss(item), loose: read?.loose };
  const whole: StepData = {
    source: { kind: root },
    expression: root,
    name: undefined,
    ...(loose === true ? { loose: true } : {}),
    kind: kindIn(type),
    also: [],
    type,
    maybe,
  };
  return root === "current"
    ? cursorData(whole, loop?.next, before)
    : loopFields(whole);
};

/** What the loop's rule or collected value reads, with its own item in scope. */
const inLoop = (
  loop: JsonRecord,
  before: readonly StepData[],
  collect: boolean,
  itemsOf: (
    each: Readable,
    before: readonly StepData[],
    step: JsonRecord
  ) => StepData[]
): StepData[] => {
  // Resolve the starting value before rebinding an outer loop's name.
  const root = loopRoot(loop.type);
  const data = before.filter((each) => each.source.kind !== root);
  data.push(...loopData(loop, before));
  if (collect && Array.isArray(loop.do)) {
    for (const step of loop.do) {
      if (isRecord(step) && stepHasResult(step)) {
        for (const each of stepReadables(step)) {
          data.push(...itemsOf(each, data, step));
        }
      }
    }
  }
  return data;
};

const collectedData = (
  base: StepData,
  collected: Pick<StepData, "type" | "maybe" | "loose">
): StepData => {
  const item = collected.type ?? { kind: "json" };
  return {
    ...base,
    type: {
      kind: "array",
      item: collected.maybe ? { ...item, nullable: true } : item,
    },
    ...(collected.loose === true ? { loose: true } : {}),
  };
};

/** What readable `each` of a step is, as its controls take it; `before` is what steps before it gave. */
const stepItems = (
  document: JsonRecord,
  each: Readable,
  before: readonly StepData[],
  called: Called,
  step: JsonRecord,
  afterDo: () => readonly StepData[]
): StepData[] => {
  if (each.source.kind !== "step") {
    return [];
  }
  const { id } = each.source;
  const base = { ...each, also: [], maybe: false };
  let items: StepData[];
  if (step.type === "decide") {
    items = decisionData(each.source, id);
  } else if (step.type === "waitForEvent") {
    items = eventData(
      each.source,
      id,
      typeof step.events === "string" &&
        replyAliases(document).includes(step.events)
    );
  } else if (step.type === "generate") {
    const type =
      each.name === undefined
        ? step.returns
        : fieldsIn(step.returns)[each.name];
    items = [
      {
        ...base,
        type: isRecord(type) ? type : undefined,
        maybe: mayMiss(type),
      },
    ];
  } else if (loopRoot(step.type) !== undefined) {
    items = [
      collectedData(
        { ...base, type: undefined },
        preparedType(step.collect, afterDo())
      ),
    ];
  } else if (step.type === "value") {
    const value =
      each.name !== undefined && isRecord(step.value)
        ? step.value[each.name]
        : step.value;
    const { type, maybe, loose } = preparedType(value, before);
    items = [
      {
        ...base,
        kind: kindIn(type),
        type,
        maybe,
        ...(loose === true ? { loose: true } : {}),
        ...(each.name === undefined ? { known: "value" } : {}),
      },
    ];
  } else if (step.brain === undefined) {
    items = answerData(
      { ...base, type: undefined },
      step.teammate === undefined ? called.get(id)?.output : draftOutput,
      step.into !== undefined
    );
  } else {
    // The Brain answers with an object, never a list to go through.
    items = [{ ...base, kind: "object", type: undefined }];
  }
  return step.if === undefined
    ? items
    : items.map((item) => optionally(item, id));
};

/**
 * What the fields of step `stepId` may read, for its controls; the
 * workflow's result with `null`. Inside a loop, its rule sees the item
 * and its `collect` also sees the results of its body. `called` says what
 * earlier calls answer. `source` is the draft's text or its document.
 */
export const stepDataAt = (
  source: string | JsonRecord,
  stepId: string | null,
  inside: boolean | "collect" = false,
  called: Called = noneCalled
): StepData[] => {
  const document = readDocument(source);
  if (document === undefined) {
    return [];
  }
  const enclosing = (
    stepId === null ? [] : stepAncestors(document, stepId)
  ).findLast(
    (step) => typeof step.id === "string" && loopRoot(step.type) !== undefined
  );
  const beforeLoop =
    enclosing === undefined
      ? []
      : stepDataAt(document, String(enclosing.id), false, called);
  const readables: Readable[] = readablesAt(document, stepId);
  // Two steps of one name give data of the same names: only this tells it apart.
  const names = namesApart(
    stepRecordsOf(document).map((step) => ({
      id: String(step.id),
      name: recordName(step),
    }))
  );
  const itemsOf = (
    each: Readable,
    before: readonly StepData[],
    held?: JsonRecord
  ): StepData[] => {
    if (each.source.kind === "step") {
      const { source: from } = each;
      const title = names.get(from.id) ?? from.title;
      const step = held ?? stepWithId(document, from.id);
      return step === undefined
        ? []
        : stepItems(
            document,
            { ...each, source: { ...from, title } },
            before,
            called,
            step,
            () => inLoop(step, before, true, itemsOf)
          );
    }
    if (each.source.kind === "item" || each.source.kind === "current") {
      return loopRoot(enclosing?.type) === each.source.kind
        ? loopData(enclosing, beforeLoop)
        : beforeLoop.filter((item) => item.source.kind === each.source.kind);
    }
    if (each.source.kind === "error") {
      return [{ ...each, also: [], type: text, maybe: false }];
    }
    const type = declaredType(document, each);
    return [
      {
        ...each,
        also: [],
        type,
        // What the workflow keeps is missing until a run kept it.
        maybe: each.source.kind === "state" || mayMiss(type),
      },
    ];
  };
  const items = readables
    .filter((each) => each.source.kind !== "step")
    .flatMap((each) => itemsOf(each, []));
  // A step outside this loop prepared its result before the loop rebound
  // item or current. Keep that result and type only the local steps here.
  const inherited = new Set<string>();
  for (const item of beforeLoop) {
    if (item.source.kind === "step") {
      inherited.add(item.source.id);
      items.push(item);
    }
  }
  for (const each of readables) {
    if (each.source.kind === "step" && !inherited.has(each.source.id)) {
      items.push(...itemsOf(each, items));
    }
  }
  const loop =
    inside !== false && stepId !== null
      ? stepWithId(document, stepId)
      : undefined;
  const available =
    loop !== undefined && loopRoot(loop.type) !== undefined
      ? inLoop(loop, items, inside === "collect", itemsOf)
      : items;
  return [
    ...available,
    ...replyAliases(document).map((alias) =>
      known(
        { kind: "inbox", alias },
        "replyAddress",
        `inbox.${alias}`,
        [],
        { kind: "string", optional: true },
        { only: "value" }
      )
    ),
  ];
};
