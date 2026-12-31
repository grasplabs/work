import { schemaFromDescriptor } from "@grasp-os/runtime/host";
import type { Json } from "@grasp-os/shared/json";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { valueDepth } from "@grasp-os/shared/value-depth";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { namedError } from "@grasp-os/workerflow/errors";
import type { AttemptLease } from "@grasp-os/workerflow/run";
import { z } from "zod";

import { afterCpuKill, trackAttemptCalls } from "./attempt-calls.ts";
import type { AttemptCall } from "./attempt-calls.ts";
import { writeJson } from "./bounded-json.ts";
import { loadRunVersion } from "./builds.ts";
import type { PinnedResourceRun } from "./engine.ts";
import {
  forIsolate,
  fromIsolate,
  modelCallLimitOf,
  RunHost,
  settle,
  unadmitted,
} from "./host.ts";
import { admitAttempt } from "./quotas.ts";
import type { QuotaAttempt } from "./quotas.ts";
import { callingRunOf } from "./resource-authority.ts";
import type { CallingRun } from "./resource-authority.ts";
import {
  isEvidenceRefusal,
  requireResourceRunEvidenceReadable,
} from "./resource-reads.ts";
import { workflowOwnerOf, runOf, receiptOf } from "./resource-run-rows.ts";
import type { RunStep } from "./run-kind.ts";
import { unended } from "./runs.ts";
import {
  attemptHostMethods,
  loadSealedIsolate,
  sealedMainModule,
} from "./sealed-isolate.ts";
import type { Settled, StepError } from "./sealed-isolate.ts";
import {
  sealedRun,
  sealedRunFrom,
  sealedRunModules,
  sealedRunStart,
} from "./sealed-run.ts";
import type {
  RunModelSends,
  HostedResourceRun,
  HostedSealedRun,
  SealedRunKind,
} from "./sealed-run.ts";
import { snapshotOf } from "./state-snapshots.ts";

// One activation of a run: its row, receipt and sealed build loaded and
// checked, its code run (threat model in resource-runs.ts).

const jsonObjectSchema = z.record(z.string(), z.json());

/**
 * How the run's code ended: as it reports it (`reported`), or as the host
 * failed it (loading it, or stopping it past its CPU time), which is the
 * host's own word, never held to what the build seals.
 */
const settledRun = async (
  run: () => Promise<unknown>
): Promise<{ result: Settled<unknown>; reported: boolean }> => {
  const outer = await settle(run);
  return outer.ok
    ? { result: fromIsolate(outer.value), reported: true }
    : { result: outer, reported: false };
};

/** What an activation of a run is given by its object (run-object.ts). */
export interface ResourceRunMemory {
  /** The engine's lease of a step's attempt, while it holds. */
  leaseOf: (key: string, attempt: number) => AttemptLease | undefined;
  /** The model calls it made (`RunModelSends`). */
  modelSends?: RunModelSends;
  /** Aborts once the activation running the run is over. */
  over?: AbortSignal;
  /** Whether the run is still this activation's. */
  current?: () => boolean;
  /**
   * Ends the activation as a process that died would, and runs the run
   * again from its journal (run-object.ts): an App's test's fault alone
   * asks it (fixture-runs.ts).
   */
  restart?: () => Promise<void>;
  /**
   * The run's time (workerflow's `runTime`): the wall clock unless a
   * test's run moved its clock on. The wall clock without it.
   */
  now?: () => number;
  /**
   * For a draft's test run that simulates its waits: hears that it begins
   * to wait (`true`), so its object passes the wait as soon as it suspends
   * the run (run-object.ts), and that it waits no more.
   */
  simulatedWait?: (waits: boolean) => void;
}

/**
 * What an activation of run `runId` loads, checked against each other and
 * the pin: its row, its receipt's input and frozen parameters, its
 * version's sealed build (the identity it was admitted for) and contract.
 */
const loadedRun = async (
  env: Env,
  pin: PinnedResourceRun,
  runId: string
): Promise<{ run: HostedResourceRun; output: string }> => {
  const row = await runOf(env, runId);
  if (
    row === undefined ||
    row.workflowResourceId !== pin.workflow ||
    row.version !== pin.version ||
    row.manifestHash !== pin.manifest
  ) {
    throw new Error(`Run ${runId} doesn't match its record`);
  }
  if (!unended.includes(row.status)) {
    throw new Error(`Run ${runId} has ended: ${row.status}`);
  }
  const receipt = await receiptOf(env, runId);
  if (
    receipt?.manifestHash !== pin.manifest ||
    receipt.input === null ||
    receipt.params === null
  ) {
    throw new Error(`Run ${runId}'s receipt doesn't admit it`);
  }
  if (receipt.stateHash === null) {
    throw new Error(`Run ${runId}'s start froze no state: start it again`);
  }
  const state = await snapshotOf(env, receipt.stateHash);
  if (state === undefined) {
    throw new Error(`Run ${runId}'s snapshot isn't stored`);
  }
  const { build, output } = await loadRunVersion(env, pin, row.buildHash);
  const maxModelCalls = modelCallLimitOf(env);
  const calling = await callingRunOf(env, pin.workflow, runId);
  if (calling === undefined) {
    throw new Error(`Run ${runId} has ended`);
  }
  return {
    run: {
      runId,
      workflowId: pin.workflow,
      version: pin.version,
      principal: row.principalId,
      input: z.json().parse(JSON.parse(receipt.input)),
      params: jsonObjectSchema.parse(JSON.parse(receipt.params)),
      state,
      createdAt: row.createdAt.getTime(),
      build,
      calling,
      maxModelCalls,
    },
    output,
  };
};

