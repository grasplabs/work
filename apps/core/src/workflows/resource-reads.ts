import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { isExpectedError } from "@grasp-os/shared/errors";
import {
  chatIdSchema,
  permissionIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { CodeSubject, WorkContext } from "@grasp-os/shared/permissions";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { runOfStepKey } from "@grasp-os/shared/workflows";
import { drizzle } from "drizzle-orm/d1";

import {
  readableWorkflows,
  mayReadWorkflowData,
  workflowBrainTeamsOf,
} from "../app-provenance.ts";
import type { AppSources } from "../app-provenance.ts";
import { readableMemoriesAs, readableVersionsAs } from "../brain-next.ts";
import type { PinnedVersionRef } from "../brain-next.ts";
import {
  runChatSources,
  runStateWriters,
  workflowResourceRuns,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { brainReadsFit, readableSources } from "../history-access.ts";
import { authorize } from "../permissions.ts";
import {
  brainDefaultId,
  runAuthority,
  runContext,
} from "./resource-authority.ts";
import type { CallingRun } from "./resource-authority.ts";
import {
  erasedChatPin,
  evidenceOfRuns,
  memoryEvidenceOfRuns,
  stateWritersOfRuns,
} from "./run-evidence.ts";
import { snapshotsOf } from "./state-snapshots.ts";

// What a run read, checked before anything of the run leaves it: the
// Brain's versions its recalls pinned (run-evidence.ts) and what the chat
// that started it had read (GRA-1093).

/**
 * `brain.revoked` for a refusal (any expected error: a grant, a member or
 * a read refused), or `error` as it is. A stored row the Brain refuses as
 * no request it takes (`brain.request_invalid`) stops the run as itself:
 * nothing was revoked.
 */
const revokedOr = (error: unknown): unknown =>
  isExpectedError(error) &&
  brainSourceErrors.codeOf(error) !== "brain.request_invalid"
    ? workflowResourceErrors.create("brain.revoked")
    : error;

/** A run whose evidence is checked: its ID, its workflow and its person. */
type EvidenceRun = Pick<CallingRun, "runId" | "workflowId" | "principal">;

/**
 * What a check of runs found: those refused, and those whose check failed
 * otherwise, each with why.
 */
interface Checked {
  readonly refused: Set<string>;
  readonly failed: Map<string, unknown>;
}

/**
 * Records `error`, thrown checking runs `runIds` together, against each of
 * them: a refusal (`revokedOr`) refuses them; anything else fails their
 * check, as `revokedOr` has it, and theirs alone.
 */
const settled = (
  checked: Checked,
  runIds: readonly string[],
  error: unknown
): void => {
  const mapped = revokedOr(error);
  for (const runId of runIds) {
    if (workflowResourceErrors.codeOf(mapped) === "brain.revoked") {
      checked.refused.add(runId);
    } else if (!checked.failed.has(runId)) {
      checked.failed.set(runId, mapped);
    }
  }
};

/** `items` grouped by `key`, each group in the order its items came. */
const groupedBy = <T>(
  items: readonly T[],
  key: (item: T) => string
): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  }
  return groups;
};

/**
 * What runs read, as their evidence keeps it: the pins of the chats that
 * started them (`runChatSources`), the versions their recalls were handed,
 * the memories their entity reads rested on (run-evidence.ts), and the
 * runs whose kept state they started from.
 */
export interface EvidenceRead {
  readonly pins: readonly (typeof runChatSources.$inferSelect)[];
  readonly versions: Awaited<ReturnType<typeof evidenceOfRuns>>;
  readonly memories: Awaited<ReturnType<typeof memoryEvidenceOfRuns>>;
  /**
   * The runs whose keys each started from (`runStateWriters`), whose own
   * evidence the read holds too.
   */
  readonly writers: Awaited<ReturnType<typeof stateWritersOfRuns>>;
}

/** What runs `runIds` read, as their evidence keeps it: a read of each kind. */
const evidenceReadOf = async (
  env: Env,
  runIds: readonly string[]
): Promise<EvidenceRead> => {
  const [pins, versions, memories] = await Promise.all([
    drizzle(env.DB)
      .select()
      .from(runChatSources)
      .where(inList(runChatSources.runId, runIds)),
    evidenceOfRuns(env, runIds),
    memoryEvidenceOfRuns(env, runIds),
  ]);
  return { pins, versions, memories, writers: [] };
};

