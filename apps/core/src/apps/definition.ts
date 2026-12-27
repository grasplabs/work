import type { IndexRead } from "@grasp-os/compiler";
import {
  canonicalDefinition,
  definedDeclarations,
  definitionManifest,
  definitionSources,
  generatedFiles,
  generatedServerSources,
  validatorSource,
} from "@grasp-os/runtime/definition";
import type {
  AppDefinition,
  DefinedField,
  DefinedRule,
  DefinedTable,
  DefinitionOperation,
  ValueDescriptor,
} from "@grasp-os/runtime/definition";
import {
  generatedPaths as hostGeneratedPaths,
  isGeneratedServerFile,
  isUnderGeneratedServerFolder,
} from "@grasp-os/runtime/host";
import type { AppManifest, SchemaManifest } from "@grasp-os/runtime/host";
import { appErrors } from "@grasp-os/shared/apps";
import type {
  DataModel,
  DataModelField,
  DataModelRule,
  DataModelTable,
  DefinitionPlan,
  FieldType,
  IndexUse,
  PlanField,
} from "@grasp-os/shared/data-model";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { z } from "zod";

import { planSchemaChange } from "../data-stores/schema-changes.ts";
import type {
  HeldSchema,
  RefusalReason,
  SchemaIds,
} from "../data-stores/schema-changes.ts";

// An App's definition (@grasp-os/runtime's definition-types.ts), what the App is,
// and the code generated among its files. The definition is no file:
// each version holds it as metadata (apps.ts), the App's draft its own
// copy, in the App's `AppPreview` (apps/drafts/drafts.ts). Every write of an
// App's files, a draft's and a commit's alike, writes what is generated as
// `withGeneratedCode` generates it, whatever the files held: the config
// and schema from the definition, and `server/_generated/` (the
// references, the server constructors and the data model) from the
// definition and the server modules' syntax, as Convex's
// `convex/_generated/` is part of the project. Generation goes one way:
// nothing reads a definition back from code. A chat's agent changes the
// definition only with the definition tools (`define`): `write` refuses
// the generated files, so the definition, the code and what is generated
// from them never part.
//
// Threat model of `server/_generated/` in the App's files, and how each
// is closed:
//
// - A builder or the agent writes it, to reference a function the code
//   doesn't declare, hide one, or type a page's calls as something else:
//   no write names a path under `server/_generated/`, in any case (the
//   path schema, shared's apps.ts; `refuseGeneratedFiles`), and every
//   write generates it again anyway, dropping anything else there.
// - A copy that is stale or forged in storage (a tree written another
//   way, or by an earlier generator): nothing builds from it. A seal
//   generates what is generated again from the version's files and
//   definition and seals that (apps/versions/releases.ts, `sealedSource`);
//   pages, previews and checks build with what they generate themselves
//   (apps/drafts/references.ts). A stale copy is only ever an earlier
//   generator's, which is no reason to refuse a version.
// - A definition change not reflected in it (a workflow's events, a
//   files or links permission): it is generated from the very
//   definition each write saves, and again from it as a version is
//   sealed.
// - A function the syntax doesn't read (an alias of a builder, a
//   wrapper): it has no reference, and a seal refuses it by name
//   (`version.function_undeclared`), so a page never misses one a
//   release registers.

/** The files Grasp generates among an App's, which only Grasp writes. */
export const generatedPaths: ReadonlySet<string> = new Set([
  generatedFiles.config,
  generatedFiles.schema,
  ...Object.values(hostGeneratedPaths).filter((path) =>
    isGeneratedServerFile(path)
  ),
]);

/**
 * Refuses a write that names any of `generatedPaths`, in any case: an
 * App's paths may not differ only in case, so `GRASP.config.ts` would be
 * the same file.
 */
