import {
  arr,
  bool,
  int,
  lit,
  map,
  nullable,
  obj,
  oneOf,
  opt,
  str,
  union,
  unknown,
} from "@earendil-works/pi-schema";
import type { Properties } from "@earendil-works/pi-schema";
import {
  appBrainOperations,
  brainDefinitions,
} from "@grasp-os/runtime/brain-operations";
import type { BrainOperation } from "@grasp-os/runtime/brain-operations";
import {
  definitionSources,
  definitionText,
  emptyDefinition,
  generatedFiles,
  tryOperation,
  tryReadDefinition,
} from "@grasp-os/runtime/definition";
import type {
  AppDefinition,
  DefinitionOperation,
} from "@grasp-os/runtime/definition";
import type { WorkflowEventContract } from "@grasp-os/runtime/host";
import { appErrors, fileChangesSchema } from "@grasp-os/shared/apps";
import type {
  App,
  BuildDiagnostic,
  Blueprint,
  SavedBuild,
} from "@grasp-os/shared/apps";
import { delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import type {
  definitionToolNames,
  PreviewProblem,
} from "@grasp-os/shared/chat";
import type { DefinitionPlan } from "@grasp-os/shared/data-model";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import type { ResolvedDependencyRequest } from "@grasp-os/shared/dependencies";
import { diagnosticCategories } from "@grasp-os/shared/diagnostics";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { Draft } from "@grasp-os/shared/drafts";
import { sha256Hex, utf8Bytes } from "@grasp-os/shared/encoding";
import { isExpectedError, messageOf } from "@grasp-os/shared/errors";
import { draftSealFailures, functionErrors } from "@grasp-os/shared/functions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { pageErrors } from "@grasp-os/shared/pages";
import type { ServerLog } from "@grasp-os/shared/pages";
import type { Permission } from "@grasp-os/shared/permissions";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { z } from "zod";

import { defineCapability } from "./agent-capabilities.ts";
import type {
  Capability,
  CapabilityCall,
  CapabilityTurn,
} from "./agent-capabilities.ts";
import { asPerson } from "./agent-person.ts";
import type { PersonRead } from "./agent-person.ts";
import {
  admitEffect,
  chatAuthority,
  chatContext,
  RunApi,
} from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import { asApproved, requireApproved, requireTarget } from "./agent-targets.ts";
import { countedRequest } from "./apps/address/pages-rpc.ts";
import {
  appFor,
  appKind,
  applyChanges,
  draftDefinition,
  draftOwnDefinition,
  editableApp,
} from "./apps/apps.ts";
import { listBlueprints } from "./apps/blueprints.ts";
import {
  definitionRefusal,
  definitionOperationsSchema,
  personDefinitionOperationsSchema,
  changePlan,
  definitionPlan,
  generatedPaths,
  maxDefinitionOperations,
  operationDetail,
  refuseGeneratedFiles,
} from "./apps/definition.ts";
import type { PlanBasis } from "./apps/definition.ts";
import { appDraftedAt, draftOf, saveDraft } from "./apps/drafts/drafted.ts";
import { changesAnything, filesOf } from "./apps/drafts/drafts.ts";
import type { DraftWriter } from "./apps/drafts/drafts.ts";
import { buildPassed } from "./apps/drafts/gate.ts";
import type { GateAnswer, GateBuilds } from "./apps/drafts/gate.ts";
import { fileOfObject } from "./apps/drafts/object-drafts.ts";
import { callDraft, draftRelease, draftRunOf } from "./apps/drafts/runs.ts";
import type { DraftRun } from "./apps/drafts/runs.ts";
import type { DraftFile, DraftState } from "./apps/drafts/store.ts";
import type { FunctionAnswer } from "./apps/functions/functions.ts";
import { refuseAppWorkflows } from "./apps/no-workflows.ts";
import { timedStage, withStages } from "./apps/versions/build-stages.ts";
import type { Release } from "./apps/versions/releases.ts";
import {
  bindableContract,
  requireRecordableBindings,
} from "./apps/workflow-bindings.ts";
import { memberOf } from "./auth/identity.ts";
import type { Acting, Member } from "./auth/identity.ts";
import { batchesOf, callSplitting, ultraciteBatch } from "./batches.ts";
import { codeLimits } from "./code-mode.ts";
import { liveStoreOf, openStore } from "./data-stores.ts";
import { appPreview, brokeOnTheWay, conversation } from "./durable-objects.ts";
import { resolveDependencies } from "./packages/resolve.ts";
import { requireResourceRole } from "./permission-resources.ts";
import { requestPermission } from "./permissions.ts";
import type { AppAnswer } from "./plain-data.ts";
import { PlatformBoundError, platformRunner } from "./platform-sandbox.ts";
import { requireWorkContext } from "./work-contexts.ts";

// Building Apps from a chat: `await tools.buildWrite({ app, changes, revision })`. The
// chat's agent creates Apps (new, or from a blueprint the person may
// create from, by the rules people follow: apps/blueprints.ts), and
// changes one in the App's draft (apps/drafts/drafts.ts): one per App, shared by
// every builder of it and their chats' agents, over the App's live
// version. Each write lands only over the revision it read,
// so two agents', or an agent's and a person's, never overwrite each
// other: the second is refused, and its agent reads the draft again. A
// draft reaches the App only as a version, committed over its base.
//
// An App holds no workflows (apps/no-workflows.ts): `write` refuses a file
// under `workflows/`. What runs on its own is an independent workflow,
// built with the `workflowBuild` API (agent-workflow-build.ts) and bound to the
// App under an alias; each call it makes outside itself is a binding of
// its validated definition, which an admin approves once, for every
// version that declares it. So nothing the agent writes reaches a binding that no review
// lists.
//
// Every write answers with what its App's gate found (apps/drafts/gate.ts), the one
// build the App's object makes of each change, which its preview shows
// once it passes: the pages with their type check, the server code as its
// seal type-checks it and Ultracite's lint, every gate at once and none
// hiding another, sorted by file, each named once (`writtenDiagnostics`).
// The turn's check (`turnCheck`, chat-harness.ts), when the turn would
// answer having written, looks up the gate's verdict of every draft the
// turn wrote with what the preview ran into, and again each time it fixes
// and would answer again, until they pass, at most three times a turn
// (chat-harness.ts). What fails goes back to the agent, which fixes it in
// the same turn. Publishing looks up the same verdict, and refuses the
// draft while anything fails. The agent can also call
// the draft's server code itself (`call`), in that same preview: the draft
// sealed into a draft release, on the preview's one store of test data,
// never the App's live data (apps/drafts/runs.ts). Tests run in isolates with an empty
// env: nothing they do leaves them. The agent never publishes: a builder
// of the App does, in Grasp, as themselves (publish.ts, `publish`), and what
// the App asks for waits for an admin to grant it.
//
// The repair loop is the agent loop itself: a write answers with what
// doesn't compile, the turn's check with what else fails, and the agent
// writes a fix. It has no count of its own that locks the agent out: its
// instructions tell it to stop and say what it is stuck on once the same
// error comes back three times, and a turn's code runs and tool calls
// (agent.ts) bound it. The agent creates no App: one is made only by Build
// it, from a plan the person saw (chats-rpc.ts, `build`), or by a person.
//
// The person's rights bound every call, read again each time: changing an
// App needs a builder's role in it. The agent needs no
// permission of its own for it: building is its person's own act, done
// for them, and grants nothing (what the App asks for waits for an admin,
// and a version goes live only when a builder publishes it). Asking
// for one instead stopped every admin and builder from making an App in a
// new deployment, where nothing can grant one. Every call is audited as
// `agent.call`, and
// what changes an App (`app.created`, `permission.requested`) as the
// agent acting for the person.

/**
 * Most diagnostics or test failures a check answers with, of each kind,
 * and most diagnostics a write answers with in all.
 */
const maxReported = 50;

/**
 * How long a check waits for the App's preview to report on the
 * draft's revision at all: a check right after a write would otherwise
 * read nothing yet, and a broken page could be published. A code run has
 * 30 seconds.
 */
const previewWaitMs = 3000;

/** Most characters of a preview problem's stack a check answers with. */
const maxReportedStack = 1000;

/**
 * Most lines of the draft's server output a check hands the model, and
 * most characters of them together: the newest. The preview keeps more
 * (apps/drafts/preview-reports.ts), up to 100,000 characters, which would crowd the
 * model's context on every check.
 */
const maxReportedLogs = { lines: 20, characters: 4000 } as const;

/**
 * The newest of `logs` within {@link maxReportedLogs}, oldest first, and
 * how many older lines were left out.
 */
const newestLogs = (
  logs: readonly ServerLog[]
): { logs: ServerLog[]; logsLeftOut: number } => {
  const newest: ServerLog[] = [];
  let characters = 0;
  for (const line of logs.toReversed()) {
    characters += line.message.length;
    if (
      newest.length === maxReportedLogs.lines ||
      characters > maxReportedLogs.characters
    ) {
      break;
    }
    newest.push(line);
  }
  return {
    logs: newest.toReversed(),
    logsLeftOut: logs.length - newest.length,
  };
};

/**
 * The refusals of a call of a draft of spec 8's layout that a change of the
 * draft fixes: a path that names none of its public functions, code that
 * doesn't seal, or no build of the App at all for the call to run, its
 * newest change refused (`page.build_failed`, with what its check found).
 * Never one of what was kept (a corrupt artifact), which no change of the
 * draft's code fixes.
 */
const draftFixable: ReadonlySet<string> = new Set([
  "function.not_found",
  "page.build_failed",
  ...draftSealFailures,
]);

/** One diagnostic of a refused build's details, as a refusal keeps it. */
const detailDiagnosticSchema = z.object({
  file: z.string().nullable(),
  line: z.number().nullable(),
  message: z.string(),
});

/**
 * Why a draft didn't seal, as lines the model fixes it by: each of its
 * build's diagnostics as `file:line: message`, or what its inspection
 * threw (apps/versions/inspection.ts). Nothing for details of any other shape.
 */
const detailLines = (details: unknown): string[] => {
  const diagnostics = z
    .object({ diagnostics: z.array(detailDiagnosticSchema) })
    .safeParse(details);
  if (diagnostics.success) {
    return diagnostics.data.diagnostics.map(
      ({ file, line, message }) =>
        `${file ?? "(the App)"}${line === null ? "" : `:${line}`}: ${message}`
    );
  }
  const said = z.object({ message: z.string().min(1) }).safeParse(details);
  return said.success ? [said.data.message] : [];
};

/**
 * A failure of a call of a draft of spec 8's layout that is the draft's to
 * fix, as the agent reads it: a function its path doesn't name, code that
 * doesn't seal, or no build to run. Undefined for anything else.
 */
const draftCallFailure = (error: unknown): CallAnswer | undefined => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  if (typeof code !== "string" || !draftFixable.has(code)) {
    return undefined;
  }
  const message = error instanceof Error ? error.message : code;
  const details: unknown =
    error instanceof Error ? Reflect.get(error, "details") : undefined;
  return {
    ok: false,
    code,
    message: [message, ...detailLines(details)].join("\n"),
  };
};

/**
 * `called`, an answer of the agent's call, as it reads it: marked
 * `olderBuild` whenever it came from a build older than the draft's newest
 * change (`DraftRun.current`), a refusal of that build (a function it
 * lacks) as much as its value. None before a build was loaded.
 */
const answeredBy = (
  run: DraftRun | undefined,
  called: CallAnswer
): DraftCall => ({
  ...called,
  ...(run === undefined || run.current ? {} : { olderBuild: true as const }),
  testData: true,
});

/** A function call's result, as the agent's call reads it. */
const functionResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

/**
 * What a call of a function of a draft of spec 8's layout answered
 * (`callDraft`), as the agent reads it: its value, or its failure's code
 * and message as data; `thrown`, what the draft's own code threw, which
 * the call answers only as `internal.unexpected`.
 */
const functionCall = (
  answer: FunctionAnswer,
  thrown: string | undefined
): CallAnswer => {
  const parsed = functionResultSchema.safeParse(answer.result);
  if (!parsed.success) {
    return {
      ok: false,
      code: "app.answer_invalid",
      message: "The preview answered something else.",
    };
  }
  if (parsed.data.ok) {
    return {
      ok: true,
      // SAFETY: a function's result is plain data, which RPC carries.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      answer: parsed.data.value as AppAnswer,
    };
  }
  return {
    ok: false,
    code: parsed.data.error.code,
    message:
      parsed.data.error.code === "internal.unexpected" && thrown !== undefined
        ? thrown
        : parsed.data.error.message,
  };
};

/** An App's draft, as the agent reads it. */
export interface AgentDraftFiles {
  /** The version it is over; null for an App with none yet. */
  base: number | null;
  /** The draft's revision: what a write may be made over (`write`). */
  revision: number;
  /** The paths it changed (null content: deleted), sorted. */
  changed: string[];
  /** Every file of the App as the draft has it, by path. */
  files: Record<string, string>;
}

/** One of a write's diagnostics, as the model reads it. */
export type WrittenDiagnostic = Omit<BuildDiagnostic, "category">;

/**
 * What fails in a draft, as the model reads it: its diagnostics by file,
 * each once (`writtenDiagnostics`).
 */
export interface DraftFailures {
  errors: number;
  warnings: number;
  /** By file, each once, the first {@link maxReported}. */
  diagnostics: WrittenDiagnostic[];
  /** How many more there were. */
  leftOut: number;
  /** A build that couldn't run now, by kind, with why. */
  notChecked: Partial<Record<keyof GateBuilds, string>>;
}

/**
 * What a write of a draft answers: what it changed, and what its App's
 * gate found of the revision it made (`outcome`, apps/drafts/gate.ts): passed,
 * refused with what to fix, unchecked (a build couldn't run now),
 * superseded by a newer revision before it built (`supersededBy`: read the
 * draft again; nothing of that revision's findings), or pending, still
 * building past the build wait.
 */
export interface DraftWrite extends DraftFailures {
  /** The version it is over; null for an App with none yet. */
  base: number | null;
  /** The draft's revision the write made: what the next write is over. */
  revision: number;
  /** The paths it changed (null content: deleted), sorted. */
  changed: string[];
  /**
   * The SHA-256 of each file it wrote, by path, as it saved it (fixed and
   * formatted): what the draft holds there at `revision`, so whoever
   * wrote it knows it without reading the draft again.
   */
  saved: Record<string, string>;
  outcome: GateAnswer["outcome"];
  /** The newer revision, and who wrote it, with `superseded`. */
  supersededBy?: { revision: number; personId: string | null };
  /**
   * With `refused`: what changed in the kit since the App last built,
   * when a platform release changed it (apps/drafts/preview.ts `checked`).
   */
  kitChanges?: string;
}

