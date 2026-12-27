// `@grasp-os/runtime/connector`: what a connector is written with (the
// surface `@grasp-os/sdk/connector` re-exports), the MCP server it becomes
// in its isolate, and the manifest, contracts and sign-in records connect
// decides by. It reaches no React, TanStack or App code
// (scripts/checks/check-runtime-boundary.ts).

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
} from "./define.ts";
export {
  brainContentVersion,
  brainItem,
  contentBytes,
  eventAbout,
  fileContentBytes,
  mailAbout,
} from "./brain-item.ts";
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
  ApiRequest,
  QueryValue,
  RouteText,
  VendorErrors,
} from "./api.ts";
export {
  ToolError,
  codeOf,
  isWriteMethod,
  restart,
  serveConnector,
} from "./server.ts";
export type { Connector } from "./server.ts";
export {
  descriptionMaxLength,
  connectorManifestSchema,
  connectorNameSchema,
  generatedContracts,
  hostSchema,
  isPaid,
  isSuite,
  provenanceSchema,
  recordlessConnectors,
  redirectHostMatches,
  readRouteSchema,
  routeSchema,
  shadowingConnectors,
  sharedMcpServers,
  storedConnectorManifestSchema,
} from "./manifest.ts";
export {
  eventPollResultSchema,
  isWhole,
  syncPollResultSchemaOf,
} from "./poll-result.ts";
export {
  mcpManifestSchema,
  mcpServerAddress,
  mcpServerKey,
} from "./mcp-manifest.ts";
export type {
  ActionManifest,
  ConnectorManifest,
  ContractAction,
  EventManifest,
  RecoveryMode,
  Route,
} from "./manifest.ts";
export type { EventPollResult, SyncPollResult } from "./poll-result.ts";
export type { McpManifest } from "./mcp-manifest.ts";
export { readContractSchema } from "./contract-schema.ts";
export type { ReadSchema } from "./contract-schema.ts";
export type { DeclaredShapes, DeclaredSpec } from "./declared.ts";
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
  eventErrorCodes,
  eventsPollMethod,
  egressKind,
  egressTooLargeMessage,
  findMetaKey,
  clientManifestMaxBytes,
  httpMethods,
  manifestMethod,
  maxChangeBytes,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxPollEvents,
  maxRetryAfterSeconds,
  mcpProtocolVersion,
  notPerformedMetaKey,
  outcomeUnknownMetaKey,
  pathMatches,
  placesMethod,
  provenanceMetaKey,
  providerReasonIn,
  stampHeader,
  stampMetaKey,
  stampPattern,
  syncEventMetaKey,
  syncModeMetaKey,
  contentItemParameter,
  contentRowsOf,
  itemIdPartNames,
  pathParameters,
  syncContentMethod,
} from "./protocol.ts";
export type { EgressKind } from "./protocol.ts";
export { isPathSegment, segmentValuePattern } from "../common/value-formats.ts";
export {
  areItsFields,
  atIssuersHost,
  endpointHost,
  fieldsFit,
  keyHeaderSchema,
  loginPlaceholderOf,
  openIdScopes,
  plainEndpointSchema,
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
  ExtraGrantName,
  IdTokenCheck,
  LoginSignIn,
  SignIn,
} from "./sign-in.ts";
export { jsonSchemaOf } from "../common/json-schema.ts";
export { retryAfterOf } from "./provider.ts";
export {
  classByRules,
  isNeverDispatch,
  isNeverTool,
  namesPaymentRead,
  neverIn,
  readsMailByRules,
  ruledDeclaration,
} from "./tool-rules.ts";
export { isJsonArray, topNames } from "./input-schema.ts";
export { webAddressesIn } from "./web-addresses.ts";
export type {
  DeclaredMail,
  RuledRoute,
  RuledTool,
  ToolHints,
} from "./tool-rules.ts";
export {
  checkReadable,
  contentAs,
  fromBase64,
  maxReadBytes,
} from "./content.ts";
export { toBase64 } from "@grasp-os/shared/encoding";
export { http, httpProblem } from "./http.ts";
export { isLocalTime, isTimeZone, withSeconds } from "./local-time.ts";
export { httpServer } from "./http-server.ts";
export type { HttpCall } from "./http-server.ts";
export { httpRunnerBusy, runExclusive } from "./runner.ts";
export { contractPatterns, toolContractOf } from "./tool-contract.ts";
