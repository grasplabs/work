import { appSchemaUrl } from "@grasp-os/shared/definition-formats";
import {
  appMaxFunctions,
  resourceAliasPattern,
} from "@grasp-os/shared/function-limits";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { canonicalJson, isPlainObject } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { stableIdPattern } from "@grasp-os/shared/store-limits";
import { z } from "zod";

import { appBrainOperations } from "../../common/brain-operations.ts";
import { isOverBytes, refuser } from "../../common/declaration.ts";
import { schemaLimits } from "../../common/schema-limits.ts";
import { ValueDefinitionError } from "../../common/value-descriptor.ts";
import type {
  FrozenJson,
  ValueDescriptor,
} from "../../common/value-descriptor.ts";
import { AppDefinitionError } from "../app-definition-error.ts";
import { filesOperations } from "../bindings/file-link-references.ts";
import { canRegisterAt } from "../functions/app-functions.ts";
import type { AppDefinition, DefinedWorkflow } from "./definition-types.ts";
import {
  compactDescriptor,
  compactDescriptorZod,
  descriptorFromCompact,
} from "./value-compact.ts";
import type { CompactDescriptor } from "./value-compact.ts";

// An App's definition as JSON, `app/1`: the structure its text holds,
// every descriptor in its compact form (value-compact.ts), and its one
// text, which Grasp stores, hashes and compares. `definitionSchema` is
// also what its published JSON Schema is written from
// (scripts/definition-schemas.ts): the shape, for editors and agents.
// The rules the builders check as a definition is declared as code
// (definition-app.ts) aren't in it.

/** The most bytes of a definition's text. */
const definitionMaxBytes = 1024 * 1024;

/** An ID: what a definition names a table, field or function by, forever. */
const idSchema = z.string().regex(stableIdPattern);

/** A binding's alias, as its references name it in code. */
const aliasSchema = z.string().regex(resourceAliasPattern);

/**
 * Whether `path` is a server function's path as the SDK registers one
 * (app-functions.ts, `canRegisterAt`): its module's path under `server/`
 * and its export's name, joined by dots, within a path's bounds, at none
 * of the platform's own segments and holding no name a reference answers
 * itself. A seal checks the rest: that the code exports it.
 */
export const isFunctionPath = (path: string): boolean => {
  const segments = path.split(".");
  return segments.length >= 2 && canRegisterAt(segments);
};

const ruleSchema = z.union([
  z.strictObject({ kind: z.literal("owner") }),
  z.strictObject({ kind: z.enum(["person", "team"]), field: idSchema }),
  z.strictObject({
    kind: z.literal("role"),
    role: z.enum(["builder", "user"]),
  }),
]);

const fieldSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  type: compactDescriptorZod,
});

/** A field an index orders by: one of its table's, or a managed one. */
const indexFieldSchema = z.union([
  idSchema,
  z.enum(["_createdAt", "_updatedAt"]),
]);

const modeSchema = z.enum(["owner", "appMembers", "appBuilders", "none"]);

const json: z.ZodType<FrozenJson> = z.json();

/** Bindings of one kind, by alias: at least one, or none of the kind. */
const byAlias = <Item extends z.ZodType>(item: Item) =>
  z
    .record(aliasSchema, item)
    .refine((held) => Object.keys(held).length > 0, {
      message: "A kind held by alias holds at least one; leave it out instead.",
    })
    .optional();

/** A workflow binding: its contract, and the workflow bound under it. */
const workflowSchema = z.strictObject({
  args: compactDescriptorZod,
  returns: compactDescriptorZod,
  events: z.record(
    z.string(),
    z.strictObject({ type: z.string(), data: compactDescriptorZod })
  ),
  listens: z.record(z.string(), z.array(z.string())),
  decisions: z.record(
    z.string(),
    z.strictObject({
      value: compactDescriptorZod,
      context: compactDescriptorZod,
    })
  ),
  /** The workflow bound under its alias (`bindWorkflow`), by ID. */
  workflow: z.string().min(1).max(identifierMaxLength).optional(),
});

