import type {
  ClientDrift,
  RolloutErrorCode,
} from "@grasp-os/shared/deployer/rollout";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";

/**
 * The channels' server functions, behind the Access check every request
 * passes (src/access.ts). The changes act as the verified staff member the
 * request comes from, and answer a refusal as its code
 * (`RolloutErrorCode`), which the page words; anything else fails.
 */
import {
  channelSchema,
  deployOutsideWindow,
  outsideWindowSchema,
  pinClient,
  pinSchema,
  promoteRelease,
  promoteSchema,
  resumeRollout,
  resumeSchema,
  retryClient,
  retryClientSchema,
  setClientChannel,
  setMaintenanceWindow,
  windowSchema,
} from "./channels.ts";
import { RolloutError } from "./errors.ts";
import { runRolloutPass } from "./scheduler.ts";

/** What a change answers: done, or why it was refused. */
export type RolloutChange =
  | { done: true; refused: null }
  | { done: false; refused: RolloutErrorCode };

/**
 * Runs `task`, a refusal answered as its code, then the rollout pass
 * once, so what staff changed starts deploying now rather than at the
 * cron's next minute. A pass that fails is logged: the cron runs the next.
 */
const change = async (task: () => Promise<void>): Promise<RolloutChange> => {
  try {
    await task();
  } catch (error) {
    if (error instanceof RolloutError) {
      return { done: false, refused: error.code };
    }
    throw error;
  }
  await runRolloutPass(env);
  return { done: true, refused: null };
};

export const promoteReleaseFn = createServerFn({ method: "POST" })
  .validator(promoteSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await promoteRelease(env, context.staff, data);
      })
  );

export const resumeRolloutFn = createServerFn({ method: "POST" })
  .validator(resumeSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await resumeRollout(env, context.staff, data);
      })
  );

export const retryClientFn = createServerFn({ method: "POST" })
  .validator(retryClientSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await retryClient(env, context.staff, data);
      })
  );

export const pinClientFn = createServerFn({ method: "POST" })
  .validator(pinSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await pinClient(env, context.staff, data);
      })
  );

export const setChannelFn = createServerFn({ method: "POST" })
  .validator(channelSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await setClientChannel(env, context.staff, data);
      })
  );

export const setWindowFn = createServerFn({ method: "POST" })
  .validator(windowSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await setMaintenanceWindow(env, context.staff, data);
      })
  );

export const deployOutsideWindowFn = createServerFn({ method: "POST" })
  .validator(outsideWindowSchema)
  .handler(
    async ({ data, context }) =>
      await change(async () => {
        await deployOutsideWindow(env, context.staff, data);
      })
  );

/**
 * A client's drift, read live from its account, with whether it runs the
 * shared secrets in Secrets Store now: null when that can't be told, the
 * store unreadable or, as `sharedSecretsStatus` finds it, the client's
 * drift unknown.
 */
export type DriftCheck = ClientDrift & { sharedSecretsCurrent: boolean | null };
