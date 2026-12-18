import type { Staff } from "@grasp-os/shared/access-token";
/**
 * How the deployer does each kind of act staff ask of it
 * (`@grasp-os/shared/deployer`, src/deployer.ts): as the staff member the
 * token named, on a command its kind's schema read already, each refusal
 * answered as its code, anything else failing.
 */
import type { ActAnswers, ActCommand } from "@grasp-os/shared/deployer";
import type { PlaceResult } from "@grasp-os/shared/deployer/hosting";
import type { SettingsChange } from "@grasp-os/shared/deployer/organizations";
import type { RolloutChange } from "@grasp-os/shared/deployer/rollout";
import { manifestRefusalCodes } from "@grasp-os/shared/deployer/stop-codes";
import type { ManifestRefusal } from "@grasp-os/shared/deployer/stop-codes";
import { log } from "@grasp-os/shared/log";

import { sendTestAlert, switchAlertChannel } from "./alerts/channels.ts";
import { applySettings } from "./clients/apply.ts";
import {
  setMailCap,
  setMailStopped,
  setSealedSecret,
  setSignIn,
  setTeamsBot,
  SettingsError,
} from "./clients/settings.ts";
import { adminDatabase } from "./db/act.ts";
import { DeployError, errorCode } from "./deploy/errors.ts";
import { rotateClientSecrets } from "./deploy/rotation.ts";
import { DiscardError, discardClient } from "./hosting/discard.ts";
import { InventoryError } from "./hosting/inventory.ts";
import {
  deletePlacedClient,
  OffboardingError,
  offboardPlacedClient,
  takeBackPlacedClient,
} from "./hosting/offboarding.ts";
import { ProvisionOperationError } from "./hosting/operation.ts";
import {
  PlacementError,
  placeAndProvision,
  provisionIfReady,
} from "./hosting/placement.ts";
import { resumeProvisioning } from "./hosting/reconcile.ts";
import { createClient } from "./provision/control.ts";
import { ProvisionError } from "./provision/errors.ts";
import {
  deployOutsideWindow,
  pinClient,
  promoteRelease,
  resumeRollout,
  retryClient,
  setClientChannel,
  setMaintenanceWindow,
} from "./rollout/channels.ts";
import { RolloutError } from "./rollout/errors.ts";
import { runRolloutPass } from "./rollout/scheduler.ts";

/**
 * The code of `error` when it's a release's manifest refused where staff
 * act (`ManifestRefusal`: changed since its import, or of a retired
 * format); undefined for any other.
 */
const manifestRefusalOf = (error: unknown): ManifestRefusal | undefined =>
  error instanceof DeployError
    ? manifestRefusalCodes.find((code) => code === error.code)
    : undefined;

/** Starts an attempt with `start`, a refusal answered as its code. */
const attempt = async (start: () => Promise<string>): Promise<PlaceResult> => {
  try {
    return { runId: await start(), refused: null };
  } catch (error) {
    const manifest = manifestRefusalOf(error);
    if (manifest !== undefined) {
      return { runId: null, refused: manifest };
    }
    if (
      error instanceof InventoryError ||
      error instanceof PlacementError ||
      error instanceof ProvisionOperationError
    ) {
      return { runId: null, refused: error.code };
    }
    if (
      error instanceof ProvisionError &&
      (error.code === "already_running" || error.code === "not_provisioning")
    ) {
      return { runId: null, refused: error.code };
    }
    throw error;
  }
};

/** Changes a client's settings with `task`, a refusal answered as its code. */
const settingsChange = async (
  task: () => Promise<boolean>
): Promise<SettingsChange> => {
  try {
    return { changed: await task(), refused: null };
  } catch (error) {
    const manifest = manifestRefusalOf(error);
    if (manifest !== undefined) {
      return { changed: null, refused: manifest };
    }
    if (error instanceof SettingsError) {
      return { changed: null, refused: error.code };
    }
    throw error;
  }
};

/**
 * Changes a rollout with `task`, a refusal answered as its code, then runs
 * the rollout pass once, so what staff changed starts deploying now rather
 * than at the cron's next minute. A pass that fails is logged: the cron
 * runs the next.
 */
const rolloutChange = async (
  env: Env,
  task: () => Promise<unknown>
): Promise<RolloutChange> => {
  try {
    await task();
  } catch (error) {
    const manifest = manifestRefusalOf(error);
    if (manifest !== undefined) {
      return { done: false, refused: manifest };
    }
    if (error instanceof RolloutError) {
      return { done: false, refused: error.code };
    }
    throw error;
  }
  await runRolloutPass(env);
  return { done: true, refused: null };
};

