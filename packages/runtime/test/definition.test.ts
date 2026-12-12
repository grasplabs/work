import { appSchemaUrl } from "@grasp-os/shared/definition-formats";
import { appMaxFunctions } from "@grasp-os/shared/function-limits";
import { describe, expect, test } from "vite-plus/test";

import { AppDefinitionError } from "../src/app/app-definition-error.ts";
import { isWorkflowBinding } from "../src/app/binding-checks.ts";
import { binding } from "../src/app/binding.ts";
import {
  definitionManifest,
  readDefinition,
} from "../src/app/definition-app.ts";
import { evaluateExpression } from "../src/app/definition-expression.ts";
import { definitionText } from "../src/app/definition-json.ts";
import {
  applyOperation,
  withExportedFunctions,
} from "../src/app/definition-operations.ts";
import type { DefinitionOperation } from "../src/app/definition-operations.ts";
import {
  definitionSources,
  validatorSource,
} from "../src/app/definition-source.ts";
import {
  emptyDefinition,
  generatedFiles,
} from "../src/app/definition-types.ts";
import type { AppDefinition } from "../src/app/definition-types.ts";
import { expressionMaxDepth } from "../src/common/oxc-parse.ts";
import { schemaLimits } from "../src/common/schema-limits.ts";
import { descriptorOf } from "../src/common/sealed-descriptors.ts";
import { v } from "../src/common/values.ts";

// An App's definition (definition-types.ts): the operations that change it, the
// code generated from it, and what a definition of unknown origin is
// refused for. Pure, so unit tests; core's tools and builds are tested
// through core (apps/core/test/agent-builds.test.ts), and that the code
// generated from a definition seals as the App it is, there too
// (app-releases.test.ts), where a seal runs it.

/** IDs counted up, so a test can name them. */
const counter = () => {
  let next = 0;
  return () => {
    next += 1;
    return `id${String(next)}`;
  };
};

/** The names of the first table's fields. */
const fieldNames = (definition: AppDefinition) =>
  definition.tables[0]?.fields.map(({ name }) => name);

/** `definition` as Grasp stores it: its text's JSON, compact descriptors. */
const stored = (definition: AppDefinition): Record<string, unknown> =>
  // SAFETY: a definition's text is a JSON object.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  JSON.parse(definitionText(definition)) as Record<string, unknown>;

/** The schema module generated from `definition`. */
const schemaSource = (definition: AppDefinition): string =>
  definitionSources(definition)[generatedFiles.schema] ?? "";

/** The config generated from `definition`. */
const configSource = (definition: AppDefinition): string =>
  definitionSources(definition)[generatedFiles.config] ?? "";

/** `operations` applied in order to an empty App's definition. */
const defined = (...operations: DefinitionOperation[]): AppDefinition => {
  const newId = counter();
  let definition = emptyDefinition();
  for (const operation of operations) {
    definition = applyOperation(definition, operation, newId);
  }
  return definition;
};

/**
 * A field of `tasks` typed `v.string()` cast `casts` times: three nodes
 * deep (a call, its method, `v`), each `as` one more. A chain oxc parses
 * without recursion, which the evaluator reads with it.
 */
const typed = (casts: number): DefinitionOperation => ({
  op: "addField",
  table: "tasks",
  name: "x",
  type: `v.string()${" as never".repeat(casts)}`,
});

/**
 * A field of `tasks` typed as objects nested `levels` deep, each with two
 * modifiers: seven nodes a level.
 */
const nested = (levels: number): DefinitionOperation => ({
  op: "addField",
  table: "tasks",
  name: "x",
  type: `${"v.object({ a: ".repeat(levels)}v.string()${" }).optional().nullable()".repeat(levels)}`,
});

const tasks = (): AppDefinition =>
  defined(
    {
      op: "addTable",
      name: "tasks",
      fields: {
        title: "v.string().trim().min(1).max(200)",
        done: "v.boolean().default(false)",
        owner: "v.person().optional()",
      },
      access: { read: "appMembers", write: "appMembers" },
    },
    { op: "addIndex", table: "tasks", name: "by_title", fields: ["title"] }
  );

/** `tasks()`'s stored definition with `people` as its people binding. */
const withPeople = (people: unknown) =>
  readDefinition({ ...stored(tasks()), bindings: { people } });