/** Of `read`, what runs `runIds` read alone. */
const readOf = (
  read: EvidenceRead,
  runIds: readonly string[]
): EvidenceRead => {
  const ids = new Set(runIds);
  return {
    pins: read.pins.filter(({ runId }) => ids.has(runId)),
    versions: read.versions.filter(({ runId }) => ids.has(runId)),
    memories: read.memories.filter(({ runId }) => ids.has(runId)),
    writers: read.writers.filter(({ runId }) => ids.has(runId)),
  };
};

/**
 * A chat's person may still read a source now restricted to a team.
 * The workflow must enforce that team too. Check each start's own pins:
 * an earlier start in the same chat needn't have read the same sources.
 * Only look up workflow grants for reads that need a narrower audience.
 */
const chatAudienceChecked = async (
  env: Env,
  rows: EvidenceRead["pins"],
  runs: ReadonlyMap<string, EvidenceRun>,
  checked: Checked
): Promise<void> => {
  const restricted: {
    runId: string;
    workflowId: string;
    personId: string;
    sources: string[];
  }[] = [];
  await Promise.all(
    [...Map.groupBy(rows, (row) => row.runId)].map(async ([runId, pins]) => {
      const run = runs.get(runId);
      const [first] = pins;
      if (
        !run ||
        !first ||
        checked.refused.has(runId) ||
        checked.failed.has(runId)
      ) {
        return;
      }
      const { personId } = first;
      const sources = pins.map(({ sourceId }) => sourceId);
      try {
        if (!(await brainReadsFit(env, personId, sources))) {
          restricted.push({
            runId,
            workflowId: run.workflowId,
            personId,
            sources,
          });
        }
      } catch (error) {
        settled(checked, [runId], error);
      }
    })
  );
  if (restricted.length === 0) {
    return;
  }
  const teams = workflowBrainTeamsOf(
    env,
    restricted.map((run) => run.workflowId)
  );
  await Promise.all(
    restricted.map(async ({ runId, workflowId, personId, sources }) => {
      try {
        const byWorkflow = await teams;
        const audience = byWorkflow.get(workflowId) ?? [];
        if (
          audience.length === 0 ||
          !(await brainReadsFit(env, personId, sources, audience))
        ) {
          checked.refused.add(runId);
        }
      } catch (error) {
        settled(checked, [runId], error);
      }
    })
  );
};

/**
 * Of `runs`, those the chat whose agent had one started may no longer
 * read, for its person, something it had read then (GRA-1093,
 * workflow-starts.ts): as the chat's own history check decides it
 * (`readableSources`), under the chat's agent and person as they are
 * now: one check per chat, however many runs it started. A run whose chat's
 * person was erased (`erasedChatPin`) may read none of it, ever, unasked.
 */
const chatPinsChecked = async (
  env: Env,
  allRows: EvidenceRead["pins"],
  runs: ReadonlyMap<string, EvidenceRun>,
  checked: Checked
): Promise<void> => {
  const erased = new Set(
    allRows
      .filter(({ sourceId }) => sourceId === erasedChatPin.sourceId)
      .map(({ runId }) => runId)
  );
  for (const runId of erased) {
    checked.refused.add(runId);
  }
  const rows = allRows.filter(({ runId }) => !erased.has(runId));
  // Each run's pins are its one chat's: its first row names it.
  const chatOf = new Map<string, string>();
  for (const row of rows) {
    if (!chatOf.has(row.runId)) {
      chatOf.set(
        row.runId,
        JSON.stringify([row.workspaceId, row.chatId, row.agentId, row.personId])
      );
    }
  }
  const byChat = groupedBy(rows, (row) => chatOf.get(row.runId) ?? "");
  await Promise.all(
    [...byChat.values()].map(async (pins) => {
      const [first] = pins;
      if (first === undefined) {
        return;
      }
      try {
        const { readable } = await readableSources(
          env,
          {
            workspaceId: workspaceIdSchema.parse(first.workspaceId),
            chatId: chatIdSchema.parse(first.chatId),
            agentId: first.agentId,
            personId: first.personId,
          },
          [...new Set(pins.map(({ sourceId }) => sourceId))]
        );
        for (const { runId, sourceId } of pins) {
          if (!readable.has(sourceId)) {
            checked.refused.add(runId);
          }
        }
      } catch (error) {
        settled(
          checked,
          pins.map(({ runId }) => runId),
          error
        );
      }
    })
  );
  await chatAudienceChecked(env, rows, runs, checked);
};

