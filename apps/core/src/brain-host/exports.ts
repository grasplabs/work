import {
  exportFileNameSchema,
  exportIdSchema,
  refusalPrefix,
  storeUnsupported,
} from "@grasp-os/brain-next/contract";
import type {
  ExportStatus,
  RestoreStatus,
} from "@grasp-os/brain-next/contract";
import {
  brainExportErrors,
  brainStoreErrors,
} from "@grasp-os/shared/brain-exports";
import { z } from "zod";

import { brain, ownBrain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

// Exports and restores (@grasp-os/brain-next exports.ts, restore.ts): the
// company's Brain, for an admin; core's route checks who asks
// (brain-next-exports.ts). A person's own export (GRA-1839) is written in
// their own store, of what only they may read, and only they start and
// read it: the person is the one core's route verified, never one a
// request names.
const exportRefSchema = z.strictObject({ id: exportIdSchema });

/** An export, by its id. */
export type ExportRef = z.infer<typeof exportRefSchema>;

const exportFileRefSchema = exportRefSchema.extend({
  file: exportFileNameSchema,
});

/** A file of an export, by its id and name. */
export type ExportFileRef = z.infer<typeof exportFileRefSchema>;

type ExportEnv = Pick<
  Env,
  "BRAIN_STORE" | "DURABLE_OBJECT_JURISDICTION" | "CLIENT_ID"
>;

/**
 * The deployment an export is of, as its manifest names it: the client
 * the admin deployed, or `local` where none is set (local development and
 * on-prem, a deployment of its own). A restore refuses another's. On-prem
 * every install is `local`, so there the check tells little: an export
 * moved from one install's bucket to another's would pass it.
 */
const deploymentOf = (env: Pick<Env, "CLIENT_ID">): string =>
  env.CLIENT_ID ?? "local";

/**
 * `call` to a store, a store that failed its check as it opened
 * (`storeUnsupported`) failing it as `brain.store_unsupported`: no retry
 * or reset mends it, only Grasp repairing its storage. Its words name
 * nothing the store holds.
 */
const usable = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (error) {
    if (error instanceof Error && error.message === storeUnsupported) {
      throw brainStoreErrors.create("brain.store_unsupported");
    }
    throw error;
  }
};

/**
 * Starts an export of the company's Brain, or answers with the one being
 * written. Refused as `brain.export_refused` while a restore runs.
 */
export const startBrainExport = async (
  env: ExportEnv
): Promise<{ id: string }> => {
  try {
    return await usable(
      async () => await brain(env).startExport(deploymentOf(env))
    );
  } catch (error) {
    // Refused for the state the Brain is in (a restore runs).
    if (error instanceof Error && error.message.startsWith(refusalPrefix)) {
      throw brainExportErrors.create("brain.export_refused");
    }
    throw error;
  }
};

/** Where export `ref` is: null when there is none. */
export const brainExportStatus = async (
  env: ExportEnv,
  ref: ExportRef
): Promise<ExportStatus | null> =>
  await usable(
    async () => await brain(env).exportStatus(checked(exportRefSchema, ref))
  );

/**
 * A file of done export `ref`: null for any other, alike, and for one the
 * ledger made stale.
 */
export const brainExportFile = async (
  env: ExportEnv,
  ref: ExportFileRef
): Promise<string | null> => {
  // A name the Brain's one rule of an export's files doesn't take names
  // no file: answered as such.
  const asked = exportFileRefSchema.safeParse(ref);
  return asked.success
    ? await usable(async () => await brain(env).exportFile(asked.data))
    : null;
};

/**
 * Starts restoring the company's export `exportId` into the shared store,
 * which must hold nothing, the erasure ledger applied over all it brings
 * back; nothing is added to the store while it runs. `prepare` runs once
 * the Brain says the restore may start, before it does (core's route
 * installs Grasp's own skills there), and answers whether it is done: when
 * it isn't, the restore doesn't start, refused as
 * `brain.restore_unprepared`, to try again. A restore the Brain won't start (the store holds something, one is under way, or no whole
 * export of this deployment's company has that id) is refused as
 * `brain.restore_refused`. For an admin only: core's route checks.
 */
export const startBrainRestore = async (
  env: ExportEnv,
  exportId: string,
  prepare?: () => Promise<boolean>
): Promise<RestoreStatus> => {
  const id = checked(exportIdSchema, exportId);
  try {
    // Checked first, so `prepare` runs only for a restore that may start.
    await usable(async () => {
      await brain(env).checkRestore(id, deploymentOf(env));
    });
    if (prepare !== undefined && !(await prepare())) {
      throw brainExportErrors.create("brain.restore_unprepared");
    }
    return await usable(
      async () => await brain(env).startRestore(id, deploymentOf(env))
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(refusalPrefix)) {
      throw brainExportErrors.create("brain.restore_refused");
    }
    throw error;
  }
};

/**
 * Starts `person`'s own export, of what only they may read, or answers
 * with the one being written. Only for the person core verified.
 */
export const startOwnBrainExport = async (
  env: ExportEnv,
  person: string
): Promise<{ id: string }> =>
  await usable(
    async () =>
      await ownBrain(env, person).startOwnExport({
        person,
        deployment: deploymentOf(env),
      })
  );

/**
 * The export `person`'s own store shows them: their most recent one,
 * whatever came of it; null when there is none. Only for the person core
 * verified.
 */
export const ownBrainExport = async (
  env: ExportEnv,
  person: string
): Promise<ExportStatus | null> =>
  await usable(async () => await ownBrain(env, person).ownExport({ person }));

/**
 * A file of `person`'s own done export `ref`: null for any other, alike,
 * and for one the ledger made stale. Only for the person core verified.
 */
export const ownBrainExportFile = async (
  env: ExportEnv,
  person: string,
  ref: ExportFileRef
): Promise<string | null> => {
  const asked = exportFileRefSchema.safeParse(ref);
  return asked.success
    ? await usable(
        async () =>
          await ownBrain(env, person).ownExportFile({ person, ...asked.data })
      )
    : null;
};

/** Where the restore of the company's export `exportId` is: null when none was started. */
export const brainRestoreStatus = async (
  env: BrainEnv,
  exportId: string
): Promise<RestoreStatus | null> =>
  await usable(
    async () =>
      await brain(env).restoreStatus(checked(exportIdSchema, exportId))
  );
