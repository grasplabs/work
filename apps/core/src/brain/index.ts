// The Brain, as core reaches it (@grasp-os/brain). The Brain knows no
// people or teams: core names them as principals, a person by their user
// ID and a team as a group (`teamGroup`). Core's other code adds, recalls
// and reads history through the functions here, naming people and teams;
// a reader is made only inside this folder, a member's from core's own
// records read at each recall (readers.ts), never from what a caller claims
// or hands in ready-made.
//
// A source is named by the producer that adds it (one of `producerKinds`)
// and that producer's own id for it; the Brain's key for it is made only
// in source-keys.ts (`sourceKeyOf`), so one producer can never name
// another's sources.
// `addSource` is a server-side function for producers: never reached by
// people, Apps or the SDK directly. People read sources only through the
// functions ending in `As` (the Brain's Sources page reaches
// `listSourcesAs`, `listVersionsAs`, `readSourceVersionAs` and `recallAs`
// through `session.brainSources`), which read as them.
//
// Every argument is checked here, strictly, before anything is named for
// the Brain: an empty or missing ID would otherwise become a principal
// ("team:", "team:undefined") the Brain can't tell from a real one, and
// a source nobody can reach would be added without a word. Every string is
// well-formed (the Brain's own rule, `wellFormedString`), so no two become
// one once encoded.

// Keep the public exports explicit. The permission harness probes every
// callable export. Inside this folder, readers.ts verifies membership,
// source-keys.ts scopes keys to producers and stores.ts opens stores.

export { asQuestion, recallHistoryLimit } from "@grasp-os/brain";
export type { RecallMessage, RecallModel } from "@grasp-os/brain";
export { removalsMax } from "@grasp-os/brain/contract";
/** The kinds of memory, as a pack names each (`PackMemory.type`). */
export { memoryTypes } from "@grasp-os/brain/contract";
/** The longest group name the Brain takes: a reader whose name is longer is nobody. */
export { principalMaxLength } from "@grasp-os/brain/contract";
/** Whose word a memory is, as the Brain names it. */
export { speakerSchema } from "@grasp-os/brain/contract";
export type {
  ContestedCursor,
  EntitiesCursor,
  MemoriesCursor,
  VersionChangeCursor,
} from "@grasp-os/brain/contract";

// Sources and their readers
export type { Reach, SkillsReach, SourceReaders } from "./readers.ts";
export {
  sourceKeyOf,
  sourceRefSchema,
  versionRefSchema,
} from "./source-keys.ts";
export type {
  PinnedVersionRef,
  ProducerKind,
  SkillVersionRef,
  SourceRef,
  SourceVersion,
  SourceVersionRef,
} from "./source-keys.ts";
export {
  addSource,
  changeSourceReaders,
  sourceTextProblem,
} from "./sources.ts";
export type { Said } from "./sources.ts";
export {
  listSourcesAs,
  runBookmarkAs,
  listVersionsAs,
  ownSyncedReaderAs,
  readSourceVersionAs,
  readableConnectionsOf,
  repeatedChatRequestsAs,
} from "./source-listing.ts";
export type {
  AboutAfter,
  AboutSource,
  AboutWanted,
  ListedSource,
  ListedVersion,
  OpenedSource,
  OwnSyncedReader,
  SourcePage,
  SourcesAfter,
  VersionPage,
} from "./source-listing.ts";

// Recall and access to previously returned evidence
export {
  companyEvidenceAs,
  companyEvidenceStatesAs,
  ledgerPinOf,
} from "./evidence.ts";
export type { Check, Evidence, Pin } from "./evidence.ts";
export {
  codeRecallOf,
  memoryKeyOf,
  pinnedPlacementKey,
} from "./recall-contract.ts";
export type {
  MemorySaid,
  Recall,
  RecalledItem,
  RecalledMemory,
  RecalledPack,
  RecalledPassages,
  StoredMemoryPlace,
  StoredMemoryRef,
} from "./recall-contract.ts";
export {
  recallAs,
  recallConversationAs,
  recallOwnedAs,
  recallPassagesAs,
  recalledTokens,
  meaningOf,
} from "./recall.ts";
export {
  coversBrainReads,
  recalledMemoryPin,
  erasedForGoodAs,
  erasedHomeSources,
  personalSourceAccess,
  pinnedMemorySchema,
  pinnedVersionRefSchema,
  readableMemoriesAs,
  readableVersionsAs,
} from "./access.ts";
export type {
  HistoryRead,
  HistoryVerdicts,
  MemoryBasis,
  PinnedMemory,
} from "./access.ts";