/** A version of a source, as one key. */
const versionKey = (
  producer: string,
  sourceId: string,
  version: number
): string => JSON.stringify([producer, sourceId, version]);

/**
 * Of `runs`, those that may no longer read what they read (the header),
 * and those whose check failed otherwise: checked together, so a list of
 * them costs one read of each kind of evidence, a check per chat, one per
 * permission of a workflow and person, and two of the Brain per person,
 * however many runs and decisions it holds. A failure counts against the
 * runs of the check it came from alone. A read of the evidence that fails
 * throws. Without `grants`, what they read alone, not the grants it came
 * through (`copiesEvidence`). Given `read`, what they read as a caller
 * read it, never read again (`EvidenceRead`).
 */
const ownEvidenceChecked = async (
  env: Env,
  runs: readonly EvidenceRun[],
  grants: boolean,
  read?: EvidenceRead
): Promise<Checked> => {
  const byId = new Map(runs.map((run) => [run.runId, run]));
  const ids = [...byId.keys()];
  const checked: Checked = { refused: new Set(), failed: new Map() };
  if (ids.length === 0) {
    return checked;
  }
  const evidence =
    read === undefined ? await evidenceReadOf(env, ids) : readOf(read, ids);
  const { versions: rows, memories: memoryRows } = evidence;
  await chatPinsChecked(env, evidence.pins, byId, checked);
  // Each permission its recalls came through still the run's, active, now
  // (`authorize`): decided by the run's workflow and person, once each.
  // None for what it read by default (`brainDefaultId`), with no grant to
  // revoke: it is checked below as every read is.
  const granted = groupedBy(
    (grants ? [...rows, ...memoryRows] : []).flatMap(
      ({ runId, permissionId }) => {
        const run = byId.get(runId);
        return run === undefined || permissionId === brainDefaultId
          ? []
          : [{ run, permissionId }];
      }
    ),
    ({ run, permissionId }) =>
      JSON.stringify([run.workflowId, run.principal, permissionId])
  );
  await Promise.all(
    [...granted.values()].map(async (holders) => {
      const [first] = holders;
      if (first === undefined) {
        return;
      }
      try {
        await authorize(
          env,
          runAuthority(first.run),
          { type: "platform" },
          "brain",
          permissionIdSchema.parse(first.permissionId),
          runContext(first.run)
        );
      } catch (error) {
        settled(
          checked,
          holders.map(({ run }) => run.runId),
          error
        );
      }
    })
  );
  // What they read, as their recalls and entity reads read it: the company
  // alone (`company`), as each run's person reads as the company. A
  // version erased or narrowed away from the company is no longer
  // readable; nor is a memory a person's erasure took, its writer retired
  // or took back (a share), or resting on a source erased or narrowed, as
  // a chat's history decides it (history-access.ts): someone who takes a
  // memory back wants others to stop getting it (GRA-1985). One a newer
  // memory ended stays. Paged by the Brain's check, 500 a call.
  const principalOf = (runId: string): string =>
    byId.get(runId)?.principal ?? "";
  const versionsBy = groupedBy(rows, ({ runId }) => principalOf(runId));
  const memoriesBy = groupedBy(memoryRows, ({ runId }) => principalOf(runId));
  await Promise.all(
    [...new Set([...versionsBy.keys(), ...memoriesBy.keys()])].map(
      async (principal) => {
        const versionRows = versionsBy.get(principal) ?? [];
        const memoryRowsOf = memoriesBy.get(principal) ?? [];
        // SAFETY: core wrote each row from a pack's own item or a skill it
        // handed the run (`skillVersionRefOf`); checked again, strictly, by
        // `readableVersionsAs`, which refuses a producer it doesn't know,
        // and the runs with it.
        const versions = [
          ...new Map(
            versionRows.map(({ producer, sourceId, version }) => [
              versionKey(producer, sourceId, version),
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
              {
                source: { producer, id: sourceId },
                version,
              } as PinnedVersionRef,
            ])
          ).values(),
        ];
        const memories = [
          ...new Set(memoryRowsOf.map(({ memoryId }) => memoryId)),
        ];
        try {
          const [readableMemories, readable] = await Promise.all([
            readableMemoriesAs(
              env,
              principal,
              memories.map((memory) => ({ store: "shared" as const, memory })),
              { reach: "company" }
            ),
            readableVersionsAs(env, principal, versions, { reach: "company" }),
          ]);
          const keptMemories = new Set(
            readableMemories.map(({ memory }) => memory)
          );
          const kept = new Set(
            readable.map(({ source, version }) =>
              versionKey(source.producer, source.id, version)
            )
          );
          for (const { runId, memoryId } of memoryRowsOf) {
            if (!keptMemories.has(memoryId)) {
              checked.refused.add(runId);
            }
          }
          for (const { runId, producer, sourceId, version } of versionRows) {
            if (!kept.has(versionKey(producer, sourceId, version))) {
              checked.refused.add(runId);
            }
          }
        } catch (error) {
          settled(
            checked,
            [...versionRows, ...memoryRowsOf].map(({ runId }) => runId),
            error
          );
        }
      }
    )
  );
  return checked;
};