export const refuseGeneratedFiles = (paths: Iterable<string>): void => {
  const generated = new Set(
    [...generatedPaths].map((path) => path.toLowerCase())
  );
  const named = [...paths].filter((path) => generated.has(path.toLowerCase()));
  if (named.length > 0) {
    throw appErrors.create("app.generated_file", { issues: named.toSorted() });
  }
};

/**
 * `files` with what is generated among them as `definition` and their
 * own server modules generate it (`generatedServerSources`), changed in
 * place, whatever they held: every write of an App's files comes through
 * here, the definition tools' and a commit's alike, and so does every
 * seal (apps/versions/releases.ts).
 */
export const withGeneratedCode = (
  files: Map<string, string>,
  definition: AppDefinition,
  /** What `definition` generates (`definitionSources`), where worked out already. */
  sources: Readonly<Record<string, string>> = definitionSources(definition)
): void => {
  for (const [path, source] of Object.entries(sources)) {
    files.set(path, source);
  }
  // `server/_generated/` holds what Grasp generates and nothing else,
  // whatever a tree written another way held there.
  for (const path of files.keys()) {
    if (isUnderGeneratedServerFolder(path)) {
      files.delete(path);
    }
  }
  const generated = generatedServerSources(
    Object.fromEntries(files),
    definition
  );
  for (const [path, source] of Object.entries(generated)) {
    files.set(path, source);
  }
};

/**
 * The problem an `app.definition_invalid` refusal names, in words, or
 * undefined for any other error: as the definition tools answer it.
 */
export const definitionRefusal = (error: unknown): string | undefined => {
  if (appErrors.codeOf(error) !== "app.definition_invalid") {
    return undefined;
  }
  const details: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "details")
      : undefined;
  const parsed = z
    .object({ issues: z.array(z.string()).min(1) })
    .safeParse(details);
  return parsed.success
    ? parsed.data.issues.join(" ")
    : appErrors.create("app.definition_invalid").message;
};

/** Where each of `list`'s fields is, as a plan names it. */
const fieldsOf = (list: readonly PlanField[]): PlanField[] =>
  list.map(({ table, field }) => ({ table, field }));

/** The stable IDs `definition` gives its tables and fields, by name. */
const idsOf = (definition: AppDefinition): SchemaIds =>
  Object.fromEntries(
    definition.tables.map((table) => [
      table.name,
      {
        id: table.id,
        fields: Object.fromEntries(
          table.fields.map((field) => [field.name, field.id])
        ),
      },
    ])
  );

/**
 * The stable IDs of `schema`'s tables and fields, from `definition`, the
 * version's or draft's own (data-stores/schema-changes.ts): what its store
 * matches them by. `app.definition_invalid` when the definition doesn't name
 * every one: the schema is generated from it, so only code that drifted
 * from its definition misses one.
 */
export const schemaIdsOf = (
  definition: AppDefinition,
  schema: SchemaManifest
): SchemaIds => {
  const ids = idsOf(definition);
  const missing = Object.entries(schema.tables).flatMap(([name, table]) =>
    ids[name] === undefined
      ? [name]
      : Object.keys(table.fields)
          .filter((field) => ids[name]?.fields[field] === undefined)
          .map((field) => `${name}.${field}`)
  );
  if (missing.length > 0) {
    throw appErrors.create("app.definition_invalid", {
      issues: [
        `The App's definition gives no ID to ${missing.slice(0, 10).join(", ")}, which ${generatedFiles.schema} declares.`,
      ],
    });
  }
  return ids;
};

/**
 * The paths of the queries and mutations `app` exports publicly: the
 * functions a version gives stable IDs, which a workflow may call. An
 * action reaches outside systems, and is never one.
 */
const exportedFunctionPaths = (app: Pick<AppManifest, "functions">): string[] =>
  Object.values(app.functions).flatMap(({ path, kind, visibility }) =>
    visibility === "public" && kind !== "action" ? [path] : []
  );

