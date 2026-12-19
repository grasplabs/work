// The Brain, as core reaches it (@grasp-os/brain). The Brain knows no
// people or teams: core names them as principals, a person by their user
// ID and a team as a group (`teamGroup`). Core's other code adds, recalls
// and reads history through the functions here, naming people and teams;
// the Brain's reader is made only here, from core's own records read at
// each recall, never from what a caller claims or hands in ready-made.
//
// A source is named by the producer that adds it (one of `producerKinds`)
// and that producer's own id for it; the Brain's key for it is made only
// here (`sourceKeyOf`), so one producer can never name another's sources.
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
// callable export. Inside brain-host, readers.ts verifies membership,
// source-keys.ts scopes keys to producers and stores.ts opens stores.

/** The most characters of a question `recallAs` takes, as the Brain's contract says. */
export { questionMaxLength as recallQuestionMaxLength } from "@grasp-os/brain/contract";
export { removalsMax } from "@grasp-os/brain/contract";
/** The kinds of memory, as a pack names each (`PackMemory.type`). */
export { memoryTypes } from "@grasp-os/brain/contract";
/** The longest group name the Brain takes: a reader whose name is longer is nobody. */
export { principalMaxLength } from "@grasp-os/brain/contract";
/** Whose word a memory is, as the Brain names it: what a chat pins of it (history-access.ts). */
export { speakerSchema } from "@grasp-os/brain/contract";
export type {
  ContestedCursor,
  EntitiesCursor,
  MemoriesCursor,
  VersionChangeCursor,
} from "@grasp-os/brain/contract";

// Sources and their readers
export type {
  Reach,
  SkillsReach,
  SourceReaders,
} from "./brain-host/readers.ts";
export { sourceKeyOf, versionRefSchema } from "./brain-host/source-keys.ts";
export type {
  PinnedVersionRef,
  ProducerKind,
  SkillVersionRef,
  SourceRef,
  SourceVersion,
  SourceVersionRef,
} from "./brain-host/source-keys.ts";
export {
  addSource,
  changeSourceReaders,
  sourceTextProblem,
} from "./brain-host/sources.ts";
export type { Said } from "./brain-host/sources.ts";
export {
  listSourcesAs,
  runBookmarkAs,
  listVersionsAs,
  ownSyncedReaderAs,
  readSourceVersionAs,
  readableConnectionsOf,
  repeatedChatRequestsAs,
} from "./brain-host/source-listing.ts";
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
} from "./brain-host/source-listing.ts";

// Recall and access to previously returned evidence
export { companyEvidenceAs } from "./brain-host/evidence.ts";
export type { Check, Evidence, Pin } from "./brain-host/evidence.ts";
export { codeRecallOf, memoryKeyOf } from "./brain-host/recall-contract.ts";
export type {
  MemorySaid,
  Recall,
  RecalledItem,
  RecalledMemory,
  RecalledPack,
  RecalledPassages,
  StoredMemoryPlace,
  StoredMemoryRef,
} from "./brain-host/recall-contract.ts";
export {
  mergeRecalled,
  recallAs,
  recallOwnedAs,
  recallPassagesAs,
  recalledTokens,
  startTurnRecallAs,
} from "./brain-host/recall.ts";
export type { TurnPass, Withhold } from "./brain-host/recall.ts";
export {
  coversBrainReads,
  erasedForGoodAs,
  erasedHomeSources,
  personalSourceAccess,
  pinnedVersionRefSchema,
  readableMemoriesAs,
  readableVersionsAs,
} from "./brain-host/access.ts";
export type { MemoryBasis, PinnedMemory } from "./brain-host/access.ts";

