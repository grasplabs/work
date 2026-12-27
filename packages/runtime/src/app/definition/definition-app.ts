import { refuser } from "../../common/declaration.ts";
import { SchemaDefinitionError } from "../../common/schema-error.ts";
import { ValueDefinitionError } from "../../common/value-descriptor.ts";
import { readValueSchema } from "../../common/value-read.ts";
import type { AnySchema } from "../../common/value-schema.ts";
import { aliasedKinds } from "../app-bindings.ts";
import { AppDefinitionError } from "../app-definition-error.ts";
import type { App, AppManifest, AppBindings } from "../app-types.ts";
import { defineApp, inspectApp, registerApp } from "../app.ts";
import { BindingDefinitionError } from "../bindings/binding-checks.ts";
import { readBindingDeclaration } from "../bindings/binding-read.ts";
import { bindingAliases } from "../bindings/binding-types.ts";
import type { AppBinding } from "../bindings/binding-types.ts";
import { refuseClashingPaths } from "../functions/app-functions.ts";
import { defineSchema } from "../schema/define-schema.ts";
import { defineTable } from "../schema/define-table.ts";
import type { AnyTable, SchemaDefinition } from "../schema/schema-types.ts";
import type { RowRule, TableAccess } from "../schema/table-access.ts";
import { ExpressionError } from "./definition-expression.ts";
import {
  canonicalDefinition,
  checkedForm,
  parseDefinition,
} from "./definition-json.ts";
import type {
  AppDefinition,
  DefinedField,
  DefinedRule,
  DefinedTable,
} from "./definition-types.ts";

// A definition is checked whole, by declaring it as code would
// (`definitionApp`): the builders check every name, type, index, rule and
// binding exactly as they check code, so a definition that reads is one
// the generated files declare.

const refuse: (message: string) => never = refuser(AppDefinitionError);

/** The one item of `items` with ID `id`, or a refusal naming `what`. */
const byId = <Item extends { readonly id: string }>(
  items: readonly Item[],
  id: string,
  what: string
): Item =>
  items.find((item) => item.id === id) ??
  refuse(`The definition names ${what} \`${id}\`, which it doesn't have.`);

/** Refuses two of `items` with one ID. */
const requireUniqueIds = (
  items: readonly { readonly id: string }[],
  what: string
): void => {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) {
      refuse(`Two ${what} have ID \`${id}\`.`);
    }
    seen.add(id);
  }
};

/** The managed fields an index may name by their own names. */
const managedIndexFields: ReadonlySet<string> = new Set([
  "_createdAt",
  "_updatedAt",
]);

/** A field's name, from its ID or a managed field's name. */
const fieldName = (table: DefinedTable, field: string): string =>
  managedIndexFields.has(field)
    ? field
    : byId(table.fields, field, `in \`${table.name}\` field`).name;

/** A row rule with its field named, as `rows` makes it. */
const ruleOf = (table: DefinedTable, rule: DefinedRule): RowRule =>
  rule.kind === "person" || rule.kind === "team"
    ? { kind: rule.kind, field: fieldName(table, rule.field) }
    : rule;

/** A table's access as `.access` takes it, its fields named. */
export const accessOf = (table: DefinedTable): TableAccess => {
  const { read, write, rows } = table.access;
  if (rows === undefined) {
    return { read, write };
  }
  const named = (list: readonly DefinedRule[] | undefined) =>
    list?.map((rule) => ruleOf(table, rule));
  const readRules = named(rows.read);
  const writeRules = named(rows.write);
  // SAFETY: `.access` checks the rules (at least one a direction) at run
  // time, as it checks code's.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return {
    read,
    write,
    rows: {
      ...(readRules === undefined ? {} : { read: readRules }),
      ...(writeRules === undefined ? {} : { write: writeRules }),
    },
  } as TableAccess;
};

/** An index's or search index's fields, named. */
export const indexFieldNames = (
  table: DefinedTable,
  fields: readonly string[]
): string[] => fields.map((field) => fieldName(table, field));

/** The fields of `fields` by name, as schemas. */
const shapeOf = (
  fields: readonly DefinedField[]
): Record<string, AnySchema> => {
  const shape: Record<string, AnySchema> = {};
  for (const field of fields) {
    if (Object.hasOwn(shape, field.name)) {
      refuse(`Two fields are named \`${field.name}\`.`);
    }
    Object.defineProperty(shape, field.name, {
      enumerable: true,
      value: readValueSchema(field.type),
    });
  }
  return shape;
};

/** A table loose enough to chain as a manifest's are declared. */
interface ChainedTable extends AnyTable {
  readonly index: (name: string, fields: readonly string[]) => ChainedTable;
  readonly searchIndex: (fields: readonly string[]) => ChainedTable;
  readonly sensitive: () => ChainedTable;
  readonly access: (access: TableAccess) => ChainedTable;
}

// SAFETY: `defineTable` and its chain check at run time all their types
// check: a definition's names are only known then.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const declareTable = defineTable as (
  fields: Readonly<Record<string, AnySchema>>
) => ChainedTable;

/** A table of the definition, declared as `server/schema.ts` declares it. */
const tableOf = (table: DefinedTable): AnyTable => {
  let declared = declareTable(shapeOf(table.fields));
  for (const index of table.indexes) {
    declared = declared.index(index.name, indexFieldNames(table, index.fields));
  }
  if (table.searchIndex !== undefined) {
    declared = declared.searchIndex(indexFieldNames(table, table.searchIndex));
  }
  if (table.sensitive === true) {
    declared = declared.sensitive();
  }
  return declared.access(accessOf(table));
};