// Memories and sharing
export {
  forgetAs,
  memoryChoices,
  ownEntityAs,
  ownEntityIdAs,
  ownWordAs,
  profileAs,
  rememberAs,
} from "./memories.ts";
export type { OwnEntity, Remembered, RememberedMemory } from "./memories.ts";
export {
  contestedAs,
  memoriesAs,
  shelfAs,
  versionChangeAs,
} from "./memory-listing.ts";
export type {
  AcrossStores,
  ChangedStoredEntity,
  ChangedStoredMemory,
  ShelfEntity,
  StorePlace,
  StoredContestedFact,
  StoredEntity,
  StoredMemory,
  StoredMemoryPage,
  StoredVersionChange,
} from "./memory-listing.ts";
export { addAs, confirmAs, correctAs } from "./memory-changes.ts";
export type { Adding, Correction } from "./memory-changes.ts";
export {
  publishAs,
  shareAudiencesAs,
  sharedAs,
  unpublishAs,
} from "./sharing.ts";
export type {
  Share,
  Shared,
  SharedAudience,
  SharedMemory,
  SharedPage,
} from "./sharing.ts";

// Entities and App memory
export {
  codeCardAs,
  codeEntitiesAs,
  isCodeEntitiesRequest,
} from "./code-entities.ts";
export type {
  CardMemory,
  CodeCard,
  CodeEntitiesOperation,
  CodeEntity,
  CodeReach,
  CodeRestsOn,
} from "./code-entities.ts";
export {
  appMemoryEpoch,
  credentialIssues,
  forgetForAppAs,
  isCodeWriteRequest,
  rememberForAppAs,
} from "./app-writes.ts";
export type { CodeWriteOperation } from "./app-writes.ts";

// Instructions and skills
export {
  addInstructionFile,
  instructionFileOf,
  readInstructionFilesAs,
} from "./instructions.ts";
export type {
  InstructionFile,
  InstructionFileVersion,
} from "./instructions.ts";
export {
  pickedSkillAtSchema,
  shippedSkillsPrefix,
  skillVersionRefOf,
} from "./skill-keys.ts";
export type {
  Skill,
  SkillAt,
  SkillCardAt,
  SkillListed,
  SkillScope,
  SkillVersion,
} from "./skill-keys.ts";
export {
  addShippedSkill,
  listSkillsAs,
  readCurrentSkillAs,
  readListedSkillsAs,
  readSkillAs,
} from "./skills.ts";
export {
  addOwnSkill,
  audienceKeyOf,
  audienceOf,
  eraseOwnSkill,
  ownSkillProposalPages,
  ownSkillProposalsAs,
  ownSkillTextOf,
  proposeOwnSkill,
  settleOwnSkillProposal,
  sharedChangeVersion,
  sharedSkillVersion,
  writeSharedSkill,
} from "./skill-writes.ts";
export type { OwnSkillProposal, SkillAudience } from "./skill-writes.ts";

// Activity and background work
export { expireEvents, retireTeamEvents } from "./event-retention.ts";
export {
  erasePersonShared,
  observedRoutinesOf,
  recordEvents,
} from "./events.ts";
export type { ObservedStep, SeenInTeam } from "./events.ts";
export { queueHandOvers } from "./handovers.ts";
export type {
  Filed,
  HandOverEnd,
  HandOverOutcome,
  HandOverPage,
  HandOverSkip,
  Handed,
  PageEnd,
  Producers,
} from "./handovers.ts";
export { alarmHostOf, workBrain } from "./work.ts";

// Lifecycle and operations
export {
  eraseOwnGroup,
  erasePerson,
  eraseSource,
  eraseWriter,
  ownCaptureKeyState,
  removeOwnSources,
  removeSharedSources,
  removeSource,
  stillDeletingTooLong,
} from "./erasure.ts";
export {
  brainExportFile,
  brainExportStatus,
  brainRestoreStatus,
  ownBrainExport,
  ownBrainExportFile,
  startBrainExport,
  startBrainRestore,
  startOwnBrainExport,
} from "./exports.ts";
export type { ExportFileRef, ExportRef } from "./exports.ts";
export { isBrainRestoring } from "./validation.ts";
export {
  actOnBrainForStaff,
  brainErasureForStaff,
  brainStaffReport,
  brainWorkOverview,
} from "./report.ts";
