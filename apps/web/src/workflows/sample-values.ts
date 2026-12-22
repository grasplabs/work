import { isDate, isDateTime } from "@grasp-os/runtime/host";
import { isRecord } from "@grasp-os/shared/json";
import { sampleRunFileId } from "@grasp-os/shared/run-files";
import { i18n } from "@lingui/core";

import { paramText, paramValueOf, partsOf } from "./param-values.ts";
import { numberText, typedNumber } from "./typed-number.ts";

// A value a person fills in with ordinary fields (sample-fields.tsx), never
// as JSON: what it looks like (its shape, read from a workflow's
// descriptor or from a JSON Schema), what is typed so far (its draft, which
// may hold a number half typed), and the JSON value the two make, or which
// field can't be sent and why. A shape nobody says (`any`) is built field
// by field, each given a name and a kind. A number, an amount of money too,
// is typed and shown as the page's language writes it (typed-number.ts).
// The fields only help: core checks every value itself.

/** What a value looks like, as its fields ask for it. */
export type SampleShape = {
  /** What it is when left out: no field at all, or empty (`null`). Without it, it must be given. */
  readonly spare?: "absent" | "null";
  /** Whether `null` is a valid value for this shape, even when the field is also optional. */
  readonly nullable?: boolean;
  /** What it starts with, where the workflow says so. */
  readonly start?: unknown;
} & (
  | {
      readonly kind: "text";
      readonly format?: "email" | "url";
      readonly min?: number;
      readonly max?: number;
    }
  | {
      readonly kind: "number";
      readonly integer: boolean;
      readonly min?: number;
      readonly max?: number;
    }
  /** A day, or a moment kept as text or as milliseconds. */
  | { readonly kind: "date"; readonly as: "day" | "moment" | "milliseconds" }
  /** A person, a team or everyone with a role, picked from the company's. */
  | { readonly kind: "yes" | "money" | "person" | "any" }
  | { readonly kind: "choice"; readonly values: readonly string[] }
  /** Always the same: nothing to fill in. */
  | { readonly kind: "fixed"; readonly value: unknown }
  | {
      readonly kind: "list";
      readonly item: SampleShape;
      readonly min?: number;
      readonly max?: number;
    }
  | { readonly kind: "group"; readonly fields: readonly SampleField[] }
);

/** A named part of a group. */
export interface SampleField {
  readonly name: string;
  readonly shape: SampleShape;
}

/** The kinds a value of no known shape may be given. */
export const anyKinds = [
  "text",
  "number",
  "yes",
  "list",
  "group",
  "empty",
] as const;
export type AnyKind = (typeof anyKinds)[number];

/** An item of a list, or a field someone named, under a key it keeps while it is edited. */
export interface SampleRow {
  readonly key: string;
  readonly name: string;
  readonly draft: SampleDraft;
}

/** What is typed so far. A group's field that is left out isn't there. */
export type SampleDraft =
  | string
  | boolean
  | { readonly kind: "null" }
  | { readonly kind: "list"; readonly rows: readonly SampleRow[] }
  | {
      readonly kind: "group";
      readonly fields: Readonly<Record<string, SampleDraft>>;
    }
  | {
      readonly kind: "any";
      readonly as: AnyKind;
      readonly draft: SampleDraft;
    };

/** Why a field can't be sent. */
export type SampleProblem =
  | "missing"
  | "number"
  | "integer"
  | "low"
  | "high"
  | "short"
  | "long"
  | "email"
  | "url"
  | "money"
  | "unnamed"
  | "twice";

/** Which field can't be sent, by its names and row keys from the outside in. */
export interface SampleFault {
  readonly path: readonly string[];
  readonly problem: SampleProblem;
}

export type SampleResult =
  | { readonly ok: true; readonly value: unknown }
  | ({ readonly ok: false } & SampleFault);

/** Whether some field of `shape` takes a person, so the company's are needed to pick from. */
export const asksPerson = (shape: SampleShape): boolean => {
  if (shape.kind === "list") {
    return asksPerson(shape.item);
  }
  return shape.kind === "group"
    ? shape.fields.some((field) => asksPerson(field.shape))
    : shape.kind === "person";
};