/**
 * `ownEvidenceChecked` for `runs`, and for the runs whose keys of their
 * workflow's state each started from (`stateWritersOfRuns`, GRA-1996):
 * a copy a run carries from that state follows what its writer read, so
 * a writer refused refuses the run, and a writer's check failing fails
 * the run's. Each writer's own evidence alone (one hop: not the runs
 * whose keys it started from), read as copies are (`copiesEvidence`): as
 * the run's person reads the company, never the writer's grants. Its
 * writers are read in one statement, their evidence in one read for all
 * (the same rows whoever reads them), and checked together for each of
 * the runs' persons. Given `read`, the writers and their evidence as it
 * holds them (`EvidenceRead`).
 */
const evidenceChecked = async (
  env: Env,
  runs: readonly EvidenceRun[],
  grants: boolean,
  read?: EvidenceRead
): Promise<Checked> => {
  const ids = runs.map(({ runId }) => runId);
  const [checked, writers] = await Promise.all([
    ownEvidenceChecked(env, runs, grants, read),
    read === undefined
      ? stateWritersOfRuns(env, ids)
      : readOf(read, ids).writers,
  ]);
  const byId = new Map(runs.map((run) => [run.runId, run]));
  const pairsOfRuns = writers.flatMap((pair) => {
    const run = byId.get(pair.runId);
    return run === undefined ? [] : [{ ...pair, run }];
  });
  if (pairsOfRuns.length === 0) {
    return checked;
  }
  let writersRead: EvidenceRead;
  try {
    writersRead =
      read ??
      (await evidenceReadOf(env, [
        ...new Set(pairsOfRuns.map(({ writerRunId }) => writerRunId)),
      ]));
  } catch (error) {
    settled(
      checked,
      pairsOfRuns.map(({ runId }) => runId),
      error
    );
    return checked;
  }
  const byPerson = groupedBy(pairsOfRuns, ({ run }) => run.principal);
  await Promise.all(
    [...byPerson.values()].map(async (pairs) => {
      let ofWriters: Checked;
      try {
        ofWriters = await ownEvidenceChecked(
          env,
          pairs.map(({ writerRunId, run }) => ({
            runId: writerRunId,
            workflowId: run.workflowId,
            principal: run.principal,
          })),
          false,
          writersRead
        );
      } catch (error) {
        settled(
          checked,
          pairs.map(({ runId }) => runId),
          error
        );
        return;
      }
      for (const { runId, writerRunId } of pairs) {
        const failure = ofWriters.failed.get(writerRunId);
        if (ofWriters.refused.has(writerRunId)) {
          checked.refused.add(runId);
        } else if (failure !== undefined && !checked.failed.has(runId)) {
          checked.failed.set(runId, failure);
        }
      }
    })
  );
  return checked;
};

/**
 * `requireResourceRunEvidenceReadable` for `run`'s own evidence alone: a
 * refusal as `brain.revoked`, before any other failure, which throws as
 * it is.
 */
export const requireOwnEvidenceReadable = async (
  env: Env,
  run: EvidenceRun
): Promise<void> => {
  const { refused, failed } = await evidenceChecked(env, [run], true);
  if (refused.has(run.runId)) {
    throw workflowResourceErrors.create("brain.revoked");
  }
  if (failed.has(run.runId)) {
    throw failed.get(run.runId);
  }
};

