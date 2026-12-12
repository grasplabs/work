import { refuser } from "../common/declaration.ts";
import { SchemaDefinitionError } from "../common/schema-error.ts";
import { descriptorOf } from "../common/sealed-descriptors.ts";
import { ValueDefinitionError } from "../common/value-descriptor.ts";
import type { JsonValue, ValueDescriptor } from "../common/value-descriptor.ts";
import { schemaOf } from "../common/value-schema.ts";
import { v } from "../common/values.ts";
import { aliasedKinds } from "./app-bindings.ts";
import { AppDefinitionError } from "./app-definition-error.ts";
import {
  BindingDefinitionError,
  isBinding,
  isBrowserBinding,
  isWorkflowBinding,
} from "./binding-checks.ts";
import { readBindingDeclaration } from "./binding-read.ts";
import { bindingAliases, peopleDeclaration } from "./binding-types.ts";
import type { AppBinding } from "./binding-types.ts";
import { binding } from "./binding.ts";
import type { WorkflowEventContract } from "./bound-workflows.ts";
import { definitionManifest, readDefinition } from "./definition-app.ts";
import {
  evaluateExpression,
  ExpressionError,
} from "./definition-expression.ts";
import { isFunctionPath } from "./definition-json.ts";
import type {
  AppDefinition,
  DefinedAnswer,
  DefinedBindings,
  DefinedField,
  DefinedFunction,
  DefinedRule,
  DefinedTable,
} from "./definition-types.ts";
import { referencesRenamed } from "./descriptor-references.ts";
import type { AccessMode, RowRole } from "./table-access.ts";

// The operations that change an App's definition (definition-types.ts): what
// the chat's tools and the workspace's Data view make. Each answers the
// definition after it, checked whole (`definitionManifest`), or throws
// `AppDefinitionError` (or a builder's own error) saying what is wrong,
// and changes nothing. Types are given as code would write them
// (`v.string().max(200)`) and bindings as `binding.*(…)`, read by
// `evaluateExpression` over the SDK's own builders.
//
// Tables and fields get IDs as they are added, and keep them: renaming
// changes a name only. So do server functions, whose ID is what a
// workflow calls one by: each query and mutation the code exports gets
// one as a commit brings it (`withExportedFunctions`), and renaming one
// (`renameFunction`) keeps it, so a workflow bound to it calls it under
// its new name. One left out by a commit and brought back at its path
// takes back the ID an earlier version gave it there, if nothing else
// holds it; a publish still compares it with its callers.
// An ID stands for whatever function the definition names it with, as
// the App's builders say: a rename to another export's path moves it
// there, as rewriting the function's code would change what it does, and
// a publish still refuses a function that no longer fits its callers.

/** A row rule as an operation takes it: its field by name. */
type RuleInput =
  | { readonly kind: "owner" }
  | { readonly kind: "person" | "team"; readonly field: string }
  | { readonly kind: "role"; readonly role: RowRole };

/** A table's access as an operation takes it. */
interface AccessInput {
  readonly read: AccessMode;
  readonly write: AccessMode;
  readonly rows?: {
    readonly read?: readonly RuleInput[];
    readonly write?: readonly RuleInput[];
  };
}