/**
 * The paths of the functions `definition` gives stable IDs, by ID, of
 * those `app` exports as public queries and mutations: what a workflow's
 * call of the App (workflows/app-calls.ts) and a publish's check of the
 * workflows bound to it (function-bindings.ts) resolve an ID through,
 * in the release sealed with that definition. A version's definition
 * names its code's (apps/versions/commit.ts, `storedVersion`); one committed
 * while its build was late, or a draft's, may still name one it no longer
 * exports, which serves nothing.
 */
export const functionIdsOf = (
  definition: AppDefinition,
  app: Pick<AppManifest, "functions">
): ReadonlyMap<string, string> => {
  const exported = new Set(exportedFunctionPaths(app));
  return new Map(
    definition.functions.flatMap(({ id, path }) =>
      exported.has(path) ? [[id, path] as const] : []
    )
  );
};

/**
 * What a draft's plan starts from, as its publish would apply it
 * (apps/versions/schema.ts `applyVersionSchema`): what the App's store holds
 * (`held`, its catalog with the tables and fields earlier versions left
 * out; null for an App without a store, or one that holds none yet), and
 * the tables the draft's release migrates from that schema (`migrated`).
 */
export interface PlanBasis {
  readonly held: HeldSchema | null;
  readonly migrated: ReadonlySet<string>;
}

/**
 * What publishing `after` does to the App's records over what its store
 * holds (`basis`), as the store plans it (data-stores/schema-changes.ts)
 * (`DefinitionPlan`): what applies on its own, which records need a
 * value (`checks`, until the field is `answered`), and what needs a
 * migration in code.
 */
export const definitionPlan = (
  { held, migrated }: PlanBasis,
  after: AppDefinition
): DefinitionPlan => {
  const target = definitionManifest(after);
  const plan = planSchemaChange(
    held,
    { manifest: target.schema, ids: idsOf(after) },
    { answers: target.answers ?? [], migrated }
  );
  return {
    accepted: plan.refused.length === 0,
    addedTables: [...plan.addedTables],
    renamedTables: plan.renamedTables.map(({ from, to }) => ({ from, to })),
    renamedFields: plan.renamedFields.map(({ table, from, to }) => ({
      table,
      from,
      to,
    })),
    addedFields: fieldsOf(plan.addedFields),
    widenedFields: fieldsOf(plan.widenedFields),
    checks: plan.checks.map(
      ({ table, field, kind, answer, answered, absent, nulls }) => ({
        table,
        field,
        date: kind === "timestamp",
        answer,
        answered,
        absent,
        nulls,
      })
    ),
    keptTables: [...plan.keptTables],
    keptFields: fieldsOf(plan.keptFields),
    accessChanges: [...plan.accessChanges],
    sensitiveTables: [...plan.sensitiveTables],
    refused: plan.refused.map(({ table, field, reason }) => ({
      table,
      ...(field === undefined ? {} : { field }),
      reason,
    })),
  };
};

/** Why the store refuses a change, after what it names (`refusalMessage`). */
const refusalReasons: Readonly<Record<RefusalReason, string>> = {
  field_changed:
    "is narrowed or retyped, so records it holds may no longer fit: it needs a migration of its table in code",
  id_changed:
    "arrives under another ID than the one it has now: keep its ID in the App's definition",
  name_taken:
    "takes a name the App's store keeps for another, left out of an earlier version with its records: name it otherwise",
  reference_filled:
    "holds record IDs or files, which a value for existing records can't fill: make it optional, or migrate its table in code",
  rule_field_filled:
    "is read by a row rule, which a value for existing records can't fill: make it optional, or migrate its table in code",
  answer_unfit: "has a value for existing records that doesn't fit its type",
};

const isRefusalReason = (reason: string): reason is RefusalReason =>
  Object.hasOwn(refusalReasons, reason);

/**
 * A refusal of a draft's plan (`DefinitionPlan.refused`), as a check
 * says it: what it names and why its publish would be refused.
 */