/**
 * Each binding `definition` declares, as code declares it: read back
 * through `binding` (binding-read.ts), which checks it as it checks a
 * declaration in code. A bound workflow's ID isn't part of a declaration.
 */
export const definedDeclarations = (definition: AppDefinition): AppBinding[] =>
  Object.entries(definition.bindings).flatMap(([kind, held]) => {
    if (held === undefined) {
      return [];
    }
    const entries: [unknown, Readonly<Record<string, unknown>>][] =
      aliasedKinds.has(kind)
        ? Object.entries(held)
        : [[Reflect.get(bindingAliases, kind), held]];
    return entries.map(([alias, config]) => {
      const { workflow: _bound, ...declared } = config;
      return readBindingDeclaration({ ...declared, "~binding": kind, alias });
    });
  });

/** The definition's bindings, by kind, as `defineApp` takes them. */
const definedBindings = (definition: AppDefinition): AppBindings => {
  const bindings: Record<string, unknown> = {};
  const listed: Record<string, unknown[]> = {};
  for (const declared of definedDeclarations(definition)) {
    const kind = declared["~binding"];
    if (kind === "people") {
      bindings.people = true;
    } else if (aliasedKinds.has(kind)) {
      listed[kind] = [...(listed[kind] ?? []), declared];
      bindings[kind] = listed[kind];
    } else {
      bindings[kind] = declared;
    }
  }
  // `defineApp` checks every kind and declaration at run time.
  return bindings;
};

/** The definition's answers, their table and field named. */
export const answersOf = (definition: AppDefinition) =>
  definition.answers.map(({ table, field, value }) => {
    const defined = byId(definition.tables, table, "table");
    return {
      table: defined.name,
      field: byId(defined.fields, field, `in \`${defined.name}\` field`).name,
      value,
    };
  });

/**
 * The App `definition`, in its one form (`canonicalDefinition`),
 * declares: its config and its schema, as code would.
 */
const definitionApp = (
  definition: AppDefinition
): { config: App; schema: SchemaDefinition } => {
  requireUniqueIds(definition.tables, "tables");
  for (const table of definition.tables) {
    requireUniqueIds(table.fields, `fields of \`${table.name}\``);
  }
  requireUniqueIds(definition.functions, "functions");
  const paths = new Set<string>();
  for (const { path } of definition.functions) {
    if (paths.has(path)) {
      refuse(`Two functions have path \`${path}\`.`);
    }
    paths.add(path);
  }
  refuseClashingPaths(paths);
  const tables: Record<string, AnyTable> = {};
  for (const table of definition.tables) {
    if (Object.hasOwn(tables, table.name)) {
      refuse(`Two tables are named \`${table.name}\`.`);
    }
    Object.defineProperty(tables, table.name, {
      enumerable: true,
      value: tableOf(table),
    });
  }
  const answers = answersOf(definition);
  const config = defineApp({
    bindings: definedBindings(definition),
    ...(answers.length === 0 ? {} : { answers }),
  });
  // SAFETY: `defineSchema` checks the tables, and their references, at
  // run time.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const schema = defineSchema(tables as never) as SchemaDefinition;
  return { config, schema };
};

/** The manifest `definition`, in its one form, declares (`definitionManifest`). */
const manifestOf = (definition: AppDefinition): AppManifest =>
  inspectApp(
    registerApp({ ...definitionApp(definition), modules: {}, migrations: [] })
  ).manifest;

/**
 * The manifest of what a definition declares, with no functions: what its
 * schema plans compare (core's data-stores/schema-changes.ts). Throws the
 * builders' errors for a definition that isn't coherent.
 */
export const definitionManifest = (definition: AppDefinition): AppManifest =>
  manifestOf(canonicalDefinition(definition));

/**
 * The definition `data` is, in its one form (`canonicalDefinition`),
 * checked whole (`definitionManifest`): throws `AppDefinitionError`, or
 * the builders' own errors, for data that isn't one. Its size is checked
 * first, on its JSON, before anything else reads it.
 */
export const readDefinition = (data: unknown): AppDefinition => {
  const definition = canonicalDefinition(parseDefinition(data));
  manifestOf(definition);
  return definition;
};

/** The errors the builders refuse a definition with: what was wrong. */
const definitionErrors = [
  AppDefinitionError,
  ExpressionError,
  BindingDefinitionError,
  SchemaDefinitionError,
  ValueDefinitionError,
];

/**
 * What `make` makes, or the problem a builder refused it with, in words:
 * a definition's refusal answered as data. Anything else still throws.
 */
export const tryDefinition = (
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

/** `readDefinition`, its refusal answered as data (`tryDefinition`). */
export const tryReadDefinition = (
  data: unknown
): { definition: AppDefinition } | { problem: string } =>
  tryDefinition(() => readDefinition(data));

/**
 * `definition`, made in memory (by an operation), in its one form, its
 * data checked as `readDefinition` checks data read (`checkedForm`) and
 * checked whole (`definitionManifest`). Throws as `readDefinition` does.
 */
export const checkedDefinition = (definition: AppDefinition): AppDefinition => {
  const checked = checkedForm(definition);
  manifestOf(checked);
  return checked;
};