/** An operation on a definition. */
export type DefinitionOperation =
  | {
      readonly op: "addTable";
      readonly name: string;
      /** Its fields, each a `v` expression, by name. */
      readonly fields?: Readonly<Record<string, string>>;
      readonly access?: AccessInput;
    }
  | {
      readonly op: "addField";
      readonly table: string;
      readonly name: string;
      readonly type: string;
      /** The value records the table holds already take. */
      readonly answer?: JsonValue;
    }
  | {
      readonly op: "changeField";
      readonly table: string;
      readonly field: string;
      readonly type: string;
      /** The value records that don't fit the new type take, where they lack one. */
      readonly answer?: JsonValue;
    }
  | {
      readonly op: "renameField";
      readonly table: string;
      readonly field: string;
      readonly name: string;
    }
  | {
      readonly op: "renameTable";
      readonly table: string;
      readonly name: string;
    }
  | {
      readonly op: "setAccess";
      readonly table: string;
      readonly access: AccessInput;
      readonly sensitive?: boolean;
    }
  | {
      readonly op: "addIndex";
      readonly table: string;
      /** Its name; a search index has none, as a table has one. */
      readonly name?: string;
      /** The fields it orders by, or, with `search`, the text fields it searches. */
      readonly fields: readonly string[];
      readonly search?: boolean;
    }
  | {
      readonly op: "addBinding";
      /** A `binding.*(…)` expression, or `people`. */
      readonly binding: string;
    }
  | { readonly op: "removeTable"; readonly table: string }
  | {
      readonly op: "removeField";
      readonly table: string;
      readonly field: string;
    }
  | {
      readonly op: "removeIndex";
      readonly table: string;
      /** The index's name; the search index, which has none, with `search`. */
      readonly name?: string;
      readonly search?: boolean;
    }
  | { readonly op: "removeBinding"; readonly alias: string }
  | {
      /**
       * Sets the events, listen tasks and decisions workflow binding
       * `alias` declares: what the live version of the workflow the
       * builder binds has, as the host resolved it
       * (app-workflow-bindings.ts in core); and records that workflow,
       * `bound`, as the one the definition binds there.
       */
      readonly op: "setWorkflowContract";
      readonly alias: string;
      readonly contract: WorkflowEventContract;
      readonly bound?: { readonly workflowId: string };
    }
  | {
      /** Moves the function at path `from` to path `to`, keeping its ID. */
      readonly op: "renameFunction";
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly op: "moveField";
      readonly table: string;
      readonly field: string;
      /** Where it goes among the table's fields, from 0. */
      readonly to: number;
    };

const refuse: (message: string) => never = refuser(AppDefinitionError);

/** The table named `name`. */
const tableNamed = (definition: AppDefinition, name: string): DefinedTable =>
  definition.tables.find((table) => table.name === name) ??
  refuse(
    `The App has no table \`${name}\`. Its tables: ${definition.tables.map((table) => `\`${table.name}\``).join(", ") || "none yet"}.`
  );

/** The field of `table` named `name`. */
const fieldNamed = (table: DefinedTable, name: string): DefinedField =>
  table.fields.find((field) => field.name === name) ??
  refuse(
    `\`${table.name}\` has no field \`${name}\`. Its fields: ${table.fields.map((field) => `\`${field.name}\``).join(", ") || "none yet"}.`
  );

/** The ID of the field of `table` an index or rule names, or a managed one. */
const fieldId = (table: DefinedTable, name: string): string =>
  name === "_createdAt" || name === "_updatedAt"
    ? name
    : fieldNamed(table, name).id;

/** The function `definition` gives an ID at path `path`. */
const functionAt = (definition: AppDefinition, path: string): DefinedFunction =>
  definition.functions.find((held) => held.path === path) ??
  refuse(
    `The App gives no function \`${path}\` an ID. Those it gives one: ${
      definition.functions.map((held) => `\`${held.path}\``).join(", ") ||
      "none yet"
    }.`
  );

/** Refuses `path` unless it is a function's path that `definition` doesn't hold yet. */
const requireFreeFunctionPath = (
  definition: AppDefinition,
  path: string
): void => {
  if (!isFunctionPath(path)) {
    refuse(
      `\`${path}\` isn't a function's path: its module's path under server/ and its export's name, joined by dots (\`server/tasks.ts\`'s \`create\` is \`tasks.create\`).`
    );
  }
  if (definition.functions.some((held) => held.path === path)) {
    refuse(`The App gives a function \`${path}\` an ID already.`);
  }
};

/**
 * `definition` with the function at path `operation.from` moved to
 * `operation.to`, keeping its ID: code alone can't tell a rename from a
 * function removed and another added, so a rename is said.
 */
const withFunctionRenamed = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "renameFunction" }>
): AppDefinition => {
  const moved = functionAt(definition, operation.from);
  requireFreeFunctionPath(definition, operation.to);
  return {
    ...definition,
    functions: definition.functions
      .map((fn) => (fn.id === moved.id ? { ...fn, path: operation.to } : fn))
      .toSorted((a, b) => (a.path < b.path ? -1 : 1)),
  };
};