/** An App's bindings, by kind (definition-types.ts, `DefinedBindings`). */
const bindingsSchema = z.strictObject({
  model: z.strictObject({ maxOutputTokens: z.number() }).optional(),
  connectors: byAlias(
    z.strictObject({ contract: z.string(), actions: z.array(z.string()) })
  ),
  brain: z
    .strictObject({ operations: z.array(z.enum(appBrainOperations)) })
    .optional(),
  workflows: byAlias(workflowSchema),
  people: z.strictObject({}).optional(),
  files: z
    .strictObject({ operations: z.array(z.enum(filesOperations)) })
    .optional(),
  links: z.strictObject({ origins: z.array(z.string()) }).optional(),
});

/** An App's definition, `app/1`, as its text holds it. */
export const definitionSchema = z
  .strictObject({
    $schema: z.literal(appSchemaUrl),
    bindings: bindingsSchema,
    tables: z.array(
      z.strictObject({
        id: idSchema,
        name: z.string(),
        fields: z.array(fieldSchema),
        indexes: z.array(
          z.strictObject({
            name: z.string(),
            fields: z.array(indexFieldSchema),
          })
        ),
        searchIndex: z
          .array(idSchema)
          .max(schemaLimits.fieldsPerSearchIndex)
          .optional(),
        sensitive: z.literal(true).optional(),
        access: z.strictObject({
          read: modeSchema,
          write: modeSchema,
          rows: z
            .strictObject({
              read: z.array(ruleSchema).optional(),
              write: z.array(ruleSchema).optional(),
            })
            .optional(),
        }),
      })
    ),
    answers: z.array(
      z.strictObject({ table: idSchema, field: idSchema, value: json })
    ),
    functions: z
      .array(
        z.strictObject({
          id: idSchema,
          path: z.string().refine(isFunctionPath, {
            message:
              "A function's path: its module's path and its export's name, joined by dots",
          }),
        })
      )
      .max(appMaxFunctions),
  })
  .meta({
    title: "Grasp App definition",
    description:
      "An App's definition, app/1: its bindings, tables, answers and functions. This schema says the shape, for editors and agents; Grasp's own check of a definition stays the authority, and refuses what breaks a rule not written here (function paths, clashing paths, sensitive defaults, prefix collisions).",
  });

const refuse: (message: string) => never = refuser(AppDefinitionError);

/** `read`'s answer, a refusal naming `where` when its descriptor isn't one. */
const readType = <Read>(where: string, read: () => Read): Read => {
  try {
    return read();
  } catch (error) {
    if (error instanceof ValueDefinitionError) {
      return refuse(`${where}: ${error.message}`);
    }
    throw error;
  }
};

/** A descriptor read from its compact form; `where` names it in a refusal. */
const fromCompact = (where: string, compact: unknown): ValueDescriptor =>
  readType(where, () => descriptorFromCompact(compact));

/** `record`'s entries, each mapped by `map`. */
const mapped = <From, To>(
  record: Readonly<Record<string, From>>,
  map: (entry: From, key: string) => To
): Record<string, To> =>
  Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, map(entry, key)])
  );

/** The workflow bindings `workflows` holds, each descriptor read as `where` says. */
const workflowsRead = (
  workflows: Readonly<Record<string, z.output<typeof workflowSchema>>>
): Record<string, DefinedWorkflow> =>
  mapped(workflows, (workflow, alias) => {
    const read = (what: string, compact: unknown) =>
      fromCompact(`Workflow \`${alias}\`'s ${what}`, compact);
    return {
      ...workflow,
      args: read("args", workflow.args),
      returns: read("returns", workflow.returns),
      events: mapped(workflow.events, (event, name) => ({
        ...event,
        data: read(`event \`${name}\``, event.data),
      })),
      decisions: mapped(workflow.decisions, (decision, name) => ({
        value: read(`decision \`${name}\``, decision.value),
        context: read(`decision \`${name}\``, decision.context),
      })),
    };
  });

/**
 * The definition `data`, its structure checked, holds: each descriptor
 * read from its compact form, a refusal naming the one that isn't one.
 */
const fullForm = (data: z.output<typeof definitionSchema>): AppDefinition => {
  const { bindings, tables, ...rest } = data;
  const { workflows, ...held } = bindings;
  return {
    ...rest,
    bindings: {
      ...held,
      ...(workflows === undefined
        ? {}
        : { workflows: workflowsRead(workflows) }),
    },
    tables: tables.map((table) => ({
      ...table,
      fields: table.fields.map((field) => ({
        ...field,
        type: fromCompact(`\`${table.name}.${field.name}\``, field.type),
      })),
    })),
  };
};