export const refusalMessage = ({
  table,
  field,
  reason,
}: DefinitionPlan["refused"][number]): string => {
  const named =
    field === undefined
      ? `The table \`${table}\``
      : `The field \`${field}\` of \`${table}\``;
  const why = isRefusalReason(reason)
    ? refusalReasons[reason]
    : "can't be applied to the App's store";
  return `${named} ${why}. The App can't be published until it is changed.`;
};

/** `src/routes/tasks.$taskId.tsx` as its route's path: `/tasks/$taskId`. */
const routeOf = (path: string): string =>
  `/${path
    .slice("src/routes/".length)
    .replace(/\.tsx?$/u, "")
    .replaceAll(".", "/")
    .replace(/(?:^|\/)index$/u, "")}`;

/**
 * What uses each index, from what the compiler found as it built the
 * App's code: the indexes its functions read (`reads`, once each), and
 * the pages, by route, whose files call each function (`calls`, by path).
 */
export const usesOf = (
  reads: readonly IndexRead[],
  calls: Readonly<Record<string, readonly string[]>>
): IndexUse[] => {
  const routes = Object.entries(calls).filter(
    ([path]) => path.startsWith("src/routes/") && !path.includes("__root")
  );
  const seen = new Set<string>();
  return reads.flatMap(({ table, index, query }) => {
    const key = JSON.stringify([table, index, query]);
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [
      {
        table,
        index,
        query,
        pages: routes
          .filter(([, called]) => called.includes(query))
          .map(([path]) => routeOf(path))
          .toSorted(),
      },
    ];
  });
};

/** The entries of `list` that `before` lacks. */
const freshIn = <T>(list: readonly T[], before: readonly T[]): T[] => {
  const seen = new Set(before.map((entry) => JSON.stringify(entry)));
  return list.filter((entry) => !seen.has(JSON.stringify(entry)));
};

/**
 * What a change of the draft does to the App's records on its own: what
 * publishing the draft after it does (`now`, its `definitionPlan`) that
 * publishing it before (`own`) didn't, both from what the App's store
 * holds (`basis`). A field the draft adds and the change renames is no
 * field the records ever had.
 */
export const changePlan = (
  basis: PlanBasis,
  own: AppDefinition,
  now: DefinitionPlan
): DefinitionPlan => {
  const was = definitionPlan(basis, own);
  return {
    accepted: now.accepted,
    addedTables: freshIn(now.addedTables, was.addedTables),
    renamedTables: freshIn(now.renamedTables, was.renamedTables),
    renamedFields: freshIn(now.renamedFields, was.renamedFields),
    addedFields: freshIn(now.addedFields, was.addedFields),
    widenedFields: freshIn(now.widenedFields, was.widenedFields),
    checks: freshIn(now.checks, was.checks),
    keptTables: freshIn(now.keptTables, was.keptTables),
    keptFields: freshIn(now.keptFields, was.keptFields),
    accessChanges: freshIn(now.accessChanges, was.accessChanges),
    sensitiveTables: freshIn(now.sensitiveTables, was.sensitiveTables),
    refused: freshIn(now.refused, was.refused),
  };
};

/** The kind a person picks for each kind of descriptor but a choice and a link. */
const fieldKinds: Record<
  Exclude<
    ValueDescriptor["kind"],
    "enum" | "id" | "string" | "number" | "boolean"
  >,
  "date" | "person" | "file" | "money" | "other"
> = {
  timestamp: "date",
  person: "person",
  file: "file",
  money: "money",
  literal: "other",
  null: "other",
  object: "other",
  array: "other",
  union: "other",
  record: "other",
  duration: "other",
  model: "other",
  schedule: "other",
  template: "other",
  json: "other",
};