/**
 * Refuses anything leaving a run of a JSON workflow (GRA-299) that recalled
 * what it may no longer read, as `brain.revoked`: each permission its
 * recalls came through still the run's, active, now (`authorize`), and
 * each version they handed it still one the whole company may read
 * (`readableVersionsAs`, as `company`, as its recalls read): not erased,
 * nor its readers narrowed away from the company; and each memory its
 * entity reads rested on still one the company may read
 * (`readableMemoriesAs`): not taken by a person's erasure, retired, or
 * resting on a source erased or narrowed (GRA-1985). A test run recalls
 * nothing; what it holds of the Brain is the kept state it started from,
 * held to what its writers read before what it returned is shown
 * (candidate-runs.ts `candidateRunFor`). Asked before a model, connection,
 * App or files-write call, a decision, its output, and before a step's
 * state is written (workflow-state.ts checks sources in its write); its files are listed
 * and downloaded only while it holds (run-file-downloads.ts), and what its
 * decisions ask is shown only while it holds (decisions.ts, GRA-1988).
 *
 * What a running run shows needs no check: its details (`resourceRunFor`)
 * hold its output or failure only once it ended, which this checks first,
 * and an App's workflow queries answer run metadata alone
 * (workflow-reference-queries.ts), a failure as a platform code.
 *
 * It checks, then the caller acts: a revoke, erase or purge landing in
 * between lets that one call through. Every later one is refused, and the
 * run with it.
 */
export const requireResourceRunEvidenceReadable = async (
  env: Env,
  run: CallingRun
): Promise<void> => {
  // A run can wait while its person loses access. Check again before
  // releasing data to a different connector, a model or another App.
  if (
    !run.fixture &&
    run.candidate === undefined &&
    !(await mayReadWorkflowData(env, run.workflowId, run.principal))
  ) {
    throw workflowResourceErrors.create("workflow.call_denied");
  }
  await requireOwnEvidenceReadable(env, run);
};

/** Lost source access is final. A failed check can be tried again. */
export const isEvidenceRefusal = (error: unknown): boolean => {
  const code = workflowResourceErrors.codeOf(error);
  return code === "brain.revoked" || code === "workflow.call_denied";
};

/**
 * The same check for a run that ended, before what it returned or why it
 * failed is shown to anyone (resource-runs.ts `resultOf`, and a test
 * run's: candidate-runs.ts `candidateRunFor`): its record
 * holds what it recalled, so once the company may no longer read that,
 * the record is withheld as `brain.revoked`, its status and times shown.
 */
export const requireEndedRunEvidenceReadable = async (
  env: Env,
  run: Pick<CallingRun, "runId" | "workflowId" | "principal">
): Promise<void> => {
  await requireOwnEvidenceReadable(env, run);
};

/**
 * Of `runs`, each with the state it froze as it started (`stateHash`,
 * null: none), those without the runs that set its keys recorded
 * (`runStateWriters`), for a reader of what it returned or why it failed:
 * two statements however many.
 * An invariant, not a path for older rows: every key names the run that
 * set it (workflow-state.ts), the batch that admits a start or a test run
 * records each of them (workflow-starts.ts `writersAdmitted`), and they
 * stay while its details do. A run that froze a key with none recorded
 * can't be held to what its writers read, ever, so what it returned is
 * withheld as refused, and logged (GRA-1996). So is one whose snapshot
 * isn't stored. One whose stored snapshot can't be read is neither: its
 * check failed (`failed`), that run's alone.
 */
const writersUnrecorded = async (
  env: Env,
  runs: readonly { runId: string; stateHash: string | null }[]
): Promise<{ unrecorded: Set<string>; failed: Map<string, unknown> }> => {
  const froze = runs.flatMap(({ runId, stateHash }) =>
    stateHash === null ? [] : [{ runId, stateHash }]
  );
  const unrecorded = new Set<string>();
  const failed = new Map<string, unknown>();
  if (froze.length === 0) {
    return { unrecorded, failed };
  }
  const [snapshots, writers] = await Promise.all([
    snapshotsOf(env, [...new Set(froze.map(({ stateHash }) => stateHash))]),
    drizzle(env.DB)
      .selectDistinct({ runId: runStateWriters.runId })
      .from(runStateWriters)
      .where(
        inList(
          runStateWriters.runId,
          froze.map(({ runId }) => runId)
        )
      ),
  ]);
  const recorded = new Set(writers.map(({ runId }) => runId));
  for (const { runId, stateHash } of froze) {
    const snapshot = snapshots.get(stateHash);
    if (snapshot?.status === "rejected") {
      failed.set(runId, snapshot.reason);
    } else if (
      (snapshot === undefined || Object.keys(snapshot.value).length > 0) &&
      !recorded.has(runId)
    ) {
      log.error("workflow.run_writers_unrecorded", { runId });
      unrecorded.add(runId);
    }
  }
  return { unrecorded, failed };
};