describe("operations", () => {
  test("give every table and field an ID that a rename keeps", () => {
    const before = tasks();
    const after = applyOperation(before, {
      op: "renameField",
      table: "tasks",
      field: "title",
      name: "name",
    });
    const [table] = after.tables;
    expect(table?.id).toBe(before.tables[0]?.id);
    expect(table?.fields.map(({ id, name }) => [id, name])).toStrictEqual([
      ["id2", "name"],
      ["id3", "done"],
      ["id4", "owner"],
    ]);
    // The index names the field by its ID, so it follows the rename.
    expect(table?.indexes).toStrictEqual([
      { name: "by_title", fields: ["id2"] },
    ]);
    expect(schemaSource(after)).toContain('.index("by_title", ["name"])');
  });

  test("rename a table by its ID, every field that refers to it following", () => {
    const before = defined(
      {
        op: "addTable",
        name: "tasks",
        fields: { title: "v.string()" },
        access: { read: "appMembers", write: "appMembers" },
      },
      {
        op: "addTable",
        name: "notes",
        fields: { task: 'v.id("tasks")', tasks: 'v.array(v.id("tasks"))' },
        access: { read: "appMembers", write: "appMembers" },
      }
    );

    const after = applyOperation(before, {
      op: "renameTable",
      table: "tasks",
      name: "todos",
    });

    expect(after.tables.map(({ id, name }) => [id, name])).toStrictEqual(
      before.tables.map(({ id, name }) => [
        id,
        name === "tasks" ? "todos" : name,
      ])
    );
    expect(schemaSource(after)).toContain('task: v.id("todos")');
    expect(schemaSource(after)).toContain('tasks: v.array(v.id("todos"))');
    expect(() =>
      applyOperation(before, {
        op: "renameTable",
        table: "tasks",
        name: "Notes",
      })
    ).toThrow(/differs from it only in case/u);
    // Its own name, in another case or as it is.
    const recased = applyOperation(before, {
      op: "renameTable",
      table: "tasks",
      name: "Tasks",
    });
    expect({
      recased: recased.tables.map(({ id, name }) => [id, name]),
      same: applyOperation(before, {
        op: "renameTable",
        table: "tasks",
        name: "tasks",
      }),
    }).toStrictEqual({
      recased: before.tables.map(({ id, name }) => [
        id,
        name === "tasks" ? "Tasks" : name,
      ]),
      same: before,
    });
  });

  test("refuse what code couldn't declare, changing nothing", () => {
    const before = tasks();
    const refusals: [DefinitionOperation, RegExp][] = [
      [{ op: "addTable", name: "tasks" }, /already/u],
      [
        { op: "addField", table: "tasks", name: "title", type: "v.string()" },
        /changeField/u,
      ],
      [
        { op: "addField", table: "nope", name: "x", type: "v.string()" },
        /no table `nope`/u,
      ],
      [
        { op: "addField", table: "tasks", name: "_x", type: "v.string()" },
        /name/u,
      ],
      [
        { op: "addField", table: "tasks", name: "x", type: "v.strin()" },
        /isn't a method/u,
      ],
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: "globalThis.fetch('x')",
        },
        /isn't known/u,
      ],
      // Nested too deep to read, under the length an expression may be.
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: `${"1+".repeat(3000)}1`,
        },
        /isn't one expression/u,
      ],
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: "v.string().constructor('x')",
        },
        /isn't a method/u,
      ],
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: "v.id('elsewhere')",
        },
        /doesn't have/u,
      ],
      [
        {
          op: "changeField",
          table: "tasks",
          field: "nope",
          type: "v.string()",
        },
        /no field `nope`/u,
      ],
      [
        {
          op: "setAccess",
          table: "tasks",
          access: {
            read: "owner",
            write: "owner",
            rows: { read: [{ kind: "role", role: "builder" }] },
          },
        },
        /appMembers/u,
      ],
      [
        { op: "addIndex", table: "tasks", name: "by_owner", fields: ["nope"] },
        /no field/u,
      ],
      [
        {
          op: "addBinding",
          binding: "binding.model({ maxOutputTokens: 0 })",
        },
        /maxOutputTokens/u,
      ],
      [
        { op: "addBinding", binding: "fetch('https://example.com')" },
        /builder's methods/u,
      ],
      // What would reach past the builders: a prototype's, a computed
      // member, a function's own methods, code in a template or a spread.
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: "v.__proto__.string()",
        },
        /./u,
      ],
      [
        { op: "addField", table: "tasks", name: "x", type: 'v["string"]()' },
        /./u,
      ],
      [
        { op: "addField", table: "tasks", name: "x", type: "v.string.call(v)" },
        /./u,
      ],
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: ["v.literal(`$", "{globalThis.fetch}`)"].join(""),
        },
        /./u,
      ],
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: "v.object({ ...globalThis })",
        },
        /./u,
      ],
      // A key given twice: which value would it hold?
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: "v.object({ title: v.string(), title: v.number() })",
        },
        /`title` is a key twice/u,
      ],
      [
        {
          op: "addBinding",
          binding: 'binding.hasOwnProperty("model")',
        },
        /./u,
      ],
      [
        {
          op: "addBinding",
          binding: 'binding.model({ "__proto__": { maxOutputTokens: 5 } })',
        },
        /./u,
      ],
      [
        {
          op: "addField",
          table: "tasks",
          name: "x",
          type: 'v.object({ "__proto__": v.string() })',
        },
        /./u,
      ],
      // A search index is the table's one, which has no name.
      [
        {
          op: "addIndex",
          table: "tasks",
          name: "by_text",
          fields: ["title"],
          search: true,
        },
        /no name/u,
      ],
      [{ op: "addIndex", table: "tasks", fields: ["title"] }, /has a name/u],
      [
        { op: "removeIndex", table: "tasks", name: "by_title", search: true },
        /no name/u,
      ],
      // A workflow's events, listens and decisions come from the live
      // version of the workflow bound (`setWorkflowContract`), never
      // written with it by hand.
      [
        {
          op: "addBinding",
          binding:
            'binding.workflow("triage", { args: v.object({}), returns: v.null(), events: { edited: { type: "tasks.task.edited", data: v.null() } } })',
        },
        /come from the live version of the workflow you bind/u,
      ],
      [
        {
          op: "addBinding",
          binding:
            'binding.workflow("triage", { args: v.object({}), returns: v.null(), decisions: { sign: { value: v.boolean(), context: v.null() } } })',
        },
        /come from the live version of the workflow you bind/u,
      ],
      // A workflow's events, listens and decisions are set on a workflow
      // the App declares, never declaring one.
      [
        {
          op: "setWorkflowContract",
          alias: "triage",
          contract: { events: {}, listens: {}, decisions: {} },
        },
        /declares no workflow `triage`/u,
      ],
    ];
    for (const [operation, message] of refusals) {
      expect(() => applyOperation(before, operation)).toThrow(message);
    }
    expect(tasks()).toStrictEqual(before);
  });

  test("read a type nested as deep as an expression may be, and refuse one level more", () => {
    const atLimit = expressionMaxDepth - 3;
    expect(fieldNames(applyOperation(tasks(), typed(atLimit)))).toStrictEqual([
      "title",
      "done",
      "owner",
      "x",
    ]);
    expect(() => applyOperation(tasks(), typed(atLimit + 1))).toThrow(
      `That isn't one expression: It nests more than ${expressionMaxDepth} levels deep.`
    );
  });

  test("read a type nested as deep as a schema may be, with two modifiers at every level", () => {
    expect(fieldNames(applyOperation(tasks(), nested(30)))).toStrictEqual([
      "title",
      "done",
      "owner",
      "x",
    ]);
    // One level more is past what a schema may nest, not an expression.
    expect(() => applyOperation(tasks(), nested(31))).toThrow(
      /schema nests too deep/u
    );
  });

  test("keep a table's one search index, and a table sensitive once it is declared so", () => {
    const searched = applyOperation(tasks(), {
      op: "addIndex",
      table: "tasks",
      fields: ["title"],
      search: true,
    });
    expect(searched.tables[0]?.searchIndex).toStrictEqual(["id2"]);
    expect(() =>
      applyOperation(searched, {
        op: "addIndex",
        table: "tasks",
        fields: ["title"],
        search: true,
      })
    ).toThrow(/search index already/u);
    const sensitive = applyOperation(tasks(), {
      op: "setAccess",
      table: "tasks",
      access: { read: "owner", write: "owner" },
      sensitive: true,
    });
    // Access set again without `sensitive` keeps it; `false` is refused.
    const reset = applyOperation(sensitive, {
      op: "setAccess",
      table: "tasks",
      access: { read: "appMembers", write: "appMembers" },
    });
    expect(reset.tables[0]?.sensitive).toBeTruthy();
    expect(() =>
      applyOperation(sensitive, {
        op: "setAccess",
        table: "tasks",
        access: { read: "owner", write: "owner" },
        sensitive: false,
      })
    ).toThrow(/stays so/u);
  });

  test("keep a field's answer when it is renamed, as it fills the same records by the field's ID", () => {
    const answered = applyOperation(tasks(), {
      op: "addField",
      table: "tasks",
      name: "priority",
      type: 'v.enum(["low", "high"])',
      answer: "low",
    });
    const renamed = applyOperation(answered, {
      op: "renameField",
      table: "tasks",
      field: "priority",
      name: "urgency",
    });
    expect(renamed.answers).toStrictEqual(answered.answers);
  });

  test("remove a field, an index, a table and a binding, with their answers", () => {
    const answered = applyOperation(
      applyOperation(tasks(), {
        op: "addField",
        table: "tasks",
        name: "priority",
        type: 'v.enum(["low", "high"])',
        answer: "low",
      }),
      { op: "addBinding", binding: "people" }
    );
    const fieldless = applyOperation(answered, {
      op: "removeField",
      table: "tasks",
      field: "priority",
    });
    const indexless = applyOperation(fieldless, {
      op: "removeIndex",
      table: "tasks",
      name: "by_title",
    });
    const tableless = applyOperation(answered, {
      op: "removeTable",
      table: "tasks",
    });
    expect({
      fields: fieldNames(fieldless),
      answers: fieldless.answers,
      indexes: indexless.tables[0]?.indexes,
      // Nothing reads `title` once its index is gone, so it goes too.
      untitled: fieldNames(
        applyOperation(indexless, {
          op: "removeField",
          table: "tasks",
          field: "title",
        })
      ),
      bindings: applyOperation(indexless, {
        op: "removeBinding",
        alias: "people",
      }).bindings,
      tables: tableless.tables,
      tableAnswers: tableless.answers,
    }).toStrictEqual({
      fields: ["title", "done", "owner"],
      answers: [],
      indexes: [],
      untitled: ["done", "owner"],
      bindings: {},
      tables: [],
      tableAnswers: [],
    });
  });

  test("hold an App that reads people one way, `people: {}`, and refuse the shapes it had before", () => {
    const people = applyOperation(tasks(), {
      op: "addBinding",
      binding: "people",
    });
    expect({
      stored: stored(people).bindings,
      read: withPeople({}).bindings,
      config: configSource(people).includes("people: true"),
    }).toStrictEqual({
      stored: { people: {} },
      read: { people: {} },
      config: true,
    });
    for (const old of [
      { "~binding": "people", alias: "people" },
      { "~binding": "people" },
      true,
    ]) {
      expect(() => withPeople(old)).toThrow(AppDefinitionError);
    }
  });

  test("refuse a removal that would leave something pointing at nothing", () => {
    const linked = applyOperation(
      applyOperation(
        applyOperation(tasks(), {
          op: "addIndex",
          table: "tasks",
          fields: ["title"],
          search: true,
        }),
        {
          op: "setAccess",
          table: "tasks",
          access: {
            read: "appMembers",
            write: "appMembers",
            rows: { read: [{ kind: "person", field: "owner" }] },
          },
        }
      ),
      {
        op: "addTable",
        name: "notes",
        fields: { task: 'v.id("tasks")' },
      }
    );
    const unsearched = applyOperation(linked, {
      op: "removeIndex",
      table: "tasks",
      search: true,
    });
    const refusals: [AppDefinition, DefinitionOperation, RegExp][] = [
      [
        linked,
        { op: "removeField", table: "tasks", field: "title" },
        /the index `by_title`, the search index: remove or change them first/u,
      ],
      [
        linked,
        { op: "removeField", table: "tasks", field: "owner" },
        /a row rule/u,
      ],
      [
        linked,
        { op: "removeField", table: "tasks", field: "nope" },
        /no field/u,
      ],
      // `notes.task` links to it.
      [linked, { op: "removeTable", table: "tasks" }, /`tasks`/u],
      [linked, { op: "removeTable", table: "nope" }, /no table `nope`/u],
      [
        linked,
        { op: "removeIndex", table: "tasks", name: "nope" },
        /no index/u,
      ],
      [linked, { op: "removeBinding", alias: "nope" }, /no binding/u],
      [
        unsearched,
        { op: "removeIndex", table: "tasks", search: true },
        /no search index/u,
      ],
    ];
    for (const [definition, operation, message] of refusals) {
      expect(() => applyOperation(definition, operation)).toThrow(message);
    }
    expect(unsearched.tables[0]?.searchIndex).toBeUndefined();
  });

  test("move a field to its place, keeping its ID, the schema written in that order, and refuse a place its table hasn't", () => {
    const moved = applyOperation(tasks(), {
      op: "moveField",
      table: "tasks",
      field: "owner",
      to: 0,
    });
    expect(
      moved.tables[0]?.fields.map(({ id, name }) => [id, name])
    ).toStrictEqual([
      ["id4", "owner"],
      ["id2", "title"],
      ["id3", "done"],
    ]);
    expect(schemaSource(moved)).toMatch(/owner:[\s\S]*title:[\s\S]*done:/u);
    expect(() =>
      applyOperation(tasks(), {
        op: "moveField",
        table: "tasks",
        field: "owner",
        to: 3,
      })
    ).toThrow(/from 0 to 2/u);
  });

  test("keep an answer for the records a required field is added to, while a change of its type still needs and takes it", () => {
    const after = applyOperation(tasks(), {
      op: "addField",
      table: "tasks",
      name: "priority",
      type: 'v.enum(["low", "high"])',
      answer: "low",
    });
    const priority = after.tables[0]?.fields.find(
      ({ name }) => name === "priority"
    );
    expect(after.answers).toStrictEqual([
      { table: "id1", field: priority?.id, value: "low" },
    ]);
    expect(definitionManifest(after).answers).toStrictEqual([
      { table: "tasks", field: "priority", value: "low" },
    ]);

    const changed = (type: string) =>
      applyOperation(after, {
        op: "changeField",
        table: "tasks",
        field: "priority",
        type,
      }).answers;
    expect({
      widened: changed('v.enum(["low", "high", "urgent"])'),
      optional: changed('v.enum(["low", "high"]).optional()'),
      defaulted: changed('v.enum(["low", "high"]).default("high")'),
      unfit: changed("v.number()"),
    }).toStrictEqual({
      widened: after.answers,
      optional: [],
      defaulted: [],
      unfit: [],
    });
  });
});