const anyShape: SampleShape = { kind: "any" };
/** An ID in another system: any one word will do in an example. */
const idShape: SampleShape = { kind: "text", start: "example" };

const numberIn = (
  record: Record<string, unknown>,
  ...keys: string[]
): number | undefined =>
  keys
    .map((key) => record[key])
    .find((value): value is number => typeof value === "number");

/** `min` and `max`, those that are set. */
const bounds = (
  min: number | undefined,
  max: number | undefined
): { min?: number; max?: number } => ({
  ...(min === undefined ? {} : { min }),
  ...(max === undefined ? {} : { max }),
});

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === "string");

/** The shape of a text descriptor, by the format it holds to. */
const textShapeOf = (descriptor: Record<string, unknown>): SampleShape => {
  if (descriptor.date === true) {
    return { kind: "date", as: "day" };
  }
  if (descriptor.datetime === true) {
    return { kind: "date", as: "moment" };
  }
  const limits = bounds(
    numberIn(descriptor, "min"),
    numberIn(descriptor, "max")
  );
  if (descriptor.email === true) {
    return { kind: "text", format: "email", ...limits };
  }
  return descriptor.url === true
    ? { kind: "text", format: "url", ...limits }
    : { kind: "text", ...limits };
};

/** A union of fixed texts is a choice; any other is built by hand. */
const unionShape = (members: unknown): SampleShape => {
  const texts = Array.isArray(members)
    ? members.map((member: unknown) =>
        isRecord(member) && member.kind === "literal" ? member.value : undefined
      )
    : [];
  return texts.length > 0 && isTexts(texts)
    ? { kind: "choice", values: texts }
    : anyShape;
};

/** The kinds whose shape is the same whatever else their descriptor says. */
const plainShapes: Readonly<Record<string, SampleShape>> = {
  boolean: { kind: "yes" },
  duration: { kind: "number", integer: true, min: 1 },
  file: {
    kind: "group",
    fields: [{ name: "id", shape: { kind: "text", start: sampleRunFileId } }],
  },
  id: idShape,
  model: idShape,
  money: { kind: "money" },
  null: { kind: "fixed", value: null },
  person: { kind: "person" },
  schedule: {
    kind: "group",
    fields: [
      { name: "cron", shape: { kind: "text", start: "0 8 * * 1" } },
      { name: "timeZone", shape: { kind: "text", start: "UTC" } },
    ],
  },
  template: idShape,
  timestamp: { kind: "date", as: "milliseconds" },
};

/** Whether `shape` is a file's, which a test always gives the same stand-in: nothing to type. */
export const isSampleFile = (shape: SampleShape): boolean =>
  shape.kind === "group" &&
  shape.fields.some((field) => field.shape.start === sampleRunFileId);

const kindShapeOf = (descriptor: Record<string, unknown>): SampleShape => {
  switch (descriptor.kind) {
    case "string": {
      return textShapeOf(descriptor);
    }
    case "number": {
      return {
        kind: "number",
        integer: descriptor.integer === true,
        ...bounds(numberIn(descriptor, "min"), numberIn(descriptor, "max")),
      };
    }
    case "literal": {
      return { kind: "fixed", value: descriptor.value };
    }
    case "enum": {
      return isTexts(descriptor.values)
        ? { kind: "choice", values: descriptor.values }
        : anyShape;
    }
    case "array": {
      return {
        kind: "list",
        // oxlint-disable-next-line no-use-before-define -- the two recurse
        item: shapeOfDescriptor(descriptor.item),
        ...bounds(numberIn(descriptor, "min"), numberIn(descriptor, "max")),
      };
    }
    case "object": {
      return {
        kind: "group",
        fields: Object.entries(
          isRecord(descriptor.fields) ? descriptor.fields : {}
        ).map(([name, field]) => ({
          name,
          // oxlint-disable-next-line no-use-before-define -- the two recurse
          shape: shapeOfDescriptor(field),
        })),
      };
    }
    case "union": {
      return unionShape(descriptor.members);
    }
    default: {
      return typeof descriptor.kind === "string"
        ? (plainShapes[descriptor.kind] ?? anyShape)
        : anyShape;
    }
  }
};

