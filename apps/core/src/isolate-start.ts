import { errorFields, log } from "@grasp-os/shared/log";

import { warmQuestionEmbedder } from "./embedder.ts";
import { recordPlatformUpdate } from "./platform-updates.ts";

// What an isolate of core does once, as it starts: the first request it
// serves (entry.ts) or its clock's first alarm (clock.ts), whichever comes
// first. A new version of core runs only in new isolates, so this is when
// it is first seen; and work that needs the embedder's model starts in one
// of them.
//
// - The running version recorded as a platform update, if it never was
//   (platform-updates.ts).
// - The question embedder warmed, so the first question doesn't wait for
//   its model; on-prem, the model's files copied from the release
//   directory first (embedder.ts).
//
// Each in the background, on its own. One that fails is logged, and the
// isolate's next request or alarm tries the start again: recording is
// idempotent, and the warm-up runs once per isolate however it ended.

/** The work of an isolate's start, each by the name its failure is logged under. */
const startWork: readonly (readonly [string, (env: Env) => Promise<void>])[] = [
  ["platform.updates", recordPlatformUpdate],
  ["embed.warm", warmQuestionEmbedder],
];

/**
 * An isolate's starter: it starts the isolate's work once, in the
 * background, and again at the next call after a part of it failed. Core
 * has one, `startIsolateOnce`; tests make others, each for an isolate of
 * their own.
 */
export const isolateStarter = () => {
  const isolate = { started: false };
  return (env: Env, ctx: Pick<ExecutionContext, "waitUntil">): void => {
    if (isolate.started) {
      return;
    }
    isolate.started = true;
    const start = async (): Promise<void> => {
      await Promise.all(
        startWork.map(async ([work, run]) => {
          try {
            await run(env);
          } catch (error) {
            isolate.started = false;
            log.error("isolate.start_failed", { work, ...errorFields(error) });
          }
        })
      );
    };
    ctx.waitUntil(start());
  };
};

/** This isolate's starter. */
export const startIsolateOnce = isolateStarter();