/**
 * What the `binding.workflow(...)` call in `definition`'s
 * grasp.config.ts declares, evaluated as the builders evaluate code.
 */
const configured = (definition: AppDefinition) => {
  const config = definitionSources(definition)["grasp.config.ts"] ?? "";
  const start = config.indexOf("binding.workflow(");
  let depth = 0;
  let end = start;
  for (let index = start; index < config.length; index += 1) {
    depth += config[index] === "(" ? 1 : 0;
    depth -= config[index] === ")" ? 1 : 0;
    if (depth === 0 && config[index] === ")") {
      end = index + 1;
      break;
    }
  }
  const declared = evaluateExpression(config.slice(start, end), {
    binding,
    v,
  });
  return isWorkflowBinding(declared)
    ? {
        alias: declared.alias,
        events: declared.events,
        listens: declared.listens,
        decisions: declared.decisions,
      }
    : undefined;
};

const triage = () =>
  defined(
    {
      op: "addBinding",
      binding:
        'binding.workflow("triage", { args: v.object({ title: v.string() }), returns: v.null() })',
    },
    { op: "addBinding", binding: "people" }
  );

describe("a workflow's contract", () => {
  const title = descriptorOf(v.object({ title: v.string().max(200) }));
  const contract = {
    events: {
      edited: { type: "tasks.task.edited", data: title },
      approved: { type: "tasks.task.approved", data: descriptorOf(v.null()) },
    },
    listens: { "do/1/wait": ["edited", "approved"] },
    decisions: {
      sign: { value: descriptorOf(v.boolean()), context: title },
    },
  };

  test("is set on a declared workflow, read back from its text, and declared in grasp.config.ts", () => {
    const definition = applyOperation(triage(), {
      op: "setWorkflowContract",
      alias: "triage",
      contract,
    });
    const readBack = readDefinition(JSON.parse(definitionText(definition)));
    const declared = definitionManifest(readBack).bindings.triage;
    // As `binding.workflow` declares it: each listen's events in name order.
    const expected = {
      events: contract.events,
      listens: { "do/1/wait": ["approved", "edited"] },
      decisions: contract.decisions,
    };
    expect({
      readBack: definitionText(readBack) === definitionText(definition),
      sources:
        JSON.stringify(definitionSources(readBack)) ===
        JSON.stringify(definitionSources(definition)),
      declared:
        declared?.["~binding"] === "workflows"
          ? {
              events: declared.events,
              listens: declared.listens,
              decisions: declared.decisions,
            }
          : undefined,
      configured: configured(definition),
    }).toStrictEqual({
      readBack: true,
      sources: true,
      declared: expected,
      configured: { alias: "triage", ...expected },
    });
    // Set again with none, its code declares none.
    const cleared = applyOperation(definition, {
      op: "setWorkflowContract",
      alias: "triage",
      contract: { events: {}, listens: {}, decisions: {} },
    });
    expect(configured(cleared)).toStrictEqual({
      alias: "triage",
      events: {},
      listens: {},
      decisions: {},
    });
  });

  test.each<[string, string, Record<string, unknown>, RegExp]>([
    [
      "another kind's binding",
      "people",
      contract,
      /declares no workflow `people`/u,
    ],
    ["an inherited key", "constructor", contract, /declares no workflow/u],
    [
      "a listen naming an event it doesn't declare",
      "triage",
      { ...contract, listens: { "do/1/wait": ["uploaded"] } },
      /listens for events the workflow declares/u,
    ],
    [
      "an event type that isn't one",
      "triage",
      {
        ...contract,
        events: { ...contract.events, edited: { type: "", data: title } },
      },
      /type is 1 to/u,
    ],
    [
      "an event alias that isn't plain",
      "triage",
      {
        events: { "task edited": contract.events.edited },
        listens: {},
        decisions: {},
      },
      /isn't an event's or a decision's alias/u,
    ],
    [
      "a decision's own value schema",
      "triage",
      {
        ...contract,
        decisions: {
          sign: { ...contract.decisions.sign, valueSchema: title },
        },
      },
      /has no `valueSchema`/u,
    ],
    [
      "a descriptor that doesn't read",
      "triage",
      {
        ...contract,
        decisions: {
          sign: { value: { kind: "script" }, context: title },
        },
      },
      /./u,
    ],
  ])("refuses %s, changing nothing", (_case, alias, given, message) => {
    const before = triage();
    expect(() =>
      applyOperation(before, {
        op: "setWorkflowContract",
        alias,
        // SAFETY: deliberately ill-formed contracts, as a tool might send.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        contract: given as never,
      })
    ).toThrow(message);
    expect(definitionText(before)).toBe(definitionText(triage()));
  });
});