/**
 * What a change of a draft's definition answers (`define`): the problem,
 * for one the definition can't take, which saved nothing; otherwise what
 * it does to the App's records, and what its pages compile to now.
 */
export type DraftDefineResult =
  | { ok: false; problem: string }
  | ({ ok: true; plan: DefinitionPlan } & DraftWrite);

/** How a check of a draft went: what publishing it checks. */
export interface DraftCheck {
  /**
   * It all builds: what publishing needs. A build that couldn't run
   * (`error`) doesn't pass either.
   */
  passed: boolean;
  pages: SavedBuild;
  /**
   * Its server code of spec 8's layout, type-checked with every gate its
   * seal holds it to, against the references its seal generates, only
   * its registration run (`draftServerBuild`): what fails only once it
   * runs, its preview reports.
   */
  server: SavedBuild;
  /**
   * What Ultracite's rules (the repo's own bar) say of its TypeScript
   * (apps/drafts/gate.ts): what fixes itself was fixed as it was written
   * (`write`), so what is left is the agent's to fix.
   */
  lint: SavedBuild;
  /** As a write's (`DraftWrite.kitChanges`). */
  kitChanges?: string;
  /**
   * What the App's preview of the draft ran into so far, open by any of
   * its builders (apps/drafts/preview-reports.ts): any problem but a `warning` fails the check. `seen` is
   * false when it reported nothing on this revision within
   * {@link previewWaitMs}. With the newest of what the draft's server
   * code wrote with `console` there, the agent's calls included, which
   * fails nothing, and how many older lines were left out.
   */
  preview: {
    /** As a call's (`DraftCall.testData`): its problems and lines may quote it. */
    testData: true;
    problems: PreviewProblem[];
    logs: ServerLog[];
    logsLeftOut: number;
    seen: boolean;
  };
}

/** A build as a check answers it: its first diagnostics only. */
const reported = (build: SavedBuild): SavedBuild => ({
  ...build,
  diagnostics: build.diagnostics.slice(0, maxReported),
});

/**
 * What the App's preview of its draft at `revision` ran into so far, as a
 * check answers it (apps/drafts/preview-reports.ts): once it reported on that
 * revision, or {@link previewWaitMs} passed, each problem's stack cut
 * short; with no wait while the code the preview runs doesn't build
 * (`runs` false: it can't report). It is what the draft's code wrote:
 * data, as the building section of the system prompt says (agent.ts).
 */
const previewOf = async (
  env: Env,
  app: AppId,
  revision: number,
  runs: boolean
): Promise<DraftCheck["preview"]> => {
  const { problems, logs, seen } = await appPreview(env, app).reports(
    revision,
    runs ? previewWaitMs : 0
  );
  return {
    testData: true,
    ...newestLogs(logs),
    seen,
    problems: problems.map(({ stack, ...problem }) =>
      stack === undefined
        ? problem
        : { ...problem, stack: stack.slice(0, maxReportedStack) }
    ),
  };
};

/** Where a diagnostic is, to sort by: its file (the App's own last), line and column. */
const placeOf = ({ file, line, column }: BuildDiagnostic): string =>
  `${file ?? "\uFFFF"}\u0000${String(line ?? 0).padStart(8, "0")}\u0000${String(column ?? 0).padStart(8, "0")}`;

/**
 * The diagnostics of `builds` as the model reads them: all together,
 * sorted by file, line and column, each said once (the pages' and the
 * server's check may both name a file they share), within
 * {@link maxReported}, errors first where that cuts some off; and the
 * builds that couldn't run, with why.
 */
const writtenDiagnostics = (builds: Partial<GateBuilds>): DraftFailures => {
  const notChecked: DraftFailures["notChecked"] = {};
  for (const kind of ["pages", "server", "lint"] as const) {
    const build = builds[kind];
    // Couldn't run, or checked on stand-ins (`standIn`): both say why.
    if (
      build !== undefined &&
      (build.status === "error" || build.error !== undefined)
    ) {
      notChecked[kind] = build.error ?? "The build couldn't run now.";
    }
  }
  const seen = new Set<string>();
  const all: BuildDiagnostic[] = [];
  for (const build of [builds.pages, builds.server, builds.lint]) {
    for (const diagnostic of build?.diagnostics ?? []) {
      const key = JSON.stringify([
        diagnostic.file,
        diagnostic.line,
        diagnostic.column,
        diagnostic.rule,
        diagnostic.message,
      ]);
      if (!seen.has(key)) {
        seen.add(key);
        all.push(diagnostic);
      }
    }
  }
  const errors = all.filter(({ severity }) => severity === "error");
  const warnings = all.filter(({ severity }) => severity === "warning");
  // Where some are cut off, what breaks the App (compile, types, the
  // design system, the React Compiler) before its style (`lint`), so a
  // style finding never hides a type error.
  const kept = [
    ...errors.filter(({ category }) => category !== "code"),
    ...errors.filter(({ category }) => category === "code"),
    ...warnings,
  ]
    .slice(0, maxReported)
    .toSorted((a, b) => placeOf(a).localeCompare(placeOf(b)));
  return {
    errors: errors.length,
    warnings: warnings.length,
    diagnostics: kept.map(
      ({ category: _category, ...diagnostic }) => diagnostic
    ),
    leftOut: all.length - kept.length,
    notChecked,
  };
};

/**
 * The App's gate's verdict of its draft at `revision` (apps/drafts/gate.ts,
 * `AppPreview.checked`), as a check reports it, with what the preview of
 * that revision ran into: a check fails while it has any problem. Builds
 * nothing here: the gate built the revision as it was written, and is
 * waited for while it builds; `page.build_slow` once its build outlasts
 * the build wait (apps/versions/builds.ts `buildWaitMs`), to check again in a moment,
 * never a check that fails with nothing to fix; `draft.conflict` once the
 * draft moved past `revision` before it built.
 */
export const checkedDraft = async (
  env: Env,
  app: AppId,
  revision: number,
  /** An explicit ask (`AppPreview.checked`): the agent's check, or publishing. */
  asked?: true
): Promise<DraftCheck> => {
  // One call, never again on its own: an object that reset or went under
  // the check (`brokeOnTheWay`) is the draft not checked now, in the
  // plain words of the packages it was building, and the next ask checks
  // it in the object as it is then.
  let gate: GateAnswer;
  try {
    gate = await appPreview(env, app).checked(revision, asked);
  } catch (error) {
    if (!brokeOnTheWay(error)) {
      throw error;
    }
    log.warn("draft.check_reset", { app, ...errorFields(error) });
    throw dependencyErrors.create("dependency.unchecked");
  }
  if (gate.outcome === "pending") {
    throw pageErrors.create("page.build_slow");
  }
  if (gate.outcome === "superseded") {
    throw draftErrors.create("draft.conflict");
  }
  const { pages, server, lint } = gate.builds;
  // The preview runs the draft's pages and server code: a lint finding
  // doesn't stop it, so the check still waits for what it runs into, and
  // the agent fixes both at once.
  const runs = [pages, server].every(buildPassed);
  const preview = await previewOf(env, app, revision, runs);
  return {
    // A warning (React's development warnings, say) shows, never fails.
    passed:
      gate.outcome === "passed" &&
      preview.problems.every(({ kind }) => kind === "warning"),
    pages: reported(pages),
    server: reported(server),
    lint: reported(lint),
    ...(gate.kitChanges === undefined ? {} : { kitChanges: gate.kitChanges }),
    preview,
  };
};

/**
 * What a write answers of its App's gate (`gate`): its verdict and every
 * finding, or that a newer revision superseded it, or that it is pending.
 */
const gateWritten = (
  gate: GateAnswer
): Pick<
  DraftWrite,
  keyof DraftFailures | "outcome" | "supersededBy" | "kitChanges"
> => {
  if ("builds" in gate) {
    return {
      outcome: gate.outcome,
      ...writtenDiagnostics(gate.builds),
      ...(gate.kitChanges === undefined ? {} : { kitChanges: gate.kitChanges }),
    };
  }
  return {
    outcome: gate.outcome,
    ...(gate.outcome === "superseded" ? { supersededBy: gate.by } : {}),
    ...writtenDiagnostics({}),
  };
};

/** What a call of a draft's server code answered. */
type CallAnswer =
  | { ok: true; answer: AppAnswer }
  | { ok: false; code: string; message: string };

/** How a call of a draft's server code went (`BuildApi.call`). */
export type DraftCall = CallAnswer & {
  /**
   * It ran on the last build that passed its check, not the draft's
   * newest change, which still builds or doesn't build (apps/drafts/runs.ts
   * `DraftRun.current`).
   */
  olderBuild?: true;
  /**
   * Said of every call: a draft's mail and calendars are samples
   * (apps/drafts/sample-resources.ts), and so is what it saved of them, whichever call
   * reads it back. What the agent may not tell the person is theirs. Not
   * all a draft answers is made up: who is signed in and the colleagues the
   * App declares are real (apps/drafts/runs.ts `invocationOf`), as is what its
   * builders typed there.
   */
  testData: true;
};

/**
 * What Ultracite's `tidy` answers: the files it was handed, by path; null
 * for one to keep as written.
 */
const tidiedSchema = z.record(z.string(), z.string().nullable());

/**
 * `changes` (new content by path, or null to delete a file), each file as
 * Ultracite's lint tidies it (`tidy`: what oxlint fixes safely fixed, then
 * formatted by oxfmt): so the agent never spends a turn on formatting, nor
 * on what a rule fixes itself. Before they are applied (`applyChanges`),
 * so the App's limits hold for what is saved. A batch at a time
 * (`ultraciteBatch`), a batch stopped at a bound split (`callSplitting`).
 * A write is never refused for it: a file the lint can't tidy now, or
 * whose tidied text would be past the App's file limit, is saved as it
 * was written, and the App's limits are checked on what is saved.
 */
const tidied = async (
  env: Env,
  app: AppId,
  changes: unknown
): Promise<Record<string, string | null>> => {
  const written = appErrors.parse("app.invalid", fileChangesSchema, changes);
  const contents = Object.fromEntries(
    Object.entries(written).flatMap(([path, content]) =>
      content === null ? [] : [[path, content]]
    )
  );
  const tidy: Record<string, string | null> = {};
  const runner = platformRunner(env, app);
  for (const batch of batchesOf(Object.entries(contents), ultraciteBatch)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, each within its bounds
      const stopped = await callSplitting(batch, async (part) => {
        Object.assign(
          tidy,
          tidiedSchema.parse(
            await runner.run("ultracite", "tidy", [part], { once: true })
          )
        );
      });
      for (const file of stopped) {
        tidy[file] = null;
      }
    } catch (error) {
      // This batch is saved as written.
      log.warn("build.tidy_failed", errorFields(error));
      if (error instanceof PlatformBoundError) {
        // The load's (a deadline, a crash; `callSplitting` splits only
        // the files' own): the rest too, rather than wait out another.
        break;
      }
    }
  }
  const kept = Object.keys(tidy).filter((path) => tidy[path] === null);
  if (kept.length > 0) {
    // Too large or too deep for the lint to tidy, or past a limit once
    // tidied (`Ultracite.tidy`): saved as written.
    log.warn("build.tidy_kept", { files: kept.length });
  }
  return Object.fromEntries(
    Object.entries(written).map(([path, content]) => [
      path,
      content === null ? null : (tidy[path] ?? content),
    ])
  );
};

/**
 * A path `file` reads: any text, generated paths included; one past what
 * a draft's paths may be is simply not there.
 */
const filePathSchema = z.string().min(1);

/** The draft revision a `write` must be over: the one its writer read. */
const overSchema = z.strictObject({ revision: z.number().int().min(0) });

/**
 * The chat's person as an App build acts for them, in a chat that is its
 * agent's (work-contexts.ts), with the chat's agent as the actor the
 * audit log records for what it changes, in this chat.
 */
export const buildingAs = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  person: Member
): Promise<Acting> => {
  const authority = chatAuthority(scope);
  await requireWorkContext(env, authority, chatContext(scope));
  return {
    ...person,
    actor: delegateActorOf(authority),
    via: {
      type: "agent",
      agentId: scope.agentId,
      onBehalfOf: scope.personId,
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
    },
  };
};

/**
 * Saves `changes` into the App's `draft` of `app`, whose files are
 * `files` (changed in place), by `writer` (`DraftWriter`), with the
 * draft's definition as `definition` if given (the definition tools'),
 * refused as a whole as the changes of a commit would be, or when it
 * writes a file under `workflows/`, which nobody does (a draft may delete
 * one), and with `draft.conflict` when another write landed since `draft`
 * was read. The draft's config and schema are always its definition's. A
 * draft of an App with no version gets an empty definition with its
 * first write. `admit`, if given, admits the write right before it is
 * saved. Answers the draft as written: every path it changes now,
 * sorted, and the revision the write left it at; and what its App's gate
 * found of that revision (`gate`, apps/drafts/drafted.ts `saveDraft`).
 */
export const saveDraftChanges = async (
  env: Env,
  writer: DraftWriter,
  { id }: Pick<App, "id">,
  {
    draft,
    files,
    changes,
    definition,
  }: {
    draft: DraftState;
    files: Map<string, string>;
    changes: Record<string, string | null>;
    definition?: AppDefinition;
  },
  admit?: () => Promise<void>
): Promise<Draft & { gate: GateAnswer }> =>
  // The write's own stages, for the line of the change it makes
  // (apps/drafts/drafts.ts `build.gate`): its tidy, and how long it took to land.
  await withStages({}, async () => {
    // The draft's own definition, else its base's, read only when none is
    // given. The draft's object keeps no copy of the base's, nor of a file
    // written as its base has it.
    let own = definition;
    if (own === undefined) {
      const held = await draftDefinition(env, id, draft);
      own = held?.definition ?? emptyDefinition();
    }
    // Changed in place (`applyChanges`): the draft as it is written, its
    // TypeScript fixed and formatted first (`tidied`).
    // The code generated from the definition is kept as generated, never
    // tidied: every commit must hold it exactly so.
    const generated = Object.entries(changes).filter(([path]) =>
      generatedPaths.has(path)
    );
    const code = Object.entries(changes).filter(
      ([path]) => !generatedPaths.has(path)
    );
    const written = applyChanges(
      files,
      {
        // A change of the definition alone has no code to tidy.
        ...(code.length === 0 && generated.length > 0
          ? {}
          : await timedStage(
              "tidyMs",
              async () => await tidied(env, id, Object.fromEntries(code))
            )),
        ...Object.fromEntries(generated),
      },
      own
    );
    refuseAppWorkflows(
      written.flatMap(([path, content]) => (content === null ? [] : [path]))
    );
    // A path written back as the base has it (a deleted file that isn't
    // there, too) is a change no more, and so is a definition the same as
    // the base's: the draft's object keeps neither (apps/drafts/store.ts).
    const saved = await saveDraft(
      env,
      id,
      draft.revision,
      { changes: Object.fromEntries(written), definition: definitionText(own) },
      writer,
      admit
    );
    return saved;
  });

