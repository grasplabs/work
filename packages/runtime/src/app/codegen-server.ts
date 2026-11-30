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
 * `@server/_generated/dataModel`: the data model's types, from
 * `schema.ts` alone. The same for every App, so inspection can load it
 * before anything is generated from the App's manifest.
 */
export const dataModelSource = `${banner}import type { Id as SdkId } from "@grasp-os/sdk";
import type { Doc as SdkDoc } from "@grasp-os/sdk/server";

import type schema from "../schema.ts";

type Tables = (typeof schema)["tables"];

/** The App's tables, by name, as \`schema.ts\` declares them. */
export type DataModel = Tables;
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
import type { DataModel } from "./dataModel.ts";

export type { CallerCtx } from "@grasp-os/sdk/server";
export type { Doc, Id, TableNames } from "./dataModel.ts";

const server = serverModule(schema, config);

/** What the App's permissions grant its functions. */
type Grants = NonNullable<(typeof config)["~grants"]>;

export const query = server.query;
export const internalQuery = server.internalQuery;
export const mutation = server.mutation;
export const internalMutation = server.internalMutation;
export const action = server.action;
export const internalAction = server.internalAction;
export const doc = server.doc;

export type QueryCtx = SdkQueryCtx<DataModel>;
export type MutationCtx = SdkMutationCtx<DataModel, Grants>;
export type ActionCtx = SdkActionCtx<Grants>;
`;

/**
 * `.grasp/dataModel.ts`: the data model's types a page imports as
 * `@server/_generated/dataModel` (`Doc`, `Id`, `TableNames`), written
 * from the schema's table descriptors (`AppManifest.schema`) as plain
 * types. A check of a page that names a record reads these lines alone,
 * never the schema or the types that infer a record from it, which cost
 * a pages check of a heavy data model a fifth of its memory. Server code
 * keeps `dataModelSource`, whose types its context's are built from.
 *
 * `Doc` is the SDK's (query-types.ts): the managed fields `ManagedDoc`
 * holds, read-only, then the table's own as they normalize, made one
 * object by the same mapped type, so it is the same type for a table
 * by name and keeps `Id<Table>` for a table a generic names. `DataModel`,
 * the schema's tables as they are declared, is only the schema's to
 * give: a page that names it is checked with `pageDataModelStandIn`
 * (the compiler's `buildFiles`).
 */
export const pageDataModelText = (schema: AppManifest["schema"]): string => {
  const tables = Object.keys(schema.tables).toSorted();
  const fields = tables.map((table) => {
    const members = fieldTypesOf(schema.tables[table]?.fields ?? {}, "output");
    return `${indent(1)}readonly ${key(table)}: ${members.length === 0 ? "Record<never, never>" : `{ ${members.join("; ")} }`};`;
  });
  const body = `/** The names of the App's tables. */
export type TableNames = ${tables.length === 0 ? "never" : tables.map((table) => JSON.stringify(table)).join(" | ")};
/** The ID of a record of table \`Table\`. */
export type Id<Table extends TableNames> = SdkId<Table>;

/** Each table's own fields, as a read returns them. */
interface Fields {
${fields.join("\n")}
}

// oxlint-disable-next-line typescript/ban-types -- \`& {}\` makes an editor show the object's keys instead of this alias
type Simplify<Value> = { [Key in keyof Value]: Value[Key] } & {};

/** A record of table \`Table\`, as a read returns it. */
export type Doc<Table extends TableNames> = Simplify<
  {
    readonly _id: Id<Table>;
    readonly _ownerId: string;
    readonly _createdAt: number;
    readonly _updatedAt: number;
  } & Fields[Table]
>;
`;
  // \`Id\` is this module's own, so the SDK's is imported under another name.
  const imports = typeImports(
    body,
    valueTypes.filter((name) => name !== "Id")
  );
  return `${banner}import type { Id as SdkId } from "@grasp-os/sdk";\n${imports}\n${body}`;
};

/**
 * \`.grasp/dataModel.ts\` as the schema's own types make it, every name
 * \`dataModelSource\` exports: what a page is checked with before the
 * App's manifest exists (its server code doesn't register yet), or
 * should it name \`DataModel\`.
 */
export const pageDataModelStandIn = `${banner}export type { DataModel, Doc, Id, TableNames } from "../server/_generated/dataModel.ts";
`;
