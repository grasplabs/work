// `@grasp-os/runtime/host`: what a host needs of the runtime and App code
// never does. A host holds
// descriptors as data (in a manifest, from a browser, from another version)
// and turns them back into schemas here, without running the code that
// declared them.

// What a host knows of schemas that App code needn't: the managed fields,
// the limits, and the error a declaration throws.
export { SchemaDefinitionError } from "../common/schema-error.ts";
export { allowsNull, indexBase, relationOf } from "../common/schema-fields.ts";
export type { IndexBase } from "../common/schema-fields.ts";
export { managedFields } from "../common/schema-limits.ts";
export { isDate, isDateTime, isPathSegment } from "../common/value-formats.ts";
export type {
  AccessMode,
  RowRule,
  RowRules,
  TableAccess,
} from "./schema/table-access.ts";
// The descriptor format a manifest names, for a host that writes one, and
// the bounds of one check against it.
export { descriptorVersion, valueLimits } from "../common/value-descriptor.ts";

// `ctx.db` over a host's own read and write executors.
export { databaseReader } from "./queries/database-reader.ts";

// An App as the host runs it: its registration as data, and its handlers.
export { inspectApp, registerApp } from "./app.ts";
export type {
  AppManifest,
  FunctionManifest,
  ServerModules,
} from "./app-types.ts";
export {
  actionBinding,
  actionBindings,
  declaredBinding,
  declaredBindings,
  defaultBinding,
  isActionBinding,
} from "./bindings/manifest-bindings.ts";
export {
  knownErrorDetailsOf,
  knownErrorProblemOf,
} from "../common/known-error.ts";
// Whether a function still serves what a workflow bound it as.
export { functionBreak } from "./host/function-change.ts";
export { migrationPlatformMessages } from "./migration.ts";
export type { MigrationManifest } from "./migration.ts";

// A schema as a store's host reads, hashes and compares it.
export { referencesRenamed } from "./schema/descriptor-references.ts";
export { fieldWidens, holdsReference } from "./host/field-change.ts";
export type { SchemaAnswer } from "./schema/schema-answer.ts";
export {
  manifestMaxBytes,
  manifestText,
  manifestVersion,
  schemaHash,
  schemaManifest,
} from "./schema/schema-manifest.ts";
export type {
  ManifestTable,
  SchemaManifest,
} from "./schema/schema-manifest.ts";
export { readSchemaManifest } from "./host/schema-manifest-read.ts";
export type { ReadManifest } from "./host/schema-manifest-read.ts";

// What a host reads a descriptor with, from its JSON text or from data it
// holds: one reader.
export {
  descriptorFromText,
  schemaFromDescriptor,
} from "../common/descriptor-text.ts";
export { readValueSchema } from "../common/value-read.ts";
// A descriptor's compact form, as a workflow's JSON and an App's definition
// hold it: its one reader and writer, and its shape as a Zod schema.
export {
  CompactDescriptorError,
  compactDescriptorZod,
  descriptorFromCompact,
} from "./definition/value-compact.ts";
export type { CompactDescriptor } from "./definition/value-compact.ts";

// An App's manifest as the host reads it back from what inspection or a
// release answered, and the modules and references it generates from it.
export { appManifestMaxBytes } from "@grasp-os/shared/app-limits";
export { readAppManifest } from "./host/app-manifest.ts";
export { contractGaps, declaredWorkflows } from "./bindings/bound-workflows.ts";
export type {
  BoundWorkflow,
  BoundWorkflowDecision,
  BoundWorkflowEvent,
  WorkflowBindingExtras,
  WorkflowEventContract,
} from "./bindings/bound-workflows.ts";
export { connectorCatalogSource } from "./generate/codegen-connector-catalog.ts";
export type {
  ConnectorAction,
  ConnectorContract,
  ContractAction,
} from "./bindings/connector-contracts.ts";
export type { CatalogAction } from "./generate/codegen-connector-catalog.ts";
export {
  contractFingerprints,
  contractsFormatVersion,
  generatedPaths,
  generatedServerFolder,
  isGeneratedServerFile,
  isUnderGeneratedServerFolder,
  ownFiles,
  workflowFingerprint,
} from "./generate/codegen-contracts.ts";
export { valueTypeOf } from "./generate/codegen-render.ts";
export { readSealedWorkflows } from "./generate/codegen-sealed.ts";
export {
  dataModelSource,
  serverModuleSource,
} from "./generate/codegen-server.ts";
export { symbolicModules } from "./generate/codegen-stand-ins.ts";
export { workflowReferenceOf } from "./generate/codegen-workflows.ts";
export { pageFunctionsDeclaration } from "./generate/codegen-api.ts";
export type { ServerFunctions } from "./generate/codegen-api.ts";
export { generateModules } from "./generate/generate.ts";
export {
  maxWaits,
  workflowFunctions,
  workflowQueryNames,
} from "./workflows/workflow-functions.ts";
export type {
  WorkflowMutationName,
  WorkflowQueryName,
} from "./workflows/workflow-functions.ts";
// Who calls an App, and the organization's people, which core answers
// itself (people.ts).
export {
  isPeopleFunctionName,
  peopleLimits,
  peopleFunctions,
  peopleReferences,
} from "./people.ts";
export type {
  PeopleFunctionName,
  PeoplePage,
  Person,
  TeamRef,
  User,
} from "./people.ts";

// A descriptor as JSON Schema, for what reads only JSON Schema (a model
// told its answer's shape); values are still checked by the descriptor.
export { jsonSchemaOf } from "../common/json-schema.ts";
export type { JsonSchema } from "../common/json-schema.ts";

// A value checked against a descriptor the host holds, as its schema's
// `validate` checks it; with `unknownFields: "drop"`, how an answer from
// outside is read against what it should return.
export { validateValue } from "../common/value-interpreter.ts";

// The session client as a host makes it: over the host's own
// transport, one per App session, mounted for the pages it serves. App
// code never makes one; it gets the platform's from `useClient()`.
// `clientInternals` is what the page runtime and the React hooks reach
// of it: a component's reading of a query, as `useQuery` subscribes.
export { clientInternals, GraspClient } from "./client/client-core.ts";
export type { ClientTransport, StreamLink } from "./client/client-transport.ts";
export type {
  FileTransport,
  TransferProgress,
} from "./client/file-transport.ts";

// How a declared name becomes a member of a client (`ctx.connections.<alias>.<action>`).
export { memberName } from "../common/member-names.ts";
// An action no connection may list, as its client would run it unasked.
export { isImplicitAction } from "./bindings/binding-checks.ts";

// The runner an App's isolates run its functions, migrations and
// inspection with (runner.ts), and the channel a function's host answers
// it over.
export { manifestOfApp, runFunction, runMigration } from "./isolate/runner.ts";
export type {
  FunctionChannel,
  MigrationRow,
  MutationStart,
} from "./isolate/runner.ts";
