// `@grasp-os/runtime/app`, the App SDK (`@grasp-os/sdk/app`) re-exports it: values and schemas (values.ts),
// and how an App registers itself, the bindings it needs and the error
// it fails with on purpose. Server code and schemas import these; the
// server constructors come from the generated `server/_generated/server`
// module.

// The runtime's App code, in folders by where it runs. An entry of the
// package (its `exports`) stays beside this one.
// - page/: only in an App's page, in its frame. react/ and forms/ are what
//   the page's own code calls there, and client/ the session client under
//   them, which the host and an App's tests use too.
// - isolate/: in the isolate an App's server code runs in, around it.
// - host/: only in the host (core), which reads what an App says of itself
//   here, never by running it.
// - generate/ and definition/: when an App is built or its definition is
//   changed. testing/: in an App's tests.
// - schema/, queries/, bindings/, functions/ and workflows/: what an App
//   declares, read wherever it is used.

export * from "../common/values.ts";
export { defineSchema } from "./schema/define-schema.ts";
export { defineTable } from "./schema/define-table.ts";
export type {
  IndexDefinition,
  IndexField,
  SchemaDefinition,
  TableDefinition,
} from "./schema/schema-types.ts";
export { rows } from "./schema/table-access.ts";
export type {
  AccessMode,
  RowRole,
  RowRule,
  RowRules,
  TableAccess,
} from "./schema/table-access.ts";
export type * from "../common/value-types.ts";
export { defineApp } from "./app.ts";
export type { App, AppConfig, AppBindings } from "./app-types.ts";

export { KnownError } from "../common/known-error.ts";
export { currencyDecimals } from "../common/value-catalog.ts";
export { defineMigration } from "./migration.ts";
export type {
  Migration,
  MigrationContext,
  MigrationDefinition,
} from "./migration.ts";
export { binding } from "./bindings/binding.ts";
export type {
  ConnectorAction,
  ConnectorContract,
} from "./bindings/connector-contracts.ts";
export type {
  BrainFound,
  BrainPack,
  BrainPackItem,
  BrainRecall,
  BrainRemember,
  BrainSkill,
  BrainSkillText,
  BrainCard,
  BrainEntity,
  BrainEntityKind,
  BrainMemory,
} from "../common/brain-types.ts";
export type {
  AiClient,
  BrainClient,
  ConnectionClient,
} from "./bindings/binding-clients.ts";
export type {
  ModelBinding,
  AnyBinding,
  AppBinding,
  BrainOperation,
  BrainBinding,
  BrowserBinding,
  ConnectorBinding,
  FilesBinding,
  LinksBinding,
  ActionBindingKind,
  WorkflowConfig,
  WorkflowBinding,
} from "./bindings/binding-types.ts";
// References: what the generated `@server/_generated/api` modules hold.
export type {
  FilesOperation,
  FilesReference,
  LinksReference,
} from "./bindings/file-link-references.ts";
export type {
  AnyFunctionReference,
  FunctionArgs,
  FunctionReference,
  FunctionReferenceFromExport,
  ProgressOf,
  ReferenceKind,
  ReferenceVisibility,
  FunctionReturn,
} from "./functions/function-references.ts";
export type {
  DecisionContextOf,
  DecisionValueOf,
  AnyWorkflowDecisionReference,
  DecisionOutputOf,
  WorkflowDecisionReference,
} from "./workflows/workflow-decisions.ts";
export type {
  EventDataOf,
  WorkflowEventReference,
} from "./workflows/workflow-events.ts";
export type {
  AnyWorkflowReference,
  WorkflowDecisionsOf,
  WorkflowEventsOf,
  WorkflowArgsOf,
  WorkflowReturnOf,
  WorkflowReference,
  WorkflowWaitOf,
} from "./workflows/workflow-references.ts";
export type { ErrorCategory } from "./client/client-error.ts";
export type {
  AppErrorPayload,
  RunHandle,
  WorkflowDecisionDetail,
  WorkflowDecisionInboxItem,
  WorkflowDecisionWait,
  WorkflowEngineWait,
  WorkflowEventWait,
  WorkflowQueryPage,
  WorkflowWait,
} from "./workflows/workflow-runs.ts";
// Who calls an App, and the organization's people (people.ts): what a
// server function reads as `ctx.auth.getUser()` and `ctx.people`.
export type {
  PageOptions,
  PeopleDirectory,
  PeoplePage,
  Person,
  TeamRef,
  User,
} from "./people.ts";