/** The shape a workflow's compact descriptor asks for (`{ "kind": "string", … }`). */
export const shapeOfDescriptor = (descriptor: unknown): SampleShape => {
  if (!isRecord(descriptor)) {
    return anyShape;
  }
  const nullable = descriptor.nullable === true;
  let spare: SampleShape["spare"];
  if (nullable) {
    spare = "null";
  }
  if (descriptor.optional === true) {
    spare = "absent";
  }
  return {
    ...kindShapeOf(descriptor),
    ...(spare === undefined ? {} : { spare }),
    ...(nullable ? { nullable: true } : {}),
    ...(Object.hasOwn(descriptor, "default")
      ? { start: descriptor.default }
      : {}),
  };
};

/** The kinds core marks in a version's input, as the JSON they are sent as doesn't say. */
const markedKinds: ReadonlySet<unknown> = new Set([
  "money",
  "person",
  "timestamp",
]);

/** The shape of a value core marks as one of a descriptor's kinds, if it does. */
const markedShape = (
  schema: Record<string, unknown>
): SampleShape | undefined => {
  const mark = schema["x-grasp-value"];
  return isRecord(mark) && markedKinds.has(mark.kind)
    ? plainShapes[String(mark.kind)]
    : undefined;
};

/** The shape a JSON Schema asks for, as core gives one for a version's input. */
export const shapeOfSchema = (schema: unknown): SampleShape => {
  if (!isRecord(schema)) {
    return anyShape;
  }
  const marked = markedShape(schema);
  if (marked !== undefined) {
    return marked;
  }
  if (Object.hasOwn(schema, "const")) {
    return { kind: "fixed", value: schema.const };
  }
  if (isTexts(schema.enum)) {
    return { kind: "choice", values: schema.enum };
  }
  if (Array.isArray(schema.anyOf)) {
    const others = schema.anyOf.filter(
      (each: unknown) => !(isRecord(each) && each.type === "null")
    );
    return others.length === 1 && others.length < schema.anyOf.length
      ? { ...shapeOfSchema(others[0]), spare: "null", nullable: true }
      : anyShape;
  }
  switch (schema.type) {
    case "string": {
      return textShapeOf({
        min: schema.minLength,
        max: schema.maxLength,
        date: schema.format === "date",
        datetime: schema.format === "date-time",
        email: schema.format === "email",
        url: schema.format === "iri" || schema.format === "uri",
      });
    }
    case "number":
    case "integer": {
      return {
        kind: "number",
        integer: schema.type === "integer",
        ...bounds(numberIn(schema, "minimum"), numberIn(schema, "maximum")),
      };
    }
    case "boolean": {
      return { kind: "yes" };
    }
    case "null": {
      return { kind: "fixed", value: null };
    }
    case "array": {
      return {
        kind: "list",
        item: shapeOfSchema(schema.items),
        ...bounds(numberIn(schema, "minItems"), numberIn(schema, "maxItems")),
      };
    }
    case "object": {
      if (!isRecord(schema.properties)) {
        return anyShape;
      }
      const required = new Set(
        Array.isArray(schema.required) ? schema.required : []
      );
      return {
        kind: "group",
        fields: Object.entries(schema.properties).map(([name, property]) => {
          const shape = shapeOfSchema(property);
          return {
            name,
            shape: required.has(name) ? shape : { ...shape, spare: "absent" },
          };
        }),
      };
    }
    default: {
      return anyShape;
    }
  }
};

/** A key no row of `rows` keeps. */
export const nextRowKey = (rows: readonly SampleRow[]): string => {
  const taken = new Set(rows.map(({ key }) => key));
  let count = rows.length;
  while (taken.has(String(count))) {
    count += 1;
  }
  return String(count);
};