/**
 * `definition` giving stable IDs to exactly the functions at `exported`,
 * the paths of the queries and mutations a version's code exports (what
 * inspecting it found), as a commit holds it: each keeps the ID
 * `definition` gives its path (a rename it said moved it there), else the
 * first ID `previous` (the versions it is committed over, nearest first)
 * gave that path that no function of it holds already, else a new one
 * from `newId`. A function the code no longer exports has none: it is
 * gone.
 */
export const withExportedFunctions = (
  definition: AppDefinition,
  previous: readonly AppDefinition[],
  exported: readonly string[],
  newId: () => string = () => crypto.randomUUID()
): AppDefinition => {
  // Each path once, however often it was listed.
  const paths = new Set(exported);
  // Only what the code exports: an ID the definition gives a path it
  // doesn't stands for nothing, and is free to come back where it was.
  const given = new Map(
    definition.functions
      .filter(({ path }) => paths.has(path))
      .map(({ id, path }) => [path, id])
  );
  const held = new Set(given.values());
  const earlier = previous.map(
    (before) => new Map(before.functions.map(({ id, path }) => [path, id]))
  );
  const carriedFor = (path: string): string | undefined =>
    earlier
      .map((ids) => ids.get(path))
      .find((id) => id !== undefined && !held.has(id));
  const functions = [...paths].toSorted().map((path) => {
    const id = given.get(path) ?? carriedFor(path) ?? newId();
    held.add(id);
    return { id, path };
  });
  return { ...definition, functions };
};

/** The descriptor a `v` expression declares. */
const typeFrom = (source: string): ValueDescriptor =>
  structuredClone(descriptorOf(evaluateExpression(source, { v })));

/** `definition` with `table` in place of the table with its ID. */
const withTable = (
  definition: AppDefinition,
  table: DefinedTable
): AppDefinition => ({
  ...definition,
  tables: definition.tables.map((held) =>
    held.id === table.id ? table : held
  ),
});

/** `answers` with `answer` for `table`'s `field`, in place of any before. */
const withAnswer = (
  answers: readonly DefinedAnswer[],
  table: DefinedTable,
  field: DefinedField,
  value: JsonValue | undefined
): readonly DefinedAnswer[] =>
  value === undefined
    ? answers
    : [
        ...answers.filter(
          (answer) => answer.table !== table.id || answer.field !== field.id
        ),
        { table: table.id, field: field.id, value },
      ];

/**
 * Whether `value` still answers a field of type `type`: only while the
 * field is required, as records lacking an optional field or one with a
 * default need none, and while the type accepts it.
 */
const stillAnswers = (type: ValueDescriptor, value: unknown): boolean => {
  if (type.presence !== "required") {
    return false;
  }
  const checked = schemaOf(type)["~standard"].validate(value);
  return !(checked instanceof Promise) && checked.issues === undefined;
};

/** An access input, its rules' fields by ID. */
const accessFrom = (table: DefinedTable, access: AccessInput) => {
  const rules = (list: readonly RuleInput[] | undefined) =>
    list?.map((rule): DefinedRule =>
      rule.kind === "person" || rule.kind === "team"
        ? { kind: rule.kind, field: fieldNamed(table, rule.field).id }
        : rule
    );
  const read = rules(access.rows?.read);
  const write = rules(access.rows?.write);
  return {
    read: access.read,
    write: access.write,
    ...(access.rows === undefined
      ? {}
      : {
          rows: {
            ...(read === undefined ? {} : { read }),
            ...(write === undefined ? {} : { write }),
          },
        }),
  };
};

/** The binding a `binding.*(…)` expression, or `people`, declares. */
const bindingFrom = (source: string): AppBinding => {
  if (source.trim() === peopleDeclaration.alias) {
    return peopleDeclaration;
  }
  const declared = evaluateExpression(source, { binding, v });
  if (
    !isBinding(declared) &&
    !isBrowserBinding(declared) &&
    !isWorkflowBinding(declared)
  ) {
    return refuse("A binding is a `binding.*(…)` declaration, or `people`.");
  }
  // A workflow's events, listen tasks and decisions are what the version
  // bound has, written from it (`setWorkflowContract`), never by a tool by
  // hand: a hand-written one would type references the bound version
  // can't take. Whatever a definition declares, binding a version holds
  // it to the declaration (app-workflow-bindings.ts in core), and core
  // holds every event an App sends to a type the bound version lets a
  // page send, and every answer to its decision.
  if (
    isWorkflowBinding(declared) &&
    (Object.keys(declared.events).length > 0 ||
      Object.keys(declared.listens).length > 0 ||
      Object.keys(declared.decisions).length > 0)
  ) {
    return refuse(
      "A workflow's events, listen tasks and decisions come from the live version of the workflow you bind: add the workflow with its args and returns, then declare them with `bindWorkflow`."
    );
  }
  return declared;
};

