import { recordPlatformUpdateOnce } from "./builtins/platform-updates.ts";
import { installBuiltinsOnce } from "./builtins/start.ts";
import { ensureClockOnce } from "./clock/start.ts";

/**
 * What each copy of core starts once, in the background, with the first
 * request it answers past the frontend's files (entry.ts): the release's
 * built-ins installed (builtins/start.ts), the clock armed (clock/start.ts)
 * and the version recorded (builtins/platform-updates.ts). Each only reaches
 * the object that does the work, so starting them loads none of its code. The
 * frontend's files start none of them, as they need none.
 */
export const startIsolate = (
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">
): void => {
  installBuiltinsOnce(env, ctx);
  ensureClockOnce(env, ctx);
  recordPlatformUpdateOnce(env, ctx);
};