/**
 * Whether run `run` may still read what it read
 * (`requireEndedRunEvidenceReadable`): false once refused as
 * `brain.revoked`, for a reader that leaves what it holds out (its files,
 * listed or downloaded). Any other failure throws.
 */
export const runEvidenceHolds = async (
  env: Env,
  run: Pick<CallingRun, "runId" | "workflowId" | "principal">
): Promise<boolean> => {
  try {
    await requireEndedRunEvidenceReadable(env, run);
    return true;
  } catch (error) {
    if (workflowResourceErrors.codeOf(error) !== "brain.revoked") {
      throw error;
    }
    return false;
  }
};

/**
 * Whether what ended run `run`, which froze as it started the state
 * `stateHash` names, returned or why it failed is withheld as
 * `brain.revoked`: the runs that set that state weren't recorded
 * (`writersUnrecorded`), or it may no longer read what it read
 * (`runEvidenceHolds`), its writers' evidence included. For the readers of
 * a run's and a test run's result (resource-runs.ts `resultOf`,
 * candidate-runs.ts `candidateRunFor`). Any other failure throws.
 */
export const endedRunResultWithheld = async (
  env: Env,
  run: Pick<CallingRun, "runId" | "workflowId" | "principal">,
  stateHash: string | null
): Promise<boolean> => {
  const { unrecorded, failed } = await writersUnrecorded(env, [
    { runId: run.runId, stateHash },
  ]);
  if (failed.has(run.runId)) {
    throw failed.get(run.runId);
  }
  return unrecorded.has(run.runId) || !(await runEvidenceHolds(env, run));
};

/**
 * `endedRunResultWithheld` for each of `runs` at once, by run ID: whether
 * what it returned or why it failed is withheld, or why its check failed,
 * which a later check may settle. Their evidence is checked together; a
 * run whose check failed there is checked again alone, so another run's
 * failure in the same check (one bad row of the same person or chat)
 * never counts against it, and its own failure is its alone. A check
 * that fails whole, the evidence not read at all, throws.
 */
export const endedRunsResultWithheld = async (
  env: Env,
  runs: readonly (EvidenceRun & { stateHash: string | null })[]
): Promise<Map<string, PromiseSettledResult<boolean>>> => {
  const { unrecorded, failed } = await writersUnrecorded(env, runs);
  /** Whether each of `some` is withheld, each failed one checked again alone if `again`. */
  const withheld = async (
    some: readonly EvidenceRun[],
    again: boolean
  ): Promise<[string, PromiseSettledResult<boolean>][]> => {
    const checked = await evidenceChecked(env, some, true);
    const each = await Promise.all(
      some.map(
        async (run): Promise<[string, PromiseSettledResult<boolean>][]> => {
          if (checked.refused.has(run.runId)) {
            return [[run.runId, { status: "fulfilled", value: true }]];
          }
          if (!checked.failed.has(run.runId)) {
            return [[run.runId, { status: "fulfilled", value: false }]];
          }
          if (!again) {
            return [
              [
                run.runId,
                { status: "rejected", reason: checked.failed.get(run.runId) },
              ],
            ];
          }
          try {
            return await withheld([run], false);
          } catch (error) {
            return [[run.runId, { status: "rejected", reason: error }]];
          }
        }
      )
    );
    return each.flat();
  };
  const rest = runs.filter(
    ({ runId }) => !unrecorded.has(runId) && !failed.has(runId)
  );
  const states = new Map(
    rest.length === 0 ? [] : await withheld(rest, rest.length > 1)
  );
  for (const { runId } of runs) {
    if (unrecorded.has(runId)) {
      states.set(runId, { status: "fulfilled", value: true });
    } else if (failed.has(runId)) {
      states.set(runId, { status: "rejected", reason: failed.get(runId) });
    }
  }
  return states;
};

/**
 * What checking a run's evidence came to for a reader: it holds; it was
 * refused (`brain.revoked`: the run may no longer read what it read); or
 * it couldn't be checked (the check failed otherwise: a database or the
 * Brain away, a stored row it can't read), which a later check may
 * settle.
 */
