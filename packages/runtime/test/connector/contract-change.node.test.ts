import { describe, expect, test } from "vite-plus/test";

import googleWorkspace from "../../../connectors/google-workspace/src/index.ts";
import microsoft365 from "../../../connectors/microsoft-365/src/index.ts";
import {
  asksMore,
  contractBreaks,
  nextContractRecord,
} from "../../src/connector/contract-change.ts";
import type {
  ContractRecord,
  RecordedAction,
  RecordedContract,
} from "../../src/connector/contract-change.ts";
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
const contract = (
  more: Partial<RecordedAction> = {},
  major = 1
): RecordedContract => ({ major, actions: { list: action(more) } });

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
      major: 1,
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
    a: contract({
      output: object({ v: { anyOf: [text(), { type: "number" }] } }, ["v"]),
    }),
    b: contract({
      output: object({ v: { anyOf: [{ type: "number" }, text()] } }, ["v"]),
    }),
    forth: [],
    back: [],
  },
  {
    // The annoying side, on purpose: a pattern in a union reordered is
    // compared by position, and what doesn't line up is a break.
    name: "a union holding a pattern reordered",
    a: contract({
      input: object(
        { v: { anyOf: [text({ pattern: "^a" }), { type: "number" }] } },
        ["v"]
      ),
    }),
    b: contract({
      input: object(
        { v: { anyOf: [{ type: "number" }, text({ pattern: "^a" })] } },
        ["v"]
      ),
    }),
    forth: ["list input.v: must match a pattern it didn't have to"],
    back: ["list input.v: must match a pattern it didn't have to"],
  },
  {
    name: "a union holding a pattern given another member",
    a: contract({
      input: object(
        { v: { anyOf: [text({ pattern: "^a" }), { type: "boolean" }] } },
        ["v"]
      ),
    }),
    b: contract({
      input: object(
        {
          v: {
            anyOf: [
              text({ pattern: "^a" }),
              { type: "number" },
              { type: "boolean" },
            ],
          },
        },
        ["v"]
      ),
    }),
    forth: [
      "list input.v: has string rules in a union that doesn't line up, so nothing of it can be proved",
    ],
    back: [
      "list input.v: takes less than it did",
      "list input.v: has string rules in a union that doesn't line up, so nothing of it can be proved",
    ],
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
  });

  test("a contract never breaks itself", () => {
    for (const { a, b } of rows) {
      expect(breaks(a, a)).toStrictEqual([]);
      expect(breaks(b, b)).toStrictEqual([]);
    }
  });

  test("what serves the bindings of what served those of another serves them too", () => {
    // Every version the rows hold of one action's input or output, each
    // compared with every other: A to B and B to C serving means A to C
    // serves, so comparing with the last version alone is enough.
    const versions = rows.flatMap(({ a, b }) => [a, b]);
    const serves = versions.map((first) =>
      versions.map((second) => breaks(first, second).length === 0)
    );
    const unserved = versions.flatMap((_, first) =>
      versions.flatMap((__, second) =>
        versions
          .map((___, third) => third)
          .filter(
            (third) =>
              serves[first]?.[second] === true &&
              serves[second]?.[third] === true &&
              serves[first]?.[third] !== true
          )
          .map((third) => [first, second, third])
      )
    );
    expect(unserved).toStrictEqual([]);
  });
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
      name: "a reach widened",
      a: {},
      b: { reach: "company" },
      forth: ["reaches more than it did"],
      back: [],
    },
    {
      name: "reaching others and reading conversations, either way",
      a: { reach: "others" },
      b: { reach: "conversations" },
      forth: ["reaches more than it did"],
      back: ["reaches more than it did"],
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
});