describe("bindings", () => {
  /** Each kind's declaration, as a tool writes it, by its alias. */
  const declarations = {
    ai: "binding.model({ maxOutputTokens: 100 })",
    crm: 'binding.connector("crm", { contract: "microsoft-365.users@1", actions: ["sendMail"] })',
    brain: 'binding.brain({ operations: ["recall"] })',
    triage:
      'binding.workflow("triage", { args: v.object({ title: v.string() }), returns: v.null() })',
    people: "people",
    files: 'binding.files({ operations: ["upload"] })',
    links: 'binding.links({ origins: ["https://help.example.com"] })',
  };

  test("are held by kind, then alias, and go through add, read, generate and remove", () => {
    const definition = defined(
      ...Object.values(declarations).map((declared): DefinitionOperation => ({
        op: "addBinding",
        binding: declared,
      }))
    );
    const config = configSource(definition);
    let removed = definition;
    for (const alias of Object.keys(declarations)) {
      removed = applyOperation(removed, { op: "removeBinding", alias });
    }
    const triaged = definition.bindings.workflows?.triage;
    expect({
      stored: stored(definition).bindings,
      readBack: readDefinition(stored(definition)),
      // Only the keys it was written with.
      workflow: triaged === undefined ? [] : Object.keys(triaged).toSorted(),
      kinds: Object.fromEntries(
        Object.entries(definitionManifest(definition).bindings).map(
          ([alias, declared]) => [alias, declared["~binding"]]
        )
      ),
      generated: [
        "binding.model(",
        'binding.connector("crm"',
        "binding.brain(",
        'binding.workflow("triage"',
        "people: true",
        "binding.files(",
        "binding.links(",
      ].filter((call) => !config.includes(call)),
      removed: removed.bindings,
    }).toStrictEqual({
      stored: {
        brain: { operations: ["recall"] },
        connectors: {
          crm: { actions: ["sendMail"], contract: "microsoft-365.users@1" },
        },
        files: { operations: ["upload"] },
        links: { origins: ["https://help.example.com"] },
        model: { maxOutputTokens: 100 },
        people: {},
        workflows: {
          triage: {
            args: {
              fields: { title: { kind: "string" } },
              kind: "object",
            },
            decisions: {},
            events: {},
            listens: {},
            returns: { kind: "null" },
          },
        },
      },
      readBack: definition,
      kinds: {
        ai: "model",
        crm: "connectors",
        brain: "brain",
        triage: "workflows",
        people: "people",
        files: "files",
        links: "links",
      },
      generated: [],
      removed: {},
      workflow: ["args", "decisions", "events", "listens", "returns"],
    });
    expect(() =>
      applyOperation(definition, {
        op: "addBinding",
        binding:
          'binding.connector("triage", { contract: "microsoft-365.users@1", actions: ["sendMail"] })',
      })
    ).toThrow(/a binding `triage` already/u);
  });

  test("hold the workflow bound under an alias in its binding, and never in generated code", () => {
    const contract = { events: {}, listens: {}, decisions: {} };
    const bound = (definition: AppDefinition, workflowId?: string) =>
      applyOperation(definition, {
        op: "setWorkflowContract",
        alias: "triage",
        contract,
        ...(workflowId === undefined ? {} : { bound: { workflowId } }),
      });
    const once = bound(triage(), "wf_first");
    const again = bound(once, "wf_second");
    const unbound = bound(again);
    expect({
      once: once.bindings.workflows?.triage?.workflow,
      again: again.bindings.workflows?.triage?.workflow,
      unbound: Object.hasOwn(
        unbound.bindings.workflows?.triage ?? {},
        "workflow"
      ),
      readBack: readDefinition(stored(again)),
      generated: Object.values(definitionSources(again)).some((source) =>
        source.includes("wf_second")
      ),
      removed: applyOperation(again, { op: "removeBinding", alias: "triage" })
        .bindings,
    }).toStrictEqual({
      once: "wf_first",
      again: "wf_second",
      unbound: false,
      readBack: again,
      generated: false,
      removed: { people: {} },
    });
  });
});