/**
 * What a plan of App `app`'s `draft` starts from (`PlanBasis`), as its
 * publish would apply it (apps/versions/schema.ts `applyVersionSchema`): the schema
 * the App's store holds, read without changing it, with its catalog, the
 * tables and fields earlier versions left out included (none for an App
 * without a store); and the tables the release the draft seals to
 * migrates from that schema. A draft whose release doesn't seal migrates
 * none: its check fails on that already.
 */
export const planBasisOf = async (
  env: Env,
  app: AppId,
  draft: DraftState
): Promise<PlanBasis> => {
  const storeId = await liveStoreOf(env, app);
  const store = storeId === null ? null : await openStore(env, storeId);
  const held = store === null ? null : await store.heldSchema();
  if (held === null) {
    return { held: null, migrated: new Set() };
  }
  let release: Release | null = null;
  try {
    release = await draftRelease(env, app, draft);
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
  }
  const declared = Object.values(release?.app.migrations ?? {});
  return {
    held,
    migrated: new Set(
      declared.flatMap(({ fromSchema, table }) =>
        fromSchema === held.hash ? [table] : []
      )
    ),
  };
};

/**
 * The definition of the App's draft of `app`, as an operation changes
 * it (`own`), the draft and its files, and what a release of the draft
 * starts from (`basis`, `planBasisOf`): what the App's store holds,
 * never the draft's base, a later commit that may not be current. The
 * plan is the move from it. The problem, for a definition that doesn't
 * read. With `revision`, the one its reader read: `draft.conflict` once
 * the draft moved past it.
 */
export const draftDefinitions = async (
  env: Env,
  { id }: Pick<App, "id">,
  revision?: number
): Promise<
  | { problem: string }
  | {
      draft: DraftState;
      files: Map<string, string>;
      own: AppDefinition;
      basis: PlanBasis;
    }
> => {
  const draft = await draftOf(env, id);
  if (revision !== undefined && draft.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  const files = await filesOf(env, appKind, id, draft);
  let current: AppDefinition;
  try {
    const held = await draftDefinition(env, id, draft);
    current = held?.definition ?? emptyDefinition();
  } catch (error) {
    const refusal = definitionRefusal(error);
    if (refusal === undefined) {
      throw error;
    }
    return { problem: refusal };
  }
  // An answer belongs to the version it is committed with: what that
  // version's move gives the records that don't fit it, used once, as
  // the store applies it (store-host.ts, `applySchema`).
  return {
    draft,
    files,
    own: draftOwnDefinition(draft, current),
    basis: await planBasisOf(env, id, draft),
  };
};

/**
 * What `all` has of `names`, all of it without them; or the problem, for
 * a name of a `kind` it doesn't have.
 */
const picked = <Value>(
  kind: string,
  all: Readonly<Record<string, Value>>,
  names: readonly string[] | undefined
): Record<string, Value> | string => {
  const missing = names?.find((name) => !Object.hasOwn(all, name));
  if (missing !== undefined) {
    return `The workflow's live version has no ${kind} \`${missing}\`.`;
  }
  return Object.fromEntries(
    Object.entries(all).filter(
      ([name]) => names === undefined || names.includes(name)
    )
  );
};

/**
 * What of `live`, the contract of a workflow's live version, a draft's
 * `bindWorkflow` declares: all of it, or only the events, listen tasks
 * and decisions it names, each listen task with only the declared events
 * it waits on. So an App stops relying on what a workflow is about to
 * drop. A name the live version doesn't have is the problem.
 */
const chosenContract = (
  live: WorkflowEventContract,
  chosen: {
    readonly events?: readonly string[];
    readonly listens?: readonly string[];
    readonly decisions?: readonly string[];
  }
): WorkflowEventContract | string => {
  const events = picked("event", live.events, chosen.events);
  if (typeof events === "string") {
    return events;
  }
  const decisions = picked("decision", live.decisions, chosen.decisions);
  if (typeof decisions === "string") {
    return decisions;
  }
  const listens = picked("listen task", live.listens, chosen.listens);
  if (typeof listens === "string") {
    return listens;
  }
  const waiting: Record<string, string[]> = {};
  for (const [task, waits] of Object.entries(listens)) {
    const declared = waits.filter((event) => Object.hasOwn(events, event));
    if (declared.length === 0) {
      return `Listen task \`${task}\` waits on none of the events declared.`;
    }
    waiting[task] = declared;
  }
  return { events, decisions, listens: waiting };
};

/**
 * Changes the App's definition in its draft
 * (apps/definition.ts): applies `operation` to it, checked whole, and
 * saves it with `save` (`saveDraftChanges`, by whoever writes) with the
 * config and schema generated from it; a `save` that saves nothing only
 * asks what it would do. Answers the problem, saving nothing, for an operation the
 * definition can't take; otherwise the definition after it, what it does
 * to the App's records (`plan`), and what `save` answered. The chat's
 * agent's definition tools (`BuildApi.define`) and a person's
 * `apps.define` both change it here, only over `revision`, the one their
 * writer read (`draft.conflict` once the draft moved past it), as
 * `drafts.write` does; only a person's (`whole`) writes it whole
 * (`setDefinition`, apps/definition.ts).
 */
export const defineInDraft = async <Saved>(
  env: Env,
  by: Acting,
  app: Pick<App, "id" | "name" | "currentVersion">,
  operation: unknown,
  save: (
    draft: DraftState,
    files: Map<string, string>,
    changes: Record<string, string | null>,
    definition: AppDefinition
  ) => Promise<Saved>,
  { revision, whole }: { revision: number; whole: boolean }
): Promise<
  | { ok: false; problem: string }
  | {
      ok: true;
      definition: AppDefinition;
      plan: DefinitionPlan;
      change: DefinitionPlan;
      saved: Saved;
    }
> => {
  const parsed = appErrors.parse(
    "app.invalid",
    whole ? personDefinitionOperationsSchema : definitionOperationsSchema,
    operation
  );
  const held = await draftDefinitions(env, app, revision);
  if ("problem" in held) {
    return { ok: false, problem: held.problem };
  }
  let result: { definition: AppDefinition } = { definition: held.own };
  if (!Array.isArray(parsed) && parsed.op === "setDefinition") {
    const given = tryReadDefinition(parsed.definition);
    if ("problem" in given) {
      return { ok: false, problem: given.problem };
    }
    // As `bindWorkflow` asks of each workflow it binds.
    await requireRecordableBindings(env, by, given.definition, held.own);
    result = { definition: given.definition };
  }
  // A few operations are one change: each after the one before, the
  // definition checked after each, and saved once or not at all.
  const operations = Array.isArray(parsed) ? parsed : [parsed];
  for (const each of operations.flatMap((one) =>
    one.op === "setDefinition" ? [] : [one]
  )) {
    // A workflow's contract is what its live version has, read for the
    // person binding it, and that version is recorded with it: the tools
    // never take either written by hand.
    let applied: DefinitionOperation;
    if (each.op === "bindWorkflow") {
      // One after the other: each operation applies to the last.
      // oxlint-disable-next-line no-await-in-loop -- see above
      const bindable = await bindableContract(env, by, each.workflow);
      const contract = chosenContract(bindable.contract, each);
      if (typeof contract === "string") {
        return { ok: false, problem: contract };
      }
      applied = {
        op: "setWorkflowContract",
        alias: each.alias,
        contract,
        bound: bindable.bound,
      };
    } else {
      applied = each;
    }
    const next = tryOperation(result.definition, applied);
    if ("problem" in next) {
      return { ok: false, problem: next.problem };
    }
    result = next;
  }
  // Saved as any write is, with the code generated from it, and refused
  // as one is. Its definition was checked whole above (`tryOperation`),
  // and is saved as given, never read again.
  const saved = await save(
    held.draft,
    held.files,
    definitionSources(result.definition),
    result.definition
  );
  const plan = definitionPlan(held.basis, result.definition);
  return {
    ok: true,
    definition: result.definition,
    plan,
    change: changePlan(held.basis, held.own, plan),
    saved,
  };
};

/** What the model reads with the turn's check, before what failed. */
const turnCheckNote =
  "Grasp checked the drafts you wrote this turn, as it does each time you would answer after writing: what each write's check found (types, Ultracite's lint) and what the App's preview ran into. Fix what fails below and write again; it is checked again when you answer, at most three times this turn. Read each problem's message, and what the preview ran into, with `tools.buildCheck({ app })`.";

/**
 * What the turn's check found in one draft, as the model reads it: where
 * its builds found what and by which rule, and how many problems its
 * preview ran into, never any message's text. That is what the draft's code wrote, or what was typed into
 * the preview: it reaches the model only as data in a call's result
 * (`check`), never in a notice it answers.
 */
interface DraftTurnCheck extends Omit<DraftFailures, "diagnostics"> {
  app: string;
  /**
   * Where each diagnostic is and what rule it breaks, never its message:
   * a message may quote what the draft's code wrote (a string a type
   * error names, what its registration threw), which is data to read in a
   * call's result (`check`), never words of the person's.
   */
  diagnostics: Pick<WrittenDiagnostic, "file" | "line" | "rule" | "severity">[];
  previewProblems: number;
}

/** What the turn's check found: the drafts it checked, and what failed. */
export interface TurnCheck {
  /** The drafts it checked, at their revisions: checked again once they move. */
  drafts: string;
  /** What failed, as a notice for the agent; none when every draft passed. */
  notice?: string;
}

/** What App `id`'s `draft` fails its check with, if it does. */
const failedIn = async (
  env: Env,
  id: AppId,
  draft: Awaited<ReturnType<typeof draftOf>>
): Promise<DraftTurnCheck[]> => {
  if (!changesAnything(draft)) {
    return [];
  }
  const check = await checkedDraft(env, id, draft.revision);
  if (check.passed) {
    return [];
  }
  const { diagnostics, ...counted } = writtenDiagnostics(check);
  return [
    {
      app: id,
      ...counted,
      diagnostics: diagnostics.map(({ file, line, rule, severity }) => ({
        file,
        line,
        rule,
        severity,
      })),
      previewProblems: check.preview.problems.filter(
        ({ kind }) => kind !== "warning"
      ).length,
    },
  ];
};

/**
 * Checks the drafts the chat's agent wrote this turn (as the chat's work
 * names them: chat-work.ts) as the turn would answer (chat-harness.ts):
 * each as publishing checks it (`checkedDraft`: its gate's verdict, looked
 * up, with what its preview ran into), so the agent fixes what fails in
 * the same turn rather than when a builder publishes. Nothing when the turn wrote
 * none, its person may no longer build them, or they are where they were
 * at the check `checked` names: an answer that wrote nothing since its
 * last check ends the turn. The host's check of what the agent already
 * wrote, on its person's authority as read now: it changes nothing, and
 * fails nothing of the turn (a check that can't run is logged).
 */
export const turnCheck = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  /** The turn whose drafts it checks. */
  turnId: string,
  checked?: string
): Promise<TurnCheck | undefined> => {
  const chat = conversation(env, scope);
  let shown = false;
  try {
    const subjects = await chat.turnWorked(scope.personId, turnId);
    const written = subjects.flatMap(({ kind, id }) =>
      kind === "app" ? [id] : []
    );
    const person =
      written.length === 0 ? undefined : await memberOf(env, scope.personId);
    if (person === undefined) {
      return undefined;
    }
    const by = await buildingAs(env, scope, person);
    const buildable = await Promise.all(
      written.toSorted().map(async (named) => {
        try {
          const { id } = await appFor(env, by, named, "builder");
          return [{ id, draft: await draftOf(env, id) }];
        } catch (error) {
          // No longer theirs to build (removed, or their role gone): left
          // out, and the turn's other Apps checked.
          if (isExpectedError(error)) {
            return [];
          }
          throw error;
        }
      })
    );
    const drafts = buildable.flat();
    if (drafts.length === 0) {
      return undefined;
    }
    const at = JSON.stringify(
      drafts.map(({ id, draft }) => [id, draft.revision])
    );
    if (at === checked) {
      return undefined;
    }
    // The chat shows the check while it runs: the turn goes on past its
    // answer, and a question sent meanwhile joins it (chat-harness.ts
    // `queueQuestion`).
    shown = true;
    await chat.turnChecking(scope.personId, true);
    const found = await Promise.all(
      drafts.map(async ({ id, draft }) => {
        try {
          return await failedIn(env, id, draft);
        } catch (error) {
          // This check couldn't run: the agent is told of the others.
          log.warn("agent.draft_check_failed", {
            app: id,
            ...errorFields(error),
          });
          return [];
        }
      })
    );
    const failed = found.flat();
    return failed.length === 0
      ? { drafts: at }
      : { drafts: at, notice: `${turnCheckNote}\n${JSON.stringify(failed)}` };
  } catch (error) {
    // Refused (no longer a builder), or the drafts couldn't be read: the
    // turn answers as it is, and publishing checks again.
    log.warn("agent.turn_check_failed", errorFields(error));
    return undefined;
  } finally {
    if (shown) {
      await chat.turnChecking(scope.personId, false).catch((error: unknown) => {
        log.warn("agent.turn_check_unshown", errorFields(error));
      });
    }
  }
};

/** Most calls one `calls` takes. */
const maxCalls = 20;

/** Most of a `calls` list's calls under way at once. */
const callsAtOnce = 4;

/** One call of a `calls` list: its function's path and its input. */
interface ListedCall {
  method: string;
  args?: unknown;
}

/**
 * Where a call of a `calls` list may start its function, by its place in
 * the list (`turnOf`): a query once every mutation and action before it
 * has ended, beside other queries; a mutation or action once every call
 * before it has. So the calls change the store in the order they are
 * listed, and a query reads what each change before it made. A call that
 * ends before it starts its function (refused, or a draft that doesn't
 * seal) changes nothing, and holds up none after it (`ended`). Once a
 * call it waited for threw, a call starts no function (`function.cancelled`):
 * nothing listed after a failure changes the store.
 */