/** The kind and alias of each binding `bindings` holds. */
const aliasesOf = (bindings: DefinedBindings): [string, string][] =>
  Object.entries(bindings).flatMap(([kind, held]): [string, string][] => {
    if (held === undefined) {
      return [];
    }
    return aliasedKinds.has(kind)
      ? Object.keys(held).map((alias) => [kind, alias])
      : [[kind, String(Reflect.get(bindingAliases, kind))]];
  });

/**
 * `bindings` holding `declared` under its kind (and, for a kind held by
 * alias, its alias), in place of what was there: its config, without its
 * kind and alias, and with `extra` (a bound workflow's ID).
 */
const bindingsWith = (
  bindings: DefinedBindings,
  declared: AppBinding,
  extra: Readonly<Record<string, unknown>> = {}
): DefinedBindings => {
  const { "~binding": kind, alias, ...config } = declared;
  const held: unknown = Reflect.get(bindings, kind);
  const placed = { ...config, ...extra };
  // A declaration's config is what its kind holds (definition-types.ts,
  // `DefinedBindings`); `applyOperation` checks the definition whole.
  return {
    ...bindings,
    [kind]: aliasedKinds.has(kind)
      ? { ...(typeof held === "object" ? held : {}), [alias]: placed }
      : placed,
  };
};

/** `definition` with the index `operation` adds: a named one, or its table's search index. */
const withIndex = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "addIndex" }>
): AppDefinition => {
  const table = tableNamed(definition, operation.table);
  const fields = operation.fields.map((name) => fieldId(table, name));
  if (operation.search === true) {
    if (operation.name !== undefined) {
      return refuse(
        "A search index has no name: a table has one, which `ctx.db.search` reads. Leave `name` out."
      );
    }
    if (table.searchIndex !== undefined) {
      return refuse(
        `\`${table.name}\` has a search index already: a table has one, over every text field it searches.`
      );
    }
    return withTable(definition, { ...table, searchIndex: fields });
  }
  if (operation.name === undefined) {
    return refuse("An index has a name, which `.withIndex(name)` reads.");
  }
  return withTable(definition, {
    ...table,
    indexes: [...table.indexes, { name: operation.name, fields }],
  });
};

/**
 * The table named `name` gone, with its answers. Its records stay in the
 * App's store, never dropped: a table of that name can't be added again,
 * as the store keeps the name for those records.
 */
const withoutTable = (
  definition: AppDefinition,
  name: string
): AppDefinition => {
  const table = tableNamed(definition, name);
  return {
    ...definition,
    tables: definition.tables.filter(({ id }) => id !== table.id),
    answers: definition.answers.filter((answer) => answer.table !== table.id),
  };
};

/** What in `table` reads `field`: its indexes, its search index, its row rules. */
const readersOf = (table: DefinedTable, field: DefinedField): string[] => {
  const rules = [
    ...(table.access.rows?.read ?? []),
    ...(table.access.rows?.write ?? []),
  ];
  return [
    ...table.indexes.flatMap((index) =>
      index.fields.includes(field.id) ? [`the index \`${index.name}\``] : []
    ),
    ...(table.searchIndex?.includes(field.id) === true
      ? ["the search index"]
      : []),
    ...(rules.some((rule) => "field" in rule && rule.field === field.id)
      ? ["a row rule"]
      : []),
  ];
};

/**
 * `table`'s field named `name` gone, with its answers; refused while an
 * index, the search index or a row rule reads it, each named. Its values
 * stay in the records, as a table's do.
 */