describe("lists", () => {
  test("are each written empty when they hold nothing, and read back as one text", () => {
    const empty = emptyDefinition();
    const text = definitionText(empty);
    expect(JSON.parse(text)).toStrictEqual({
      $schema: appSchemaUrl,
      answers: [],
      bindings: {},
      functions: [],
      tables: [],
    });
    expect(definitionText(readDefinition(JSON.parse(text)))).toBe(text);
    for (const list of ["tables", "answers", "functions"]) {
      const { [list]: _list, ...without } = stored(empty);
      expect(() => readDefinition(without)).toThrow(AppDefinitionError);
    }
  });

  test(`hold a search index to at most ${schemaLimits.fieldsPerSearchIndex} text fields, in an operation and in a stored definition`, () => {
    const fields = Object.fromEntries(
      Array.from(
        { length: schemaLimits.fieldsPerSearchIndex + 1 },
        (_, index) => [`f${index}`, "v.string()"]
      )
    );
    const table = defined({
      op: "addTable",
      name: "notes",
      fields,
      access: { read: "appMembers", write: "appMembers" },
    });
    const names = Object.keys(fields);
    const searched = applyOperation(table, {
      op: "addIndex",
      table: "notes",
      fields: names.slice(0, schemaLimits.fieldsPerSearchIndex),
      search: true,
    });
    expect(searched.tables[0]?.searchIndex).toHaveLength(
      schemaLimits.fieldsPerSearchIndex
    );
    expect(() =>
      applyOperation(table, {
        op: "addIndex",
        table: "notes",
        fields: names,
        search: true,
      })
    ).toThrow(/<=8[\s\S]*searchIndex/u);
    const text = definitionText(searched);
    const ids = searched.tables[0]?.fields.map(({ id }) => id) ?? [];
    expect(() =>
      readDefinition(
        JSON.parse(
          text.replace(
            `"searchIndex":${JSON.stringify(ids.slice(0, schemaLimits.fieldsPerSearchIndex))}`,
            `"searchIndex":${JSON.stringify(ids)}`
          )
        )
      )
    ).toThrow(AppDefinitionError);
  });
});