const callOrder = (count: number) => {
  const writes = Array.from({ length: count }, () =>
    Promise.withResolvers<boolean>()
  );
  /** Each call's end: whether it threw. */
  const ends = Array.from({ length: count }, () =>
    Promise.withResolvers<boolean>()
  );
  return {
    turnOf:
      (at: number) =>
      async (kind: "query" | "mutation" | "action"): Promise<void> => {
        const writing = kind !== "query";
        writes[at]?.resolve(writing);
        const threw = await Promise.all(
          writes
            .slice(0, at)
            .map(async (write, each) =>
              writing || (await write.promise)
                ? ((await ends[each]?.promise) ?? false)
                : false
            )
        );
        if (threw.includes(true)) {
          throw functionErrors.create("function.cancelled");
        }
      },
    ended: (at: number, threw: boolean): void => {
      writes[at]?.resolve(false);
      ends[at]?.resolve(threw);
    },
  };
};

/**
 * Why a `calls` list failed: the error of its first call that threw
 * (`failure`, at its place in the list), its code and details kept, its
 * message naming the call, and in `details` which call it was and the
 * answers of every call before it, which ran and whose changes stay.
 */
const failedList = (
  { at, error }: { at: number; error: unknown },
  method: string,
  answers: readonly DraftCall[]
): Error => {
  const coded = isExpectedError(error) ? error : undefined;
  return Object.assign(
    new Error(
      `Call ${at + 1} of the list (${method}) failed: ${messageOf(error)}`
    ),
    {
      code: coded?.code ?? "internal.unexpected",
      details: {
        ...coded?.details,
        call: at,
        method,
        answers: answers.slice(0, at),
      },
    }
  );
};

/** Building Apps, as a chat's code does it. */
export class BuildApi extends RunApi {
  /**
   * Admits a write of this run's, handed to what writes it so it runs
   * right before the write commits, after any slow preparation (fetching
   * packages, building, storing files): a run that ended or lost a
   * permission meanwhile writes nothing. The check each method makes
   * before it starts is the cheap early refusal.
   */
  readonly #admit = async (): Promise<void> => {
    await admitEffect(this.env, this.scope);
  };

  /**
   * Runs one build call as the chat's person, with the agent as the audit
   * log's actor for what it changes.
   */
  async #build<T>(
    method: string,
    run: (by: Acting) => Promise<T>,
    detail?: (result: T) => Record<string, AuditDetailValue>,
    /** The App it acts on, as the code named it. */
    app?: unknown,
    /** How an answer that is itself a failure ended (a function that threw). */
    ended?: PersonRead<T>["ended"]
  ): Promise<T> {
    const { env } = this;
    const { scope } = this;
    // The App, by the ID the code gave, as the chat's step names it
    // (`ChatToolEvent.target`): what shows that its examples were added.
    const target = appIdSchema.safeParse(app);
    return await asPerson(env, scope, {
      method,
      ...(target.success ? { target: { type: "app", id: target.data } } : {}),
      ...(ended === undefined ? {} : { ended }),
      read: async (person: Member) =>
        await run(await buildingAs(env, scope, person)),
      ...(detail === undefined ? {} : { detail }),
    });
  }

  /**
   * The App `app` names, which the person builds: never an archived one,
   * which is read-only until a builder restores it (apps/status.ts).
   */
  async #buildable(by: Acting, app: unknown): Promise<AppId> {
    const { id } = await this.#editable(by, app);
    await requireApproved(this.env, this.scope, id);
    return id;
  }

  /** The App `app` names, which the person builds and this turn may change. */
  async #editable(by: Acting, app: unknown): Promise<App> {
    const found = await editableApp(this.env, by, app);
    await requireTarget(this.env, this.scope, { kind: "app", id: found.id });
    return found;
  }

  /**
   * The App `app` names, which the person builds, to read: its draft's
   * files and its checks, an archived App's included.
   */
  async #readable(by: Acting, app: unknown): Promise<AppId> {
    const { id } = await appFor(this.env, by, app, "builder");
    return id;
  }

  /**
   * The blueprints the person may create an App from, newest first, as
   * people's own list has them.
   */
  async blueprints(): Promise<Blueprint[]> {
    return await this.#build(
      "build.blueprints",
      async (by) => await listBlueprints(this.env, by),
      (listed) => ({ blueprints: listed.length })
    );
  }

  /** The App's draft of `app`: all its files, and what it changed. */
  async files(app: unknown): Promise<AgentDraftFiles> {
    return await this.#build(
      "build.files",
      async (by) => {
        const id = await this.#readable(by, app);
        const draft = await draftOf(this.env, id);
        return {
          base: draft.base,
          revision: draft.revision,
          changed: Object.keys(draft.changes).toSorted(),
          files: Object.fromEntries(
            await filesOf(this.env, appKind, id, draft)
          ),
        };
      },
      (found) => ({
        app: typeof app === "string" ? app : null,
        base: found.base,
      })
    );
  }

  /**
   * One file of the App's draft of `app`, at `path`, read in the App's
   * object with no other content read (apps/drafts/store.ts `file`): its
   * content, null for none (with every path the draft has), whether the
   * draft changes it, and the revision it was read at.
   */
  async file(app: unknown, path: unknown): Promise<DraftFile> {
    return await this.#build(
      "build.file",
      async (by) => {
        const id = await this.#readable(by, app);
        // Any path, the generated ones too, which the draft has but never
        // takes from a writer.
        const at = appErrors.parse("app.invalid", filePathSchema, path);
        return await fileOfObject(await appDraftedAt(this.env, id), at);
      },
      (found) => ({
        app: typeof app === "string" ? app : null,
        found: found.content !== null,
      })
    );
  }

  /**
   * Writes `changes` (new content by path, or null to delete a file) into
   * the App's draft of `app`, refused as a whole as the changes of a
   * commit would be, or when it writes a file under `workflows/`, which
   * the agent never does (it may delete one). The version it is over,
   * what it changed and the revision it made. Only over `over`, the
   * revision of the draft its writer read (`files`, or its last write):
   * refused with `draft.conflict` if it moved since, so a write made from
   * what was read never lands over another's write, a discard or a
   * restore after the read.
   *
   * Answers with what its App's gate found of it (`#save`).
   */
  async write(
    app: unknown,
    changes: unknown,
    over: unknown
  ): Promise<DraftWrite> {
    return await this.#build(
      "build.write",
      async (by) => {
        const found = await this.#editable(by, app);
        const expected = appErrors.parse("app.invalid", overSchema, over);
        const written = appErrors.parse(
          "app.invalid",
          fileChangesSchema,
          changes
        );
        refuseGeneratedFiles(Object.keys(written));
        return await asApproved(
          this.env,
          this.scope,
          { id: found.id, over: expected.revision },
          async () => {
            const draft = await draftOf(this.env, found.id);
            if (expected.revision !== draft.revision) {
              throw draftErrors.create("draft.conflict");
            }
            const files = await filesOf(this.env, appKind, found.id, draft);
            return await this.#save(by, found, draft, files, written);
          }
        );
      },
      (written) => ({
        app: typeof app === "string" ? app : null,
        files: written.changed.length,
        errors: written.errors,
      })
    );
  }

  /**
   * Changes the App's definition in its draft
   * (apps/definition.ts): applies `operation` to it, checked whole, and
   * writes it with the config and schema generated from it, only over
   * `over`, as `write` writes (`draft.conflict` if it moved since). Answers
   * the problem, saving nothing, for an operation the definition can't
   * take; otherwise what the change does to the App's records (`plan`)
   * and what its App's gate found of it, as `write` does.
   */
  async define(
    app: unknown,
    operation: unknown,
    over: unknown
  ): Promise<DraftDefineResult> {
    return await this.#build(
      "build.define",
      async (by): Promise<DraftDefineResult> => {
        const found = await this.#editable(by, app);
        const { revision } = appErrors.parse("app.invalid", overSchema, over);
        const defined = await asApproved(
          this.env,
          this.scope,
          { id: found.id, over: revision },
          async () =>
            await defineInDraft(
              this.env,
              by,
              found,
              operation,
              async (draft, files, changes, definition) =>
                await this.#save(by, found, draft, files, changes, definition),
              { revision, whole: false }
            )
        );
        return defined.ok
          ? { ok: true, plan: defined.plan, ...defined.saved }
          : defined;
      },
      (defined) => {
        // A refused edit never reached the save check. Its names may
        // contain private text, so record only the operation and count.
        const detail = operationDetail(operation);
        return {
          app: typeof app === "string" ? app : null,
          ...(defined.ok
            ? detail
            : { op: detail.op ?? null, changes: detail.changes ?? 1 }),
          ok: defined.ok,
        };
      }
    );
  }

  /**
   * Saves `changes` into the App's `draft` of `id`, whose files are
   * `files`, by `by`, the chat's person as the agent acts for them
   * (`buildingAs`), with its definition as `definition` if given, refused as a
   * whole as the changes of a commit would be, or when it writes a file
   * under `workflows/`, which the agent never does (it may delete one).
   * Answers with what the App's gate found of the revision it made, once
   * it built (apps/drafts/gate.ts): every finding, which the agent fixes next.
   */
  async #save(
    by: Acting,
    found: Pick<App, "id" | "name" | "currentVersion">,
    draft: DraftState,
    files: Map<string, string>,
    changes: Record<string, string | null>,
    definition?: AppDefinition
  ): Promise<DraftWrite> {
    const { env } = this;
    const { workspaceId, chatId, personId, runId, approved } = this.scope;
    const chat = conversation(env, { workspaceId, chatId });
    // The turn and code step that write it, from the run's own record:
    // never what the run's code says. The chat keeps the App as its work
    // as it answers (chat-work.ts).
    const run = await chat.codeRunOf(personId, runId, {
      kind: "app",
      id: found.id,
    });
    const { changed, revision, gate } = await saveDraftChanges(
      env,
      { by, chat: { workspaceId, chatId, ...run } },
      found,
      {
        draft,
        files,
        changes,
        ...(definition === undefined ? {} : { definition }),
      },
      this.#admit
    );
    // The chat's thread shows what it worked on, the write among it, and
    // an approved plan's next write goes over it: the write landed whether
    // or not that tells.
    await chat
      .draftWritten(
        personId,
        runId,
        { kind: "app", id: found.id },
        approved === undefined
          ? undefined
          : { approval: approved, over: draft.revision, revision }
      )
      .catch((error: unknown) => {
        log.warn("agent.draft_written_untold", errorFields(error));
      });
    return {
      base: draft.base,
      revision,
      changed,
      saved: Object.fromEntries(
        await Promise.all(
          Object.keys(changes).flatMap((path) => {
            const content = files.get(path);
            return content === undefined
              ? []
              : [(async () => [path, await sha256Hex(content)] as const)()];
          })
        )
      ),
      ...gateWritten(gate),
    };
  }

  /**
   * Checks the App's draft as publishing it does (`checkedDraft`): what
   * the turn's check found, with what the preview ran into as data, in the
   * call's own result. The call waits for a build under way.
   */
  async check(app: unknown): Promise<DraftCheck> {
    return await this.#build(
      "build.check",
      async (by) => {
        const id = await this.#readable(by, app);
        const draft = await draftOf(this.env, id);
        // Asked by the agent: an explicit ask.
        return await checkedDraft(this.env, id, draft.revision, true);
      },
      (checked) => ({
        app: typeof app === "string" ? app : null,
        passed: checked.passed,
      })
    );
  }

  /**
   * Asks for a permission for `app` (a connection, the platform's `brain`
   * or a workflow), as its builders do: it allows nothing until an admin
   * grants it.
   */
  async requestPermission(app: unknown, request: unknown): Promise<Permission> {
    return await this.#build(
      "build.requestPermission",
      async (by) => {
        const id = await this.#buildable(by, app);
        const subject = { type: "app", appId: id };
        await admitEffect(this.env, this.scope);
        return await requestPermission(
          this.env,
          by,
          typeof request === "object" && request !== null
            ? { ...request, subject }
            : request,
          {
            app: async (named, role) => await appFor(this.env, by, named, role),
            // An App's own request names no independent resource it may
            // not: the same registry decides as for a person.
            resource: async (ref, needed) => {
              await requireResourceRole(this.env, by, ref, needed);
            },
          },
          this.#admit
        );
      },
      (requested) => ({
        app: typeof app === "string" ? app : null,
        permission: requested.id,
      })
    );
  }

  /**
   * Resolves the npm packages `app` asks for (`intent`: its dependencies,
   * and why) into an exact graph from the npm
   * registry and proposes it as a request, which waits for the App's
   * builder to decide on a card in this chat (packages/resolve.ts). The
   * agent gets the request, and nothing to decide it with; no registry
   * credentials, package manager or shell are involved.
   */
  async resolveDependencies(
    app: unknown,
    intent: unknown
  ): Promise<ResolvedDependencyRequest> {
    return await this.#build(
      "build.resolveDependencies",
      async (by) => {
        const id = await this.#buildable(by, app);
        await admitEffect(this.env, this.scope);
        return await resolveDependencies(
          this.env,
          by,
          typeof intent === "object" && intent !== null
            ? { ...intent, app: id }
            : intent,
          this.#admit
        );
      },
      (request) => ({
        app: typeof app === "string" ? app : null,
        request: request.id,
      })
    );
  }

  /**
   * Calls the App's draft of `app` in its preview, as a page of the
   * draft would: its public function at path `method`, with `args` as its
   * input, run as the preview runs it (apps/drafts/runs.ts), as the person, on
   * the preview's test store and with no resources. How the draft's code failed, if it did,
   * comes back as data; anything else (no draft, a refusal) is thrown.
   * Every draft holds its definition's config and schema from its first
   * write (apps/apps.ts, `applyChanges`), so every draft previews.
   */
  async call(
    app: unknown,
    method: unknown,
    args?: unknown
  ): Promise<DraftCall> {
    return await this.#call(app, method, args);
  }

  /**
   * Makes several calls of the draft of `app` as `call` makes each
   * (`calls`: each one's `method` and `args`), each its own call, checked,
   * counted and audited as one, at most {@link callsAtOnce} under way at
   * once: queries side by side, and each mutation or action alone, after
   * every call listed before it and before any listed after it
   * (`callOrder`). Each call's answer, in the order listed; rejected as
   * the first call in that order that threw (`failedList`), after which
   * no call starts and none that waited on it runs its function. The
   * list is as its capability checked it: 1 to {@link maxCalls} calls,
   * each naming a function.
   */
  async calls(
    app: unknown,
    listed: readonly ListedCall[]
  ): Promise<DraftCall[]> {
    const order = callOrder(listed.length);
    const answers: DraftCall[] = [];
    const failures: { at: number; error: unknown }[] = [];
    let next = 0;
    const work = async (): Promise<void> => {
      while (failures.length === 0 && next < listed.length) {
        const at = next;
        next += 1;
        const { method, args } = listed[at] ?? {};
        let threw = true;
        try {
          // oxlint-disable-next-line no-await-in-loop -- each worker makes one call at a time
          answers[at] = await this.#call(app, method, args, order.turnOf(at));
          threw = false;
        } catch (error) {
          failures.push({ at, error });
        } finally {
          order.ended(at, threw);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(callsAtOnce, listed.length) }, work)
    );
    const [first] = failures.toSorted((a, b) => a.at - b.at);
    if (first !== undefined) {
      throw failedList(first, listed[first.at]?.method ?? "", answers);
    }
    return answers;
  }

  /**
   * `call`, its function started once `turn` lets it, given the function's
   * kind (`calls`, `callOrder`).
   */
  async #call(
    app: unknown,
    method: unknown,
    args: unknown,
    turn?: (kind: "query" | "mutation" | "action") => Promise<void>
  ): Promise<DraftCall> {
    return await this.#build(
      "build.call",
      async (by): Promise<DraftCall> => {
        const id = await this.#buildable(by, app);
        if (typeof method !== "string") {
          throw appErrors.create("app.invalid", {
            issues: ["A function's path and its input, as plain data."],
          });
        }
        // Counted as the person's request, as each of a page's calls is
        // (chats-rpc.ts), before anything of the draft is read: a loop of
        // the agent's spends their budget too, a refused call included.
        // `args` is plain JSON data, parsed from the text the code sent
        // (codemode/sandbox-host.ts `boundedExchange`); its text is bounded as every call's
        // request is, as the preview reads it (`readFunctionRequest`).
        await countedRequest(this.env, by, id);
        let run: DraftRun;
        // The run its answer came from, once loaded: a refusal of it too.
        let loaded: DraftRun | undefined;
        let kind: "query" | "mutation" | "action";
        try {
          // What the preview shows, as a builder's call runs it: the agent's
          // own calls never count as a viewer having the preview open
          // (apps/drafts/preview-reports.ts).
          run = await draftRunOf(this.env, by, id, { origin: "agent" });
          loaded = run;
          const fn = Object.hasOwn(run.release.app.functions, method)
            ? run.release.app.functions[method]
            : undefined;
          if (fn === undefined || fn.visibility !== "public") {
            throw functionErrors.create("function.not_found");
          }
          ({ kind } = fn);
        } catch (error) {
          // The draft's to fix, as data: a path that names none of its
          // public functions, or code that doesn't seal (doesn't build
          // or inspect). Anything else (no draft, a refusal) is thrown.
          const failed = draftCallFailure(error);
          if (failed === undefined) {
            throw error;
          }
          return answeredBy(loaded, failed);
        }
        await turn?.(kind);
        // Even a query can put its arguments in the shared preview log.
        await this.#admit();
        // What the draft's code threw, for the agent's own call: as data
        // in its tool's result, never in any page's answer.
        let thrown: string | undefined;
        const answer = await callDraft(
          this.env,
          by,
          run,
          JSON.stringify({
            reference: { name: method, kind },
            args: args ?? {},
          }),
          {
            deadline: Date.now() + platformLimits.serverInvocationWallMs,
            origin: "agent",
            thrown: (message) => {
              thrown = message;
            },
          }
        );
        return answeredBy(run, functionCall(answer, thrown));
      },
      (called) => ({
        app: typeof app === "string" ? app : null,
        method: called.ok && typeof method === "string" ? method : null,
        ok: called.ok,
      }),
      app,
      // A function that failed in the preview failed, as the chat's step says.
      (called) =>
        called.ok ? undefined : { outcome: "failed", reason: called.code }
    );
  }
}