const rowsOf = (
  drafts: readonly (readonly [string, SampleDraft])[]
): SampleRow[] =>
  drafts.map(([name, draft], index) => ({ key: String(index), name, draft }));

const two = (value: number): string => String(value).padStart(2, "0");

/** `at` as the date field holds it: its day, and its time where it has one, in the reader's zone. */
const dateText = (at: Date, day: boolean): string => {
  const date = `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  if (day) {
    return date;
  }
  const base = `${date}T${two(at.getHours())}:${two(at.getMinutes())}`;
  const seconds = at.getSeconds();
  const ms = at.getMilliseconds();
  if (seconds === 0 && ms === 0) {
    return base;
  }
  const withSeconds = `${base}:${two(seconds)}`;
  return ms === 0
    ? withSeconds
    : `${withSeconds}.${String(ms).padStart(3, "0")}`;
};

/** A number as its field holds it. */
const numberDraftOf = (value: number): string => numberText(value, i18n.locale);

/** An amount of money in words ("100.00 EUR"), where `value` is one. */
export const moneyText = (value: unknown): string | undefined => {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.minorUnits !== "number" ||
    typeof value.currency !== "string"
  ) {
    return undefined;
  }
  const { amount, currency } = partsOf(paramText("money", value));
  return amount === undefined || currency === undefined
    ? undefined
    : `${amount} ${currency}`;
};

/** The draft that shows a value nobody says the shape of. */
const anyDraftOf = (value: unknown): SampleDraft => {
  if (typeof value === "string") {
    return { kind: "any", as: "text", draft: value };
  }
  if (typeof value === "number") {
    return { kind: "any", as: "number", draft: numberDraftOf(value) };
  }
  if (typeof value === "boolean") {
    return { kind: "any", as: "yes", draft: value };
  }
  if (Array.isArray(value)) {
    const rows = rowsOf(value.map((each: unknown) => ["", anyDraftOf(each)]));
    return { kind: "any", as: "list", draft: { kind: "list", rows } };
  }
  if (isRecord(value)) {
    const rows = rowsOf(
      Object.entries(value).map(([name, each]) => [name, anyDraftOf(each)])
    );
    return { kind: "any", as: "group", draft: { kind: "list", rows } };
  }
  return { kind: "any", as: "empty", draft: "" };
};

type DateKind = Extract<SampleShape, { readonly kind: "date" }>["as"];

/** A day or a moment as its field holds it; none for one the calendar hasn't. */
const dateDraftOf = (value: unknown, as: DateKind): string | undefined => {
  if (as === "day") {
    return typeof value === "string" && isDate(value) ? value : undefined;
  }
  const at =
    as === "milliseconds"
      ? typeof value === "number" && new Date(value)
      : typeof value === "string" && isDateTime(value) && new Date(value);
  return at === false || Number.isNaN(at.getTime())
    ? undefined
    : dateText(at, false);
};

/** The fields `value` fills of a group's; none where one it needs doesn't fit. */
const groupDraftOf = (
  fields: readonly SampleField[],
  value: unknown
): SampleDraft | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const drafts: Record<string, SampleDraft> = {};
  for (const { name, shape } of fields) {
    const present = Object.hasOwn(value, name);
    const given = present ? value[name] : undefined;
    if ((!present || given === undefined) && shape.spare !== undefined) {
      continue;
    }
    if (given === null && shape.spare === "null") {
      continue;
    }
    // oxlint-disable-next-line no-use-before-define -- the two recurse
    const draft = draftOf(shape, given);
    if (draft === undefined) {
      return undefined;
    }
    drafts[name] = draft;
  }
  return { kind: "group", fields: drafts };
};

/** The draft that shows `value` in the fields of `shape`; none where it doesn't fit them. */
export const draftOf = (
  shape: SampleShape,
  value: unknown
): SampleDraft | undefined => {
  if (value === null && shape.nullable === true) {
    return { kind: "null" };
  }
  switch (shape.kind) {
    case "any": {
      return anyDraftOf(value);
    }
    case "fixed": {
      return "";
    }
    case "yes": {
      return typeof value === "boolean" ? value : undefined;
    }
    case "number": {
      return typeof value === "number" ? numberDraftOf(value) : undefined;
    }
    case "money": {
      const text = paramText("money", value);
      return text === "" ? undefined : text;
    }
    case "date": {
      return dateDraftOf(value, shape.as);
    }
    case "text":
    case "person":
    case "choice": {
      return typeof value === "string" ? value : undefined;
    }
    case "list": {
      const drafts = Array.isArray(value)
        ? value.map((each: unknown) => draftOf(shape.item, each))
        : [undefined];
      return drafts.every((each) => each !== undefined)
        ? { kind: "list", rows: rowsOf(drafts.map((each) => ["", each])) }
        : undefined;
    }
    case "group": {
      return groupDraftOf(shape.fields, value);
    }
    default: {
      return shape satisfies never;
    }
  }
};

/** What samples are made of: words for a field, and today. */
export interface SampleWords {
  /** Example words for the field called `name`. */
  readonly text: (name: string) => string;
  readonly now: Date;
}

/** `text` made at least `min` and at most `max` characters long. */
const fitText = (
  text: string,
  { min = 0, max = Number.MAX_SAFE_INTEGER }: { min?: number; max?: number }
): string => text.padEnd(Math.min(min, 10_000), ".").slice(0, max);

/** The number nearest 1 that `min` and `max` allow. */
const fitNumber = ({
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY,
  integer,
}: {
  min?: number;
  max?: number;
  integer: boolean;
}): number => {
  const near = Math.max(min, Math.min(max, 1));
  return integer && near === min ? Math.ceil(near) : near;
};

/**
 * An example to start from: what the workflow says it starts with, else
 * plain made-up values that fit, so a test can run before anything is
 * typed. A field that may be left out is, until someone adds it.
 */
export const exampleOf = (
  shape: SampleShape,
  name: string,
  words: SampleWords
): SampleDraft => {
  const given =
    shape.start === undefined ? undefined : draftOf(shape, shape.start);
  if (given !== undefined) {
    return given;
  }
  switch (shape.kind) {
    case "text": {
      if (shape.format === "email") {
        return "alex@example.com";
      }
      return shape.format === "url"
        ? "https://example.com"
        : fitText(words.text(name), shape);
    }
    case "number": {
      return numberDraftOf(fitNumber(shape));
    }
    case "yes": {
      return true;
    }
    case "date": {
      return dateText(words.now, shape.as === "day");
    }
    case "money": {
      return paramText("money", { minorUnits: 10_000, currency: "EUR" });
    }
    // Everyone has this role to pick, whoever is in the company.
    case "person": {
      return "role:admin";
    }
    case "choice": {
      return shape.values[0] ?? "";
    }
    case "fixed": {
      return "";
    }
    case "any": {
      return { kind: "any", as: "group", draft: { kind: "list", rows: [] } };
    }
    case "list": {
      const least = Math.max(shape.min ?? 1, 1);
      const count = Math.min(shape.max ?? least, least);
      return {
        kind: "list",
        rows: rowsOf(
          Array.from({ length: count }, () => [
            "",
            exampleOf(shape.item, name, words),
          ])
        ),
      };
    }
    case "group": {
      return {
        kind: "group",
        fields: Object.fromEntries(
          shape.fields
            .filter((field) => field.shape.spare === undefined)
            .map((field) => [
              field.name,
              exampleOf(field.shape, field.name, words),
            ])
        ),
      };
    }
    default: {
      return shape satisfies never;
    }
  }
};

/** What was typed, and the shape it was typed for. */
export interface TypedFor {
  readonly shape: SampleShape;
  readonly draft: SampleDraft;
}

/** Whether what was typed for `before` still stands, half typed too, in the field of `shape`. */
const stands = (shape: SampleShape, before: TypedFor): boolean => {
  if (shape.kind === "choice") {
    return shape.values.some((value) => value === before.draft);
  }
  return shape.kind === "date" && before.shape.kind === "date"
    ? (shape.as === "day") === (before.shape.as === "day")
    : shape.kind === before.shape.kind;
};

/**
 * What was typed as the fields of `shape` show it now: what was typed for
 * a field of the same kind stays as it is, right or not yet, as a step
 * edited since asks for something else in one place only, and the rest
 * starts from an example.
 */
export const fittedTo = (
  shape: SampleShape,
  before: TypedFor | undefined,
  name: string,
  words: SampleWords
): SampleDraft => {
  if (before === undefined || !stands(shape, before)) {
    return exampleOf(shape, name, words);
  }
  const { shape: was, draft } = before;
  if (typeof draft !== "object") {
    return draft;
  }
  if (draft.kind === "null") {
    return shape.nullable === true ? draft : exampleOf(shape, name, words);
  }
  if (shape.kind === "list" && was.kind === "list" && draft.kind === "list") {
    return {
      kind: "list",
      rows: draft.rows.map((row) => ({
        ...row,
        draft: fittedTo(
          shape.item,
          { shape: was.item, draft: row.draft },
          name,
          words
        ),
      })),
    };
  }
  if (
    shape.kind === "group" &&
    was.kind === "group" &&
    draft.kind === "group"
  ) {
    const held = (field: string): TypedFor | undefined => {
      const asked = was.fields.find((each) => each.name === field);
      const typed = draft.fields[field];
      return asked === undefined || typed === undefined
        ? undefined
        : { shape: asked.shape, draft: typed };
    };
    return {
      kind: "group",
      fields: Object.fromEntries(
        shape.fields
          .filter(
            (field) =>
              field.shape.spare === undefined || held(field.name) !== undefined
          )
          .map((field) => [
            field.name,
            fittedTo(field.shape, held(field.name), field.name, words),
          ])
      ),
    };
  }
  return draft;
};

const wrong = (
  path: readonly string[],
  problem: SampleProblem
): SampleResult => ({ ok: false, path, problem });

/** A number as someone types it, in the page's language. */
const numberOf = (
  shape: SampleShape & { kind: "number" },
  typed: string,
  path: readonly string[]
): SampleResult => {
  if (typed.trim() === "") {
    return wrong(path, "missing");
  }
  const value = typedNumber(typed, i18n.locale);
  if (value === undefined) {
    return wrong(path, "number");
  }
  if (shape.integer && !Number.isInteger(value)) {
    return wrong(path, "integer");
  }
  if (shape.min !== undefined && value < shape.min) {
    return wrong(path, "low");
  }
  return shape.max !== undefined && value > shape.max
    ? wrong(path, "high")
    : { ok: true, value };
};

const textOf = (
  shape: SampleShape & { kind: "text" },
  text: string,
  path: readonly string[]
): SampleResult => {
  if (shape.min !== undefined && text.length < shape.min) {
    return wrong(path, text === "" ? "missing" : "short");
  }
  if (shape.max !== undefined && text.length > shape.max) {
    return wrong(path, "long");
  }
  if (shape.format === "email" && !/^[^\s@]+@[^\s@]+$/u.test(text)) {
    return wrong(path, "email");
  }
  return shape.format === "url" && !URL.canParse(text)
    ? wrong(path, "url")
    : { ok: true, value: text };
};

/** Every item of `rows` read by `shape`, or the first that can't be sent. */
const itemsOf = (
  shape: SampleShape,
  rows: readonly SampleRow[],
  path: readonly string[]
): SampleResult => {
  const value: unknown[] = [];
  for (const row of rows) {
    // oxlint-disable-next-line no-use-before-define -- the two recurse
    const read = sampleOf(shape, row.draft, [...path, row.key]);
    if (!read.ok) {
      return read;
    }
    value.push(read.value);
  }
  return { ok: true, value };
};

/** The object the fields someone named make. */
const namedOf = (
  rows: readonly SampleRow[],
  path: readonly string[]
): SampleResult => {
  const entries = new Map<string, unknown>();
  for (const row of rows) {
    const at = [...path, row.key];
    const name = row.name.trim();
    if (name === "") {
      return wrong(at, "unnamed");
    }
    if (entries.has(name)) {
      return wrong(at, "twice");
    }
    // oxlint-disable-next-line no-use-before-define -- the two recurse
    const read = sampleOf(anyShape, row.draft, at);
    if (!read.ok) {
      return read;
    }
    entries.set(name, read.value);
  }
  return { ok: true, value: Object.fromEntries(entries) };
};

/** The value the fields of an unknown shape make, by the kind picked for it. */
const anyOf = (
  { as, draft }: { as: AnyKind; draft: SampleDraft },
  path: readonly string[]
): SampleResult => {
  if (as === "empty") {
    return { ok: true, value: null };
  }
  if (as === "list" || as === "group") {
    const rows =
      typeof draft === "object" && draft.kind === "list" ? draft.rows : [];
    return as === "list" ? itemsOf(anyShape, rows, path) : namedOf(rows, path);
  }
  // oxlint-disable-next-line no-use-before-define -- the two recurse
  return sampleOf(
    as === "number" ? { kind: "number", integer: false } : { kind: as },
    draft,
    path
  );
};

/** A day or a moment as typed, preserving seconds and milliseconds. */
const dateOf = (
  as: DateKind,
  text: string,
  path: readonly string[]
): SampleResult => {
  if (as === "day") {
    return isDate(text) ? { ok: true, value: text } : wrong(path, "missing");
  }
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(text)
    ? `${text}:00Z`
    : `${text}Z`;
  if (!isDateTime(iso)) {
    return wrong(path, "missing");
  }
  const at = new Date(text);
  return {
    ok: true,
    value: as === "moment" ? at.toISOString() : at.getTime(),
  };
};

/** The value one line of a field makes. */
const lineOf = (
  shape: SampleShape,
  text: string,
  path: readonly string[]
): SampleResult => {
  switch (shape.kind) {
    case "text": {
      return textOf(shape, text, path);
    }
    case "number": {
      return numberOf(shape, text, path);
    }
    case "money": {
      const value = paramValueOf("money", text)?.value;
      return value === undefined ? wrong(path, "money") : { ok: true, value };
    }
    case "date": {
      return dateOf(shape.as, text, path);
    }
    case "choice": {
      return text === "" && !shape.values.includes("")
        ? wrong(path, "missing")
        : { ok: true, value: text };
    }
    case "any":
    case "fixed":
    case "group":
    case "list":
    case "person":
    case "yes": {
      return text === "" ? wrong(path, "missing") : { ok: true, value: text };
    }
    default: {
      return shape satisfies never;
    }
  }
};

/** The JSON value `draft` makes of `shape`, or the first field that can't be sent and why. */
export const sampleOf = (
  shape: SampleShape,
  draft: SampleDraft,
  path: readonly string[] = []
): SampleResult => {
  if (shape.kind === "fixed") {
    return { ok: true, value: shape.value };
  }
  if (typeof draft === "boolean") {
    return { ok: true, value: draft };
  }
  if (typeof draft === "string") {
    return lineOf(shape, draft, path);
  }
  if (draft.kind === "null") {
    return { ok: true, value: null };
  }
  if (draft.kind === "any") {
    return anyOf(draft, path);
  }
  if (draft.kind === "list") {
    const { min = 0, max = Number.MAX_SAFE_INTEGER } =
      shape.kind === "list" ? shape : {};
    if (draft.rows.length < min || draft.rows.length > max) {
      return wrong(path, draft.rows.length < min ? "short" : "long");
    }
    return itemsOf(
      shape.kind === "list" ? shape.item : anyShape,
      draft.rows,
      path
    );
  }
  const value: Record<string, unknown> = {};
  for (const field of shape.kind === "group" ? shape.fields : []) {
    const held = draft.fields[field.name];
    if (held === undefined) {
      if (field.shape.spare === "null") {
        value[field.name] = null;
      }
      continue;
    }
    const read = sampleOf(field.shape, held, [...path, field.name]);
    if (!read.ok) {
      return read;
    }
    value[field.name] = read.value;
  }
  return { ok: true, value };
};
