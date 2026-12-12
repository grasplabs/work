import { errorFields, log } from "@grasp-os/shared/log";

/** A failure to arm the clock must not prevent mail delivery. */
const armClock = async (env: Env): Promise<void> => {
  try {
    const { clock } = await import("./clock-start.ts");
    await clock(env).ensure();
  } catch (error) {
    log.error("clock.ensure_failed", errorFields(error));
  }
};

/**
 * A quiet deployment may receive only mail. Arm its clock independently
 * of loading and running the workflow that handles the message.
 */
export const handleEmail = async (
  message: ForwardableEmailMessage,
  env: Env,
  ctx: ExecutionContext
): Promise<void> => {
  ctx.waitUntil(armClock(env));
  const { receiveEmail } = await import("./workflows/inbound-email.ts");
  await receiveEmail(message, env);
};