const withoutField = (
  definition: AppDefinition,
  table: DefinedTable,
  name: string
): AppDefinition => {
  const field = fieldNamed(table, name);
  const readers = readersOf(table, field);
  if (readers.length > 0) {
    return refuse(
      `\`${table.name}.${field.name}\` is read by ${readers.join(", ")}: remove or change ${readers.length === 1 ? "it" : "them"} first.`
    );
  }
  return {
    ...withTable(definition, {
      ...table,
      fields: table.fields.filter(({ id }) => id !== field.id),
    }),
    answers: definition.answers.filter(
      (answer) => answer.table !== table.id || answer.field !== field.id
    ),
  };
};

/** `definition` without the index `operation` names, or its table's search index. */
const withoutIndex = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "removeIndex" }>
): AppDefinition => {
  const table = tableNamed(definition, operation.table);
  if (operation.search === true) {
    if (operation.name !== undefined) {
      return refuse(
        "A search index has no name: a table has one. Leave `name` out."
      );
    }
    if (table.searchIndex === undefined) {
      return refuse(`\`${table.name}\` has no search index.`);
    }
    const { searchIndex: _removed, ...rest } = table;
    return withTable(definition, rest);
  }
  if (!table.indexes.some((index) => index.name === operation.name)) {
    return refuse(
      `\`${table.name}\` has no index \`${operation.name ?? ""}\`. Its indexes: ${table.indexes.map((index) => `\`${index.name}\``).join(", ") || "none"}.`
    );
  }
  return withTable(definition, {
    ...table,
    indexes: table.indexes.filter((index) => index.name !== operation.name),
  });
};

/** `definition` without the binding whose alias is `alias`. */
const withoutBinding = (
  definition: AppDefinition,
  alias: string
): AppDefinition => {
  const held = aliasesOf(definition.bindings);
  const [kind] = held.find(([, each]) => each === alias) ?? [];
  if (kind === undefined) {
    return refuse(
      `The App has no binding \`${alias}\`. Its bindings: ${held.map(([, each]) => `\`${each}\``).join(", ") || "none yet"}.`
    );
  }
  const { [kind]: removed, ...rest }: Readonly<Record<string, unknown>> =
    definition.bindings;
  const others =
    aliasedKinds.has(kind) && typeof removed === "object" && removed !== null
      ? Object.fromEntries(
          Object.entries(removed).filter(([each]) => each !== alias)
        )
      : {};
  // SAFETY: the bindings it had, but that one; a kind held by alias that
  // holds none is left out, as the definition writes it.
  const bindings = (
    Object.keys(others).length === 0 ? rest : { ...rest, [kind]: others }
  ) as DefinedBindings;
  return { ...definition, bindings };
};

/** `definition` without what a removal names. */
const removed = (
  definition: AppDefinition,
  operation: Extract<
    DefinitionOperation,
    { op: "removeTable" | "removeField" | "removeIndex" | "removeBinding" }
  >
): AppDefinition => {
  if (operation.op === "removeTable") {
    return withoutTable(definition, operation.table);
  }
  if (operation.op === "removeField") {
    return withoutField(
      definition,
      tableNamed(definition, operation.table),
      operation.field
    );
  }
  if (operation.op === "removeIndex") {
    return withoutIndex(definition, operation);
  }
  return withoutBinding(definition, operation.alias);
};

/**
 * `definition` with `operation`'s field moved to its place among its
 * table's fields: the order the generated schema, and every grid, lists
 * them in. Nothing a record holds changes.
 */
const withFieldMoved = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "moveField" }>
): AppDefinition => {
  const table = tableNamed(definition, operation.table);
  const field = fieldNamed(table, operation.field);
  if (
    !Number.isInteger(operation.to) ||
    operation.to < 0 ||
    operation.to >= table.fields.length
  ) {
    return refuse(
      `\`${table.name}\` has ${table.fields.length} fields: a field moves to a place from 0 to ${table.fields.length - 1}.`
    );
  }
  const rest = table.fields.filter(({ id }) => id !== field.id);
  return withTable(definition, {
    ...table,
    fields: [
      ...rest.slice(0, operation.to),
      field,
      ...rest.slice(operation.to),
    ],
  });
};