/** One build's findings, as the model reads them. */
const diagnostics = arr(
  obj({
    file: nullable(str()),
    line: nullable(int()),
    column: opt(int()),
    rule: opt(
      str({
        description:
          "A TypeScript code (TS2322), a lint rule (no-debugger), a class check (design/no-restyle) or a compiler stage.",
      })
    ),
    severity: oneOf(["error", "warning"]),
    message: str(),
    fix: opt(
      str({
        description: "A change that would fix it, when the check suggests one.",
      })
    ),
  })
);

/** One build's result: `none` when there's nothing of its kind. */
const build = obj({
  status: oneOf(["ok", "failed", "none", "error"]),
  diagnostics: arr(
    obj({
      file: nullable(str()),
      line: nullable(int()),
      column: opt(int()),
      rule: opt(str()),
      category: oneOf(diagnosticCategories, {
        description: "What kind of finding it is.",
      }),
      severity: oneOf(["error", "warning"]),
      message: str(),
      fix: opt(str()),
    })
  ),
  error: opt(
    str({
      description:
        "Why it couldn't run or finish, with `error`: check again, and tell the person if it still can't. With `standIn`, why the pages were checked only in part.",
    })
  ),
  standIn: opt(
    lit(true, {
      description:
        "Pages checked without the references the server code generates, as it doesn't register: never passes; fix the server code and write again.",
    })
  ),
});

/** What a platform release changed in the kit since the App last built. */
const kitChanges = opt(
  str({
    description:
      "With `refused`, after a platform release changed the App kit or the page SDK since the App last built: what changed, newest first, each with the code to change (before → after), at most the newest 10, saying how many older were left out. Read it when a finding names something the App imports from them.",
  })
);

/** What a write of a draft answers, besides what a definition change adds. */
const savedProperties = {
  base: nullable(int()),
  changed: arr(str()),
  errors: int(),
  warnings: int(),
  diagnostics,
  leftOut: int({ description: "Diagnostics past the first 50." }),
  kitChanges,
};

/** The SHA-256 of each file a write wrote. */
const savedHashes = map(str(), {
  description:
    "The SHA-256 of each file it wrote, as saved (fixed and formatted).",
});

/** What a write of the draft's files answers, as `writeFile` and `editFile` answer it. */
const writtenProperties = {
  ...savedProperties,
  revision: int({
    description:
      "The draft's revision this write made: the next write's `revision`.",
  }),
  notChecked: obj({ pages: opt(str()), server: opt(str()), lint: opt(str()) }),
  outcome: oneOf(["passed", "refused", "unchecked", "superseded", "pending"]),
  supersededBy: opt(
    obj(
      { revision: int(), personId: nullable(str()) },
      {
        description: "With `superseded`: the newer revision, and who wrote it.",
      }
    )
  ),
};
export const writtenAnswer = obj(writtenProperties);

/** What a write of the draft's files answers, as `tools.buildWrite` answers it. */
const writeAnswer = obj({ ...writtenProperties, saved: savedHashes });

/** A call of the draft's preview, as it answered. */
const previewAnswer = union([
  obj({
    ok: lit(true),
    answer: unknown(),
    olderBuild: opt(lit(true)),
    testData: lit(true),
  }),
  obj({
    ok: lit(false),
    code: str(),
    message: str(),
    olderBuild: opt(lit(true)),
    testData: lit(true),
  }),
]);

/** A call of the draft's preview, as `tools.buildCall` and `tools.buildCalls` take it. */
const previewCall = {
  method: str({
    minLength: 1,
    maxLength: 512,
    description: "A public function's path, such as `notes.create`.",
  }),
  args: opt(unknown({ description: "Its input object." })),
};

/** What a definition change answers, as `changeDefinition` and its tools answer it. */
export const definitionAnswer = union([
  obj({ ok: lit(false), problem: str() }),
  obj({
    ok: lit(true),
    plan: obj({
      accepted: bool(),
      addedTables: arr(str()),
      renamedTables: arr(obj({ from: str(), to: str() })),
      renamedFields: arr(obj({ table: str(), from: str(), to: str() })),
      addedFields: arr(obj({ table: str(), field: str() })),
      widenedFields: arr(obj({ table: str(), field: str() })),
      checks: arr(
        obj({
          table: str(),
          field: str(),
          date: bool(),
          answer: unknown(),
          answered: bool(),
          absent: bool(),
          nulls: bool(),
        })
      ),
      keptTables: arr(str()),
      keptFields: arr(obj({ table: str(), field: str() })),
      accessChanges: arr(str()),
      sensitiveTables: arr(str()),
      refused: arr(obj({ table: str(), field: opt(str()), reason: str() })),
    }),
    ...writtenProperties,
    saved: savedHashes,
  }),
]);

/** Most lines `searchFiles` answers with. */
const maxMatches = 100;

/** Most characters of a matching line `searchFiles` answers with. */
const maxLineChars = 300;

/** Where a file is: the App, and its path in the App. */
export const fileKey = (app: string, path: string): string =>
  JSON.stringify([app, path]);

/** Most characters of an ID, a path or a name a tool takes. */
const maxNameChars = 512;

/** Most files one `writeFile` call writes. */
const maxFilesPerWrite = 50;

/**
 * Most UTF-8 bytes of a file `readFile` hands over at once: the room a
 * result has, less some for the note of where it was cut.
 */
const maxReadBytes = codeLimits.outputBytes - 1024;

const appParameter = str({
  minLength: 1,
  maxLength: maxNameChars,
  description: "The App's ID, as `tools.appsList` gives it.",
});

const pathParameter = str({
  minLength: 1,
  maxLength: maxNameChars,
  description: "The file's path in the App, such as `src/routes/index.tsx`.",
});

/** What the file tools say of what they answer with. */
const answersWithDiagnostics =
  "Answers with what fails in the whole App now (`errors`, and `diagnostics` by file: compile, types, lint and the React Compiler, all at once): fix the errors and write again, without asking the person about each. If the same error comes back three times, stop and tell the person in plain words what you're stuck on. Publishing refuses while any error remains.";

/** A type, as the definition tools take it. */
const typeParameter = str({
  minLength: 1,
  maxLength: 20_000,
  description:
    'The type as code writes it with `v`: `v.string().max(200)`, `v.enum(["open", "done"])`, `v.id("customers")`, `v.person().optional()`, `v.number().integer().default(0)`.',
});

/** A value records the App holds already take, as the definition tools take it. */
const answerParameter = opt(
  unknown({
    description:
      "The value records the table holds already take where they lack this field (JSON that fits its type): needed when a required field is added to, or narrowed on, a table that may hold records. It belongs to the version this draft becomes, used once as that version is published: a draft starts with none, and a plan check left unanswered asks for it again.",
  })
);

const modeParameter = union(
  [lit("owner"), lit("appMembers"), lit("appBuilders"), lit("none")],
  {
    description:
      "Who reaches the table's records: only their owner, the App's members, its builders, or nobody.",
  }
);

const ruleParameter = union([
  obj({ kind: lit("owner") }),
  obj({
    kind: union([lit("person"), lit("team")]),
    field: str({ minLength: 1, maxLength: 64 }),
  }),
  obj({
    kind: lit("role"),
    role: union([lit("builder"), lit("user")]),
  }),
]);

/** A table's access, as `addTable` and `setAccess` take it. */
const accessProperties = {
  read: modeParameter,
  write: modeParameter,
  rows: opt(
    obj(
      {
        read: opt(arr(ruleParameter, { minItems: 1, maxItems: 8 })),
        write: opt(arr(ruleParameter, { minItems: 1, maxItems: 8 })),
      },
      {
        description:
          'Row rules, which of its rows each caller reaches, with `read` or `write` access `appMembers` or `appBuilders`: `{ kind: "owner" }` (who inserted it), `{ kind: "person", field }` (a `v.person()` field names them), `{ kind: "team", field }` (a text field holds their team\'s ID), `{ kind: "role", role: "builder" }`.',
      }
    )
  ),
};

/** A table's name, as the definition tools take it. */
const tableParameter = str({
  minLength: 1,
  maxLength: 64,
  description: "The table, by its name.",
});

/** A field's name, as the definition tools take it. */
const fieldParameter = str({
  minLength: 1,
  maxLength: 64,
  description: "The field, by its name.",
});

/** Teach each builder the operations its code can actually call. */
export const brainGuide = (operations: readonly BrainOperation[]): string =>
  operations
    .map((name) => `\`${name}\` (${brainDefinitions[name].description})`)
    .join("\n  ");

/** A server function's path, as the definition tools take it. */
const functionParameter = (description: string) =>
  str({ minLength: 1, maxLength: 512, description });

/** The App's draft of `app`, as `tools.buildFiles` gives it. */
const draftFilesOf = async ({ env, scope }: CapabilityCall, app: string) =>
  await new BuildApi(env, scope).files(app);

/**
 * The file at `path` of the draft of `app`, read alone, or a refusal
 * saying what there is.
 */
const fileOf = async (
  { env, scope }: CapabilityCall,
  app: string,
  path: string
): Promise<{ content: string; revision: number }> => {
  const { content, revision, paths } = await new BuildApi(env, scope).file(
    app,
    path
  );
  if (content === null) {
    const there = paths ?? [];
    throw new Error(
      `No file ${path} in the App's draft. Its files: ${there.length === 0 ? "none yet" : there.join(", ")}.`
    );
  }
  return { content, revision };
};

/**
 * The lines `fromLine` to `toLine` of `content` (from 1, both included;
 * all of it without), as its own text, cut where it passes
 * {@link maxReadBytes}. A part of the file ends with a note, after a
 * blank line, of which lines it is and how to read on.
 */
export const fileLines = (
  content: string,
  fromLine = 1,
  toLine?: number
): string => {
  const lines = content.split("\n");
  const last = Math.min(toLine ?? lines.length, lines.length);
  const shown: string[] = [];
  let bytes = 0;
  for (let at = fromLine; at <= last; at += 1) {
    const line = lines[at - 1] ?? "";
    bytes += utf8Bytes(line) + 1;
    if (bytes > maxReadBytes && shown.length > 0) {
      break;
    }
    shown.push(line);
  }
  const end = fromLine + shown.length - 1;
  if (fromLine === 1 && end >= lines.length) {
    return shown.join("\n");
  }
  const more =
    end < lines.length
      ? ` Read on with fromLine: ${end + 1}.`
      : " That is the end of the file.";
  return `${shown.join("\n")}\n\n[Lines ${fromLine} to ${end} of ${lines.length}.${more}]`;
};

/** How many times `part` occurs in `text`. */
const occurrences = (text: string, part: string): number =>
  part === "" ? 0 : text.split(part).length - 1;

/**
 * The lines of `files` that contain `wanted` (in lower case), as
 * `path:line:text`, in the file or folder `path` (all of them without),
 * up to {@link maxMatches}, and how many more there were.
 */
