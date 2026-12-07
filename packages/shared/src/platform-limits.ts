// The platform's starting limits (spec 18.1), in one trusted module: every
// boundary's default, each in the unit its name says. A count of characters
// is never applied as a count of bytes, nor a wall time as CPU time.
//
// These are the limits of this release, the same in every deployment:
// changing one is a code change here, in a release.
// What an App, a workflow or any other resource declares is held to them
// too: a declaration may only be stricter.
//
// Free of dependencies, like app-limits.ts and function-limits.ts, which
// take their values from here: the App compiler's isolate and the SDK's
// root module import those, and can't bring Zod along.

const kib = 1024;
const mib = 1024 * kib;
const second = 1000;
const minute = 60 * second;
const day = 24 * 60 * minute;

export const platformLimits = {
  // Authoring source.
  /** Files in one App. */
  authoringFiles: 200,
  /** Characters in one of an App's files. */
  authoringFileCharacters: 200_000,
  /** Characters in all of an App's files together. */
  authoringTotalCharacters: 1_000_000,
  /** Segments in one of an App's paths. */
  authoringPathDepth: 8,

  // Wire budgets, each as UTF-8 JSON.
  /** One public function's arguments. */
  functionArgsBytes: 128 * kib,
  /** One public function's result: larger data is paginated. */
  functionResultBytes: 256 * kib,
  /** One workflow step's input or result: larger data goes by file reference. */
  stepPayloadBytes: 1 * mib,
  /** One persisted row. */
  persistedRowBytes: 128 * kib,

  // Time.
  /** Each stage of a page's start: its bootstrap, then its mount. */
  pageStageMs: 10 * second,
  /** One server invocation's CPU time. */
  serverInvocationCpuMs: 10 * second,
  /** One server invocation's wall time. */
  serverInvocationWallMs: 60 * second,
  /**
   * One compiler task's CPU time: a ceiling that only stops a failure,
   * never what a build is sized to (a first build of an App at its limits
   * takes a few seconds: core's pages.ts). The risk it takes: App code built to
   * hold the type checker (a type that recurses without end) now burns up
   * to this much CPU per call before it is stopped. Still bounded, and
   * billed per CPU millisecond.
   */
  compilerTaskCpuMs: 60 * second,
  /** One workflow attempt's CPU time. */
  workflowAttemptCpuMs: 30 * second,
  /** One workflow attempt's active wall time, by default. */
  workflowAttemptWallMs: 60 * second,
  /**
   * Wall time one activation of a run spends outside its steps, in all:
   * its code between them, which no attempt holds (core's
   * workflows/between-steps.ts).
   */
  workflowBetweenStepsMs: 60 * second,

  // Workflows.
  /** Logical steps one run takes. */
  workflowSteps: 1000,
  /**
   * Failed attempts at one step: a hard ceiling. An attempt cut off by a
   * restart isn't one; the engine bounds those itself (10 a step).
   */
  workflowAttemptsPerStep: 5,
  /** Branches of one run running at once. */
  workflowBranches: 8,
  /** Items of one collection a run fans out over. */
  workflowCollectionItems: 1000,
  /** Levels of a run lineage, its root the first. */
  workflowNestingLevels: 8,
  /** Runs started under a lineage's root, at any depth, in its whole life. */
  workflowDescendantRuns: 100,
  /** Active execution of a run lineage, its attempts' wall time: sleeps and waits excluded. */
  workflowActiveMs: 30 * minute,
  /** A run lineage's age, from its root's start: its deadline and retention agree. */
  workflowAgeMs: 365 * day,
  /**
   * Workflow attempts running at once in the whole client deployment
   * (core's workflows/admission.ts).
   */
  workflowClientAttempts: 32,
  /**
   * Workflow attempts running at once of one App's runs: fewer than the
   * whole deployment's, so one busy App leaves room for others. One run's
   * branches fit.
   */
  workflowAppAttempts: 8,
  /**
   * How long one workflow step waits in all for a free slot, or for its
   * busy lineage, before it fails (`workflow.queue_timeout`).
   */
  workflowQueuedStepMs: 1 * day,

  /**
   * Independent workflows one person creates, deleted ones included: their
   * names are never released (core's workflow-resources.ts).
   */
  workflowResourcesPerPerson: 200,
  /** Live independent triggers one person has (core's trigger-resources.ts). */
  triggerResourcesPerPerson: 100,

  // Calls a run lineage makes.
  /**
   * Model calls of one workflow run (core's `maxModelCalls`). Each is a
   * host call too, so a lineage's are held by `lineageHostCalls`.
   */
  lineageModelRequests: 100,
  /** Host calls of one run lineage. */
  lineageHostCalls: 10_000,
  /** Host calls of one server invocation. */
  invocationHostCalls: 100,

  // Browser calls, per person and App; subscriptions apart.
  /** Requests a minute. */
  browserRequestsPerMinute: 120,
  /** Requests in a burst. */
  browserRequestBurst: 20,

  // App files (spec 10.7.5). Spec 18.1 sets no figure for them: these are
  // this release's starting ceilings, held by core and the page alike.
  /** One file an App's page uploads. */
  appFileBytes: 25 * mib,
  /** One chunk of an upload, as the page sends it and core keeps it. */
  appFileChunkBytes: 1 * mib,
  /** A file a page previews in its frame: larger ones have no preview. */
  appFilePreviewBytes: 4 * mib,
  /**
   * The pixels of an image a page previews, as its header declares them:
   * a few megabytes can declare an image that decodes to gigabytes, so a
   * larger one has no preview. Room for a phone camera's photo.
   */
  appFilePreviewPixels: 50_000_000,
  /** Uploads one person has open in one App's store at once. */
  appFileOpenUploads: 8,
  /** How long an upload has, from its start, to be finished. */
  appFileUploadMs: 60 * minute,
  /** How long a finished file no record holds is kept before it is deleted. */
  appFileOrphanMs: 1 * day,
  // Storage quotas. Without them a person could publish a file per two
  // requests (about 1.5 GB a minute under the browser request budget) and
  // keep it for the orphan retention, or for good once attached, all on
  // the client's EU bucket. The figures leave room for real work (a few
  // dozen documents waiting to be attached, a few hundred large ones kept)
  // and bound what one person, or one App's store, can hold at once.
  /** Finished files no record holds, one person's in one store at once. */
  appFileUnattachedPerPerson: 50,
  /** Bytes of files (open, finished or attached) one person keeps in a store. */
  appFilePersonBytes: 2 * 1024 * mib,
  /** Bytes of files one App's store keeps, everyone's together. */
  appFileStoreBytes: 20 * 1024 * mib,
  /**
   * Chunk requests one person's pages of an App may send: their own
   * budget, apart from the request budget, enough for a 25 MB file and its
   * resends in a burst, and 300 MB a minute after.
   */
  appFileChunkBurst: 32,
  appFileChunksPerMinute: 300,
  /** How long one download may take to stream, from its first byte. */
  appFileDownloadMs: 2 * minute,
  /**
   * How long a page waits on one chunk's request (1 MB) before it counts
   * as lost and is sent again.
   */
  appFileChunkSendMs: 1 * minute,

  // Dependencies.
  /** Resolved packages in one dependency graph. */
  dependencyPackages: 500,
  /** Depth of one dependency graph. */
  dependencyDepth: 32,
  /** One package's archive, compressed. */
  dependencyArchiveBytes: 16 * mib,
  /** One package's archive, extracted. */
  dependencyExtractedBytes: 64 * mib,
  /** A whole dependency graph, extracted. */
  dependencyGraphBytes: 128 * mib,

  // Produced artifacts.
  /** Everything one resource's builds produce. */
  artifactBytes: 32 * mib,
  /** A browser entry, gzipped, lazy specialist chunks apart. */
  browserEntryGzipBytes: 1 * mib,

  // Code Mode.
  /** Characters of one execution's source. */
  codeModeSourceCharacters: 200_000,
  /** One execution's CPU time. */
  codeModeCpuMs: 10 * second,
  /** One execution's wall time. */
  codeModeWallMs: 30 * second,
  /** Host calls of one execution. */
  codeModeHostCalls: 100,
  /**
   * Characters of one host call's input, as its JSON text: an App's files
   * in all (`authoringTotalCharacters`), as a write of all of them writes
   * them, with room for what JSON escapes. Parsed, the most text this
   * makes is about 33 MB held (a list of lists nested 600,000 deep), so a
   * call can't exhaust the isolate.
   */
  codeModeInputCharacters: 1_200_000,
  /** One execution's result, logs, progress and error together. */
  codeModeOutputBytes: 64 * kib,

  // Previews.
  /**
   * Versions a preview's frame evaluates code of before it starts afresh:
   * a bound of its own, as what the App's code allocates each time its
   * modules evaluate (data built at module scope, a timer it starts) no
   * byte count sees, and the frame's opaque origin gives no memory signal.
   * Set where `previewResetBytes` trips already: measured in Chromium,
   * each write grew the frame's heap by 15 to 27 KB while that counted 50
   * to 83 KB of it (its CSS among them), so 32 MiB is 400 to 650 writes.
   * A session of normal length never reaches it.
   */
  previewResetRevisions: 512,
  /** App JS and CSS loaded in all before a preview's modules are reset. */
  previewResetBytes: 32 * mib,
} as const;

export type PlatformLimit = keyof typeof platformLimits;