/** `definition` with the table `operation` adds, with new IDs from `newId`. */
const withNewTable = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "addTable" }>,
  newId: () => string
): AppDefinition => {
  if (definition.tables.some((table) => table.name === operation.name)) {
    return refuse(`The App has a table \`${operation.name}\` already.`);
  }
  const table: DefinedTable = {
    id: newId(),
    name: operation.name,
    fields: Object.entries(operation.fields ?? {}).map(([name, type]) => ({
      id: newId(),
      name,
      type: typeFrom(type),
    })),
    indexes: [],
    access: { read: "none", write: "none" },
  };
  return {
    ...definition,
    tables: [
      ...definition.tables,
      operation.access === undefined
        ? table
        : { ...table, access: accessFrom(table, operation.access) },
    ],
  };
};

/** `definition` with the access `operation` sets on its table. */
const withAccess = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "setAccess" }>
): AppDefinition => {
  const table = tableNamed(definition, operation.table);
  // Once declared sensitive, a table stays so: the store keeps its
  // values out of the change history for good.
  if (table.sensitive === true && operation.sensitive === false) {
    return refuse(
      `\`${table.name}\` is sensitive, and a table stays so once declared: leave \`sensitive\` out.`
    );
  }
  return withTable(definition, {
    ...table,
    access: accessFrom(table, operation.access),
    ...(operation.sensitive === true ? { sensitive: true as const } : {}),
  });
};

/**
 * `definition` with table `from` named `name`: its ID kept, so its
 * records follow it on the store, and every field referring to it
 * (`v.id`) naming it anew. A name another table has, in any case, is
 * refused: the store tells tables apart regardless of case. Its own name
 * in another case renames it; as it is, it changes nothing.
 */
const withTableRenamed = (
  definition: AppDefinition,
  from: string,
  name: string
): AppDefinition => {
  const table = tableNamed(definition, from);
  if (name === table.name) {
    return definition;
  }
  if (
    definition.tables.some(
      (held) =>
        held.id !== table.id && held.name.toLowerCase() === name.toLowerCase()
    )
  ) {
    return refuse(
      `The App has a table \`${name}\` already, or one whose name differs from it only in case.`
    );
  }
  const names = new Map([[table.name, name]]);
  const referring = (field: DefinedField): DefinedField => ({
    ...field,
    type: referencesRenamed(field.type, names),
  });
  return {
    ...definition,
    tables: definition.tables.map((held) => ({
      ...held,
      ...(held.id === table.id ? { name } : {}),
      fields: held.fields.map(referring),
    })),
  };
};

/**
 * `definition` with workflow binding `alias` declaring `contract`'s
 * events, listen tasks and decisions, its args and returns as they are,
 * checked as a declaration in code is, and binding `bound` there; nothing
 * bound there, without `bound`.
 */
const withWorkflowContract = (
  definition: AppDefinition,
  operation: Extract<DefinitionOperation, { op: "setWorkflowContract" }>
): AppDefinition => {
  const { alias, contract, bound } = operation;
  const workflows = definition.bindings.workflows ?? {};
  const held = Object.hasOwn(workflows, alias) ? workflows[alias] : undefined;
  if (held === undefined) {
    return refuse(
      `The App declares no workflow \`${alias}\`: add it with \`addBinding\` first.`
    );
  }
  const declared = readBindingDeclaration({
    "~binding": "workflows",
    alias,
    args: held.args,
    returns: held.returns,
    events: contract.events,
    listens: contract.listens,
    decisions: contract.decisions,
  });
  return {
    ...definition,
    bindings: bindingsWith(
      definition.bindings,
      declared,
      bound === undefined ? {} : { workflow: bound.workflowId }
    ),
  };
};