const linesWith = (
  files: Record<string, string>,
  wanted: string,
  path: string | undefined
): { matches: string[]; leftOut?: number } => {
  const folder = path === undefined || path.endsWith("/") ? path : `${path}/`;
  const within = (file: string): boolean =>
    path === undefined || file === path || file.startsWith(folder ?? "");
  const matches: string[] = [];
  let more = 0;
  const searched = Object.entries(files)
    .filter(([file]) => within(file))
    .toSorted(([a], [b]) => a.localeCompare(b));
  for (const [file, content] of searched) {
    for (const [index, line] of content.split("\n").entries()) {
      if (!line.toLowerCase().includes(wanted)) {
        continue;
      }
      if (matches.length < maxMatches) {
        matches.push(`${file}:${index + 1}:${line.slice(0, maxLineChars)}`);
      } else {
        more += 1;
      }
    }
  }
  return more === 0 ? { matches } : { matches, leftOut: more };
};

/**
 * What each definition tool takes besides the App, by its name, which is
 * the operation it makes (`changeDefinition`'s `op`), and what it says of
 * itself: a tool of its own each, and an item of `changeDefinition`'s.
 */
const definitionOperations = {
  addTable: {
    description: `Adds a table to the App's data model, with its fields (each a type by name) and its access (who reads and who writes its records; nobody until you say).`,
    parameters: {
      name: str({
        minLength: 1,
        maxLength: 64,
        description: "Its name: a letter, then letters, digits or _.",
      }),
      fields: opt({
        ...map(typeParameter),
        description: "Its fields: each one's type, by its name.",
      }),
      access: opt(obj(accessProperties)),
    },
  },
  addField: {
    description: `Adds a field to a table.`,
    parameters: {
      table: tableParameter,
      name: str({ minLength: 1, maxLength: 64 }),
      type: typeParameter,
      answer: answerParameter,
    },
  },
  changeField: {
    description: `Changes a field's type. Widening it (a higher max, a value more, optional) keeps every record as it is; narrowing it checks every record as the version is published.`,
    parameters: {
      table: tableParameter,
      field: fieldParameter,
      type: typeParameter,
      answer: answerParameter,
    },
  },
  renameField: {
    description: `Renames a field: it keeps its ID, so its indexes, row rules and the values the App's records hold follow it, those moving to the new name as the version is published.`,
    parameters: {
      table: tableParameter,
      field: str({
        minLength: 1,
        maxLength: 64,
        description: "The field, by its name now.",
      }),
      name: str({
        minLength: 1,
        maxLength: 64,
        description: "Its new name.",
      }),
    },
  },
  renameTable: {
    description: `Renames a table: it keeps its ID, so its records, indexes, row rules and every field that refers to it (\`v.id\`) follow it, the table taking the new name as the version is published. Change the code that names it (\`ctx.db.query("…")\`) to the new name.`,
    parameters: {
      table: tableParameter,
      name: str({
        minLength: 1,
        maxLength: 64,
        description: "Its new name.",
      }),
    },
  },
  setAccess: {
    description: `Sets who reaches a table's records: its \`read\` and \`write\` access, and its row rules. The store enforces them on every read and write, whichever server function reads or writes. \`sensitive\` keeps the table's values out of its change history and records every read of it in the audit log.`,
    parameters: {
      table: tableParameter,
      access: obj(accessProperties, {}),
      sensitive: opt(bool()),
    },
  },
  addIndex: {
    description: `Adds an index a query orders and pages a table by (\`.withIndex(name)\`): its fields in order, scalar ones or \`_createdAt\`/\`_updatedAt\`.`,
    parameters: {
      table: tableParameter,
      name: str({
        minLength: 1,
        maxLength: 64,
        description: "Its name, which `.withIndex(name)` reads.",
      }),
      fields: arr(str({ minLength: 1, maxLength: 64 }), {
        minItems: 1,
        maxItems: 8,
      }),
    },
  },
  addSearchIndex: {
    description: `Adds the table's one full-text search index, over its text fields (\`ctx.db.search(table, text)\`). It has no name: a table has one.`,
    parameters: {
      table: tableParameter,
      fields: arr(str({ minLength: 1, maxLength: 64 }), {
        minItems: 1,
        maxItems: 8,
      }),
    },
  },
  addBinding: {
    description: `Adds something the App reaches outside itself, written as code declares it: \`binding.model({ maxOutputTokens: 2000 })\`, \`binding.connector("mail", { contract: "microsoft-365.users.messages@1", actions: ["list"] })\`, \`binding.workflow("triage", { args: v.object({...}), returns: v.object({...}) })\`, \`binding.brain({...})\`, \`binding.files({ operations: [...] })\`, \`binding.links({ origins: [...] })\`, or \`people\` (reading the organization's people). Every server function may then use it, as its kind allows (\`ctx.connections.<alias>\`, \`ctx.ai\`, \`ctx.workflows.<alias>\`). It grants nothing: an admin binds or grants each.`,
    parameters: {
      binding: str({ minLength: 1, maxLength: 20_000 }),
    },
  },
  bindWorkflow: {
    description: `Binds workflow \`workflow\` under the App's workflow binding \`alias\` (added first with \`addBinding\`), with this draft: declares the events its pages and mutations send, the listen tasks waiting on them and the decisions people answer, as the workflow's live version has them, so \`workflows.<alias>\` in \`@server/_generated/api\` names them, and binds the workflow once the App version this draft becomes is published, in the same step. Its starts run the workflow's live version, so bind only what the person asked for. Bind it again to declare what a new version of the workflow added. \`events\`, \`listens\` and \`decisions\`, each optional, declare only those of the live version by name (a listen task only with its declared events): leave out what the App no longer uses, so the workflow can drop it once this is published.`,
    parameters: {
      alias: str({ minLength: 1, maxLength: 64 }),
      workflow: str({ minLength: 1, maxLength: 256 }),
      events: opt(arr(str({ minLength: 1 }))),
      listens: opt(arr(str({ minLength: 1 }))),
      decisions: opt(arr(str({ minLength: 1 }))),
    },
  },
  moveField: {
    description: `Moves a field to its place among its table's fields (\`to\`, from 0): the order the schema and the App's Data view list them in. Nothing a record holds changes.`,
    parameters: {
      table: tableParameter,
      field: fieldParameter,
      to: int({ minimum: 0 }),
    },
  },
  renameFunction: {
    description: `Renames a query or mutation, keeping its stable ID, so the workflows calling it keep calling it under its new name. Each one the code exports gets an ID as it is committed, and one gone loses it: code alone can't tell a rename from a function removed and another added, so say a rename with this, and move or rename the export in the code to the new path in the same turn.`,
    parameters: {
      from: functionParameter("Its path now."),
      to: functionParameter("Its new path."),
    },
  },
  removeTable: {
    description: `Removes a table from the App's data model. Its records stay in the App's store, never dropped, but no function reads them any more; a table another table links to (\`v.id\`) can't go until that link does.`,
    parameters: { table: tableParameter },
  },
  removeField: {
    description: `Removes a field from a table. Its values stay in the records, never dropped. Refused while an index, the search index or a row rule reads it: remove or change those first.`,
    parameters: {
      table: tableParameter,
      field: fieldParameter,
    },
  },
  removeIndex: {
    description: `Removes an index by its name.`,
    parameters: {
      table: tableParameter,
      name: str({ minLength: 1, maxLength: 64 }),
    },
  },
  removeSearchIndex: {
    description: `Removes the table's search index.`,
    parameters: { table: tableParameter },
  },
  removeBinding: {
    description: `Removes a binding the App declares, by its alias (\`people\` for reading the organization's people). Server code that still uses it stops building.`,
    parameters: {
      alias: str({ minLength: 1, maxLength: 64 }),
    },
  },
} satisfies Record<
  Exclude<(typeof definitionToolNames)[number], "changeDefinition">,
  { description: string; parameters: Properties }
>;

/** The definition tools' operations, by name, in the order they are offered. */
const definitionOperationNames = Object.keys(definitionOperations).filter(
  (op): op is keyof typeof definitionOperations =>
    Object.hasOwn(definitionOperations, op)
);

/**
 * Records what a write of `paths` of the draft of `app` saved there
 * (fixed and formatted), by the SHA-256 the write answered for each
 * (`saved`): the draft at the write's revision, so the next replace or
 * edit is checked against it without reading the draft again. Someone
 * else's write since is found then, as the file differs from it
 * (`requireAsKnown`). A path the write answered no hash for is known no
 * more, to be read again first.
 */
const knowSaved = (
  { known, know }: CapabilityTurn,
  app: string,
  paths: readonly string[],
  saved: Readonly<Record<string, string>> | undefined
): void => {
  for (const path of paths) {
    const hash = saved?.[path];
    if (hash === undefined) {
      known.delete(fileKey(app, path));
    } else {
      known.set(fileKey(app, path), hash);
      know?.(path, hash);
    }
  }
};

/**
 * Refuses a replace or an edit of `paths` of the draft of `app`, whose
 * files are `held` now, where the draft holds one otherwise than this
 * chat last read or wrote it: someone else changed it since, and writing
 * over it would lose their change. A file this chat never knew, or the
 * draft doesn't hold, is the caller's to decide.
 */
const requireAsKnown = async (
  known: ReadonlyMap<string, string>,
  app: string,
  held: Readonly<Record<string, string>>,
  paths: readonly string[]
): Promise<void> => {
  const moved: string[] = [];
  for (const path of paths) {
    const content = held[path];
    const knew = known.get(fileKey(app, path));
    if (
      content !== undefined &&
      knew !== undefined &&
      // oxlint-disable-next-line no-await-in-loop -- one hash at a time
      (await sha256Hex(content)) !== knew
    ) {
      moved.push(path);
    }
  }
  if (moved.length > 0) {
    throw new Error(
      `${moved.join(", ")} changed in the draft since you last read it, by someone else: read it again with readFile, and write it over what it holds now.`
    );
  }
};

/**
 * Up to `maxDefinitionOperations` of the definition tools' changes, as
 * one change: `changeDefinition`'s and `tools.buildDefine`'s `changes`.
 */
const definitionChanges = arr(
  union(
    definitionOperationNames.map((op) =>
      obj({ op: lit(op), ...definitionOperations[op].parameters })
    )
  ),
  { minItems: 1, maxItems: maxDefinitionOperations }
);

/** The files the App's definition generates (`definitionSources`). */
const definitionPaths: readonly string[] = Object.values(generatedFiles);

/**
 * The definition change `operation` of `app`, as the model's definition
 * tools and `changeDefinition` make it: over the draft as it is now,
 * refused as `editFile` refuses an edit where the draft holds a file the
 * definition generates otherwise than this chat last knew it
 * (`requireAsKnown`), so it never lands over another's change of the
 * definition it hasn't seen. A chat that never knew them defines on the
 * draft as it is, as `writeFile` replaces a file it never knew; what it
 * saved, it knows after.
 */
const defineAsKnown = async (
  call: CapabilityCall,
  turn: CapabilityTurn,
  app: string,
  operation: unknown
): Promise<DraftDefineResult> => {
  const draft = await draftFilesOf(call, app);
  await requireAsKnown(turn.known, app, draft.files, definitionPaths);
  const defined = await new BuildApi(call.env, call.scope).define(
    app,
    operation,
    { revision: draft.revision }
  );
  if (defined.ok) {
    knowSaved(turn, app, definitionPaths, defined.saved);
  }
  return defined;
};

/**
 * The build API's capabilities over a draft's files and its definition,
 * the ones the agent uses most: offered to the model as tools of their
 * own too (`direct`).
 */