/** A field's kind, as a person picks it, with what it takes (`FieldType`). */
const fieldTypeOf = (type: ValueDescriptor): FieldType => {
  if (type.kind === "enum") {
    return { kind: "choice", values: [...type.values] };
  }
  if (type.kind === "id") {
    return {
      kind: "link",
      table: type.tableName,
      cascade: type.onDelete === "cascade",
    };
  }
  if (type.kind === "string") {
    // A format other than email is edited in code alone: the editor's
    // kinds have no place for it, and would drop it.
    if (
      type.datetime === true ||
      type.date === true ||
      type.url === true ||
      type.segment === true
    ) {
      return { kind: "other" };
    }
    return {
      kind: type.email ? "email" : "text",
      trim: type.trim,
      min: type.min ?? null,
      max: type.max ?? null,
    };
  }
  if (type.kind === "number") {
    return {
      kind: "number",
      integer: type.integer,
      min: type.min ?? null,
      max: type.max ?? null,
    };
  }
  if (type.kind === "boolean") {
    return {
      kind: "boolean",
      default:
        typeof type.defaultValue === "boolean" ? type.defaultValue : null,
    };
  }
  return { kind: fieldKinds[type.kind] };
};

/** A field as the Data view shows it (`DataModelField`). */
const modelFieldOf = ({ id, name, type }: DefinedField): DataModelField => {
  // Its code with no presence: `required` says that, and a change of it
  // adds `.optional()` or doesn't (`fieldCode`).
  const { defaultValue: _default, ...declared } = type;
  const code = validatorSource({ ...declared, presence: "required" });
  // Its default as code says it: what the whole of it adds to its code.
  const whole = validatorSource(type);
  return {
    id,
    name,
    type: fieldTypeOf(type),
    // A default fills every record that leaves it out, so none goes without.
    required: type.presence !== "optional",
    code,
    nullable: type.nullable,
    defaultCode:
      type.presence === "default" && whole.startsWith(code)
        ? whole.slice(code.length)
        : null,
  };
};

/** A table's field's name, by its ID; the ID itself for a managed field. */
const nameOf = (table: DefinedTable, id: string): string =>
  table.fields.find((field) => field.id === id)?.name ?? id;

/** A table as the Data view shows it (`DataModelTable`), its fields by name. */
const modelTableOf = (table: DefinedTable): DataModelTable => {
  const rules = (list: readonly DefinedRule[] = []): DataModelRule[] =>
    list.map((rule) =>
      rule.kind === "person" || rule.kind === "team"
        ? { kind: rule.kind, field: nameOf(table, rule.field) }
        : { ...rule }
    );
  return {
    id: table.id,
    name: table.name,
    fields: table.fields.map(modelFieldOf),
    indexes: table.indexes.map((index) => ({
      name: index.name,
      fields: index.fields.map((field) => nameOf(table, field)),
    })),
    searchIndex:
      table.searchIndex?.map((field) => nameOf(table, field)) ?? null,
    sensitive: table.sensitive === true,
    access: {
      read: table.access.read,
      write: table.access.write,
      rows: {
        read: rules(table.access.rows?.read),
        write: rules(table.access.rows?.write),
      },
    },
  };
};

/**
 * `definition`'s data model, as the workspace's Data view shows it: from
 * its one form (`canonicalDefinition`), so each field's code reads as the
 * generated code declares it.
 */
export const dataModelOf = (declared: AppDefinition): DataModel => {
  const definition = canonicalDefinition(declared);
  return {
    tables: definition.tables.map(modelTableOf),
    bindings: definedDeclarations(definition).map((binding) => ({
      alias: binding.alias,
      kind: binding["~binding"],
    })),
  };
};

/** A row rule, as the tools take it: its field by name. */
const ruleSchema = z.union([
  z.strictObject({ kind: z.literal("owner") }),
  z.strictObject({ kind: z.enum(["person", "team"]), field: z.string() }),
  z.strictObject({
    kind: z.literal("role"),
    role: z.enum(["builder", "user"]),
  }),
]);

const modeSchema = z.enum(["owner", "appMembers", "appBuilders", "none"]);