describe("generated code", () => {
  test("declares the type each field was given, exactly", () => {
    const types = [
      v.string().trim().email().min(3).max(320).nullable().default(null),
      v.number().integer().min(-5).max(10).optional(),
      v.enum(["a", "b"]),
      v.literal(null),
      v
        .array(v.object({ "odd key": v.id("tasks", { onDelete: "cascade" }) }))
        .max(3),
      v.union(v.string(), v.money()),
      v.record(v.timestamp()),
      v
        .object({ nested: v.boolean().default(true) })
        .default({ nested: false }),
    ];
    for (const type of types) {
      const source = validatorSource(descriptorOf(type));
      expect(descriptorOf(evaluateExpression(source, { v }))).toStrictEqual(
        descriptorOf(type)
      );
    }
  });
});

/** `value` with every object's keys in reverse order, all the way down. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(reversed);
  }
  return typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value)
          .toReversed()
          .map(([key, item]) => [key, reversed(item)])
      )
    : value;
};

describe("reading", () => {
  test("reads back what it stores, as the same text whatever the key order", () => {
    const definition = tasks();
    const text = definitionText(definition);
    expect(readDefinition(JSON.parse(text))).toStrictEqual(definition);
    const reordered = Object.fromEntries(
      Object.entries(stored(definition)).toReversed()
    );
    expect(definitionText(readDefinition(reordered))).toBe(text);
  });

  test("gives equal definitions one text whatever order their records' keys came in, and keeps an object type's fields in their declared order", () => {
    const definition = defined(
      {
        op: "addTable",
        name: "orders",
        fields: {
          shipping: "v.object({ street: v.string(), city: v.string() })",
        },
        access: { read: "appMembers", write: "appMembers" },
      },
      {
        op: "addBinding",
        binding:
          'binding.workflow("triage", { args: v.object({ title: v.string(), body: v.string() }), returns: v.null() })',
      }
    );
    // Every key reversed, an object type's fields too: another type.
    const shuffled = readDefinition(reversed(stored(definition)));
    const text = definitionText(definition);
    const triaged = definition.bindings.workflows?.triage;
    if (triaged === undefined) {
      throw new Error("No workflow `triage`");
    }
    const { args, returns, events, listens, decisions } = triaged;
    expect({
      // The workflow's own keys in another order: the same binding.
      bindings: definitionText({
        ...definition,
        bindings: {
          workflows: {
            triage: { returns, listens, events, decisions, args },
          },
        },
      }),
      fields: text.indexOf('"street"') < text.indexOf('"city"'),
      reorderedType: definitionText(shuffled) === text,
    }).toStrictEqual({ bindings: text, fields: true, reorderedType: false });
  });

  test("gives an answer shaped like an object type one text whatever its keys' order: only a type's own fields keep theirs", () => {
    const answer = {
      kind: "object",
      fields: { street: "Main", city: "Utrecht" },
    };
    const definition = applyOperation(tasks(), {
      op: "addField",
      table: "tasks",
      name: "shape",
      type: "v.object({ kind: v.string(), fields: v.record(v.string()) })",
      answer,
    });
    const reordered = {
      ...definition,
      answers: definition.answers.map((held) => ({
        ...held,
        value: { fields: { city: "Utrecht", street: "Main" }, kind: "object" },
      })),
    };
    const text = definitionText(definition);
    expect({
      same: definitionText(reordered) === text,
      sorted:
        text.indexOf('"city":"Utrecht"') < text.indexOf('"street":"Main"'),
    }).toStrictEqual({ same: true, sorted: true });
  });

  test("generates the same code from a definition as from its stored text read back, an object default's keys whatever their order", () => {
    const definition = defined({
      op: "addTable",
      name: "places",
      fields: {
        address:
          'v.object({ street: v.string(), city: v.string() }).default({ street: "Main", city: "Utrecht" })',
      },
      access: { read: "appMembers", write: "appMembers" },
    });
    const readBack = readDefinition(JSON.parse(definitionText(definition)));
    expect(definitionSources(readBack)).toStrictEqual(
      definitionSources(definition)
    );
  });

  test("refuses a definition over its size before reading any of it", () => {
    expect(() =>
      readDefinition({ ...stored(tasks()), pad: "x".repeat(1024 * 1024) })
    ).toThrow(/at most/u);
  });

  test("holds every type in its compact form, and says which one it can't read", () => {
    const text = definitionText(tasks());

    expect(text).toContain('"type":{"default":false,"kind":"boolean"}');
    expect(() =>
      readDefinition(
        JSON.parse(
          text.replace('"kind":"boolean"', '"kind":"boolean","nullable":false')
        )
      )
    ).toThrow(/tables\[0\]\.fields\[1\]\.type/u);
  });

  test("refuses a definition of an older format: no `$schema` or another, a name, `permissions`, or the removed `grasp` binding", () => {
    const current = stored(tasks());
    const { $schema: _schema, ...unmarked } = current;
    const older = [
      unmarked,
      { ...current, $schema: "https://joingrasp.app/schemas/app.v0.json" },
      { ...current, name: "Tasks" },
      { ...unmarked, name: "Tasks", permissions: [] },
      { ...current, bindings: { grasp: {} } },
      {
        ...current,
        bindings: {},
        permissions: [{ "~binding": "grasp", alias: "grasp" }],
      },
    ];
    expect(current.$schema).toBe(appSchemaUrl);
    for (const input of older) {
      expect(() => readDefinition(input)).toThrow(AppDefinitionError);
    }
  });

  test("refuses a definition that isn't one", () => {
    const text = definitionText(tasks());
    const refused = [
      "not a definition",
      { ...stored(tasks()), extra: 1 },
      JSON.parse(text.replace('"id3"', '"id2"')),
      JSON.parse(text.replace('"fields":["id2"]', '"fields":["id9"]')),
      {
        ...stored(tasks()),
        bindings: { model: { maxOutputTokens: -1 } },
      },
      // An alias is a name in code: never a word JavaScript keeps, and
      // always of the alias pattern.
      JSON.parse(definitionText(triage()).replaceAll('"triage"', '"class"')),
      JSON.parse(definitionText(triage()).replaceAll('"triage"', '"tri-age"')),
      // An index names its table's fields by ID, or a managed field.
      JSON.parse(text.replace('"fields":["id2"]', '"fields":["_id"]')),
      // A kind held by alias holds one at least.
      { ...stored(tasks()), bindings: { connectors: {} } },
    ];
    for (const input of refused) {
      expect(() => readDefinition(input)).toThrow(/./u);
    }
    expect(() => readDefinition("not a definition")).toThrow(
      AppDefinitionError
    );
    // Two fields of one table named alike, each with an ID of its own.
    const twice = text.replace('"name":"done"', '"name":"title"');
    expect(twice).not.toBe(text);
    expect(() => readDefinition(JSON.parse(twice))).toThrow(AppDefinitionError);
    expect(() => readDefinition(JSON.parse(twice))).toThrow(/named `title`/u);
  });
});

describe("functions", () => {
  /** IDs counted up across one test's commits. */
  let newId = counter();

  /** The definition `exported` gives IDs, over `previous`. */
  const exporting = (
    exported: string[],
    {
      definition = emptyDefinition(),
      previous = [],
    }: { definition?: AppDefinition; previous?: AppDefinition[] } = {}
  ) => withExportedFunctions(definition, previous, exported, newId);

  test("give each exported function an ID, which the next commit keeps and a function gone loses", () => {
    newId = counter();
    const first = exporting(["tasks.create", "tasks.list"]);
    const next = exporting(["tasks.create", "tasks.done"], {
      previous: [first],
    });
    // Listed twice, exported once.
    const twice = exporting(["tasks.list", "tasks.create", "tasks.list"], {
      definition: first,
    });

    expect({
      first: first.functions,
      next: next.functions,
      twice: twice.functions,
    }).toStrictEqual({
      first: [
        { id: "id1", path: "tasks.create" },
        { id: "id2", path: "tasks.list" },
      ],
      twice: [
        { id: "id1", path: "tasks.create" },
        { id: "id2", path: "tasks.list" },
      ],
      next: [
        { id: "id1", path: "tasks.create" },
        { id: "id3", path: "tasks.done" },
      ],
    });
    // No code is generated from them: the IDs stay in the definition.
    expect(definitionSources(next)).toStrictEqual(
      definitionSources(emptyDefinition())
    );
  });

  test("keep a function's ID through a rename it says, and give the function at its old path a new one", () => {
    newId = counter();
    const first = exporting(["tasks.create"]);
    const renamed = applyOperation(first, {
      op: "renameFunction",
      from: "tasks.create",
      to: "tasks.add",
    });

    const next = exporting(["tasks.add", "tasks.create"], {
      definition: renamed,
      previous: [first],
    });

    expect(stored(renamed).functions).toStrictEqual([
      { id: "id1", path: "tasks.add" },
    ]);
    expect(next.functions.find(({ path }) => path === "tasks.add")?.id).toBe(
      "id1"
    );
    expect(
      next.functions.find(({ path }) => path === "tasks.create")?.id
    ).not.toBe("id1");
  });

  test("give a function back the ID an older version gave it, past a commit that left it out", () => {
    newId = counter();
    const live = exporting(["tasks.create"]);
    const dropped = exporting([], { previous: [live] });

    const back = exporting(["tasks.create"], { previous: [dropped, live] });

    expect(back.functions).toStrictEqual([{ id: "id1", path: "tasks.create" }]);
  });

  test("keep the text of a definition that gives no function an ID, its list written empty", () => {
    newId = counter();
    const none = exporting([]);
    const one = exporting(["a.b"]);

    expect(definitionText(none)).toBe(definitionText(emptyDefinition()));
    expect(stored(none).functions).toStrictEqual([]);
    expect(readDefinition(stored(one))).toStrictEqual(one);
  });

  test("refuse a rename to a path that isn't one, the platform keeps, clashes with another or is held already, or of a function with no ID", () => {
    newId = counter();
    const before = exporting(["tasks.create", "tasks.list"]);
    const refusals: [DefinitionOperation, RegExp][] = [
      [
        { op: "renameFunction", from: "tasks.create", to: "tasks.list" },
        /already/u,
      ],
      [{ op: "renameFunction", from: "tasks.create", to: "create" }, /path/u],
      [
        {
          op: "renameFunction",
          from: "tasks.create",
          to: "__proto__.create",
        },
        /path/u,
      ],
      [
        {
          op: "renameFunction",
          from: "tasks.create",
          to: "tasks.__proto__",
        },
        /path/u,
      ],
      [
        { op: "renameFunction", from: "tasks.create", to: "people.list" },
        /path/u,
      ],
      [
        { op: "renameFunction", from: "tasks.create", to: "tasks.then" },
        /path/u,
      ],
      [
        {
          op: "renameFunction",
          from: "tasks.create",
          to: "tasks.list.all",
        },
        /clashes/u,
      ],
      [
        { op: "renameFunction", from: "tasks.gone", to: "tasks.all" },
        /no function `tasks\.gone`/u,
      ],
    ];
    for (const [operation, problem] of refusals) {
      expect(() => applyOperation(before, operation)).toThrow(problem);
    }
  });

  test("refuse a definition giving two functions one ID or one path, or a path that isn't one, that clashes with another or that the platform keeps, or more functions than an App registers", () => {
    newId = counter();
    const text = definitionText(exporting(["tasks.create", "tasks.list"]));
    const sameId = text.replace('"id":"id2"', '"id":"id1"');
    const samePath = text.replace('"tasks.list"', '"tasks.create"');
    const refusedPaths = [
      "__proto__.list",
      "list",
      "workflows.list",
      "tasks.then",
      "tasks.create.all",
    ];

    expect(sameId).not.toBe(text);
    expect(() => readDefinition(JSON.parse(sameId))).toThrow(/ID `id1`/u);
    expect(() => readDefinition(JSON.parse(samePath))).toThrow(
      /path `tasks\.create`/u
    );
    for (const path of refusedPaths) {
      expect(() =>
        readDefinition(JSON.parse(text.replace('"tasks.list"', `"${path}"`)))
      ).toThrow(AppDefinitionError);
    }
    const tooMany = exporting(
      Array.from({ length: appMaxFunctions + 1 }, (_, index) => `f.f${index}`)
    );
    expect(() => readDefinition(stored(tooMany))).toThrow(AppDefinitionError);
  });
});