export const buildFileCapabilities: readonly Capability[] = [
  defineCapability({
    name: "readFile",
    reads: true,
    callers: ["model"],
    executionMode: "parallel",
    description:
      "Reads one file of an App's draft, as the draft has it now: its text as it is, or the lines `fromLine` to `toLine` (from 1). A long file is cut, and then ends with a note of the lines shown and where to read on.",
    parameters: obj({
      app: appParameter,
      path: pathParameter,
      fromLine: opt(int({ minimum: 1 })),
      toLine: opt(int({ minimum: 1 })),
    }),
    returns: str(),
    run: async (call, { app, path, fromLine, toLine }, { known, know }) => {
      const { content } = await fileOf(call, app, path);
      const hash = await sha256Hex(content);
      known.set(fileKey(app, path), hash);
      know?.(path, hash);
      return fileLines(content, fromLine, toLine);
    },
  }),
  defineCapability({
    name: "writeFile",
    callers: ["model"],
    description: `Writes whole files into an App's draft, creating or replacing each: \`files\` by path, up to ${maxFilesPerWrite} in one call, which saves them together. Work in small calls: a few short files, or one long one, first as a short version that works and then extended with \`editFile\`. A call past your output limit saves nothing. A file the draft changed already is replaced only once you read it with readFile in this chat. ${answersWithDiagnostics}`,
    parameters: obj({
      app: appParameter,
      files: {
        ...map(str()),
        minProperties: 1,
        maxProperties: maxFilesPerWrite,
        description: "Each file's whole text, by its path in the App.",
      },
    }),
    returns: writtenAnswer,
    run: async (call, { app, files }, turn) => {
      // Whole files, created or replaced as given, over the draft as it is
      // now. A file the draft changes is replaced only once this chat has
      // read or written it, as editFile asks, and one it knows only while
      // the draft still holds it as it knew it: the shared draft may hold
      // another builder's change to it, which a blind replace would lose.
      // One as the version the draft is over has it loses nothing: that
      // version keeps it. Nor does one the draft deleted, which there is
      // nothing of to read.
      const draft = await draftFilesOf(call, app);
      const paths = Object.keys(files);
      const unread = paths.filter(
        (path) =>
          draft.changed.includes(path) &&
          Object.hasOwn(draft.files, path) &&
          !turn.known.has(fileKey(app, path))
      );
      if (unread.length > 0) {
        throw new Error(
          `Read ${unread.join(", ")} with readFile before you replace it: the draft changed it already, and you haven't read it in this chat.`
        );
      }
      await requireAsKnown(turn.known, app, draft.files, paths);
      const { saved, ...written } = await new BuildApi(
        call.env,
        call.scope
      ).write(app, files, { revision: draft.revision });
      knowSaved(turn, app, paths, saved);
      return written;
    },
  }),
  defineCapability({
    name: "editFile",
    callers: ["model"],
    description: `Replaces \`oldText\`, which must occur exactly once in the file, with \`newText\`, in an App's draft. Read the file with \`readFile\` first: a file you haven't read or written in this chat is refused. For several edits, make several calls. Answers as \`writeFile\` does.`,
    parameters: obj({
      app: appParameter,
      path: pathParameter,
      oldText: str({
        minLength: 1,
        description: "The exact text to replace, as the file has it.",
      }),
      newText: str({
        description: "The text to put in its place.",
      }),
    }),
    returns: writtenAnswer,
    run: async (call, { app, path, oldText, newText }, turn) => {
      if (!turn.known.has(fileKey(app, path))) {
        throw new Error(
          `Read ${path} with readFile before you edit it: you haven't read it in this chat.`
        );
      }
      const { content, revision } = await fileOf(call, app, path);
      await requireAsKnown(turn.known, app, { [path]: content }, [path]);
      const found = occurrences(content, oldText);
      if (found !== 1) {
        throw new Error(
          found === 0
            ? `oldText isn't in ${path}: read it again, and copy the text exactly.`
            : `oldText occurs ${found} times in ${path}: give more of the text around it, so it occurs once.`
        );
      }
      turn.guard();
      // Only over the revision just read: another's write, a discard or a
      // restore since refuses the edit rather than writing the old file
      // over it.
      const { saved, ...written } = await new BuildApi(
        call.env,
        call.scope
      ).write(
        app,
        { [path]: content.replace(oldText, () => newText) },
        { revision }
      );
      knowSaved(turn, app, [path], saved);
      return written;
    },
  }),
  ...definitionOperationNames.map((op) =>
    defineCapability({
      name: op,
      callers: ["model"],
      description: definitionOperations[op].description,
      parameters: obj({
        app: appParameter,
        ...definitionOperations[op].parameters,
      }),
      returns: definitionAnswer,
      run: async (call, { app, ...input }, turn) =>
        await defineAsKnown(call, turn, app, { op, ...input }),
    })
  ),
  defineCapability({
    name: "changeDefinition",
    callers: ["model"],
    description: `Makes up to ${maxDefinitionOperations} of the definition tools' changes as one change of the App's definition: \`changes\`, each a tool's input without \`app\`, with \`op\` the tool's name (\`{ op: "addField", table: "notes", name: "due", type: "v.timestamp().optional()" }\`). Each is checked as its own tool checks it, in order, each on the definition the ones before it left, and they are saved together, or none of them when any is refused. Answers as the tools do, for all of them at once: \`ok: false\` with the \`problem\` saves nothing; otherwise the \`plan\` of what it does to the App's records, and what its pages compile to now. For a new App's tables, fields, indexes, access and bindings in one call.`,
    parameters: obj({ app: appParameter, changes: definitionChanges }),
    returns: definitionAnswer,
    run: async (call, { app, changes }, turn) =>
      await defineAsKnown(call, turn, app, changes),
  }),
  defineCapability({
    name: "searchFiles",
    reads: true,
    callers: ["model"],
    executionMode: "parallel",
    description: `Finds the lines of an App's draft that contain \`text\` (ignoring case), as \`path:line:text\`, up to ${maxMatches}: \`leftOut\` says how many more there are. With \`path\`, only that file, or the files under that folder (\`server\`).`,
    parameters: obj({
      app: appParameter,
      text: str({
        minLength: 1,
        maxLength: 200,
        description: "The text to find.",
      }),
      path: opt(
        str({
          minLength: 1,
          maxLength: maxNameChars,
          description: "A file or folder to search in.",
        })
      ),
    }),
    returns: obj({ matches: arr(str()), leftOut: opt(int()) }),
    run: async (call, { app, text, path }) => {
      const { files } = await draftFilesOf(call, app);
      return linesWith(files, text.toLowerCase(), path);
    },
  }),
];

