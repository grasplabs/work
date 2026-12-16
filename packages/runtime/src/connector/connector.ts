// `@grasp-os/runtime/connector`: what a connector is written with (the
// surface `@grasp-os/sdk/connector` re-exports), the MCP server it becomes
// in its isolate, and the manifest, contracts and sign-in records connect
// decides by. The one entry of the runtime connect imports: it reaches no
// React, TanStack or App code (scripts/check-runtime-boundary.ts).

export { v } from "../common/values.ts";
export type { Infer, InferInput } from "../common/value-types.ts";
export {
  attachedFiles,
  attachments,
  auth,
  defineConnector,
  countedPage,
  page,
  tool,
  withNativeSyncs,
} from "./define.ts";
export { brainItem, mailAbout } from "./brain-item.ts";
export { syncContentResultSchemaOf } from "./brain-content.ts";
export type { BrainContent } from "./brain-item.ts";
export type { SyncContentResult } from "./brain-content.ts";
export { event, sync, syncPageLimits } from "./event.ts";
export type {
  ConnectorEvent,
  EventDeclaration,
  EventOccurrence,
  EventPoll,
  ContentDeclaration,
  ListedPlaces,
  PlaceChoice,
  PlaceChoices,
  PlaceListing,
  SyncArgs,
  SyncDeclaration,
  SyncMode,
  SyncPage,
} from "./event.ts";
export type {
  AccountDeclaration,
  AddressesDeclaration,
  AttachedFile,
  CatalogDeclaration,
  ConnectorAuth,
  ConnectorDeclaration,
  ConnectorTool,
  DefinedConnector,
  ExtraGrantDeclaration,
  IdTokenDeclaration,
  LoginDeclaration,
  McpDeclaration,
  OAuth2Declaration,
  OwnReader,
  RightsDeclaration,
  ToolArgs,
  ToolCall,
  ToolDeclaration,
} from "./define.ts";
export type {
  Api,
  ApiAnswer,
  ApiRequest,
  QueryValue,
  RouteMethod,
  RouteText,
  VendorErrors,
} from "./api.ts";
export {
  credentialStandIn,
  fixtureVendor,
  fixturesSchema,
  recordedFixtures,
} from "./fixtures.ts";
export type {
  Captured,
  Exchange,
  FixtureCall,
  FixtureCase,
  Fixtures,
  Seen,
} from "./fixtures.ts";
export { isClosed } from "./closed-schema.ts";
export {
  ToolError,
  callMetaOf,
  checkOneWrite,
  failure,
  invalidCode,
  isWriteMethod,
  lookUp,
  recoveryOf,
  runFailure,
  serveConnector,
} from "./server.ts";
export type {
  CallMeta,
  CallResult,
  Connector,
  ConnectorBase,
  FailureKind,
  JsonObject,
  PollAnswer,
  RpcError,
  ServedEvent,
  Tool,
  ToolChange,
  ToolErrorCode,
  ToolErrorDetails,
  ToolResult,
} from "./server.ts";
export {
  descriptionMaxLength,
  connectorManifestSchema,
  connectorNameSchema,
  eventManifestSchema,
  eventNameSchema,
  eventPollResultSchema,
  generatedContractMajor,
  generatedContracts,
  hostSchema,
  isPaid,
  isSuite,
  mcpManifestSchema,
  mcpServerKey,
  provenanceSchema,
  readAsSchema,
  recordlessConnectors,
  recoveryModes,
  redirectHostMatches,
  readRouteSchema,
  routeSchema,
  shadowingConnectors,
  sharedMcpServers,
  storedConnectorManifestSchema,
  syncManifestSchema,
  syncNameSchema,
  syncParamsSchema,
  syncPlacesParamsSchema,
  isWhole,
  syncPollResultSchemaOf,
} from "./manifest.ts";
export type {
  ActionDescribe,
  ActionManifest,
  ConnectorManifest,
  ContractAction,
  EventManifest,
  EventPollResult,
  McpManifest,
  PlacesManifest,
  RecoveryMode,
  Route,
  SyncManifest,
  SyncParams,
  SyncPollResult,
} from "./manifest.ts";
export { readContractSchema } from "./contract-schema.ts";
export type { ReadSchema } from "./contract-schema.ts";
export type {
  DeclaredShapes,
  DeclaredSpec,
  DeclaredToolShapes,
} from "./declared.ts";
export {
  accountAddressesMethod,
  attachmentsMetaKey,
  changeMetaKey,
  confirmedMetaKey,
  declarationMethod,
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  effectAbsentMetaKey,
  effectKeyMetaKey,
  effectKeyPattern,
  connectorIsolateRequests,
  egressHeader,
  eventActionMetaKey,
  eventErrorCodes,
  eventsExtension,
  eventsListMethod,
  eventsPollMethod,
  egressKind,
  egressTooLargeMessage,
  findMetaKey,
  clientManifestMaxBytes,
  httpMethods,
  isEventTimestamp,
  isTooLarge,
  manifestMethod,
  maxChangeBytes,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  maxProvenanceItems,
  maxRetryAfterSeconds,
  mcpProtocolVersion,
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
  pathMatches,
  placesMethod,
  provenanceMetaKey,
  providerReasonIn,
  resourceMetaKey,
  stampHeader,
  stampMetaKey,
  stampPattern,
  syncEventMetaKey,
  syncMethod,
  syncModeMetaKey,
  contentItemParameter,
  contentRowsOf,
  itemIdPartNames,
  pathParameters,
  syncContentMethod,
  syncModes,
  syncPlacesMethod,
} from "./protocol.ts";
export type { EgressKind } from "./protocol.ts";
export {
  forbiddenInValue,
  segmentValuePattern,
} from "../common/value-formats.ts";
export {
  accountLookupSchema,
  areItsFields,
  endpointHost,
  fieldsFit,
  keyHeaderSchema,
  loginPlaceholderOf,
  openIdScopes,
  plainEndpointSchema,
  reservedAuthorizationParams,
  scopeToken,
  signInHeaders,
  signInSchema,
  signInScopesSchema,
  tenantKinds,
  withTenant,
} from "./sign-in.ts";
export {
  filledHost,
  fitsTemplate,
  hostTemplateOf,
  originHostOf,
  requestHost,
  typedHostOf,
} from "./hosts.ts";
export type {
  AccountLookup,
  DeclaredRights,
  FieldsSignIn,
  ExtraGrantName,
  IdTokenCheck,
  LoginSignIn,
  SignIn,
  SignInInput,
  TenantKind,
} from "./sign-in.ts";
export { jsonSchemaOf } from "../common/json-schema.ts";
export { jsonBody, providerFetch, retryAfterOf, segment } from "./provider.ts";
export {
  classByRules,
  isJsonArray,
  isNeverDispatch,
  isNeverPath,
  isNeverTool,
  readsMailByRules,
  ruledDeclaration,
  topNames,
  webAddressesIn,
} from "./tool-rules.ts";
export type {
  DeclaredMail,
  RuledRoute,
  RuledTool,
  ToolHints,
} from "./tool-rules.ts";
export type { Provider, ProviderDefinition } from "./provider.ts";
export {
  checkReadable,
  contentAs,
  fromBase64,
  maxContentBytes,
  maxReadBytes,
  toBase64,
} from "./content.ts";
export {
  RestartSyncError,
  contentSize,
  cursorPart,
  defineSync,
  fetchBefore,
  fetchInRoom,
  fillPage,
  fitItem,
  fromCursorPart,
  fromInPagePart,
  inPagePart,
  mayRequest,
  startOfPage,
  syncFailureSchema,
  syncPlacesResultSchema,
  syncResultSchema,
  syncRoom,
  takeContent,
} from "./sync.ts";
export type {
  EntryItems,
  InPage,
  PageFill,
  Sync,
  SyncDefinition,
  SyncFailure,
  SyncPlacesResult,
  SyncResult,
  SyncRoom,
} from "./sync.ts";

export { http, httpProblem } from "./http.ts";
export { httpServer } from "./http-server.ts";
export type { HttpCall } from "./http-server.ts";
export { toolContractOf, contractSchemaOf } from "./tool-contract.ts";