/** Orders keys as canonical JSON does: by UTF-16 code unit. */
const byKey = ([a]: [string, unknown], [b]: [string, unknown]): number =>
  a < b ? -1 : 1;

/**
 * Text written already, placed as it is: a descriptor's
 * (`descriptorText`), whose object type's fields keep their order.
 */
class Written {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

/**
 * `compact`'s text: canonical JSON, but an object type's `fields`, which
 * keep the order their code declares them in, since that order is the
 * type's (and the code generated from it). Known by their place in a
 * descriptor, never by a value's shape: a default or a literal shaped
 * like `{ kind: "object", fields }` is sorted as any value is.
 */
const descriptorText = (compact: CompactDescriptor): string => {
  const nested = (key: string, member: unknown): string => {
    if (
      key === "fields" &&
      compact.kind === "object" &&
      isPlainObject(member)
    ) {
      return `{${Object.entries(member)
        .map(
          ([name, field]) =>
            // SAFETY: an object type's fields are descriptors.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            `${JSON.stringify(name)}:${descriptorText(field as CompactDescriptor)}`
        )
        .join(",")}}`;
    }
    if (
      (key === "item" && compact.kind === "array") ||
      (key === "value" && compact.kind === "record")
    ) {
      // SAFETY: an array's item and a record's value are descriptors.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      return descriptorText(member as CompactDescriptor);
    }
    if (
      key === "members" &&
      compact.kind === "union" &&
      Array.isArray(member)
    ) {
      // SAFETY: a union's members are descriptors.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      return `[${(member as CompactDescriptor[]).map(descriptorText).join(",")}]`;
    }
    // SAFETY: anything else a compact descriptor holds is JSON.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return canonicalJson(member as Json);
  };
  return `{${Object.entries(compact)
    .filter(([, member]) => member !== undefined)
    .toSorted(byKey)
    .map(([key, member]) => `${JSON.stringify(key)}:${nested(key, member)}`)
    .join(",")}}`;
};

/** `descriptor` in its compact form, as its text holds it. */
const written = (descriptor: ValueDescriptor): Written =>
  new Written(descriptorText(compactDescriptor(descriptor)));

/** `value` as canonical JSON, with what is `Written` placed as it is. */
const textOf = (value: unknown): string => {
  if (value instanceof Written) {
    return value.text;
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => textOf(item)).join(",")}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.entries(value)
      .filter(([, member]) => member !== undefined)
      .toSorted(byKey)
      .map(([key, member]) => `${JSON.stringify(key)}:${textOf(member)}`)
      .join(",")}}`;
  }
  // SAFETY: a definition holds JSON values only.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return canonicalJson(value as Json);
};

/**
 * `definition` with each descriptor it holds (its fields' types and its
 * workflow bindings' contracts) mapped by `each`: what its text and its
 * one form are built from.
 */
const descriptorsMapped = (
  definition: AppDefinition,
  each: (descriptor: ValueDescriptor) => unknown
): unknown => {
  const { workflows, ...held } = definition.bindings;
  return {
    ...definition,
    bindings: {
      ...held,
      ...(workflows === undefined
        ? {}
        : {
            workflows: mapped(workflows, (workflow) => ({
              ...workflow,
              args: each(workflow.args),
              returns: each(workflow.returns),
              events: mapped(workflow.events, (event) => ({
                ...event,
                data: each(event.data),
              })),
              decisions: mapped(workflow.decisions, (decision) => ({
                value: each(decision.value),
                context: each(decision.context),
              })),
            })),
          }),
    },
    tables: definition.tables.map((table) => ({
      ...table,
      fields: table.fields.map((field) => ({
        ...field,
        type: each(field.type),
      })),
    })),
  };
};

/**
 * A definition's text, as Grasp stores, hashes and compares it: canonical
 * JSON (RFC 8785), every descriptor in its compact form
 * (value-compact.ts), so equal definitions have equal text however the
 * keys of its records and values came in. Only an object type's fields
 * keep the order their code declares them in (`descriptorText`): sorting
 * those would reorder the code it generates.
 */
export const definitionText = (definition: AppDefinition): string =>
  textOf(descriptorsMapped(definition, written));

/** `data`'s JSON, or undefined for data JSON can't hold. */
const jsonOf = (data: unknown): string | undefined => {
  try {
    return JSON.stringify(data);
  } catch {
    return undefined;
  }
};

/**
 * The definition `data` holds, its size and structure checked and each
 * descriptor read from its compact form: throws `AppDefinitionError` for
 * data that isn't one. Its size is checked first, on its JSON, before
 * anything else reads it. What it declares is checked apart
 * (definition-app.ts, `readDefinition`).
 */
export const parseDefinition = (data: unknown): AppDefinition => {
  const text = jsonOf(data);
  if (text === undefined || isOverBytes(text, definitionMaxBytes)) {
    return refuse(
      `A definition is JSON of at most ${definitionMaxBytes} bytes.`
    );
  }
  const parsed = definitionSchema.safeParse(data);
  if (!parsed.success) {
    return refuse(
      `That isn't an App definition: ${z.prettifyError(parsed.error)}`
    );
  }
  return fullForm(parsed.data);
};