/** The definition after `operation`, before it is checked. */
const applied = (
  definition: AppDefinition,
  operation: DefinitionOperation,
  newId: () => string
): AppDefinition => {
  switch (operation.op) {
    case "addTable": {
      return withNewTable(definition, operation, newId);
    }
    case "addField": {
      const table = tableNamed(definition, operation.table);
      if (table.fields.some((field) => field.name === operation.name)) {
        return refuse(
          `\`${table.name}\` has a field \`${operation.name}\` already: change it with changeField.`
        );
      }
      const field = {
        id: newId(),
        name: operation.name,
        type: typeFrom(operation.type),
      };
      return {
        ...withTable(definition, {
          ...table,
          fields: [...table.fields, field],
        }),
        answers: withAnswer(definition.answers, table, field, operation.answer),
      };
    }
    case "changeField": {
      const table = tableNamed(definition, operation.table);
      const field = fieldNamed(table, operation.field);
      const changed = { ...field, type: typeFrom(operation.type) };
      return {
        ...withTable(definition, {
          ...table,
          fields: table.fields.map((held) =>
            held.id === field.id ? changed : held
          ),
        }),
        // An answer given takes the place of any before; with none, one
        // the new type no longer needs or takes is dropped.
        answers:
          operation.answer === undefined
            ? definition.answers.filter(
                (answer) =>
                  answer.table !== table.id ||
                  answer.field !== field.id ||
                  stillAnswers(changed.type, answer.value)
              )
            : withAnswer(definition.answers, table, field, operation.answer),
      };
    }
    case "renameField": {
      const table = tableNamed(definition, operation.table);
      const field = fieldNamed(table, operation.field);
      if (table.fields.some((held) => held.name === operation.name)) {
        return refuse(
          `\`${table.name}\` has a field \`${operation.name}\` already.`
        );
      }
      // Its answer, by the field's ID, stays: the records it fills are
      // the same under either name.
      return withTable(definition, {
        ...table,
        fields: table.fields.map((held) =>
          held.id === field.id ? { ...held, name: operation.name } : held
        ),
      });
    }
    case "moveField": {
      return withFieldMoved(definition, operation);
    }
    case "renameTable": {
      return withTableRenamed(definition, operation.table, operation.name);
    }
    case "setAccess": {
      return withAccess(definition, operation);
    }
    case "addIndex": {
      return withIndex(definition, operation);
    }
    case "addBinding": {
      const declared = bindingFrom(operation.binding);
      if (
        aliasesOf(definition.bindings).some(
          ([, alias]) => alias === declared.alias
        )
      ) {
        return refuse(`The App has a binding \`${declared.alias}\` already.`);
      }
      return {
        ...definition,
        bindings: bindingsWith(definition.bindings, declared),
      };
    }
    case "setWorkflowContract": {
      return withWorkflowContract(definition, operation);
    }
    case "removeTable":
    case "removeField":
    case "removeIndex":
    case "removeBinding": {
      return removed(definition, operation);
    }
    case "renameFunction": {
      return withFunctionRenamed(definition, operation);
    }
    default: {
      return refuse("That isn't an operation on a definition.");
    }
  }
};

/**
 * `definition` after `operation` (see the header), checked whole, with
 * new IDs from `newId`. Throws for an operation that can't be made, or
 * that would leave the definition incoherent, saying why.
 */
export const applyOperation = (
  definition: AppDefinition,
  operation: DefinitionOperation,
  newId: () => string = () => crypto.randomUUID()
): AppDefinition => {
  const next = applied(definition, operation, newId);
  definitionManifest(next);
  return next;
};

/** The errors the builders refuse a definition with: what was wrong. */
const definitionErrors = [
  AppDefinitionError,
  ExpressionError,
  BindingDefinitionError,
  SchemaDefinitionError,
  ValueDefinitionError,
];

/** What `make` makes, or the problem a builder refused it with, in words. */
const attempt = (
  make: () => AppDefinition
): { definition: AppDefinition } | { problem: string } => {
  try {
    return { definition: make() };
  } catch (error) {
    if (definitionErrors.some((type) => error instanceof type)) {
      return {
        problem: error instanceof Error ? error.message : String(error),
      };
    }
    throw error;
  }
};

/**
 * `applyOperation`, its refusal answered as data: the problem, in words,
 * where an operation can't be made. Anything else still throws.
 */
export const tryOperation = (
  definition: AppDefinition,
  operation: DefinitionOperation,
  newId?: () => string
): { definition: AppDefinition } | { problem: string } =>
  attempt(() => applyOperation(definition, operation, newId));

/** `readDefinition`, its refusal answered as data, as `tryOperation`'s is. */
export const tryReadDefinition = (
  data: unknown
): { definition: AppDefinition } | { problem: string } =>
  attempt(() => readDefinition(data));
