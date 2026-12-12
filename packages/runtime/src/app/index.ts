// `@grasp-os/runtime/app`, the SDK's root (`@grasp-os/sdk`) re-exports it: values and schemas (values.ts),
// and how an App registers itself, the bindings it needs and the error
// it fails with on purpose. Server code and schemas import these; the
// server constructors come from the generated `server/_generated/server`
// module.

export * from "../common/values.ts";
export { defineSchema } from "./define-schema.ts";
export { defineTable } from "./define-table.ts";
export type {
  IndexDefinition,
  IndexField,
  SchemaDefinition,
  TableDefinition,
} from "./schema-types.ts";
export { rows } from "./table-access.ts";
export type {
  AccessMode,
  RowRole,
  RowRule,
  RowRules,
  TableAccess,
} from "./table-access.ts";
export type * from "../common/value-types.ts";
export { defineApp } from "./app.ts";
export type { App, AppConfig, AppBindings } from "./app-types.ts";

export { AppError } from "../common/app-error.ts";
export { currencyDecimals } from "../common/value-catalog.ts";
export { defineMigration } from "./migration.ts";
export type {
  Migration,
  MigrationContext,
  MigrationDefinition,
} from "./migration.ts";
export { binding } from "./binding.ts";
export type {
  ComposioCall,
  ComposioContract,
  ConnectorAction,
  ConnectorContract,
} from "./connector-contracts.ts";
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
} from "../common/brain-recall.ts";
export type {
  AiClient,
  BrainClient,
  ConnectionClient,
} from "./binding-clients.ts";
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
} from "./binding-types.ts";
// References: what the generated `@server/_generated/api` modules hold.
export type {
  FilesOperation,
  FilesReference,
  LinksReference,
} from "./file-link-references.ts";
export type {
  AnyFunctionReference,
  FunctionArgs,
  FunctionReference,
  FunctionReferenceFromExport,
  ProgressOf,
  ReferenceKind,
  ReferenceVisibility,
  FunctionReturn,
} from "./function-references.ts";
export type {
  DecisionContextOf,
  DecisionValueOf,
  AnyWorkflowDecisionReference,
  DecisionOutputOf,
  WorkflowDecisionReference,
} from "./workflow-decisions.ts";
export type { EventDataOf, WorkflowEventReference } from "./workflow-events.ts";
export type {
  AnyWorkflowReference,
  WorkflowDecisionsOf,
  WorkflowEventsOf,
  WorkflowArgsOf,
  WorkflowReturnOf,
  WorkflowReference,
  WorkflowWaitOf,
} from "./workflow-references.ts";
export type { ErrorCategory } from "./client-error.ts";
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
} from "./workflow-runs.ts";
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