/** `tools.build*`: building Apps, its draft's files and its definition. */
export const buildApi: AgentApi = {
  name: "build",
  summary:
    "Building Apps in their shared draft: write their files (each write answers with what its check found: what doesn't compile, types and lint; the preview is checked as you answer), change their definition, and ask for the permissions they need. Nothing goes live until a builder publishes the draft, and no permission holds until an admin grants it.",
  instructions: `Building Apps for the person: create one, or change one they build, in
the App's draft (the App's users never see it until a builder publishes it), which
every builder of the App and their agents share: a write over a
revision another moved past is refused (\`draft.conflict\`): read the
files again and write anew. Each
write answers with what its check found (what doesn't compile, types,
lint), and as you answer you are told what still fails, the preview's
problems too: fix it and write again.
If the same error comes back three times, stop and tell the person in
plain words what you're stuck on. Nothing here makes a change live: a
builder of the App does that in Grasp.

Pages are TanStack Router file routes in \`src/routes/\` (\`index.tsx\`
is \`/\`, \`tasks.$taskId.tsx\` is \`/tasks/$taskId\`), each
\`export const Route = createFileRoute("/tasks/$taskId")({ component })\`
and moving between them with TanStack's \`Link\` and \`useNavigate\`,
built on @grasp-os/app-kit: every component of the registry's default
style as its CLI installs them (\`@grasp-os/app-kit/components/button\`,
\`card\`, \`table\`, \`tabs\`, \`dialog\`, \`chart\`, \`toast\`, …),
used as their docs show them (charts import recharts' parts from
\`recharts\`; \`message\`, \`bubble\`, \`attachment\`, \`trace\` and
\`message-scroller\` for a conversation; \`code-block\` for code, whose
copy button copies on a click; \`questionnaire\`, whose
last step calls its \`onSubmit\` with the answers as \`FormData\`, as the
frame submits no form itself), with their variants and sizes: a kit
component takes layout classes alone, never a class of look or an inline
\`style\` (the check names the variant to use instead). Your own
elements and components, and a package's, take any Tailwind class, a
value of its own (\`w-[320px]\`) and an inline \`style\` for a value
only known at run time; an approved package's stylesheet, imported, gives
its classes too. There are no layout components:
lay a page out with Tailwind's layout classes on plain elements
(\`flex\`, \`grid\`, \`gap-4\`), its title an \`<h1>\`. Add no page-wide
Refresh button, at the top right or elsewhere: Grasp's bar around the App
reloads it, and live queries update by themselves.
- A list of records is a \`DataTable\` (\`@grasp-os/app-kit/components/data-table\`)
  over a query that takes \`pagination\` and answers pages: it reads them
  page by page and hands the query what the person searched, sorted and
  filtered, so the query does it over every record. Each cell shows and
  edits its field as the query's \`returns\` declares it (a moment as a
  date and time, money in its currency, a yes or no); \`day: true\` on a
  \`v.timestamp()\` column that holds days (as a \`DateField\` saves them).
  Columns are field names or \`{ field, label?, sortable?, filter?:
  { value: label }, day?, cell?, edit?: async (row, value) => mutation }\`.
  Text, enums, numbers, moments, days and booleans are editable in place;
  IDs (typed \`never\`), files, money, durations, lists and objects are
  read-only. \`bulkActions\` (rows with an \`_id\`) make rows selectable,
  \`rowActions\` give each row a menu, and a failed action or edit is
  shown. It shows its own empty, loading and failed states.
  \`<DataTable label="Tasks" query={api.tasks.list} args={({ search, sort, filters }) => ({ search, status: filters.status, titleOrder: sort?.field === "title" ? sort.direction : undefined })} columns={[{ field: "title", sortable: true, edit: async (task, title) => await rename({ id: task._id, title }) }, { field: "status", filter: { open: "Open", done: "Done" } }, { field: "due", day: true }]} search="Search tasks" rowActions={[{ label: "Open", onSelect: async (task) => await navigate({ to: "/tasks/$taskId", params: { taskId: task._id } }) }]} />\`
  (\`navigate\` is \`useNavigate()\` from \`@tanstack/react-router\`)
- A model's answer (an action's \`ctx.ai.generate\`) is \`<Markdown>\`
  (\`@grasp-os/app-kit/components/markdown\`) in a \`<Bubble variant="ghost">\`
  inside a \`Message\`, the person's words in a plain \`Bubble\`, as the
  registry's message-markdown example shows; text still growing takes
  \`isAnimating\` while it does. HTML in the text shows as text, a link as
  its words and address, and no image from another server loads.
- A kit component takes layout classes alone where a page calls it
  (margin, size, position, flex and grid placement, text alignment):
  never a class of look, not even where the registry's docs show one
  (\`<TableCell className="font-medium">\` is refused). Put the look on
  a plain element inside it (\`<TableCell><span className="font-medium">\`).
- A form is \`useForm\` (a mutation's or action's arguments, or a
  \`v.object\`) with the fields of \`@grasp-os/app-kit/form\`, one per kind of
  value; each takes \`form\`, \`name\` and \`label\`, and its choices,
  bounds and whether it is required come from the schema: \`TextField\`,
  \`TextareaField\` (text), \`SelectField\` (\`v.enum\`; \`options\` labels
  each value), \`MultiSelectField\` (\`v.array(v.enum(...))\`),
  \`NumberField\`, \`DateField\` (a day, \`v.timestamp()\`), \`DateTimeField\`
  (a moment), \`CheckboxField\` and \`SwitchField\` (\`v.boolean()\`),
  \`RelationField\` (\`v.id("table")\`: \`query\`, \`args={(search) => ({ search })}\`,
  \`optionLabel\`, and optionally \`lookup={{ query: api.people.get, args: (id) => ({ id }) }}\`,
  a query of one record that names the value it starts with, shown as
  its ID otherwise) and \`FileField\` (\`v.file()\`: \`resource\`, the App's
  files binding declaring \`upload\`, \`bindings.files\` from \`@server/_generated/api\`; the form doesn't submit while it
  uploads). Wrap the fields in \`Form\`, with \`FormError\` and
  \`SubmitButton\`: a page's frame submits no \`<form>\` itself.
- The data table's and the fields' own words follow the page's language
  (English, German, Dutch, Spanish, French); pass \`text\` to say them
  otherwise.
What the App is, its definition (its tables with their
fields, indexes, access and row rules, and its bindings: data Grasp
keeps with each version, no file), changes only through the definition tools
(\`changeDefinition\`, \`addTable\`, …; \`tools.buildDefine\` in code), which write \`grasp.config.ts\` and
\`server/schema.ts\` from it; \`tools.buildWrite\` and \`writeFile\` refuse both. What it does is its functions
(\`query\`, \`mutation\`, \`action\` and their
\`internal\` forms) exported from files under \`server/\`, Convex's way:
the file's path is the API (\`server/tasks.ts\`'s \`list\` is
\`api.tasks.list\`), and nothing lists them. They import their builders
from \`@server/_generated/server\`; pages call them through
\`@server/_generated/api\`, and take the tables' types with
\`import type { Doc, Id } from "@server/_generated/dataModel"\`.
Every function may use what the App's bindings declare, as its kind
allows (an action reaches connections, AI and the Brain; a mutation
stages workflow starts; a query only reads), and calls the App's other
functions by reference (\`ctx.runQuery(internal.tasks.count, {})\`):
there is no per-function \`uses\` or \`tables\`. What each caller
reads and writes is the tables' access and row rules.
An App holds no workflows,
and a write under \`workflows/\` is refused: for something that runs on
its own or takes steps, build an independent workflow with
\`workflowBuild*\`, add it to the App's bindings
(\`addBinding\`, \`binding.workflow("alias", { args, returns })\`,
started with \`ctx.workflows.alias.start(args)\`) and bind it in the
App's draft under that alias (\`bindWorkflow\`).

An action uses \`ctx.brain\`. Company-wide reads are available by default.
Use \`ctx.brain.recall({ question, budget: { tokens: 2000 } })\` and handle an empty
\`items\` list. Cite the source, version and position of passages you use.
A skill grants no access. Never claim access to someone's personal Brain.
  ${brainGuide(appBrainOperations)}
To write or include approved teams in recall, declare \`binding.brain({ operations: [...] })\`
and request permission. A declaration replaces default reads, so include every
operation the App uses. Only a person using the App's page can trigger a write.

Reading the App's data (\`ctx.db\` in queries and mutations) is bounded
by what one read examines (10,000 index entries, \`data.scan_limit\`
past them), not by what it answers: \`collect\` suits a list that stays
small, and a list that grows pages with \`.paginate(args.pagination)\`,
passed on as it came (pages: \`usePaginatedQuery\`), through any number
of records, ordered along an index (\`.withIndex(name)\`, then
\`.order("desc")\`). For a search box, declare
a search index (\`addSearchIndex\`, over \`["name", "notes"]\`) and read
\`ctx.db.search("customers", text)\`: best match first, \`.filter(...)\`
and \`.paginate(...)\` as a query; a search's cursor expires when the
record it ends at is gone or no longer matches (\`data.cursor_expired\`):
load it again from the first page then. For totals per status or month,
\`.group({ by: ["status"], sum: ["amount"], avg: ["amount"] })\`. To show a record's related records,
\`.with("customer")\` on a query or search loads what its \`v.id\` fields
name into \`_with.customer\`: the record, null, or \`{ _withheld: true }\`
when the person can't read that table. To say who sees and changes which
rows (a team's requests for that team, an assignee's for them), give the
table row rules (\`setAccess\`):
\`{ read: "appMembers", write: "appMembers", rows: { read: [{ kind: "owner" }, { kind: "person", field: "assignee" }, { kind: "team", field: "team" }, { kind: "role", role: "builder" }], write: [{ kind: "owner" }, { kind: "role", role: "builder" }] } }\`,
\`assignee\` a \`v.person()\` field and \`team\` a text field holding a
team's ID; rules need \`appMembers\` (or \`appBuilders\`) access.
A row reaches whoever any rule admits; a write changes only a row the
read and the write rules both admit the writer to (without write rules,
the read rules), and one that would move it out of them is refused
(\`data.write_denied\`). Give the App's test fixture's principals the
teams team rules read: \`{ "role": "user", "teams": ["sales"] }\`.

Every server function's \`await ctx.auth.getUser()\` is who calls, from
Grasp's sign-in, with no permission: \`{ id, name, email, roles }\`
(\`email\` null for someone who never signed in; \`roles\` their roles
in the App, \`["builder", "user"]\` for a builder, \`["user"]\` for
anyone else with a role). Decide who may see or do what with it, on the server
(\`user.id\` for "my requests", "assigned to me",
\`user.roles.includes("builder")\` for what only builders do; never a
read of a table only builders may read). Reading other members needs the App to
declare it (\`addBinding\` with \`people\`), which its reviewer sees;
only then \`ctx.people\` reads them: \`find(ids)\`,
\`search(query, { limit?, cursor? })\` (at least 2 letters or digits)
and \`team(teamId, { limit?, cursor? })\`, at most 100 a read, each
person \`{ id, name, email, teams }\`; a guest is refused it. Pages
get the same from \`@grasp-os/sdk/app/react\`: \`useUser()\` (undefined
while loading; for showing, never deciding) and \`usePeople()\` (the same
three reads). The top-level \`people\` path is the platform's: no
function registers there.

To tell people about something in the App (a request to approve, an
order shipped), an action or a mutation calls
\`ctx.notifyPeople(to, { title, body })\` (await sends one at a
time); a mutation's is sent once it commits: \`to\` is a person's or a team's ID. It reaches
their Grasp notifications, which open the App; only members who can open the App are told
(anyone else is skipped), at most 50 people a send and 200 notifications
an App an hour, a title of 120 characters and a body of 1000. A
mutation's \`await ctx.sendEvent(event, ...)\` is a workflow run's event, not
this. For the rest, read Grasp's
docs (\`searchDocs\`, \`readDocs\`).

A connection's declared actions are typed methods of its alias:
\`binding.connector("mail", { contract: "microsoft-365.users.messages@1", actions: ["list"] })\`
is called as \`await ctx.connections.mail.list({ ... })\` from an action
(a name with \`-\` in camel case: \`send-mail\` as \`sendMail\`).
There's no \`.call(name, args)\`.
Until the App is published, reads of mail and calendars (Google's and
Microsoft's) answer sample data: made-up messages and meetings around
today, of \`you@example.com\` whichever mailbox is asked for. They honour
the request, so a search, a page and an unknown ID behave as in the live
App. Never add sample data of your own to the App's code, nor look for
Grasp's. Read as the page opens, not only behind a button, so the person
sees the App work at once; and tell them it shows sample data, and that
their own shows once the App is published and its permissions approved.

Never write a URL, key or token into code: the App reaches other
systems only through its connections.`,
  capabilities: [
    ...buildFileCapabilities,
    defineCapability({
      name: "buildBlueprints",
      reads: true,
      callers: ["code"],
      description:
        "The blueprints an App may start from, newest first: `id` names each, which a plan's App part names (`blueprint`, `proposePlan`) when one fits. Build it makes the App from it.",
      parameters: obj({}),
      returns: arr(
        obj({
          id: str(),
          name: str(),
          description: str(),
          app: nullable(str({ description: "The App it was saved from." })),
          version: nullable(int({ description: "That App's version." })),
          markedBy: nullable(str()),
          markedAt: str(),
          permissions: arr(
            obj(
              {
                object: obj({
                  type: lit("platform"),
                  teams: opt(arr(str())),
                }),
                actions: arr(str()),
                binding: str(),
              },
              { description: "A permission an App from it declares." }
            )
          ),
        })
      ),
      run: async ({ env, scope }) =>
        await new BuildApi(env, scope).blueprints(),
    }),
    defineCapability({
      name: "buildFiles",
      reads: true,
      callers: ["code"],
      description:
        "The App's draft: every file as the draft has them, the version it is over (the App's latest when the draft began), its revision, and the paths it changed.",
      parameters: obj({ app: appParameter }),
      returns: obj({
        base: nullable(int()),
        revision: int(),
        changed: arr(str()),
        files: map(str()),
      }),
      run: async ({ env, scope }, { app }) =>
        await new BuildApi(env, scope).files(app),
    }),
    defineCapability({
      name: "buildWrite",
      callers: ["code"],
      description:
        "Writes files into the draft: new content by path, or null to delete one. Only over `revision`: the one you read with `tools.buildFiles`, or the one your last write answered. Refused with `draft.conflict` if the draft moved since (another builder or agent wrote it): read `tools.buildFiles` again, redo your change on what it has now, and write over its revision. TypeScript is saved fixed and formatted (oxfmt, and what Ultracite's rules fix themselves): read the file again before editing it by text. Answers once the App's check of the revision it made is done, with every finding of its pages (what doesn't parse or compile, types, the design system's checks, the React Compiler's refusals), its server code and Ultracite's lint, sorted by file, and `outcome`: `passed` (the preview shows it); `refused` (fix the errors and write again: the preview keeps its last build that passed until then); `unchecked` (a build couldn't run now, in `notChecked`); `superseded` (another builder or agent wrote a newer revision before it was checked, `supersededBy`: read `tools.buildFiles` again); or `pending` (still being checked: `tools.buildCheck` reads it). What the preview runs into is checked when you would answer: you are told what fails, to fix it then, and it is checked again once you have.",
      parameters: obj({
        app: appParameter,
        changes: map(nullable(str())),
        revision: int({ minimum: 0 }),
      }),
      returns: writeAnswer,
      run: async ({ env, scope }, { app, changes, revision }) =>
        await new BuildApi(env, scope).write(app, changes, { revision }),
    }),
    defineCapability({
      name: "buildDefine",
      callers: ["code"],
      description: `Changes the App's definition as \`changeDefinition\` does: \`changes\`, up to ${maxDefinitionOperations} of the definition tools' changes, each a tool's input without \`app\`, with \`op\` the tool's name, saved together or not at all. Only over \`revision\`: the one you read with \`tools.buildFiles\`, or the one your last write or definition change answered. Refused with \`draft.conflict\` if the draft moved since (another builder or agent wrote it, or changed its definition): read \`tools.buildFiles\` again, and change the definition over its revision. Answers as \`changeDefinition\` does, with the \`revision\` it made for the next call.`,
      parameters: obj({
        app: appParameter,
        changes: definitionChanges,
        revision: int({ minimum: 0 }),
      }),
      returns: definitionAnswer,
      run: async ({ env, scope }, { app, changes, revision }) =>
        await new BuildApi(env, scope).define(app, changes, { revision }),
    }),
    defineCapability({
      name: "buildCall",
      callers: ["code"],
      description:
        "Calls the draft as a page would, to see it run, in a preview that never touches the App's live data: `method` is a public function's path (`\"notes.create\"`) and `args` its input object. It runs on what the preview shows, sealed as a release: your newest change once it passed its check; until then the last build that did, and the answer says `olderBuild: true`, so it tells you nothing of your newest change: check and fix it first. On the App's preview's one store of test data, which its builders share and which keeps what calls write across your writes until a builder resets it. A connection's reads of mail and calendars (Google's and Microsoft's) answer sample data Grasp made up, never anyone's own. So every answer says `testData: true`: its mail and calendars, and what was saved from them, are made up, whichever call reads it back, and no evidence of a real mail, meeting or customer: never tell the person you checked theirs. The rest of an answer may be real: who is signed in, the colleagues the App declares, and what its builders typed in the preview. A call that sends or changes something outside the App fails with `app.preview_side_effect`, and one with no sample data (any other connection, the Brain, a model) with `app.preview_no_sample`: the preview's limits, which no setting or permission lifts; what it wrote with `console`, in the next `tools.buildCheck`'s `preview.logs`. A failure the draft's to fix comes back as `ok: false`: a path that names none of its functions, code that doesn't seal (`message` names why: each diagnostic as `file:line: message`, or what its registration threw), or a function's own failure as the preview answered it (a contract it broke, say); anything else (no draft, a refusal of the call) is thrown.",
      parameters: obj({ app: appParameter, ...previewCall }),
      returns: previewAnswer,
      run: async ({ env, scope }, { app, method, args }) =>
        await new BuildApi(env, scope).call(app, method, args),
    }),
    defineCapability({
      name: "buildCalls",
      callers: ["code"],
      description: `Makes up to ${maxCalls} \`tools.buildCall\`s in one go, each as \`tools.buildCall\` makes it: queries side by side, at most ${callsAtOnce} under way, and each mutation or action only after every call listed before it, and before any listed after it, so the store changes in the order listed and a query reads what came before it. Each call's answer, in the order listed; rejected as the first call in that order that threw: its \`code\`, a \`message\` that names the call, and \`details\` with \`call\` (its place in the list, from 0), \`method\` and \`answers\` (those of the calls before it, whose changes stay). Use it to try several functions, or to add example records, at once.`,
      parameters: obj({
        app: appParameter,
        calls: arr(obj(previewCall), { minItems: 1, maxItems: maxCalls }),
      }),
      returns: arr(previewAnswer),
      run: async ({ env, scope }, { app, calls }) =>
        await new BuildApi(env, scope).calls(app, calls),
    }),
    defineCapability({
      name: "buildCheck",
      callers: ["code"],
      description:
        "Checks the draft as publishing it does, and waits for it: its builds (types and lint included) and what its pages ran into so far in the App's preview (runtime errors), which its builders share. The check of your turn tells you how many problems the preview ran into: read them here, as data. A preview problem fails it but a `warning` (React's development warnings, or a call that needed what a preview can't reach); `preview.seen` is false when nobody has the preview open, so its pages weren't run: say so, or `tools.buildCall` the server yourself. A preview reaches nothing outside it: its mail and calendars (Google's and Microsoft's) are sample data, as the Draft | Live switch over it says, and so is what its records and log lines hold of them (`preview.testData`), though who is signed in, the colleagues the App declares and what its builders typed there are real; what sends or changes something and a page's workflow run reject with `app.preview_side_effect`, and what has no sample data (any other connection, the Brain, a model) with `app.preview_no_sample`. Neither is a missing permission or a mistake in your code: never tell the person to change a setting for it. Handle it as a failed call, as a page must live, so the rest of the page still works, and say that the person's own data shows once the App is live. You never publish: once it passes, tell the person their draft is ready, and a builder of the App publishes it in Grasp.",
      parameters: obj({ app: appParameter }),
      returns: obj({
        passed: bool(),
        pages: build,
        server: build,
        lint: build,
        kitChanges,
        preview: obj({
          testData: lit(true),
          problems: arr(
            obj({
              source: oneOf(["page", "server"]),
              at: str(),
              kind: str(),
              message: str(),
              stack: opt(str()),
            })
          ),
          seen: bool(),
          logs: arr(
            obj({
              at: str(),
              level: str(),
              message: str(),
              method: nullable(str()),
            }),
            {
              description:
                "The newest lines the draft's server code wrote with `console` there, your `tools.buildCall`s included: at most 20 and 4,000 characters together. They fail nothing.",
            }
          ),
          logsLeftOut: int(),
        }),
      }),
      run: async ({ env, scope }, { app }) =>
        await new BuildApi(env, scope).check(app),
    }),
    defineCapability({
      name: "buildRequestPermission",
      callers: ["code"],
      description: `Requests access for the App. Set \`binding\` to its declared alias. An admin must approve it.
Company-wide Brain reads need no declaration or request. For a declared Brain binding,
request \`{ type: "platform" }\` with actions \`["brain"]\`. For team recall add \`teams\` with
team IDs. The caller must belong to those teams. Only people in all of them can use the App.
An App that reads the Brain cannot be shared with guests. App memory writes require
every table to be readable by every App user and all sources to be company-wide.
Only that App's entity reads can retrieve what it remembers.`,
      parameters: obj({
        app: appParameter,
        request: obj({
          object: union([
            obj({
              type: lit("connection"),
              connectionId: str(),
              resource: opt(str()),
            }),
            obj({ type: lit("platform"), teams: opt(arr(str())) }),
            obj({ type: lit("workflow"), workflowId: str() }),
          ]),
          actions: arr(str()),
          binding: str(),
        }),
      }),
      returns: obj({ id: str(), status: str() }),
      run: async ({ env, scope }, { app, request }) => {
        const { id, status } = await new BuildApi(env, scope).requestPermission(
          app,
          request
        );
        return { id, status };
      },
    }),
    defineCapability({
      name: "buildResolveDependencies",
      callers: ["code"],
      description:
        "Asks for the App's npm packages: resolved into one exact graph from the npm registry and proposed as one request, which the App's builder approves or denies on a card in this chat. You can't approve it, and nothing may use the packages until they do; once approved, the App's Pages and server functions import them by name, or any subpath of them (`date-fns/format`), from your next write, with no new request. Ask for what you need: packages add up, and what is approved stays until you take it out with `remove`, which the builder approves the same way. A request still waiting is replaced by your next one. Known malware is refused; lookalike names and advisories are shown to the builder.\n\nPages run sandboxed, at the App's own address: no network but the App's own functions (nothing from the internet, not even a package's own extra files such as its `.wasm` or worker file), no `eval` or `new Function`, no threads or `SharedArrayBuffer`, no popups. Browser storage, printing and `location.hash` work, downloads don't; what a Page stores stays in that browser for that person, and is forgotten when they sign out. HTML written from strings works, except markup naming an `iframe`, `object`, `embed`, `link`, `meta` or `base`; a package's own Trusted Types policy is refused. Workers start only from `blob:` addresses; WebAssembly compiles only from bytes the code already holds. Use inline SVG icons, not `<use>` sprites: a click on a `<use>` does nothing in a Page, in a label or button too. Don't ask for packages that fetch in the browser (map tiles, Mapbox, Google Maps, Firebase, analytics, CDN fonts), load their own `.wasm` or worker file (sql.js, onnxruntime-web), or compile code from strings (ajv without standalone code, template compilers). Charts: the kit's recharts first.",
      parameters: obj({
        app: appParameter,
        purpose: str({
          minLength: 1,
          description: "Why the App needs them, for the builder deciding.",
        }),
        dependencies: arr(obj({ name: str(), range: str() }), {
          description:
            "The packages to add: each name and its version range on the npm registry, one pair each; none when only removing.",
        }),
        remove: opt(
          arr(str(), {
            description:
              "Approved packages to take out, by name, once nothing imports them.",
          })
        ),
      }),
      returns: obj({
        id: str(),
        status: oneOf(["pending", "approved", "denied", "revoked"]),
        graphHash: str(),
        lock: obj(
          { direct: map(str()) },
          {
            description:
              "The exact version each dependency resolved to, by name, among the rest of the lock.",
          }
        ),
        peerNotes: opt(
          arr(
            union([
              obj({
                kind: lit("kit"),
                package: str(),
                peer: str(),
                range: str(),
                provided: str(),
              }),
              obj({
                kind: lit("lowered"),
                package: str(),
                requested: str(),
                newest: str(),
                resolved: str(),
                requiredBy: arr(obj({ package: str(), range: str() })),
              }),
            ]),
            {
              description:
                "Present when a package's peer range excludes a kit-provided version, or when a direct request was lowered below the newest version its own range allows.",
            }
          )
        ),
      }),
      run: async ({ env, scope }, { app, ...intent }) => {
        const { id, status, graphHash, lock, peerNotes } = await new BuildApi(
          env,
          scope
        ).resolveDependencies(app, intent);
        return {
          id,
          status,
          graphHash,
          lock: { direct: lock.direct },
          ...(peerNotes === undefined ? {} : { peerNotes }),
        };
      },
    }),
  ],
};
