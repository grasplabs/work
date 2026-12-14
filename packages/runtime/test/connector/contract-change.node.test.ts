import { toolReaches } from "@grasp-os/shared/connect";
import type { Json } from "@grasp-os/shared/json";
import { describe, expect, test } from "vite-plus/test";

import googleWorkspace from "../../../connectors/google-workspace/src/index.ts";
import microsoft365 from "../../../connectors/microsoft-365/src/index.ts";
import {
  asksMore,
  contractBreaks,
  contractRecordSchema,
  contractRecordText,
  majorsOf,
  nextContractRecord,
  raisedContracts,
} from "../../src/connector/contract-change.ts";
import type {
  ContractRecord,
  RecordedAction,
  RecordedContract,
} from "../../src/connector/contract-change.ts";
import { readContractSchema } from "../../src/connector/contract-schema.ts";
import { generatedContracts } from "../../src/connector/manifest.ts";
import type {
  ActionManifest,
  ConnectorManifest,
} from "../../src/connector/manifest.ts";

// Whether a connector contract still serves the bindings made to it at
// the same major (contract-change.ts): pure, so unit tests. Each row of
// the rule is checked both ways, from `before` to `after` and back, since
// most changes break one way and not the other.

/** A JSON Schema, as a manifest's contract holds it. */
type Schema = ActionManifest["contract"]["input"];

/** A closed object schema of `properties`, `required` naming those required. */
const object = (
  properties: Record<string, Schema>,
  required: readonly string[] = []
): Schema => ({
  type: "object",
  properties,
  required: [...required],
  additionalProperties: false,
});

const text = (more: Schema = {}): Schema => ({
  type: "string",
  ...more,
});

/** An array of `items`. */
const list = (items: Schema, more: Schema = {}): Schema => ({
  type: "array",
  items,
  ...more,
});

/** A map of `value`: an object of any keys, each of one schema. */
const map = (value: Schema): Schema => ({
  type: "object",
  additionalProperties: value,
});

const nothing: Schema = { type: "null" };

const number: Schema = { type: "number" };

/** An object told apart by its `kind`, with the one other property `field`. */
const tagged = (kind: string, field: string, value: Schema = text()): Schema =>
  object({ kind: { type: "string", const: kind }, [field]: value }, [
    "kind",
    field,
  ]);

/** A recorded action: a read of the person's own, taking and answering `{}`. */
const action = (more: Partial<RecordedAction> = {}): RecordedAction => ({
  tool: "items.list",
  readOnly: true,
  reach: "own",
  resource: null,
  mail: null,
  answersFile: false,
  takesFiles: false,
  input: object({}),
  output: object({}),
  ...more,
});

/** A contract of the one action `list`. */
const contract = (more: Partial<RecordedAction> = {}): RecordedContract => ({
  actions: { list: action(more) },
});

/** A contract of `list` taking `{ v }`, `v` required. */
const takes = (v: Schema): RecordedContract =>
  contract({ input: object({ v }, ["v"]) });

/** A contract of `list` answering `{ v }`, `v` required. */
const answers = (v: Schema): RecordedContract =>
  contract({ output: object({ v }, ["v"]) });

/** Whether a binding can read `schema`. */
const readable = (schema: Schema): boolean =>
  readContractSchema(JSON.stringify(schema)) !== undefined;

/** What a binding reads `schema` as. */
const read = (schema: Schema) =>
  readContractSchema(JSON.stringify(schema))?.descriptor;

/** Eight arrays of `leaf` apart only in their bounds, four deep. */
const arrays = (leaf: Schema): Schema => {
  let schema = leaf;
  for (let level = 0; level < 4; level += 1) {
    const inner = schema;
    schema = {
      anyOf: Array.from({ length: 8 }, (_, count) =>
        list(inner, { minItems: count })
      ),
    };
  }
  return schema;
};

/** 2,025 objects holding `leaf`, each told apart by its kind, two levels of 45. */
const many = (leaf: Schema): Schema => ({
  anyOf: Array.from({ length: 45 }, (_, outer) => ({
    anyOf: Array.from({ length: 45 }, (__, inner) =>
      object({ kind: { const: `k${outer}.${inner}` }, x: leaf }, ["kind", "x"])
    ),
  })),
});

/** The paths and reasons of what breaks from `before` to `after`. */
const breaks = (before: RecordedContract, after: RecordedContract): string[] =>
  contractBreaks(before, after).map(
    ({ action: name, path, why }) => `${name} ${path}: ${why}`
  );

/**
 * One row of the rule: `a` and `b`, what breaks from `a` to `b` and from
 * `b` to `a` (each a reason's text, or none).
 */
interface Row {
  readonly name: string;
  readonly a: RecordedContract;
  readonly b: RecordedContract;
  readonly forth: readonly string[];
  readonly back: readonly string[];
}

