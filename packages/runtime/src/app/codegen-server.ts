import type { AppManifest } from "./app-types.ts";
import {
  banner,
  fieldTypesOf,
  indent,
  key,
  typeImports,
  valueTypes,
} from "./codegen-render.ts";

/**
 * `@server/_generated/dataModel`, written from the schema's table
 * descriptors (`AppManifest.schema`): each table's name, and its record
 * as a read returns it, as plain types. A check of a page that names a
 * record (`Doc<"tasks">`) reads these lines alone, never the schema or
 * what infers a record's type from it. Each record is the SDK's `Doc` of
 * its table (query-types.ts): the managed fields its `ManagedDoc` holds,
 * read-only, then the table's own fields as they normalize.
 */
export const dataModelText = (schema: AppManifest["schema"]): string => {
  const tables = Object.keys(schema.tables).toSorted();
  const records = tables.map((table) => {
    const name = JSON.stringify(table);
    const fields = [
      `readonly _id: Id<${name}>`,
      "readonly _ownerId: string",
      "readonly _createdAt: number",
      "readonly _updatedAt: number",
      ...fieldTypesOf(schema.tables[table]?.fields ?? {}, "output"),
    ];
    return `${indent(1)}readonly ${key(table)}: { ${fields.join("; ")} };`;
  });
  const body = `/** The names of the App's tables. */
export type TableNames = ${tables.length === 0 ? "never" : tables.map((table) => JSON.stringify(table)).join(" | ")};
/** The ID of a record of table \`Table\`. */
export type Id<Table extends TableNames> = SdkId<Table>;

/** Each table's record, as a read returns it. */
interface Records {
${records.join("\n")}
}

/** A record of table \`Table\`, as a read returns it. */
export type Doc<Table extends TableNames> = Records[Table];
`;
  // `Id` is this module's own, so the SDK's is imported under another name.
  const imports = typeImports(
    body,
    valueTypes.filter((name) => name !== "Id")
  );
  return `${banner}import type { Id as SdkId } from "@grasp-os/sdk";\n${imports}\n${body}`;
};

/**
 * `@server/_generated/dataModel` as `schema.ts`'s types make it: the same
 * for every App, so inspection can load it before the App's manifest,
 * which `dataModelText` is written from, exists, and a draft whose
 * server code doesn't register is checked with it (core's
 * save-builds.ts, draft-references.ts).
 */
export const dataModelSource = `${banner}import type { Id as SdkId } from "@grasp-os/sdk";
import type { Doc as SdkDoc } from "@grasp-os/sdk/server";

import type schema from "../schema.ts";

type Tables = (typeof schema)["tables"];

/** The names of the App's tables. */
export type TableNames = keyof Tables & string;
/** The ID of a record of table \`Table\`. */
export type Id<Table extends TableNames> = SdkId<Table>;
/** A record of table \`Table\`, as a read returns it. */
export type Doc<Table extends TableNames> = SdkDoc<Tables[Table], Table>;
`;

/**
 * `@server/_generated/server`: the constructors, specialized to
 * `schema.ts` and to what `grasp.config.ts`'s permissions grant, by type.
 * The same for every App, so inspection can load it before anything is
 * generated from the App's manifest.
 */
export const serverModuleSource = `${banner}import { serverModule } from "@grasp-os/sdk/server";
import type {
  ActionCtx as SdkActionCtx,
  MutationCtx as SdkMutationCtx,
  QueryCtx as SdkQueryCtx,
} from "@grasp-os/sdk/server";

import config from "../../grasp.config.ts";
import schema from "../schema.ts";

export type { CallerCtx } from "@grasp-os/sdk/server";
export type { Doc, Id, TableNames } from "./dataModel.ts";

const server = serverModule(schema, config);

/** The App's tables, by name, as \`schema.ts\` declares them. */
type Tables = (typeof schema)["tables"];
/** What the App's permissions grant its functions. */
type Grants = NonNullable<(typeof config)["~grants"]>;

export const query = server.query;
export const internalQuery = server.internalQuery;
export const mutation = server.mutation;
export const internalMutation = server.internalMutation;
export const action = server.action;
export const internalAction = server.internalAction;
export const doc = server.doc;

export type QueryCtx = SdkQueryCtx<Tables>;
export type MutationCtx = SdkMutationCtx<Tables, Grants>;
export type ActionCtx = SdkActionCtx<Grants>;
`;