/** A table's access, as the tools take it. */
const accessSchema = z.strictObject({
  read: modeSchema,
  write: modeSchema,
  rows: z
    .strictObject({
      read: z.array(ruleSchema).optional(),
      write: z.array(ruleSchema).optional(),
    })
    .optional(),
});

/** A name, a type or a permission, as the tools take it. */
const text = z.string().min(1).max(20_000);

/**
 * An operation the definition tools make: one of the definition's own,
 * but the workflow contract, which the tools set only from the version a
 * builder binds (`bindWorkflow`, read by `defineInDraft`).
 */
export type DraftOperation =
  | Exclude<DefinitionOperation, { readonly op: "setWorkflowContract" }>
  | {
      /**
       * Declares, for workflow permission `alias`, the events, listen
       * tasks and decisions the live version of workflow `workflow` has,
       * or only those named (`events`, `listens`, `decisions`), and
       * records the workflow as the one the App binds there once the App
       * version is current.
       */
      readonly op: "bindWorkflow";
      readonly alias: string;
      readonly workflow: string;
      readonly events?: readonly string[];
      readonly listens?: readonly string[];
      readonly decisions?: readonly string[];
    };

/** The operations the definition tools make, as `define` takes them. */
export const definitionOperationSchema: z.ZodType<DraftOperation> =
  z.discriminatedUnion("op", [
    z.strictObject({
      op: z.literal("addTable"),
      name: text,
      fields: z.record(z.string(), text).optional(),
      access: accessSchema.optional(),
    }),
    z.strictObject({
      op: z.literal("addField"),
      table: text,
      name: text,
      type: text,
      answer: z.json().optional(),
    }),
    z.strictObject({
      op: z.literal("changeField"),
      table: text,
      field: text,
      type: text,
      answer: z.json().optional(),
    }),
    z.strictObject({
      op: z.literal("renameField"),
      table: text,
      field: text,
      name: text,
    }),
    z.strictObject({ op: z.literal("renameTable"), table: text, name: text }),
    z.strictObject({
      op: z.literal("setAccess"),
      table: text,
      access: accessSchema,
      sensitive: z.boolean().optional(),
    }),
    z.strictObject({
      op: z.literal("addIndex"),
      table: text,
      name: text,
      fields: z.array(text).min(1),
    }),
    z.strictObject({
      op: z.literal("addSearchIndex"),
      table: text,
      fields: z.array(text).min(1),
    }),
    z.strictObject({ op: z.literal("addBinding"), binding: text }),
    z.strictObject({ op: z.literal("removeTable"), table: text }),
    z.strictObject({
      op: z.literal("removeField"),
      table: text,
      field: text,
    }),
    z.strictObject({ op: z.literal("removeIndex"), table: text, name: text }),
    z.strictObject({ op: z.literal("removeSearchIndex"), table: text }),
    z.strictObject({ op: z.literal("removeBinding"), alias: text }),
    z.strictObject({
      op: z.literal("bindWorkflow"),
      alias: text,
      workflow: text,
      events: z.array(text).optional(),
      listens: z.array(text).optional(),
      decisions: z.array(text).optional(),
    }),
    z.strictObject({
      op: z.literal("moveField"),
      table: text,
      field: text,
      to: z.int().min(0),
    }),
    z.strictObject({
      op: z.literal("renameFunction"),
      from: text,
      to: text,
    }),
  ]);

/** Most operations made as one change. */
export const maxDefinitionOperations = 8;

/** One operation, or a few made as one change (a field renamed and retyped). */
export const definitionOperationsSchema = z.union([
  definitionOperationSchema,
  z.array(definitionOperationSchema).min(1).max(maxDefinitionOperations),
]);

/**
 * What a person's `apps.define` takes besides the tools' operations: the
 * definition written whole (`setDefinition`), checked whole, each
 * workflow it binds anew held to whoever may bind it. Never the agent's,
 * which changes a definition an operation at a time.
 */