export type EvidenceState = "holds" | "refused" | "unchecked";

/** Logs that run `runId`'s evidence couldn't be checked, and says so. */
const unchecked = (runId: string, error: unknown): EvidenceState => {
  log.error("workflow.run_evidence_unchecked", {
    runId,
    ...errorFields(error),
  });
  return "unchecked";
};

/**
 * How the evidence of each of `runs` stands (`EvidenceState`), by run ID,
 * checked together (`evidenceChecked`), for a reader that shows what each
 * holds only while it holds (what a run's decisions ask: decisions.ts). A
 * run whose check failed otherwise is checked again alone, so another
 * run's failure in the same check never counts against it; one whose own
 * check fails is unchecked, logged, and so is every run when the evidence
 * can't be read at all. Without `grants`, what they read alone, not the
 * grants it came through (`copiesEvidence`). Given `read`, every check,
 * a run's check alone included, holds to what it read (`EvidenceRead`).
 */
const checkedRunsEvidence = async (
  env: Env,
  runs: readonly EvidenceRun[],
  { grants = true, read }: { grants?: boolean; read?: EvidenceRead } = {}
): Promise<Map<string, EvidenceState>> => {
  const unique = [...new Map(runs.map((run) => [run.runId, run])).values()];
  /** How `some` stand, each failed one checked again alone if `again`. */
  const states = async (
    some: readonly EvidenceRun[],
    again: boolean
  ): Promise<[string, EvidenceState][]> => {
    let checked: Checked;
    try {
      checked = await evidenceChecked(env, some, grants, read);
    } catch (error) {
      return some.map(({ runId }) => [runId, unchecked(runId, error)]);
    }
    const each = await Promise.all(
      some.map(async (run): Promise<[string, EvidenceState][]> => {
        const failure = checked.failed.get(run.runId);
        if (checked.refused.has(run.runId)) {
          return [[run.runId, "refused"]];
        }
        if (failure === undefined) {
          return [[run.runId, "holds"]];
        }
        return again
          ? await states([run], false)
          : [[run.runId, unchecked(run.runId, failure)]];
      })
    );
    return each.flat();
  };
  return new Map(await states(unique, unique.length > 1));
};

/** Check the reader once before listing a workflow's files. Only the
 * runs' own evidence needs checking as we page past withheld files. */
export const workflowFileEvidence = async (
  env: Env,
  workflowId: string,
  reader: string
) => {
  try {
    if (!(await mayReadWorkflowData(env, workflowId, reader))) {
      return null;
    }
  } catch (error) {
    throw new Error("Could not verify workflow file access.", { cause: error });
  }
  return async (files: readonly { runId: string; principalId: string }[]) =>
    await checkedRunsEvidence(
      env,
      files.map(({ runId, principalId }) => ({
        runId,
        workflowId,
        principal: principalId,
      }))
    );
};

/** Check the viewer separately from the evidence kept for the runner.
 * Keep the checked sources so an approval can recheck their audiences
 * in its write without walking the graph again. */
export const runsEvidenceWithSources = async (
  env: Env,
  reader: string,
  runs: readonly EvidenceRun[]
): Promise<{
  states: Map<string, EvidenceState>;
  readable: Map<string, AppSources>;
}> => {
  const uncheckedSources = new Set<string>();
  let readable;
  try {
    readable = await readableWorkflows(
      env,
      runs.map(({ workflowId }) => workflowId),
      reader,
      uncheckedSources
    );
  } catch (error) {
    return {
      states: new Map(
        runs.map(({ runId }) => [runId, unchecked(runId, error)])
      ),
      readable: new Map(),
    };
  }
  const states = await checkedRunsEvidence(
    env,
    runs.filter(({ workflowId }) => readable.has(workflowId))
  );
  for (const { runId, workflowId } of runs) {
    if (!readable.has(workflowId)) {
      states.set(
        runId,
        uncheckedSources.has(workflowId) ? "unchecked" : "refused"
      );
    }
  }
  return { states, readable };
};

export const runsEvidence = async (
  env: Env,
  reader: string,
  runs: readonly EvidenceRun[]
): Promise<Map<string, EvidenceState>> => {
  const { states } = await runsEvidenceWithSources(env, reader, runs);
  return states;
};