/** What a run's output may take as JSON: a step's result. */
const maxResultBytes = platformLimits.stepPayloadBytes;

/**
 * `value` as plain JSON if it is within what a step's result may take:
 * written once by the bounded writer, so nothing larger is walked, then
 * read back from that text. `undefined` otherwise.
 */
const resultJson = (value: unknown): Json | undefined => {
  const written = writeJson(value, {
    maxBytes: maxResultBytes,
    maxDepth: valueDepth + 2,
    maxNodes: maxResultBytes,
  });
  return written.ok
    ? z.json().safeParse(JSON.parse(written.text)).data
    : undefined;
};

/** What a run whose result its version's output schema refuses fails with. */
const outputInvalid = (): Error =>
  workflowResourceErrors.create("workflow.output_invalid", {
    remedy: "Return what the workflow's `returns` declares.",
  });

/**
 * `value`, from the isolate, if it is what the version's output schema
 * (`descriptor`) takes, by the SDK's own validator, and within what a
 * step's result may take, before and after its defaults are filled in:
 * the module's own result, never read past that bound.
 * `workflow.output_invalid` otherwise.
 */
const acceptedOutput = (descriptor: string, value: unknown): unknown => {
  const bounded = resultJson(value);
  if (bounded === undefined) {
    throw outputInvalid();
  }
  const checked =
    schemaFromDescriptor(descriptor)["~standard"].validate(bounded);
  if ("then" in checked || checked.issues !== undefined) {
    throw outputInvalid();
  }
  // As the validator answered it: its defaults filled in.
  if (resultJson(checked.value) === undefined) {
    throw outputInvalid();
  }
  return checked.value;
};

/**
 * The refusal of a run's end once it may no longer read what it recalled
 * (`requireResourceRunEvidenceReadable`), as the isolate's errors are
 * reported; undefined when it may. A passing failure propagates, so the
 * engine tries the activation again.
 */
const evidenceRefusal = async (
  env: Env,
  run: CallingRun
): Promise<StepError | undefined> => {
  try {
    await requireResourceRunEvidenceReadable(env, run);
    return undefined;
  } catch (error) {
    if (!isEvidenceRefusal(error)) {
      throw error;
    }
    return forIsolate(error);
  }
};

/**
 * `attempt` with its deadline on the wall clock, which the quotas count
 * by, from the run's own time (`now`): a test run's may have moved on.
 */
const onWallClock = (
  attempt: QuotaAttempt,
  now: (() => number) | undefined
): QuotaAttempt =>
  now === undefined
    ? attempt
    : { ...attempt, deadline: attempt.deadline - (now() - Date.now()) };

/** What one activation of a hosted run runs, and what holds it to account. */
export interface HostedActivation {
  readonly run: HostedResourceRun;
  /** Its version's output schema's descriptor (`acceptedOutput`). */
  readonly output: string;
  /** Whose share of the sandbox its isolate takes, and of the attempts running at once. */
  readonly owner: string;
  /**
   * Its lineage, which admits each attempt against the quotas and the
   * slots of the attempts running at once (quotas.ts); or, for a run an
   * App's test started, the test's own admission, which counts nothing of
   * the organization's (fixture-runs.ts), with the host's fixture checks
   * (`fixture`).
   */
  readonly admission:
    | { readonly run: string; readonly root: string }
    | "fixture";
}

/**
 * What a run whose code ended as `result` fails with, if it failed: what
 * its code reported as the build may fail it (a raise it seals, a failure
 * no catch took, else the platform's: `SealedRunKind.runFailure`); what
 * the host failed it with (`reported` false) as the host did.
 */
const codeFailure = (
  result: Settled<unknown>,
  reported: boolean,
  kind: SealedRunKind | undefined
): StepError | undefined => {
  if (result.ok) {
    return undefined;
  }
  return reported && kind !== undefined
    ? kind.runFailure(result.error)
    : result.error;
};