export const personDefinitionOperationsSchema = z.union([
  definitionOperationsSchema,
  z.strictObject({ op: z.literal("setDefinition"), definition: z.json() }),
]);

/** A definition written whole, by its op alone: never read again to label it. */
const setDefinitionOp = z.object({ op: z.literal("setDefinition") });

/**
 * A binding declared as `binding.<kind>(…)`, and its alias where the
 * declaration starts with it quoted.
 */
const declaredBinding =
  /^\s*binding\.(?<kind>model|brain|connector|files|links|workflow)\s*\(\s*(?:["'`](?<alias>[\w-]{1,64})["'`])?/u;

/**
 * What an audit names of the binding an `addBinding` declares: its
 * quoted alias, else its kind's fixed alias (`ai` for the model, `people`
 * for reading people); never any of its code.
 */
const bindingNamed = (binding: string): string | null => {
  if (binding.trim() === "people") {
    return "people";
  }
  const groups = declaredBinding.exec(binding)?.groups;
  if (groups?.alias !== undefined) {
    return groups.alias;
  }
  return groups?.kind === "model" ? "ai" : (groups?.kind ?? null);
};

/**
 * An audit's detail of one operation: its op, table and alias, and for a
 * workflow bound from the draft, the workflow it named.
 */
const singleDetail = (operation: unknown): Record<string, string | null> => {
  const parsed = definitionOperationSchema.safeParse(operation);
  if (!parsed.success) {
    return {
      op: setDefinitionOp.safeParse(operation).success ? "setDefinition" : null,
    };
  }
  const { data } = parsed;
  let table: string | null = null;
  if ("table" in data) {
    ({ table } = data);
  } else if (data.op === "addTable") {
    table = data.name;
  }
  let alias: string | null = null;
  if (data.op === "addBinding") {
    alias = bindingNamed(data.binding);
  } else if (data.op === "removeBinding" || data.op === "bindWorkflow") {
    alias = data.alias.slice(0, 64);
  }
  const bound: Record<string, string> =
    data.op === "bindWorkflow" ? { workflow: data.workflow.slice(0, 256) } : {};
  return { op: data.op, table, alias, ...bound };
};

/** What ends a list of names cut at an identifier's length (`listWithin`). */
const listCut = "…";

/**
 * `names` joined by commas, within an identifier's length: whole names
 * only, as many as fit, then `listCut` where the rest would be.
 */
const listWithin = (names: readonly string[]): string => {
  const all = names.join(",");
  if (all.length <= identifierMaxLength) {
    return all;
  }
  const kept: string[] = [];
  let { length } = listCut;
  for (const name of names) {
    // The name and the comma after it.
    length += name.length + 1;
    if (length > identifierMaxLength) {
      break;
    }
    kept.push(name);
  }
  return [...kept, listCut].join(",");
};

/**
 * An audit's detail of `operation`, or of operations made as one, in one
 * event: its op, table, alias and workflow, each as a list of every
 * operation's, in order, joined by commas, within an identifier's length
 * (`listWithin`: whole names, the cut marked). An operation that names no
 * table, alias or workflow leaves its place empty; a list of which none
 * names one is null (a workflow left out). `changes` counts them, so a
 * cut list still says how many.
 */
export const operationDetail = (
  operation: unknown
): Record<string, string | number | null> => {
  if (!Array.isArray(operation)) {
    return singleDetail(operation);
  }
  const details = operation.map(singleDetail);
  const listOf = (key: string, none: string): string | null =>
    details.every((detail) => (detail[key] ?? null) === null)
      ? null
      : listWithin(details.map((detail) => detail[key] ?? none));
  const workflow = listOf("workflow", "");
  return {
    changes: details.length,
    op: listWithin(details.map(({ op }) => op ?? "?")),
    table: listOf("table", ""),
    alias: listOf("alias", ""),
    ...(workflow === null ? {} : { workflow }),
  };
};