/**
 * How what each of runs `writers` read stands for a copy of it they wrote
 * (`EvidenceState`), by run ID: what a workflow keeps between its runs
 * (workflow-state.ts, GRA-1996). A copy follows what happens to what was
 * read: each version still one the company may read, each memory still
 * one a person's erasure didn't take nor its writer retire, and what the
 * chat behind a run had read still the chat's, as `runsEvidence` checks
 * them, all read by `reader` at company reach. Never the grants it came
 * through, nor whether the writer's person is still a member: a copy is
 * the company's, and pulling a workflow's grant or someone leaving
 * protects no one by hiding it (GRA-1996, decision Q4). Their evidence
 * as `read` holds it, read in one snapshot with the copies that name
 * them: read after, a release in between would leave none to refuse.
 */
export const copiesEvidence = async (
  env: Env,
  writers: readonly Pick<EvidenceRun, "runId" | "workflowId">[],
  reader: string,
  read: EvidenceRead
): Promise<Map<string, EvidenceState>> =>
  await checkedRunsEvidence(
    env,
    writers.map(({ runId, workflowId }) => ({
      runId,
      workflowId,
      principal: reader,
    })),
    { grants: false, read }
  );

/** The run a call was made in, by its workflow and ID. */
interface CallRun {
  readonly workflowId: string;
  readonly runId: string;
}

/**
 * The run that made a call, if a run made it: the run its context names
 * (`workflowRun`), or, for an independent workflow's call whose context
 * names none, the run its key names (`runOfStepKey`), none if it names
 * none, which no run's row matches.
 */
export const callRunOf = (call: {
  readonly subject: CodeSubject;
  readonly context: WorkContext | undefined;
  readonly idempotencyKey: string;
}): CallRun | undefined => {
  const { subject, context, idempotencyKey } = call;
  if (context?.type === "workflowRun") {
    return { workflowId: context.workflowId, runId: context.runId };
  }
  return subject.type === "workflow"
    ? {
        workflowId: subject.workflowId,
        runId: runOfStepKey(idempotencyKey) ?? "",
      }
    : undefined;
};

/**
 * The runs `calls` name, each with its person, as their rows have them:
 * one read however many there are. A run with no row of its workflow's is
 * left out.
 */
const evidenceRunsOf = async (
  env: Env,
  calls: readonly CallRun[]
): Promise<EvidenceRun[]> => {
  const named = new Map(
    calls.map(({ runId, workflowId }) => [runId, workflowId])
  );
  if (named.size === 0) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({
      runId: workflowResourceRuns.id,
      workflowId: workflowResourceRuns.workflowResourceId,
      principal: workflowResourceRuns.principalId,
    })
    .from(workflowResourceRuns)
    .where(inList(workflowResourceRuns.id, [...named.keys()]));
  return rows.filter(
    ({ runId, workflowId }) => named.get(runId) === workflowId
  );
};

/**
 * How the evidence of the runs that made `calls` stands (`runsEvidence`),
 * by run ID, for a reader that shows what a run's call would send, or
 * sent, only while the run may still read what it read (a held action's
 * input, an unknown outcome's: pending-actions.ts, unknown-outcomes.ts,
 * GRA-1999). Checked together: a list of them costs one read of the runs
 * and one check, however many it holds. A run with no row is refused, so
 * nothing of what it made shows.
 */
export const callRunsEvidence = async (
  env: Env,
  reader: string,
  calls: readonly CallRun[]
): Promise<Map<string, EvidenceState>> => {
  let runs: EvidenceRun[];
  try {
    runs = await evidenceRunsOf(env, calls);
  } catch (error) {
    return new Map(calls.map(({ runId }) => [runId, unchecked(runId, error)]));
  }
  const states = await runsEvidence(env, reader, runs);
  return new Map(
    calls.map(({ runId }) => [runId, states.get(runId) ?? "refused"])
  );
};

/**
 * `requireEndedRunEvidenceReadable` for the run that made a call
 * (`callRunOf`), before what it sent may go out again (an unknown outcome
 * said not to have happened): a run with no row is refused.
 */
export const requireCallRunEvidenceReadable = async (
  env: Env,
  reader: string,
  call: CallRun
): Promise<void> => {
  const [run] = await evidenceRunsOf(env, [call]);
  if (
    run === undefined ||
    !(await mayReadWorkflowData(env, run.workflowId, reader))
  ) {
    throw workflowResourceErrors.create("brain.revoked");
  }
  await requireOwnEvidenceReadable(env, run);
};