/**
 * Runs one activation of `activation.run`, whatever started it: an
 * independent workflow's run, a test run of a draft at one revision (its
 * calls answered from its start's fixtures, its waits held short:
 * `calling.candidate`, `maxSleepMs`), or a run an App's test started (its
 * calls served by its test: `calling.fixture`). Its modules (`modulesOf`,
 * its verified build's but in tests) run in an
 * isolate of its own, on the run host as a sealed run (sealed-run.ts),
 * whose sent calls and model calls its object keeps across activations
 * (run-object.ts). It fails with the refusal that caught its isolate
 * tampering; with the failure no catch may take, should its code end
 * well past one (`SealedRunKind.failureUntaken`); or as its code failed,
 * a raise only as its build seals it (`SealedRunKind.runFailure`). Its end is
 * the engine's, recorded and audited as any run's (`projectResourceRun`).
 * Answers the run's output, once it matches its version's output schema.
 */
export const runActivation = async (
  env: Env,
  engineStep: RunStep,
  memory: ResourceRunMemory,
  { run: hosted, output, owner, admission }: HostedActivation,
  modulesOf: (run: HostedSealedRun) => Record<string, string> = sealedRunModules
): Promise<unknown> => {
  const run = sealedRunFrom(hosted);
  const { runId } = run;
  const { modelSends } = memory;
  if (modelSends === undefined) {
    throw new Error(`Run ${runId} has no object to keep its calls with`);
  }
  const calls: AttemptCall[] = [];
  let tampered: StepError | undefined;
  let kind: SealedRunKind | undefined;
  const host = new RunHost(
    env,
    engineStep,
    (controls) => {
      kind = sealedRun(env, run, { modelSends })(controls);
      return kind;
    },
    {
      attemptCall: trackAttemptCalls(calls),
      leaseOf: memory.leaseOf,
      ...(memory.now === undefined ? {} : { now: memory.now }),
      ...(memory.simulatedWait === undefined
        ? {}
        : { simulatedWait: memory.simulatedWait }),
      tampered: (error) => {
        tampered ??= error;
      },
      waiting: async () => {
        // A resource run's waits are read from its journal (run-waits.ts).
        await Promise.resolve();
      },
      admitAttempt: async (attempt) =>
        admission === "fixture"
          ? await Promise.resolve(unadmitted)
          : await admitAttempt(
              env,
              { ...admission, resource: owner },
              onWallClock(attempt, memory.now)
            ),
    }
  );
  const code = loadSealedIsolate(
    env,
    {
      owner,
      mainModule: sealedMainModule,
      modules: async () => await Promise.resolve(modulesOf(run)),
      attemptHostMethods,
    },
    {
      ...(memory.over === undefined ? {} : { over: memory.over }),
      ...(memory.current === undefined ? {} : { current: memory.current }),
    }
  );
  const { result, reported } = await settledRun(async () => {
    try {
      return await code.run(host, await sealedRunStart(env, run));
    } catch (error) {
      return await afterCpuKill(error, calls);
    }
  });
  if (!result.ok && memory.current?.() === false) {
    throw new Error(`Run ${runId} is no longer this activation's`);
  }
  // Ended well past a failure no catch took: its code went on past it.
  const untaken = result.ok ? kind?.failureUntaken : undefined;
  // Its output and its failure leave the run, neither once it may no
  // longer read what it recalled, a tampered run's checked first: the
  // refusal can hold what the run said.
  const evidenceRefused = await evidenceRefusal(env, run.calling);
  const failed =
    evidenceRefused ??
    tampered ??
    untaken ??
    codeFailure(result, reported, kind);
  if (failed !== undefined) {
    throw namedError(failed.name, failed.message, failed.code);
  }
  return acceptedOutput(output, result.ok ? result.value : undefined);
};

/**
 * What one activation of run `runId` of an independent workflow runs, as
 * `pin` names it (`loadedRun`), and whose its attempts are: its
 * workflow's, counted on its account.
 */
export const loadedActivation = async (
  env: Env,
  pin: PinnedResourceRun,
  runId: string
): Promise<HostedActivation & { admission: { run: string; root: string } }> => {
  const { run, output } = await loadedRun(env, pin, runId);
  return {
    run,
    output,
    owner: workflowOwnerOf(pin.workflow),
    // Counted on its account: its own, as its lineage's root, or its
    // workflow's account in the lineage a trigger started it in
    // (quotas.ts, `triggeredAccountClaimed`).
    admission: { run: runId, root: run.calling.accountRunId },
  };
};

/**
 * Runs (or resumes) one activation of a run of an independent workflow,
 * as `pin` names it (`loadedActivation`): the build's generated module run
 * in an isolate of its own against a host of the run (`runActivation`).
 * Answers the run's output, once it matches its version's output schema.
 */
export const runResourceWorkflow = async (
  env: Env,
  pin: PinnedResourceRun,
  runId: string,
  engineStep: RunStep,
  memory: ResourceRunMemory
): Promise<unknown> =>
  await runActivation(
    env,
    engineStep,
    memory,
    await loadedActivation(env, pin, runId)
  );