/**
 * `value` as its canonical JSON (`textOf`) reads back, built in memory:
 * each plain object's members, but those undefined, in canonical order,
 * and what is `placed` as it is.
 */
const ordered = (value: unknown, placed?: WeakSet<object>): unknown => {
  if (Object.is(value, -0)) {
    return 0;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    placed?.has(value) === true
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => ordered(item, placed));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, member]) => member !== undefined)
        .toSorted(byKey)
        .map(([key, member]) => [key, ordered(member, placed)])
    );
  }
  return value;
};

/**
 * `compact` as its text (`descriptorText`) reads back, built in memory:
 * in canonical order but for an object type's fields, each nested
 * descriptor so too.
 */
const orderedCompact = (compact: CompactDescriptor): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(compact)
      .filter(([, member]) => member !== undefined)
      .toSorted(byKey)
      .map(([key, member]): [string, unknown] => {
        if (
          key === "fields" &&
          compact.kind === "object" &&
          isPlainObject(member)
        ) {
          // SAFETY: an object type's fields are descriptors.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          const fields = member as Record<string, CompactDescriptor>;
          return [key, mapped(fields, (field) => orderedCompact(field))];
        }
        if (
          (key === "item" && compact.kind === "array") ||
          (key === "value" && compact.kind === "record")
        ) {
          // SAFETY: an array's item and a record's value are descriptors.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          return [key, orderedCompact(member as CompactDescriptor)];
        }
        if (
          key === "members" &&
          compact.kind === "union" &&
          Array.isArray(member)
        ) {
          return [
            key,
            // SAFETY: a union's members are descriptors.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            (member as CompactDescriptor[]).map((one) => orderedCompact(one)),
          ];
        }
        return [key, ordered(member)];
      })
  );

/**
 * `definition`'s data as its text (`definitionText`) holds it, built in
 * memory, with no JSON between: what parsing its text answers, each
 * descriptor in its compact form.
 */
const canonicalData = (definition: AppDefinition): unknown => {
  // Each descriptor's compact form, in its order already: placed as it is,
  // so an object type's fields keep theirs.
  const placed = new WeakSet<object>();
  return ordered(
    descriptorsMapped(definition, (descriptor) => {
      const compact = orderedCompact(compactDescriptor(descriptor));
      placed.add(compact);
      return compact;
    }),
    placed
  );
};

/**
 * `definition` in its one form, as its text (`definitionText`) reads
 * back, built in memory once: what code is generated and declared from,
 * so equal definitions generate the same code however the keys of their
 * values came in (an object default's, say). Each descriptor is read
 * again from its compact form; the rest of the definition was checked as
 * it was read or made (`checkedForm` for one made in memory).
 */
export const canonicalDefinition = (definition: AppDefinition): AppDefinition =>
  // SAFETY: a definition's data, as its text holds it, is what its
  // schema reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  fullForm(canonicalData(definition) as z.output<typeof definitionSchema>);

/**
 * `definition`, made in memory (by an operation), in its one form
 * (`canonicalDefinition`), its data checked as `parseDefinition` checks
 * data read: its size, and its structure. Throws `AppDefinitionError`
 * for one that isn't a definition.
 */
export const checkedForm = (definition: AppDefinition): AppDefinition =>
  parseDefinition(canonicalData(definition));