// Memories and sharing
export {
  forgetAs,
  memoryChoices,
  ownEntityAs,
  ownEntityIdAs,
  ownWordAs,
  rememberAs,
} from "./brain-host/memories.ts";
export type {
  OwnEntity,
  Remembered,
  RememberedMemory,
} from "./brain-host/memories.ts";
export {
  contestedAs,
  memoriesAs,
  shelfAs,
  versionChangeAs,
} from "./brain-host/memory-listing.ts";
export type {
  AcrossStores,
  ChangedStoredEntity,
  ChangedStoredMemory,
  MemoryStoreName,
  ShelfEntity,
  StorePlace,
  StoredContestedFact,
  StoredEntity,
  StoredMemory,
  StoredMemoryPage,
  StoredVersionChange,
} from "./brain-host/memory-listing.ts";
export { addAs, confirmAs, correctAs } from "./brain-host/memory-changes.ts";
export type { Adding, Correction } from "./brain-host/memory-changes.ts";
export {
  publishAs,
  shareAudiencesAs,
  sharedAs,
  unpublishAs,
} from "./brain-host/sharing.ts";
export type {
  Share,
  Shared,
  SharedAudience,
  SharedMemory,
  SharedPage,
} from "./brain-host/sharing.ts";

// Entities and App memory
export {
  codeCardAs,
  codeEntitiesAs,
  isCodeEntitiesRequest,
} from "./brain-host/code-entities.ts";
export type {
  CardMemory,
  CodeCard,
  CodeEntitiesOperation,
  CodeEntity,
  CodeReach,
  CodeRestsOn,
} from "./brain-host/code-entities.ts";
export {
  appMemoryEpoch,
  credentialIssues,
  forgetForAppAs,
  isCodeWriteRequest,
  rememberForAppAs,
} from "./brain-host/app-writes.ts";
export type { CodeWriteOperation } from "./brain-host/app-writes.ts";

// Instructions and skills
export {
  addInstructionFile,
  instructionFileOf,
  readInstructionFilesAs,
} from "./brain-host/instructions.ts";
export type {
  InstructionFile,
  InstructionFileVersion,
} from "./brain-host/instructions.ts";
export { skillVersionRefOf } from "./brain-host/skill-keys.ts";
export type {
  Skill,
  SkillAt,
  SkillCardAt,
  SkillListed,
  SkillScope,
  SkillVersion,
} from "./brain-host/skill-keys.ts";
export {
  addShippedSkill,
  listSkillsAs,
  readCurrentSkillAs,
  readListedSkillsAs,
  readSkillAs,
} from "./brain-host/skills.ts";
export {
  addOwnSkill,
  audienceKeyOf,
  audienceOf,
  eraseOwnSkill,
  ownSkillProposalsAs,
  ownSkillTextOf,
  proposeOwnSkill,
  settleOwnSkillProposal,
  sharedChangeVersion,
  sharedSkillVersion,
  writeSharedSkill,
} from "./brain-host/skill-writes.ts";
export type {
  OwnSkillProposal,
  SkillAudience,
} from "./brain-host/skill-writes.ts";

// Activity and background work
export {
  erasePersonShared,
  expireEvents,
  observedRoutinesOf,
  recordEvents,
  retireTeamEvents,
} from "./brain-host/events.ts";
export type { ObservedStep, SeenInTeam } from "./brain-host/events.ts";
export { queueHandOvers } from "./brain-host/handovers.ts";
export type {
  Filed,
  HandOverEnd,
  HandOverOutcome,
  HandOverPage,
  HandOverSkip,
  Handed,
  PageEnd,
  Producers,
} from "./brain-host/handovers.ts";
export { alarmHostOf, workBrain } from "./brain-host/work.ts";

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
} from "./brain-host/erasure.ts";
export {
  brainExportFile,
  brainExportStatus,
  brainRestoreStatus,
  ownBrainExport,
  ownBrainExportFile,
  startBrainExport,
  startBrainRestore,
  startOwnBrainExport,
} from "./brain-host/exports.ts";
export type { ExportFileRef, ExportRef } from "./brain-host/exports.ts";
export { isBrainRestoring } from "./brain-host/validation.ts";
export {
  actOnBrainForStaff,
  brainErasureForStaff,
  brainStaffReport,
  brainWorkOverview,
} from "./brain-host/report.ts";