/** Offboards or deletes with `task`, a refusal answered as its code. */
const offboarding = async (
  task: () => Promise<ActAnswers["offboard"]["deletion"]>
): Promise<ActAnswers["offboard"]> => {
  try {
    return { refused: null, deletion: await task() };
  } catch (error) {
    if (error instanceof OffboardingError) {
      return { refused: error.code, deletion: null };
    }
    throw error;
  }
};

/** How each kind of act is done, as `staff`. */
export const actors: {
  [Kind in ActCommand["kind"]]: (
    env: Env,
    staff: Staff,
    command: Extract<ActCommand, { kind: Kind }>
  ) => Promise<ActAnswers[Kind]>;
} = {
  createOrganization: async (env, staff, create) => {
    let clientId: string;
    try {
      clientId = await createClient(env, staff, create);
    } catch (error) {
      if (error instanceof ProvisionError) {
        return { clientId: null, refused: error.code };
      }
      throw error;
    }
    try {
      await provisionIfReady(env, staff, clientId);
    } catch (error) {
      // Added all the same: its Setup says it hasn't started, and why.
      log.error("client.provision_not_started", {
        clientId,
        error: errorCode(error),
      });
    }
    return { clientId, refused: null };
  },
  placeAndProvision: async (env, staff, { clientId }) =>
    await attempt(
      async () => await placeAndProvision(env, staff, { clientId })
    ),
  retryProvisioning: async (env, staff, { clientId }) =>
    await attempt(async () => await resumeProvisioning(env, staff, clientId)),
  offboard: async (env, staff, { clientId }) =>
    await offboarding(async () => {
      await offboardPlacedClient(env, staff, clientId);
      return null;
    }),
  takeBack: async (env, staff, { clientId }) => {
    try {
      return await attempt(
        async () => await takeBackPlacedClient(env, staff, clientId)
      );
    } catch (error) {
      if (error instanceof OffboardingError) {
        return { runId: null, refused: error.code };
      }
      throw error;
    }
  },
  deleteResources: async (env, staff, { clientId, exportConfirmed }) =>
    await offboarding(
      async () =>
        await deletePlacedClient(env, staff, clientId, { exportConfirmed })
    ),
  discard: async (env, staff, { clientId }) => {
    try {
      await discardClient(env, staff, clientId);
      return { refused: null };
    } catch (error) {
      if (error instanceof DiscardError) {
        return { refused: error.code };
      }
      throw error;
    }
  },
  applySettings: async (env, staff, { clientId }) =>
    await settingsChange(async () => {
      await applySettings(env, staff, clientId);
      return true;
    }),
  setSignIn: async (env, staff, command) =>
    await settingsChange(async () => await setSignIn(env, staff, command)),
  setSealedSecret: async (env, staff, command) =>
    await settingsChange(
      async () => await setSealedSecret(env, staff, command)
    ),
  setTeamsBot: async (env, staff, command) =>
    await settingsChange(async () => await setTeamsBot(env, staff, command)),
  rotateSecrets: async (env, staff, { clientId }) =>
    await settingsChange(
      async () =>
        await rotateClientSecrets(
          adminDatabase(env.DB),
          staff,
          clientId,
          new Date()
        )
    ),
  setMailCap: async (env, staff, command) =>
    await settingsChange(async () => await setMailCap(env, staff, command)),
  setMailStopped: async (env, staff, command) =>
    await settingsChange(async () => await setMailStopped(env, staff, command)),
  promoteRelease: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await promoteRelease(env, staff, command);
    }),
  resumeRollout: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await resumeRollout(env, staff, command);
    }),
  retryClient: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await retryClient(env, staff, command);
    }),
  pinClient: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await pinClient(env, staff, command);
    }),
  setChannel: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await setClientChannel(env, staff, command);
    }),
  setWindow: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await setMaintenanceWindow(env, staff, command);
    }),
  deployOutsideWindow: async (env, staff, command) =>
    await rolloutChange(env, async () => {
      await deployOutsideWindow(env, staff, command);
    }),
  switchAlertChannel: async (env, staff, { channel, on }) => {
    await switchAlertChannel(env, staff, channel, on);
    return null;
  },
  sendTestAlert: async (env, staff, { channel }) =>
    await sendTestAlert(env, staff, channel),
};