const rows: readonly Row[] = [
  {
    name: "an action added",
    a: contract(),
    b: {
      actions: { list: action(), get: action({ tool: "items.get" }) },
    },
    forth: [],
    back: ["get : is gone"],
  },
  {
    name: "an optional input property added",
    a: contract({ input: object({ id: text() }, ["id"]) }),
    b: contract({ input: object({ id: text(), note: text() }, ["id"]) }),
    forth: [],
    back: ["list input.note: isn't taken any more"],
  },
  {
    name: "a required input property added",
    a: contract({ input: object({ id: text() }, ["id"]) }),
    b: contract({
      input: object({ id: text(), note: text() }, ["id", "note"]),
    }),
    forth: ["list input.note: is required now"],
    back: ["list input.note: isn't taken any more"],
  },
  {
    name: "an input property made required",
    a: contract({ input: object({ note: text() }) }),
    b: contract({ input: object({ note: text() }, ["note"]) }),
    forth: ["list input.note: is required now"],
    back: [],
  },
  {
    name: "an input property made nullable",
    a: contract({ input: object({ note: text() }, ["note"]) }),
    b: contract({
      input: object({ note: { type: ["string", "null"] } }, ["note"]),
    }),
    forth: [],
    back: ["list input.note: no longer takes null"],
  },
  {
    name: "an input enum value added",
    a: contract({ input: object({ as: { enum: ["text"] } }, ["as"]) }),
    b: contract({
      input: object({ as: { enum: ["text", "base64"] } }, ["as"]),
    }),
    forth: [],
    back: ["list input.as: takes less than it did"],
  },
  {
    name: "an input maximum raised",
    a: contract({
      input: object({ size: { type: "integer", maximum: 100 } }, ["size"]),
    }),
    b: contract({
      input: object({ size: { type: "integer", maximum: 1000 } }, ["size"]),
    }),
    forth: [],
    back: ["list input.size: takes less than it did"],
  },
  {
    name: "an input pattern added",
    a: contract({ input: object({ id: text() }, ["id"]) }),
    b: contract({ input: object({ id: text({ pattern: "^\\d+$" }) }, ["id"]) }),
    forth: ["list input.id: must match a pattern it didn't have to"],
    back: [],
  },
  {
    name: "an input format added",
    a: contract({ input: object({ on: text() }, ["on"]) }),
    b: contract({ input: object({ on: text({ format: "date" }) }, ["on"]) }),
    forth: ["list input.on: must be in a format it didn't have to"],
    back: [],
  },
  {
    name: "an input's lengths narrowed",
    a: contract({
      input: object({ q: text({ minLength: 1, maxLength: 200 }) }, ["q"]),
    }),
    b: contract({
      input: object({ q: text({ minLength: 2, maxLength: 100 }) }, ["q"]),
    }),
    forth: [
      "list input.q: must be longer than it had to be",
      "list input.q: must be shorter than it could be",
    ],
    back: [],
  },
  {
    name: "an output property added",
    a: contract({ output: object({ id: text() }, ["id"]) }),
    b: contract({
      output: object({ id: text(), name: text() }, ["id", "name"]),
    }),
    forth: [],
    back: ["list output.name: may be missing now"],
  },
  {
    // It serves the callers it had, but forgets what it promised: one
    // answering `name` as a number later would serve the version between
    // and break the first.
    name: "an optional output property removed",
    a: contract({ output: object({ id: text(), name: text() }, ["id"]) }),
    b: contract({ output: object({ id: text() }, ["id"]) }),
    forth: ["list output.name: isn't promised any more"],
    back: [],
  },
  {
    name: "an output property made optional",
    a: contract({ output: object({ id: text() }, ["id"]) }),
    b: contract({ output: object({ id: text() }) }),
    forth: ["list output.id: may be missing now"],
    back: [],
  },
  {
    name: "an output property made nullable",
    a: contract({ output: object({ id: text() }, ["id"]) }),
    b: contract({
      output: object({ id: { type: ["string", "null"] } }, ["id"]),
    }),
    forth: ["list output.id: may be null now"],
    back: [],
  },
  {
    name: "an output enum value added",
    a: contract({ output: object({ state: { enum: ["open"] } }, ["state"]) }),
    b: contract({
      output: object({ state: { enum: ["open", "closed"] } }, ["state"]),
    }),
    forth: ["list output.state: may answer what it didn't"],
    back: [],
  },
  {
    name: "an output property retyped",
    a: contract({ output: object({ size: text() }, ["size"]) }),
    b: contract({ output: object({ size: { type: "number" } }, ["size"]) }),
    forth: ["list output.size: may answer what it didn't"],
    back: ["list output.size: may answer what it didn't"],
  },
  {
    name: "an output pattern dropped",
    a: contract({
      output: object({ id: text({ pattern: "^\\d+$" }) }, ["id"]),
    }),
    b: contract({ output: object({ id: text() }, ["id"]) }),
    forth: ["list output.id: may no longer match the pattern it promised"],
    back: [],
  },
  {
    name: "an output format dropped",
    a: contract({
      output: object({ at: text({ format: "date-time" }) }, ["at"]),
    }),
    b: contract({ output: object({ at: text() }, ["at"]) }),
    forth: ["list output.at: may no longer be in the format it promised"],
    back: [],
  },
  {
    name: "an output's lengths widened",
    a: contract({
      output: object({ id: text({ minLength: 2, maxLength: 64 }) }, ["id"]),
    }),
    b: contract({
      output: object({ id: text({ minLength: 1, maxLength: 128 }) }, ["id"]),
    }),
    forth: [
      "list output.id: may be shorter than it promised",
      "list output.id: may be longer than it promised",
    ],
    back: [],
  },
  {
    name: "a file answered no more",
    a: contract({ answersFile: true }),
    b: contract(),
    forth: ["list answersFile: no longer answers a file"],
    back: [],
  },
  {
    name: "files taken no more",
    a: contract({ readOnly: false, takesFiles: true }),
    b: contract({ readOnly: false }),
    forth: ["list takesFiles: no longer takes files"],
    back: [],
  },
  {
    name: "annotations alone changed",
    a: contract({
      input: {
        ...object({ id: text({ description: "The ID." }) }, ["id"]),
        title: "Input",
      },
    }),
    b: contract({
      input: object({ id: text({ description: "Its ID.", examples: ["1"] }) }, [
        "id",
      ]),
    }),
    forth: [],
    back: [],
  },
  {
    name: "keys in another order",
    a: contract({ input: object({ q: text() }, ["q"]) }),
    b: contract({
      input: {
        required: ["q"],
        properties: { q: { type: "string" } },
        type: "object",
        additionalProperties: false,
      },
    }),
    forth: [],
    back: [],
  },
  {
    name: "a property named like an annotation retyped",
    a: contract({ output: object({ description: text() }, ["description"]) }),
    b: contract({
      output: object({ description: { type: "number" } }, ["description"]),
    }),
    forth: ["list output.description: may answer what it didn't"],
    back: ["list output.description: may answer what it didn't"],
  },
  {
    name: "a nested input property made required",
    a: contract({
      input: object({ end: object({ at: text(), zone: text() }, ["at"]) }, [
        "end",
      ]),
    }),
    b: contract({
      input: object(
        { end: object({ at: text(), zone: text() }, ["at", "zone"]) },
        ["end"]
      ),
    }),
    forth: ["list input.end.zone: is required now"],
    back: [],
  },
  {
    name: "a property of an array's items made required",
    a: contract({
      input: object(
        { to: { type: "array", items: object({ name: text() }) } },
        ["to"]
      ),
    }),
    b: contract({
      input: object(
        { to: { type: "array", items: object({ name: text() }, ["name"]) } },
        ["to"]
      ),
    }),
    forth: ["list input.to[].name: is required now"],
    back: [],
  },
  {
    name: "a union reordered",
    a: answers({ anyOf: [text(), number] }),
    b: answers({ anyOf: [number, text()] }),
    forth: [],
    back: [],
  },
  {
    name: "a union holding a pattern reordered",
    a: takes({ anyOf: [text({ pattern: "^a" }), number] }),
    b: takes({ anyOf: [number, text({ pattern: "^a" })] }),
    forth: [],
    back: [],
  },
  {
    // Each member it took has its counterpart still: the one added takes
    // only what no caller sent before.
    name: "a union holding a pattern given another member",
    a: takes({ anyOf: [text({ pattern: "^a" }), { type: "boolean" }] }),
    b: takes({ anyOf: [text({ pattern: "^a" }), number, { type: "boolean" }] }),
    forth: [],
    back: [
      "list input.v: takes less than it did",
      "list input.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
  },
  {
    name: "a nullable object reordered while a pattern is added in it",
    a: takes({ anyOf: [object({ id: text() }, ["id"]), nothing] }),
    b: takes({
      anyOf: [nothing, object({ id: text({ pattern: "^\\d+$" }) }, ["id"])],
    }),
    forth: ["list input.v.id: must match a pattern it didn't have to"],
    back: [],
  },
  {
    name: "a nullable object reordered while a format in it is dropped",
    a: answers({
      anyOf: [object({ at: text({ format: "date-time" }) }, ["at"]), nothing],
    }),
    b: answers({ anyOf: [nothing, object({ at: text() }, ["at"])] }),
    forth: ["list output.v.at: may no longer be in the format it promised"],
    back: [],
  },
  {
    name: "a nullable array reordered while a pattern is added to its items",
    a: takes({ anyOf: [list(text()), nothing] }),
    b: takes({ anyOf: [nothing, list(text({ pattern: "^a" }))] }),
    forth: ["list input.v[]: must match a pattern it didn't have to"],
    back: [],
  },
  {
    name: "a nullable map reordered while a length is added to its values",
    a: takes({ anyOf: [map(text()), nothing] }),
    b: takes({ anyOf: [nothing, map(text({ minLength: 1 }))] }),
    forth: ["list input.v{}: must be longer than it had to be"],
    back: [],
  },
  {
    name: "two objects of a union swapped while a pattern is added in one",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({
      anyOf: [tagged("b", "y"), tagged("a", "x", text({ pattern: "^x" }))],
    }),
    forth: ["list input.v.x: must match a pattern it didn't have to"],
    back: [],
  },
  {
    name: "a nullable string written as a list of types or as a union",
    a: takes({ type: ["string", "null"], pattern: "^a" }),
    b: takes({ anyOf: [text({ pattern: "^a" }), nothing] }),
    forth: [],
    back: [],
  },
  {
    // A string rule constrains strings alone: the number is no string.
    name: "a string or number written as a list of types or as a union",
    a: takes({ type: ["string", "number"], pattern: "^a" }),
    b: takes({ anyOf: [text({ pattern: "^a" }), number] }),
    forth: [],
    back: [],
  },
  {
    // A value of the first object fits either: the one that holds no
    // more serves it.
    name: "a union whose objects overlap, reordered",
    a: takes({
      anyOf: [
        object({ x: text({ pattern: "^x" }) }, ["x"]),
        object({ x: text({ pattern: "^x" }), y: text() }, ["x"]),
      ],
    }),
    b: takes({
      anyOf: [
        object({ x: text({ pattern: "^x" }), y: text() }, ["x"]),
        object({ x: text({ pattern: "^x" }) }, ["x"]),
      ],
    }),
    // A union's members are one choice whatever their order.
    forth: [],
    back: [],
  },
  {
    name: "a union's object answered alone, nullable, without an optional field",
    a: answers({
      anyOf: [object({ id: text(), name: text() }, ["id"]), text()],
    }),
    b: answers({ anyOf: [object({ id: text() }, ["id"]), nothing] }),
    forth: [
      "list output.v: may be null now",
      "list output.v.name: isn't promised any more",
    ],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    // A pattern whose place has no counterpart of its shape: nothing of
    // it can be proved, whatever the descriptors say.
    name: "a string with a pattern answered as an object",
    a: answers(text({ pattern: "^a" })),
    b: answers(object({})),
    forth: [
      "list output.v: may answer what it didn't",
      "list output.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
    back: [
      "list output.v: may answer what it didn't",
      "list output.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
  },
  {
    name: "an input object made a map",
    a: takes(object({ id: text() }, ["id"])),
    b: takes(map(text())),
    forth: ["list input.v: takes less than it did"],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an output object made a map",
    a: answers(object({ id: text() }, ["id"])),
    b: answers(map(text())),
    forth: ["list output.v: may answer what it didn't"],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "a map's values made nullable",
    a: takes(map(text())),
    b: takes(map({ type: ["string", "null"] })),
    forth: [],
    back: ["list input.v{}: no longer takes null"],
  },
  {
    name: "a map's values retyped",
    a: answers(map(text())),
    b: answers(map(number)),
    forth: ["list output.v{}: may answer what it didn't"],
    back: ["list output.v{}: may answer what it didn't"],
  },
  {
    name: "an optional field of a map's values no longer answered",
    a: answers(map(object({ id: text(), name: text() }, ["id"]))),
    b: answers(map(object({ id: text() }, ["id"]))),
    forth: ["list output.v{}.name: isn't promised any more"],
    back: [],
  },
  {
    name: "an optional field of an array's items no longer answered",
    a: answers(list(object({ id: text(), name: text() }, ["id"]))),
    b: answers(list(object({ id: text() }, ["id"]))),
    forth: ["list output.v[].name: isn't promised any more"],
    back: [],
  },
  {
    name: "an optional field of a union's object no longer answered",
    a: answers({
      anyOf: [object({ id: text(), name: text() }, ["id"]), text()],
    }),
    b: answers({ anyOf: [text(), object({ id: text() }, ["id"])] }),
    forth: ["list output.v.name: isn't promised any more"],
    back: [],
  },
  {
    name: "two objects of an answer's union swapped",
    a: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: answers({ anyOf: [tagged("b", "y"), tagged("a", "x")] }),
    forth: [],
    back: [],
  },
  {
    // Two objects of the answer could each be what the one before became:
    // the one that still declares `n` keeps its promise. Back, `m` is a
    // sibling's field, so the object answered with `n` can't be read as
    // the one that declared `m`.
    name: "an answer's object that two objects could have become",
    a: answers({ anyOf: [object({ x: text(), n: text() }, ["x"]), text()] }),
    b: answers({
      anyOf: [
        object({ x: text(), m: text() }, ["x"]),
        object({ x: text(), n: text(), o: text() }, ["x"]),
        text(),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    // Neither object it could have become declares all it did.
    name: "an answer's object split in two",
    a: answers({
      anyOf: [object({ x: text(), n: text(), p: text() }, ["x"]), text()],
    }),
    b: answers({
      anyOf: [
        object({ x: text(), n: text() }, ["x"]),
        object({ x: text(), p: text() }, ["x"]),
        text(),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    // A value with `y` was read as the member that declares `y`: its `x`
    // was promised a format. Read as the member without `y`, it isn't.
    name: "an answer's wider object of two overlapping drops a format",
    a: answers({
      anyOf: [
        object({ x: text() }, ["x"]),
        object({ x: text({ format: "date-time" }), y: text() }, ["x", "y"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ x: text() }, ["x"]),
        object({ x: text(), y: text() }, ["x", "y"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's wider object of two overlapping drops a pattern",
    a: answers({
      anyOf: [
        object({ x: text() }, ["x"]),
        object({ x: text({ pattern: "^\\d+$" }), y: text() }, ["x", "y"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ x: text() }, ["x"]),
        object({ x: text(), y: text() }, ["x", "y"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    // A reader sees `n` and can't tell whether it holds a string or a
    // number: the member that declared `n` promised a number.
    name: "an answer's object given a field its sibling declares as another type",
    a: answers({
      anyOf: [object({}), object({ x: text(), n: number }, ["x", "n"])],
    }),
    b: answers({
      anyOf: [
        object({ n: text() }, ["n"]),
        object({ x: text(), n: number }, ["x", "n"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's object given a field a sibling in a nested union declares",
    a: answers({
      anyOf: [object({}), { anyOf: [object({ n: number }, ["n"]), text()] }],
    }),
    b: answers({
      anyOf: [
        object({ n: text() }, ["n"]),
        { anyOf: [object({ n: number }, ["n"]), text()] },
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "a nested union's object given a field an outer sibling declares",
    a: answers({
      anyOf: [object({ n: number }, ["n"]), { anyOf: [object({}), text()] }],
    }),
    b: answers({
      anyOf: [
        object({ n: number }, ["n"]),
        { anyOf: [object({ n: text() }, ["n"]), text()] },
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    // The same member, its union written in another order, beside one
    // that could also have been what it became.
    name: "an answer's object whose union is reordered beside an overlapping one",
    a: answers({
      anyOf: [
        object({ x: text(), n: { anyOf: [text(), number] } }, ["x"]),
        text(),
      ],
    }),
    b: answers({
      anyOf: [
        object({ x: text(), n: { anyOf: [number, text()] } }, ["x"]),
        object({ x: text(), m: text() }, ["x"]),
        text(),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's union given a member",
    a: answers(text()),
    b: answers({ anyOf: [text(), number] }),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input minimum raised",
    a: takes({ type: "integer", minimum: 0 }),
    b: takes({ type: "integer", minimum: 1 }),
    forth: ["list input.v: takes less than it did"],
    back: [],
  },
  {
    name: "an output maximum raised",
    a: answers({ type: "integer", maximum: 10 }),
    b: answers({ type: "integer", maximum: 20 }),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input integer taken as any number",
    a: takes({ type: "integer" }),
    b: takes(number),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an input array given a fewest number of items",
    a: takes(list(text())),
    b: takes(list(text(), { minItems: 1 })),
    forth: ["list input.v: takes less than it did"],
    back: [],
  },
  {
    name: "an output array's most items raised",
    a: answers(list(text(), { maxItems: 10 })),
    b: answers(list(text(), { maxItems: 20 })),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input constant changed",
    a: takes({ type: "string", const: "a" }),
    b: takes({ type: "string", const: "b" }),
    forth: ["list input.v: takes less than it did"],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an output string answered as a constant",
    a: answers(text()),
    b: answers({ type: "string", const: "a" }),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "a default and a schema's dialect changed, annotations alone",
    a: takes({ type: "integer", default: 10 }),
    b: contract({
      input: {
        ...object({ v: { type: "integer", default: 20 } }, ["v"]),
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    }),
    forth: [],
    back: [],
  },
  {
    name: "an enum's values reordered",
    a: takes({ enum: ["a", "b"] }),
    b: takes({ type: "string", enum: ["b", "a"] }),
    forth: [],
    back: [],
  },
  {
    // Core holds a permission's actions to the tool each runs.
    name: "another tool run",
    a: contract(),
    b: contract({ tool: "items.search" }),
    forth: ["list tool: runs another tool"],
    back: ["list tool: runs another tool"],
  },
  {
    // One level down from the overlapping objects above: a value whose
    // `a` has `y` was read as the member that declares it.
    name: "overlapping answer objects, the wider's nested format dropped",
    a: answers({
      anyOf: [
        object({ a: object({ x: text() }, ["x"]) }, ["a"]),
        object(
          {
            a: object({ x: text({ format: "date-time" }), y: text() }, [
              "x",
              "y",
            ]),
          },
          ["a"]
        ),
      ],
    }),
    b: answers({
      anyOf: [
        object({ a: object({ x: text() }, ["x"]) }, ["a"]),
        object({ a: object({ x: text(), y: text() }, ["x", "y"]) }, ["a"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "overlapping answer arrays, the wider items' format dropped",
    a: answers({
      anyOf: [
        list(object({ x: text() }, ["x"])),
        list(
          object({ x: text({ format: "date-time" }), y: text() }, ["x", "y"])
        ),
      ],
    }),
    b: answers({
      anyOf: [
        list(object({ x: text() }, ["x"])),
        list(object({ x: text(), y: text() }, ["x", "y"])),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "overlapping answer maps, the wider values' format dropped",
    a: answers({
      anyOf: [
        map(object({ x: text() }, ["x"])),
        map(
          object({ x: text({ format: "date-time" }), y: text() }, ["x", "y"])
        ),
      ],
    }),
    b: answers({
      anyOf: [
        map(object({ x: text() }, ["x"])),
        map(object({ x: text(), y: text() }, ["x", "y"])),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's nested object given a field a sibling declares as another type",
    a: answers({
      anyOf: [
        object({ a: object({}) }, ["a"]),
        object({ a: object({ x: text(), n: number }, ["x", "n"]) }, ["a"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ a: object({ n: text() }, ["n"]) }, ["a"]),
        object({ a: object({ x: text(), n: number }, ["x", "n"]) }, ["a"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    // With the next row, three versions: this one serves, and so must
    // the next step only if the whole does.
    name: "an answer's nested object that two objects could have become",
    a: answers({
      anyOf: [
        object({ a: object({ x: text(), n: text() }, ["x"]) }, ["a"]),
        text(),
      ],
    }),
    b: answers({
      anyOf: [
        object({ a: object({ x: text(), m: text() }, ["x"]) }, ["a"]),
        object({ a: object({ x: text(), n: text(), o: text() }, ["x"]) }, [
          "a",
        ]),
        text(),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's nested object given a field a sibling declares, after it could have become either",
    a: answers({
      anyOf: [
        object({ a: object({ x: text(), m: text() }, ["x"]) }, ["a"]),
        object({ a: object({ x: text(), n: text(), o: text() }, ["x"]) }, [
          "a",
        ]),
        text(),
      ],
    }),
    b: answers({
      anyOf: [
        object({ a: object({ x: text(), m: text(), n: number }, ["x"]) }, [
          "a",
        ]),
        object({ a: object({ x: text(), n: text(), o: text() }, ["x"]) }, [
          "a",
        ]),
        text(),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "a nullable input given another type",
    a: takes({ type: ["string", "null"] }),
    b: takes({ type: ["string", "number", "null"] }),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "a nullable answer of two types narrowed to one",
    a: answers({ type: ["string", "number", "null"] }),
    b: answers({ type: ["string", "null"] }),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "a nullable answer of two types narrowed to null",
    a: answers({ type: ["string", "number", "null"] }),
    b: answers(nothing),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "a nullable answer narrowed to null",
    a: answers({ type: ["string", "null"] }),
    b: answers(nothing),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "a nullable answer's union narrowed to its object, given a field",
    a: answers({ anyOf: [object({ x: text() }, ["x"]), text(), nothing] }),
    b: answers({
      anyOf: [object({ x: text(), z: text() }, ["x"]), nothing],
    }),
    forth: [],
    back: [
      "list output.v: may answer what it didn't",
      "list output.v.z: isn't promised any more",
    ],
  },
  {
    name: "an answer's field that a map beside its object reads as another type",
    a: answers({
      anyOf: [
        object({ k: object({}) }, ["k"]),
        map(object({ n: number }, ["n"])),
      ],
    }),
    b: answers(object({ k: object({ n: text() }, ["n"]) }, ["k"])),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's map value that an object beside its map reads as another type",
    a: answers({
      anyOf: [map(object({})), object({ f: object({ n: number }, ["n"]) })],
    }),
    b: answers(map(object({ n: text() }, ["n"]))),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's field that a union beside its object reads as another type",
    a: answers({
      anyOf: [
        object({ k: object({ m: object({}) }, ["m"]) }, ["k"]),
        object(
          {
            k: {
              anyOf: [
                object({ m: object({ n: number }, ["n"]) }, ["m"]),
                text(),
              ],
            },
          },
          ["k"]
        ),
      ],
    }),
    b: answers(
      object({ k: object({ m: object({ n: text() }, ["n"]) }, ["m"]) }, ["k"])
    ),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's object beside a map, a field dropped",
    a: answers({ anyOf: [object({ x: text() }), map(number)] }),
    b: answers({ anyOf: [object({}), map(number)] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's object beside a map, a field answered again as another type",
    a: answers({ anyOf: [object({}), map(number)] }),
    b: answers({ anyOf: [object({ x: number }), map(number)] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's map of objects beside an object, a field dropped",
    a: answers({
      anyOf: [map(object({ x: text() })), object({ k: text() }, ["k"])],
    }),
    b: answers({ anyOf: [map(object({})), object({ k: text() }, ["k"])] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's map of objects beside an object, a field answered again as another type",
    a: answers({ anyOf: [map(object({})), object({ k: text() }, ["k"])] }),
    b: answers({
      anyOf: [map(object({ x: number })), object({ k: text() }, ["k"])],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's object beside any JSON, a field dropped",
    a: answers({ anyOf: [object({ x: text() }), {}] }),
    b: answers({ anyOf: [object({}), {}] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's object beside any JSON, a field answered again as another type",
    a: answers({ anyOf: [object({}), {}] }),
    b: answers({ anyOf: [object({ x: number }), {}] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's object beside one whose body is any JSON, a format dropped",
    a: answers({
      anyOf: [
        object({ body: {} }, ["body"]),
        object({ body: object({ x: text({ format: "date-time" }) }, ["x"]) }, [
          "body",
        ]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ body: {} }, ["body"]),
        object({ body: object({ x: text(), y: text() }, ["x"]) }, ["body"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's tagged union given a member",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({ anyOf: [tagged("a", "x"), tagged("b", "y"), tagged("c", "z")] }),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an answer's tagged union given a member",
    a: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: answers({
      anyOf: [tagged("a", "x"), tagged("b", "y"), tagged("c", "z")],
    }),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input's tagged member given a field",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({
      anyOf: [
        object({ kind: { type: "string", const: "a" }, x: text(), w: text() }, [
          "kind",
          "x",
        ]),
        tagged("b", "y"),
      ],
    }),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an answer's tagged member given a field",
    a: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: answers({
      anyOf: [
        object({ kind: { type: "string", const: "a" }, x: text(), w: text() }, [
          "kind",
          "x",
        ]),
        tagged("b", "y"),
      ],
    }),
    forth: [],
    back: ["list output.v.w: isn't promised any more"],
  },
  {
    name: "an input's tagged member renamed",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({ anyOf: [tagged("a", "x"), tagged("c", "y")] }),
    forth: ["list input.v: takes less than it did"],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an answer's tagged member renamed",
    a: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: answers({ anyOf: [tagged("a", "x"), tagged("c", "y")] }),
    forth: ["list output.v: may answer what it didn't"],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "a union that can't be told apart described",
    a: answers({
      anyOf: [object({ x: text({ pattern: "^a" }) }), object({ y: text() })],
    }),
    b: answers({
      anyOf: [
        object({ x: text({ pattern: "^a", description: "The x." }) }),
        { ...object({ y: text() }), description: "A y." },
      ],
    }),
    forth: [],
    back: [],
  },
  {
    name: "a union that can't be told apart given a pattern",
    a: takes({ anyOf: [object({ x: text() }), object({ y: text() })] }),
    b: takes({
      anyOf: [object({ x: text({ pattern: "^a" }) }), object({ y: text() })],
    }),
    forth: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's objects whose tags overlap, a field dropped",
    a: answers({
      anyOf: [
        object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"]),
        object({ kind: { const: "b" }, y: text() }, ["kind", "y"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ kind: { enum: ["a", "b"] } }, ["kind"]),
        object({ kind: { const: "b" }, y: text() }, ["kind", "y"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's tagged object beside one without the tag, given a field",
    a: answers({ anyOf: [tagged("a", "x"), object({ y: text() }, ["y"])] }),
    b: answers({
      anyOf: [tagged("a", "x"), object({ y: text(), z: text() }, ["y"])],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's tagged union narrowed to an object without the tag",
    a: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: answers(object({ x: text() }, ["x"])),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's union of two constants reordered",
    a: takes({ anyOf: [{ const: "a" }, { const: 1 }] }),
    b: takes({ anyOf: [{ const: 1 }, { const: "a" }] }),
    forth: [],
    back: [],
  },
  {
    name: "an answer's objects with an optional tag, reordered, one given a pattern",
    a: answers({
      anyOf: [
        object({ kind: { const: "a" }, x: text() }, ["x"]),
        object({ kind: { const: "b" }, y: text() }, ["y"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ kind: { const: "b" }, y: text({ pattern: "^y" }) }, ["y"]),
        object({ kind: { const: "a" }, x: text() }, ["x"]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's objects with a nullable tag, reordered, one given a pattern",
    a: answers({
      anyOf: [
        object({ kind: { anyOf: [{ const: "a" }, nothing] }, x: text() }, [
          "kind",
          "x",
        ]),
        object({ kind: { anyOf: [{ const: "b" }, nothing] }, y: text() }, [
          "kind",
          "y",
        ]),
      ],
    }),
    b: answers({
      anyOf: [
        object(
          {
            kind: { anyOf: [{ const: "b" }, nothing] },
            y: text({ pattern: "^y" }),
          },
          ["kind", "y"]
        ),
        object({ kind: { anyOf: [{ const: "a" }, nothing] }, x: text() }, [
          "kind",
          "x",
        ]),
      ],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's objects tagged by an enum, one holding a pattern, reordered",
    a: answers({
      anyOf: [
        object({ kind: { enum: ["a"] }, x: text({ pattern: "^a" }) }, [
          "kind",
          "x",
        ]),
        object({ kind: { enum: ["b"] }, y: text() }, ["kind", "y"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ kind: { enum: ["b"] }, y: text() }, ["kind", "y"]),
        object({ kind: { enum: ["a"] }, x: text({ pattern: "^a" }) }, [
          "kind",
          "x",
        ]),
      ],
    }),
    forth: [],
    back: [],
  },
  {
    name: "an answer's union given null inside a nested union",
    a: answers({ anyOf: [text(), number, { type: "boolean" }] }),
    b: answers({
      anyOf: [{ anyOf: [text(), number, nothing] }, { type: "boolean" }],
    }),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input's integer and number beside a string, its pattern changed",
    a: takes({
      anyOf: [{ type: "integer" }, number, text({ pattern: "^a" })],
    }),
    b: takes({
      anyOf: [{ type: "integer" }, number, text({ pattern: "^b" })],
    }),
    forth: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's union that can't be told apart no longer null",
    a: answers({
      anyOf: [
        object({ x: text({ pattern: "^a" }) }),
        object({ y: text() }),
        nothing,
      ],
    }),
    b: answers({
      anyOf: [object({ x: text({ pattern: "^a" }) }), object({ y: text() })],
    }),
    forth: [],
    back: ["list output.v: may be null now"],
  },
  {
    name: "an input's object, its tag a union of one constant, become a tagged union whose member holds a format",
    a: takes(
      object({ kind: { anyOf: [{ const: "a" }] }, email: text() }, [
        "kind",
        "email",
      ])
    ),
    b: takes({
      anyOf: [
        object({ kind: { const: "a" }, email: text({ format: "email" }) }, [
          "kind",
          "email",
        ]),
        object({ kind: { const: "b" }, count: number }, ["kind", "count"]),
      ],
    }),
    forth: ["list input.v.email: must be in a format it didn't have to"],
    back: [
      "list input.v: takes less than it did",
      "list input.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
  },
  {
    name: "an answer's tagged union whose member holds a format become one object, its tag a union of one constant",
    a: answers({
      anyOf: [
        object({ kind: { const: "a" }, email: text({ format: "email" }) }, [
          "kind",
          "email",
        ]),
        object({ kind: { const: "b" }, count: number }, ["kind", "count"]),
      ],
    }),
    b: answers(
      object({ kind: { anyOf: [{ const: "a" }] }, email: text() }, [
        "kind",
        "email",
      ])
    ),
    forth: ["list output.v.email: may no longer be in the format it promised"],
    back: [
      "list output.v: may answer what it didn't",
      "list output.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
  },
  {
    name: "an answer's two tag fields, each a union of one constant on another side, a format dropped",
    a: answers({
      anyOf: [
        object(
          {
            kind: { anyOf: [{ const: "a" }] },
            type: { const: "x" },
            email: text({ format: "email" }),
          },
          ["kind", "type", "email"]
        ),
        object(
          {
            kind: { anyOf: [{ const: "b" }] },
            type: { const: "y" },
            count: number,
          },
          ["kind", "type", "count"]
        ),
      ],
    }),
    b: answers({
      anyOf: [
        object(
          {
            kind: { const: "a" },
            type: { anyOf: [{ const: "x" }] },
            email: text(),
          },
          ["kind", "type", "email"]
        ),
        object(
          {
            kind: { const: "b" },
            type: { anyOf: [{ const: "y" }] },
            count: number,
          },
          ["kind", "type", "count"]
        ),
      ],
    }),
    forth: ["list output.v.email: may no longer be in the format it promised"],
    back: [],
  },
  {
    name: "an answer's tagged union narrowed to its member tagged by an enum",
    a: answers({
      anyOf: [
        object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"]),
        object({ kind: { const: "c" }, y: text() }, ["kind", "y"]),
      ],
    }),
    b: answers(
      object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"])
    ),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "an answer's object tagged by an enum narrowed to one of its values",
    a: answers(
      object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"])
    ),
    b: answers(object({ kind: { const: "a" }, x: text() }, ["kind", "x"])),
    forth: [],
    back: ["list output.v.kind: may answer what it didn't"],
  },
  {
    name: "an input's object tagged by a constant widened to an enum",
    a: takes(object({ kind: { const: "a" }, x: text() }, ["kind", "x"])),
    b: takes(object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"])),
    forth: [],
    back: ["list input.v.kind: takes less than it did"],
  },
  {
    name: "an input's object tagged by an enum given a member",
    a: takes(object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"])),
    b: takes({
      anyOf: [
        object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"]),
        object({ kind: { const: "c" }, y: text() }, ["kind", "y"]),
      ],
    }),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an answer's member tagged by an enum, its pattern dropped as its union narrows to it",
    a: answers({
      anyOf: [
        object({ kind: { enum: ["a", "b"] }, x: text({ pattern: "^a" }) }, [
          "kind",
          "x",
        ]),
        object({ kind: { const: "c" }, y: text() }, ["kind", "y"]),
      ],
    }),
    b: answers(
      object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"])
    ),
    forth: ["list output.v.x: may no longer match the pattern it promised"],
    back: [
      "list output.v: may answer what it didn't",
      "list output.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
  },
  {
    name: "an answer's string beside any JSON, reordered",
    a: answers({ anyOf: [{}, text({ pattern: "^a" })] }),
    b: answers({ anyOf: [text({ pattern: "^a" }), {}] }),
    forth: [],
    back: [],
  },
  {
    name: "an input's tagged union given any JSON beside it",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({ anyOf: [tagged("a", "x"), tagged("b", "y"), {}] }),
    forth: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's object tagged by an enum split in two, one given a pattern",
    a: takes(object({ kind: { enum: ["a", "b"] }, x: text() }, ["kind", "x"])),
    b: takes({
      anyOf: [
        object({ kind: { const: "a" }, x: text() }, ["kind", "x"]),
        object({ kind: { const: "b" }, x: text({ pattern: "^x" }) }, [
          "kind",
          "x",
        ]),
      ],
    }),
    forth: [
      "list input.v: takes less than it did",
      "list input.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
    back: [],
  },
  {
    name: "an input of null alone given objects that can't be told apart, one holding a pattern",
    a: takes(nothing),
    b: takes({
      anyOf: [
        nothing,
        object({ x: text({ pattern: "^x" }) }),
        object({ y: text() }),
      ],
    }),
    forth: [],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's enum of one value written as that constant",
    a: takes({ enum: ["a"] }),
    b: takes({ const: "a" }),
    forth: [],
    back: [],
  },
  {
    name: "an answer's constant written as an enum of that one value",
    a: answers({ const: "a" }),
    b: answers({ enum: ["a"] }),
    forth: [],
    back: [],
  },
  {
    name: "an answer's union that can't be told apart narrowed to an enum its string takes",
    a: answers({
      anyOf: [
        object({ x: text() }, ["x"]),
        object({ y: text() }, ["y"]),
        text(),
      ],
    }),
    b: answers({ enum: ["a", "b"] }),
    // Each value is a constant, which the string takes, as it takes one.
    forth: [],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's enum given as a union of an enum and a constant",
    a: takes({ enum: ["a", "b"] }),
    b: takes({ anyOf: [{ enum: ["a"] }, { const: "b" }] }),
    forth: [],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's untagged objects holding a pattern, one's required names reordered",
    a: takes({
      anyOf: [
        {
          type: "object",
          properties: { a: text({ pattern: "^a" }), b: text() },
          required: ["a", "b"],
          additionalProperties: false,
        },
        object({ a: text(), c: text() }, ["a", "c"]),
      ],
    }),
    b: takes({
      anyOf: [
        {
          type: "object",
          properties: { a: text({ pattern: "^a" }), b: text() },
          required: ["b", "a"],
          additionalProperties: false,
        },
        object({ a: text(), c: text() }, ["a", "c"]),
      ],
    }),
    forth: [],
    back: [],
  },
  {
    name: "an answer's untagged objects holding a pattern, one's empty required left out",
    a: answers({
      anyOf: [
        {
          type: "object",
          properties: { a: text({ pattern: "^a" }), b: text() },
          required: [],
          additionalProperties: false,
        },
        object({ a: text(), c: text() }, ["a", "c"]),
      ],
    }),
    b: answers({
      anyOf: [
        {
          type: "object",
          properties: { a: text({ pattern: "^a" }), b: text() },
          additionalProperties: false,
        },
        object({ a: text(), c: text() }, ["a", "c"]),
      ],
    }),
    forth: [],
    back: [],
  },
  {
    name: "a nullable answer written with a constant null or as a type",
    a: answers({ type: ["string", "null"], pattern: "^a" }),
    b: answers({ anyOf: [text({ pattern: "^a" }), { const: null }] }),
    forth: [],
    back: [],
  },
  {
    name: "an answer's objects tagged by a number and by a string, reordered",
    a: answers({
      anyOf: [
        object({ kind: { const: 1 }, x: text({ pattern: "^a" }) }, [
          "kind",
          "x",
        ]),
        object({ kind: { const: "1" }, y: text() }, ["kind", "y"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ kind: { const: "1" }, y: text() }, ["kind", "y"]),
        object({ kind: { const: 1 }, x: text({ pattern: "^a" }) }, [
          "kind",
          "x",
        ]),
      ],
    }),
    forth: [],
    back: [],
  },
  {
    name: "an input's objects tagged by a boolean and by a string, one given a pattern",
    a: takes({
      anyOf: [
        object({ kind: { const: true }, x: text() }, ["kind", "x"]),
        object({ kind: { const: "true" }, y: text() }, ["kind", "y"]),
      ],
    }),
    b: takes({
      anyOf: [
        object({ kind: { const: true }, x: text({ pattern: "^a" }) }, [
          "kind",
          "x",
        ]),
        object({ kind: { const: "true" }, y: text() }, ["kind", "y"]),
      ],
    }),
    forth: ["list input.v.x: must match a pattern it didn't have to"],
    back: [],
  },
  {
    name: "an answer's objects told apart by their second tag field alone, reordered",
    a: answers({
      anyOf: [
        object(
          {
            kind: { const: "a" },
            type: { const: "x" },
            v: text({ pattern: "^a" }),
          },
          ["kind", "type", "v"]
        ),
        object({ type: { const: "y" }, w: text() }, ["type", "w"]),
      ],
    }),
    b: answers({
      anyOf: [
        object({ type: { const: "y" }, w: text() }, ["type", "w"]),
        object(
          {
            kind: { const: "a" },
            type: { const: "x" },
            v: text({ pattern: "^a" }),
          },
          ["kind", "type", "v"]
        ),
      ],
    }),
    forth: [],
    back: [],
  },
  {
    name: "an input's tagged union taking any JSON instead",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({}),
    forth: [],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's tagged union holding a pattern taking any JSON instead",
    a: takes({
      anyOf: [tagged("a", "x", text({ pattern: "^a" })), tagged("b", "y")],
    }),
    b: takes({}),
    forth: [],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
      "list input.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
  },
  {
    name: "an answer's tagged union holding a pattern answering any JSON instead",
    a: answers({
      anyOf: [tagged("a", "x", text({ pattern: "^a" })), tagged("b", "y")],
    }),
    b: answers({}),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
      "list output.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
    back: [],
  },
  {
    name: "an input's union that can't be told apart, holding a pattern, taking any JSON instead",
    a: takes({
      anyOf: [object({ x: text({ pattern: "^a" }) }), object({ y: text() })],
    }),
    b: takes({}),
    forth: [],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's union that can't be told apart answering any JSON instead",
    a: answers({ anyOf: [object({ x: text() }), object({ y: text() })] }),
    b: answers({}),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [],
  },
  {
    name: "an answer's string beside any JSON, its pattern changed",
    a: answers({ anyOf: [{}, text({ pattern: "^a" })] }),
    b: answers({ anyOf: [{}, text({ pattern: "^b" })] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's map given a string beside it",
    a: answers(map(text({ pattern: "^a" }))),
    b: answers({ anyOf: [map(text({ pattern: "^a" })), text()] }),
    forth: [
      "list output.v: may answer what it didn't",
      "list output.v: has string rules where its shapes don't line up, so nothing of it can be proved",
    ],
    back: [],
  },
  {
    name: "an answer's map become tagged objects",
    a: answers(map(text())),
    b: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's tagged objects become ones that can't be told apart",
    a: answers({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: answers({
      anyOf: [object({ x: text() }, ["x"]), object({ y: text() }, ["y"])],
    }),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input's tagged objects become ones that can't be told apart",
    a: takes({ anyOf: [tagged("a", "x"), tagged("b", "y")] }),
    b: takes({
      anyOf: [object({ x: text() }, ["x"]), object({ y: text() }, ["y"])],
    }),
    forth: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an answer's union narrowed to a member of another kind",
    a: answers({ anyOf: [object({ x: text() }, ["x"]), text()] }),
    b: answers(text()),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "any JSON taken where a string was",
    a: takes(text()),
    b: takes({}),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "any JSON answered where a string was",
    a: answers(text()),
    b: answers({}),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input's pattern changed",
    a: takes(text({ pattern: "^a" })),
    b: takes(text({ pattern: "^b" })),
    forth: ["list input.v: must match a pattern it didn't have to"],
    back: ["list input.v: must match a pattern it didn't have to"],
  },
  {
    name: "an answer's format changed",
    a: answers(text({ format: "date" })),
    b: answers(text({ format: "date-time" })),
    forth: ["list output.v: may no longer be in the format it promised"],
    back: ["list output.v: may no longer be in the format it promised"],
  },
  {
    name: "two objects of an input's union merged into one",
    a: takes({
      anyOf: [object({ x: text() }, ["x"]), object({ y: text() }, ["y"])],
    }),
    b: takes(object({ x: text(), y: text() })),
    forth: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list input.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    // Back, it serves every reader, but neither object declares both
    // fields the one before did: the rule can't pair them, so it breaks.
    name: "two objects of an answer's union merged into one",
    a: answers({
      anyOf: [object({ x: text() }, ["x"]), object({ y: text() }, ["y"])],
    }),
    b: answers(object({ x: text(), y: text() })),
    forth: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
    back: [
      "list output.v: its members can't be told apart, so any change needs a new major",
    ],
  },
  {
    name: "an input enum taken as any string",
    a: takes({ enum: ["a", "b"] }),
    b: takes(text()),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an answer's string answered as an enum",
    a: answers(text()),
    b: answers({ enum: ["a", "b"] }),
    forth: [],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "an input constant taken as an enum",
    a: takes({ type: "string", const: "a" }),
    b: takes({ enum: ["a", "b"] }),
    forth: [],
    back: ["list input.v: takes less than it did"],
  },
  {
    // Forth, the enum's values match the pattern, but no pattern is
    // proved to hold of an enum: the annoying side, on purpose.
    name: "an input enum taken as a string with a pattern",
    a: takes({ enum: ["a", "b"] }),
    b: takes(text({ pattern: "^[ab]$" })),
    forth: ["list input.v: must match a pattern it didn't have to"],
    back: ["list input.v: takes less than it did"],
  },
  {
    name: "an answer's string with a pattern answered as an enum",
    a: answers(text({ pattern: "^[ab]$" })),
    b: answers({ enum: ["a", "b"] }),
    forth: ["list output.v: may no longer match the pattern it promised"],
    back: ["list output.v: may answer what it didn't"],
  },
  {
    name: "an answer's minimum lowered",
    a: answers({ type: "integer", minimum: 1 }),
    b: answers({ type: "integer", minimum: 0 }),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an answer's fewest items lowered",
    a: answers(list(text(), { minItems: 1 })),
    b: answers(list(text())),
    forth: ["list output.v: may answer what it didn't"],
    back: [],
  },
  {
    name: "an input's most items lowered",
    a: takes(list(text(), { maxItems: 20 })),
    b: takes(list(text(), { maxItems: 10 })),
    forth: ["list input.v: takes less than it did"],
    back: [],
  },
];

describe(contractBreaks, () => {
  test.each(rows)("$name", ({ a, b, forth, back }) => {
    expect(breaks(a, b)).toStrictEqual(forth);
    expect(breaks(b, a)).toStrictEqual(back);
  });

  test("an action's class, record or mail rules changing break nothing", () => {
    const changes: Partial<RecordedAction>[] = [
      { readOnly: false },
      { reach: "others" },
      { resource: "id" },
      { mail: true },
    ];
    for (const change of changes) {
      expect(breaks(contract(), contract(change))).toStrictEqual([]);
      expect(breaks(contract(change), contract())).toStrictEqual([]);
    }
  });

  test("a schema that can't be read is a break, never a pass", () => {
    const tampered = contract({ input: { $ref: "#/definitions/item" } });
    expect(breaks(contract(), tampered)).toStrictEqual([
      "list input: can't be read, so nothing of it can be proved",
    ]);
    expect(breaks(tampered, contract())).toStrictEqual([
      "list input: can't be read, so nothing of it can be proved",
    ]);
    // A cycle, which no JSON text holds, is read as unreadable, not thrown.
    const cyclic: Schema = { type: "object" };
    cyclic.properties = { self: cyclic };
    expect(breaks(contract(), contract({ output: cyclic }))).toStrictEqual([
      "list output: can't be read, so nothing of it can be proved",
    ]);
    // A keyword outside the allow-list, and a depth past the reader's,
    // even compared with itself.
    let deep: Schema = text();
    for (let level = 0; level < 40; level += 1) {
      deep = object({ inner: deep });
    }
    const refused: Schema[] = [
      { oneOf: [text()] },
      { allOf: [text()] },
      { not: text() },
      text({ format: "uuid" }),
      { type: "array", items: [text()] },
      { type: "array", prefixItems: [text()], items: text() },
    ];
    for (const input of [...refused, deep]) {
      expect(breaks(contract({ input }), contract({ input }))).toStrictEqual([
        "list input: can't be read, so nothing of it can be proved",
      ]);
    }
  });

  test("a constraint checked at run time that the rule can't compare makes a schema unreadable to it", () => {
    // Each is read by bindings and enforced on every call
    // (contract-schema-check.ts), but neither its descriptor nor the
    // string rules compared hold it: adding one would pass unseen.
    const unseen: Schema[] = [
      { anyOf: [number, nothing], minimum: 1 },
      { anyOf: [number, nothing], type: "integer" },
      { anyOf: [list(text()), nothing], minItems: 1 },
      { anyOf: [text(), nothing], pattern: "^a" },
      { enum: ["a", "b"], pattern: "^a" },
      { enum: ["a", "b"], type: "number" },
      { type: "integer", const: 1, minimum: 2 },
      { type: "string", const: 1 },
      list(text(), { minItems: 1.5 }),
      list(text(), { maxItems: -1 }),
      list({ anyOf: [number, nothing], minimum: 1 }),
      map({ anyOf: [number, nothing], minimum: 1 }),
    ];
    for (const v of unseen) {
      expect(readable(object({ v }, ["v"]))).toBeTruthy();
      expect(breaks(takes(text()), takes(v))).toStrictEqual([
        "list input: can't be read, so nothing of it can be proved",
      ]);
      expect(breaks(answers(v), answers(v))).toStrictEqual([
        "list output: can't be read, so nothing of it can be proved",
      ]);
    }
  });

  test("a union of overlapping members nested deep, or of many members, is compared at once", () => {
    // Tried each member against each other: millions of comparisons.
    expect(
      breaks(answers(arrays(text())), answers(arrays(text())))
    ).toStrictEqual([]);
    expect(
      breaks(
        answers(arrays(text({ format: "email" }))),
        answers(arrays(text()))
      )
    ).toStrictEqual([
      "list output.v: its members can't be told apart, so any change needs a new major",
    ]);
    expect(breaks(takes(many(text())), takes(many(text())))).toStrictEqual([]);
    expect(
      breaks(takes(many(text())), takes(many(text({ pattern: "^a" }))))
    ).toStrictEqual(["list input.v.x: must match a pattern it didn't have to"]);
  });

  test("a required name listed twice can't be read, and many required names are read at once", () => {
    const repeated: Schema = {
      type: "object",
      properties: { x: text() },
      required: Array.from({ length: 50_000 }, () => "x"),
      additionalProperties: false,
    };
    // Past the reader's budget, so refused, but only once it was read.
    const names = Array.from({ length: 100_000 }, (_, index) => `p${index}`);
    const wide = object(
      Object.fromEntries(names.map((name) => [name, text()])),
      names
    );
    for (const v of [object({ x: text() }, ["x", "x"]), repeated, wide]) {
      expect(readable(v)).toBeFalsy();
      expect(breaks(takes(v), takes(v))).toStrictEqual([
        "list input: can't be read, so nothing of it can be proved",
      ]);
    }
  });

  test("enums of many values are compared at once", () => {
    const values = Array.from({ length: 9990 }, (_, index) => `e${index}`);
    expect(
      breaks(answers({ enum: values }), answers({ enum: values.toReversed() }))
    ).toStrictEqual([]);
    expect(
      breaks(answers({ enum: values }), answers({ enum: values.slice(1) }))
    ).toStrictEqual([]);
    expect(
      breaks(answers({ enum: values.slice(1) }), answers({ enum: values }))
    ).toStrictEqual(["list output.v: may answer what it didn't"]);
  });

  test("an enum and a union of as many constants are compared at once", () => {
    const values = Array.from({ length: 9000 }, (_, index) => `e${index}`);
    // 9,000 constants, as three unions of fifty of sixty each.
    const constants: Schema = {
      anyOf: Array.from({ length: 3 }, (_, outer) => ({
        anyOf: Array.from({ length: 50 }, (__, middle) => ({
          anyOf: Array.from({ length: 60 }, (___, inner) => ({
            const: `e${outer * 3000 + middle * 60 + inner}`,
          })),
        })),
      })),
    };
    const more = [
      ...values,
      ...Array.from({ length: 990 }, (_, index) => `f${index}`),
    ];
    expect(breaks(takes({ enum: values }), takes(constants))).toStrictEqual([]);
    expect(breaks(answers(constants), answers({ enum: values }))).toStrictEqual(
      []
    );
    expect(breaks(takes({ enum: more }), takes(constants))).toStrictEqual([
      "list input.v: its members can't be told apart, so any change needs a new major",
    ]);
    expect(breaks(answers(constants), answers({ enum: more }))).toStrictEqual([
      "list output.v: its members can't be told apart, so any change needs a new major",
    ]);
  });

  test("a constant null reads as null does", () => {
    expect(read({ const: null })).toStrictEqual(read(nothing));
    expect(read({ anyOf: [text(), { const: null }] })).toStrictEqual(
      read({ type: ["string", "null"] })
    );
  });

  test("a type named twice can't be read, at once however deep", () => {
    let nested: Schema = text();
    for (let level = 0; level < 30; level += 1) {
      nested = { type: ["array", "array"], items: nested };
    }
    for (const v of [{ type: ["string", "string"] }, nested]) {
      expect(readable(object({ v }, ["v"]))).toBeFalsy();
      expect(breaks(takes(v), takes(v))).toStrictEqual([
        "list input: can't be read, so nothing of it can be proved",
      ]);
    }
  });

  test("a schema is compared as it was read, however its object answers again", () => {
    // A getter answering one schema when read and another after: only the
    // copy read is compared.
    let reads = 0;
    const shifting: Schema = { type: "object", required: ["id"] };
    Object.defineProperty(shifting, "properties", {
      enumerable: true,
      get: () => {
        reads += 1;
        return { id: reads === 1 ? text({ pattern: "^a" }) : text() };
      },
    });
    shifting.additionalProperties = false;
    expect(
      breaks(contract({ input: object({ id: text() }, ["id"]) }), {
        actions: { list: action({ input: shifting }) },
      })
    ).toStrictEqual(["list input.id: must match a pattern it didn't have to"]);
  });

  test("an answer's field left out, then answered as something else, breaks at the first step", () => {
    // Each step alone may serve the step before it; only the first one
    // shows that the last breaks the first version's bindings.
    const first = contract({
      output: object({ id: text(), name: text() }, ["id"]),
    });
    const between = contract({ output: object({ id: text() }, ["id"]) });
    const last = contract({
      output: object({ id: text(), name: { type: "number" } }, ["id"]),
    });
    expect(breaks(first, between)).toStrictEqual([
      "list output.name: isn't promised any more",
    ]);
    expect(breaks(between, last)).toStrictEqual([]);
    expect(breaks(first, last)).toStrictEqual([
      "list output.name: may answer what it didn't",
    ]);
  });

  test("every native action a binding can read serves itself and asks nothing more", () => {
    for (const { manifest: native } of [googleWorkspace, microsoft365]) {
      const actions = Object.entries(native.actions)
        .filter(
          ([, declared]) =>
            readable(declared.contract.input) &&
            readable(declared.contract.output)
        )
        .map(([tool, declared]): [string, RecordedAction] => [
          tool,
          action({
            tool,
            readOnly: declared.readOnly,
            reach: declared.reach,
            resource: declared.resource,
            mail: declared.mail ?? null,
            answersFile: declared.answersFile === true,
            takesFiles: declared.takesFiles === true,
            input: declared.contract.input,
            output: declared.contract.output,
          }),
        ]);
      expect(actions.length).toBeGreaterThan(0);
      const all: RecordedContract = {
        actions: Object.fromEntries(actions),
      };
      expect(contractBreaks(all, all)).toStrictEqual([]);
      expect(asksMore(all, all)).toStrictEqual([]);
    }
  });

  test("a contract never breaks itself", () => {
    for (const { a, b } of rows) {
      expect(breaks(a, a)).toStrictEqual([]);
      expect(breaks(b, b)).toStrictEqual([]);
    }
  });

  // Every pair of the rows' versions is compared, each reading both
  // schemas, so this takes longer than one comparison does.
  test(
    "what serves the bindings of what served those of another serves them too",
    { timeout: 60_000 },
    () => {
      // Every version the rows hold of one action's input or output, each
      // compared with every other: A to B and B to C serving means A to C
      // serves, so comparing with the last version alone is enough.
      const versions = rows.flatMap(({ a, b }) => [a, b]);
      const serves = versions.map((first) =>
        versions.map((second) => breaks(first, second).length === 0)
      );
      const unserved: number[][] = [];
      for (const [first, fromFirst] of serves.entries()) {
        for (const [second, fromSecond] of serves.entries()) {
          if (fromFirst[second] === true) {
            for (const [third, served] of fromSecond.entries()) {
              if (served && fromFirst[third] !== true) {
                unserved.push([first, second, third]);
              }
            }
          }
        }
      }
      expect(unserved).toStrictEqual([]);
    }
  );
});

/** What `after` asks for that `before` didn't, as reasons' text. */
const asks = (
  before: Partial<RecordedAction>,
  after: Partial<RecordedAction>
): string[] =>
  asksMore(contract(before), contract(after)).map(({ why }) => why);

describe(asksMore, () => {
  test.each([
    {
      name: "a read that changes something now",
      a: {},
      b: { readOnly: false },
      forth: ["changes something now, where it only read"],
      back: [],
    },
    {
      name: "another input selecting the record",
      a: { resource: "fileId" },
      b: { resource: "driveId" },
      forth: ["selects its record by another input"],
      back: ["selects its record by another input"],
    },
    {
      name: "mail rules added or dropped",
      a: {},
      b: { mail: { recipients: ["to"] } },
      forth: ["is held to other mail rules"],
      back: ["is held to other mail rules"],
    },
    {
      name: "a schema widened",
      a: { input: object({}) },
      b: { input: object({ note: text() }) },
      forth: [],
      back: [],
    },
  ] satisfies {
    name: string;
    a: Partial<RecordedAction>;
    b: Partial<RecordedAction>;
    forth: string[];
    back: string[];
  }[])("$name", ({ a, b, forth, back }) => {
    expect(asks(a, b)).toStrictEqual(forth);
    expect(asks(b, a)).toStrictEqual(back);
  });

  test("only a reach that is certainly within the one before asks nothing", () => {
    // What a company's own keeps holds the person's own; no other reach
    // is within another (shared/connect.ts).
    const within = new Set(["own company"]);
    for (const was of toolReaches) {
      for (const now of toolReaches) {
        expect(asks({ reach: was }, { reach: now })).toStrictEqual(
          was === now || within.has(`${now} ${was}`)
            ? []
            : ["reaches what it didn't"]
        );
      }
    }
  });

  test("mail rules no JSON text holds count as changed, not thrown", () => {
    const cyclic: Record<string, Json> = {};
    cyclic.self = cyclic;
    expect(asks({}, { mail: cyclic })).toStrictEqual([
      "is held to other mail rules",
    ]);
  });
});

/** A declared action of the manifests below: a read, taking `input`. */
const declared = (
  input: Schema,
  more: Partial<ActionManifest> = {}
): ActionManifest => ({
  description: "Lists items.",
  routes: [{ method: "GET", host: "api.example.test", path: "/items" }],
  readOnly: true,
  reach: "own",
  recovery: "none",
  resource: null,
  input: [],
  contract: {
    input,
    output: object({ id: text() }, ["id"]),
  },
  ...more,
});

/** A connector named `example` with `actions`. */
const manifest = (
  actions: Record<string, ActionManifest>
): ConnectorManifest => ({
  name: "example",
  provider: "example",
  scopes: [],
  hosts: ["api.example.test"],
  credentialHosts: ["api.example.test"],
  actions,
});

describe(nextContractRecord, () => {
  const served = manifest({
    "items.list": declared(object({ q: text() })),
    "people.find": declared(object({ name: text() }, ["name"])),
  });

  test("starts each contract at 1, keeping what a binding reads", () => {
    const record = nextContractRecord({}, [served]);
    expect(Object.keys(record)).toStrictEqual([
      "example.items",
      "example.people",
    ]);
    expect(record["example.items"]?.major).toBe(1);
    expect(record["example.items"]?.actions.list?.tool).toBe("items.list");
  });

  test("refuses an action a binding reads that a change to can't be compared on, never leaving it out", () => {
    const uncompared = (v: Schema): ActionManifest =>
      declared(object({ v }, ["v"]));
    // Alone in its family, which would otherwise be left out whole.
    expect(() =>
      nextContractRecord({}, [
        manifest({ "items.list": uncompared({ enum: ["a"], minLength: 2 }) }),
      ])
    ).toThrow(
      "example.items list (items.list) can be bound, but a change to it can't be compared, so no major could be kept for it (input.v: minLength beside enum): write its schema without that constraint"
    );
    // Beside an action the rule compares.
    expect(() =>
      nextContractRecord({}, [
        manifest({
          "items.list": declared(object({ q: text() })),
          "items.get": uncompared({ anyOf: [text(), number], minLength: 5 }),
        }),
      ])
    ).toThrow(
      /^example\.items get \(items\.get\) .*\(input\.v: minLength beside anyOf\)/u
    );
    // A recorded action changed to one.
    const previous = nextContractRecord({}, [served]);
    expect(() =>
      nextContractRecord(previous, [
        manifest({
          "items.list": uncompared(list(text(), { minItems: 1.5 })),
          "people.find": declared(object({ name: text() }, ["name"])),
        }),
      ])
    ).toThrow(
      /^example\.items list .*\(input\.v: minItems that isn't a count\)/u
    );
    // One no binding can read binds nothing, and is left out.
    const recorded = nextContractRecord({}, [
      manifest({
        "items.list": declared(object({ q: text() })),
        "items.get": uncompared({ $ref: "#" }),
      }),
    ]);
    expect(Object.keys(recorded["example.items"]?.actions ?? {})).toStrictEqual(
      ["list"]
    );
  });

  test("keeps a major while it serves, and raises it on a break alone", () => {
    const previous: ContractRecord = nextContractRecord({}, [served]);
    const widened = nextContractRecord(previous, [
      manifest({
        "items.list": declared(object({ q: text(), page: text() })),
        "people.find": declared(object({ name: text() }, ["name"]), {
          // What it asks for, not its shape: an admin's, no major.
          readOnly: false,
          // How a call of unknown outcome is recovered, and the requests
          // it sends: the connector's own.
          recovery: "repeat",
          routes: [
            {
              method: "POST",
              host: "api.example.test",
              path: "/people/search",
            },
          ],
        }),
      }),
    ]);
    expect(widened["example.items"]?.major).toBe(1);
    expect(widened["example.people"]?.major).toBe(1);
    const narrowed = nextContractRecord(widened, [
      manifest({
        "items.list": declared(object({ q: text() }, ["q"])),
      }),
    ]);
    expect(narrowed["example.items"]?.major).toBe(2);
    // No longer served: kept as it was last served.
    expect(narrowed["example.people"]).toStrictEqual(widened["example.people"]);
  });

  test("says why a major rose, and keeps saying it while the contract serves", () => {
    const previous = nextContractRecord({}, [served]);
    const required = manifest({
      "items.list": declared(object({ q: text() }, ["q"])),
    });
    const raised = nextContractRecord(previous, [required]);
    const why = ["list input.q: is required now"];
    expect(raisedContracts(previous, raised)).toStrictEqual([
      { contract: "example.items@2", raisedBy: why },
    ]);
    // Served again unchanged: the major stays, and so does why it rose.
    const kept = nextContractRecord(raised, [required]);
    expect(kept["example.items"]).toStrictEqual({
      ...raised["example.items"],
      raisedBy: why,
    });
    expect(raisedContracts(raised, kept)).toStrictEqual([]);
  });

  test("reads an action a binding can't read as gone, and one it can again as new", () => {
    const previous = nextContractRecord({}, [served]);
    const unreadable = manifest({
      "items.list": declared(object({ q: text() })),
      "items.get": declared({ $ref: "#/definitions/item" }),
      "people.find": declared({ oneOf: [text()] }),
    });
    const next = nextContractRecord(previous, [unreadable]);
    // Its one action can't be bound: the contract stays as last served.
    expect(next["example.people"]).toStrictEqual(previous["example.people"]);
    expect(Object.keys(next["example.items"]?.actions ?? {})).toStrictEqual([
      "list",
    ]);
    expect(next["example.items"]?.major).toBe(1);
  });

  test("refuses a schema nested past what is read", () => {
    let deep: Schema = text();
    for (let level = 0; level < 40; level += 1) {
      deep = object({ inner: deep });
    }
    const record = nextContractRecord({}, [
      manifest({ "items.list": declared(deep) }),
    ]);
    expect(record).toStrictEqual({});
  });

  test("makes the same record again from the record it made", () => {
    for (const { manifest: native } of [googleWorkspace, microsoft365]) {
      const record = nextContractRecord({}, [native]);
      expect(Object.keys(record).length).toBeGreaterThan(0);
      expect(nextContractRecord(record, [native])).toStrictEqual(record);
      for (const each of Object.values(record)) {
        expect(each.major).toBe(1);
        expect(contractBreaks(each, each)).toStrictEqual([]);
        expect(asksMore(each, each)).toStrictEqual([]);
      }
    }
  });

  test("keeps no annotation, and reads keys in any order alike", () => {
    const plain = nextContractRecord({}, [
      manifest({ "items.list": declared(object({ q: text() }, ["q"])) }),
    ]);
    const annotated = nextContractRecord({}, [
      manifest({
        "items.list": declared({
          additionalProperties: false,
          required: ["q"],
          properties: { q: { description: "What to find.", type: "string" } },
          type: "object",
          title: "Search",
        }),
      }),
    ]);
    expect(JSON.stringify(annotated)).toBe(JSON.stringify(plain));
  });

  test("writes the same text however the record was made, and reads it back", () => {
    for (const { manifest: native } of [googleWorkspace, microsoft365]) {
      const record = nextContractRecord({}, [native]);
      const written = contractRecordText(record);
      const readBack: ContractRecord = contractRecordSchema.parse(
        JSON.parse(written)
      );
      expect(contractRecordText(readBack)).toBe(written);
      expect(contractRecordText(nextContractRecord(readBack, [native]))).toBe(
        written
      );
    }
  });

  test("gives a connector's contracts the majors its record holds, and the first to the rest", () => {
    const record: ContractRecord = {
      ...nextContractRecord({}, [served]),
      "other.items": { major: 4, actions: {} },
    };
    const raised: ContractRecord = {
      ...record,
      "example.people": {
        ...record["example.people"],
        major: 2,
        actions: record["example.people"]?.actions ?? {},
      },
    };
    expect(majorsOf(raised, served)).toStrictEqual({
      "example.items": 1,
      "example.people": 2,
    });
    expect([
      ...generatedContracts(served, majorsOf(raised, served)).keys(),
    ]).toStrictEqual(["example.items@1", "example.people@2"]);
    expect([...generatedContracts(served).keys()]).toStrictEqual([
      "example.items@1",
      "example.people@1",
    ]);
  });
});
