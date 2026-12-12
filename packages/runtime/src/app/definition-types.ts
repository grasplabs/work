import { appSchemaUrl } from "@grasp-os/shared/definition-formats";

import type {
  FrozenJson,
  ValueDescriptor,
} from "../common/value-descriptor.ts";
import type {
  BrainBinding,
  ConnectorBinding,
  FilesBinding,
  LinksBinding,
  ModelBinding,
  WorkflowBinding,
} from "./binding-types.ts";
import type { AccessMode, RowRole } from "./table-access.ts";

// An App's definition: what it is, as data. Its format (`$schema`,
// `app/1`), the bindings it needs, and its data model: tables, their
// fields, indexes and access, and its answers for a change of the schema.
// Its name isn't in it: that is the App's record's, which a rename alone
// changes. Grasp keeps it apart from the App's files, as each version's
// metadata (its text, `definitionText`), and generates the App's config
// (`grasp.config.ts`) and schema (`server/schema.ts`) from it
// (definition-source.ts), one way only: what the App does is code, and
// only code runs, is sealed and is exported. Its IDs never appear in code.
//
// Every type in it, a field's or a binding's, is a descriptor in its
// compact form (value-compact.ts) as the text holds it, and the full
// descriptor once read.
//
// Every table and field has an ID that never changes. A rename changes a
// name only; indexes, row rules and answers name fields by their IDs, so
// a rename never leaves one pointing at nothing.
//
// So does each server function a workflow may call (`functions`): its ID
// is what a workflow's binding and its calls name it by, and a rename
// (`renameFunction`) changes its path, the code's path to it, only. Its
// code stays found by that path. Each query and mutation the code exports
// gets an ID as a commit brings it, and loses it once the code no longer
// exports it (`withExportedFunctions`), so a version's definition names
// exactly its code's; a seal reads only those (core's app-definition.ts,
// `functionIdsOf`).
//
// Its bindings are by kind, then, for the kinds an App holds several of
// (`aliasedKinds`), by alias, as a workflow's are: each alias once, by
// construction. A bound workflow's ID sits in its binding (`workflow`).
//
// Its text is its JSON (definition-json.ts); what it declares is checked
// as code's is (definition-app.ts).

/** A table's field: its ID, its name and its type. */
export interface DefinedField {
  readonly id: string;
  readonly name: string;
  readonly type: ValueDescriptor;
}

/** An index: its name, and the fields it orders by, by ID (or `_createdAt`, `_updatedAt`). */
interface DefinedIndex {
  readonly name: string;
  readonly fields: readonly string[];
}

/** A row rule, its field (for `person` and `team`) by ID. */
export type DefinedRule =
  | { readonly kind: "owner" }
  | { readonly kind: "person" | "team"; readonly field: string }
  | { readonly kind: "role"; readonly role: RowRole };

/** A table's access: its modes, and its row rules. */
interface DefinedAccess {
  readonly read: AccessMode;
  readonly write: AccessMode;
  readonly rows?: {
    readonly read?: readonly DefinedRule[];
    readonly write?: readonly DefinedRule[];
  };
}

/** A table: its ID, its name, its fields, its indexes and its access. */
export interface DefinedTable {
  readonly id: string;
  readonly name: string;
  readonly fields: readonly DefinedField[];
  readonly indexes: readonly DefinedIndex[];
  /** The text fields its search index covers, by ID; none without one. */
  readonly searchIndex?: readonly string[];
  readonly sensitive?: true;
  readonly access: DefinedAccess;
}

/** A value for the records that lack a field (`SchemaAnswer`), by IDs. */
export interface DefinedAnswer {
  readonly table: string;
  readonly field: string;
  readonly value: FrozenJson;
}

/** A binding's config: what its declaration says but its kind and alias. */
type ConfigOf<Binding> = Omit<
  Binding,
  "~binding" | "alias" | "~args" | "~returns"
>;

/**
 * A workflow binding: its declaration's config, and the workflow bound
 * under its alias (`bindWorkflow`), absent until a builder binds one: what
 * making the version current binds (core's app-workflow-bindings.ts), at
 * the workflow's live version, whichever that is. A claim until then: a
 * definition committed by hand may name any, so core checks each again as
 * it binds it. Never part of the code generated from it.
 */
export type DefinedWorkflow = ConfigOf<WorkflowBinding> & {
  readonly workflow?: string;
};

/**
 * An App's bindings, by kind: one declaration's config for a kind it
 * holds once, and configs by alias for one it holds several of
 * (`aliasedKinds`). `people` is `{}` when the App reads the
 * organization's people.
 */
// A type, not an interface: as a type it is a record of its kinds, which
// the operations read and write by kind (definition-operations.ts).
// oxlint-disable-next-line typescript/consistent-type-definitions -- see above
export type DefinedBindings = {
  readonly model?: ConfigOf<ModelBinding>;
  readonly connectors?: Readonly<Record<string, ConfigOf<ConnectorBinding>>>;
  readonly brain?: ConfigOf<BrainBinding>;
  readonly workflows?: Readonly<Record<string, DefinedWorkflow>>;
  readonly people?: Readonly<Record<never, never>>;
  readonly files?: ConfigOf<FilesBinding>;
  readonly links?: ConfigOf<LinksBinding>;
};

/**
 * A server function the App gives a stable ID: its ID, and its path, the
 * path its code exports it at (`server/tasks.ts`'s `create` is
 * `tasks.create`).
 */
export interface DefinedFunction {
  readonly id: string;
  readonly path: string;
}

/** An App's definition (see the header). */
export interface AppDefinition {
  readonly $schema: typeof appSchemaUrl;
  readonly bindings: DefinedBindings;
  readonly tables: readonly DefinedTable[];
  readonly answers: readonly DefinedAnswer[];
  /** The server functions it gives stable IDs, in path order. */
  readonly functions: readonly DefinedFunction[];
}

/** The files generated from an App's definition, which only Grasp writes. */
export const generatedFiles = {
  config: "grasp.config.ts",
  schema: "server/schema.ts",
} as const;

/** The definition of a new App: nothing in it yet. */
export const emptyDefinition = (): AppDefinition => ({
  $schema: appSchemaUrl,
  bindings: {},
  tables: [],
  answers: [],
  functions: [],
});
