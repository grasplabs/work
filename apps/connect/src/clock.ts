import { errorFields, log } from "@grasp-os/shared/log";
import { ClockObject } from "@grasp-os/workerflow/clock";
import type { ClockReport, ClockTask } from "@grasp-os/workerflow/clock";

import { resealAiProviderKeys } from "./ai-provider-keys.ts";
import { pruneCallChanges } from "./changes.ts";
import { purgeExpiredChatSecrets } from "./chat-secrets.ts";
import { resealConnectorSecrets } from "./connector-providers.ts";
import { purgeExpiredFlows } from "./oauth.ts";
import { expireHeldActions } from "./pending.ts";
import { pruneGivenUpRevocations } from "./revocations-by-hand.ts";
import { resealOwedRevokes, retryRevocations } from "./revocations.ts";
import { resealTokens } from "./tokens.ts";
import { pruneWebSearchUsage } from "./web-search/index.ts";

// The client's clock for connect (spec 43.5, @grasp-os/workerflow/clock):
// connect's cleanup and rotation tasks, each run once a minute with its own
// durable state, on the clock's alarm. Connect has no cron: a Workers for
// Platforms user Worker can't. Core's clock arms this one every minute, if
// nothing has (core's src/clock.ts).

/** Every task connect's clock runs. */
export const clockTasks: readonly ClockTask<Env>[] = [
  { name: "chat.secrets", period: "minute", run: purgeExpiredChatSecrets },
  // OAuth flows nobody finished.
  { name: "oauth.flows", period: "minute", run: purgeExpiredFlows },
  // Revokes at a provider a disconnect couldn't make (src/revocations.ts).
  { name: "oauth.revocations", period: "minute", run: retryRevocations },
  // Given-up revokes listed long enough (src/revocations-by-hand.ts).
  { name: "oauth.given_up", period: "minute", run: pruneGivenUpRevocations },
  // Held writes from a chat platform whose company's day is over.
  { name: "held.ended", period: "minute", run: expireHeldActions },
  // Web searches of past days (src/web-search/index.ts).
  { name: "web_search.usage", period: "minute", run: pruneWebSearchUsage },
  // What calls changed, as long as the audit log keeps an event.
  { name: "calls.changes", period: "minute", run: pruneCallChanges },
  // What a rotated key sealed, sealed again: each kind connect keeps for
  // longer than a while (src/vault.ts).
  { name: "vault.tokens", period: "minute", run: resealTokens },
  { name: "vault.ai_keys", period: "minute", run: resealAiProviderKeys },
  { name: "vault.owed", period: "minute", run: resealOwedRevokes },
  {
    name: "vault.connectors",
    period: "minute",
    run: resealConnectorSecrets,
  },
];

/** How connect logs a task that failed: its name and the error, nothing it worked on. */
export const report: ClockReport = (event, task, error) => {
  log.error(event, { task, ...errorFields(error) });
};

/** The client's one clock for connect. */
export class Clock extends ClockObject<Env> {
  protected readonly clockTasks = clockTasks;
  protected report = report;
}

/**
 * The namespace to get the clock from, in the EU unless turned off: as
 * core's (core's src/platform/durable-objects.ts), workerd and on-prem pass
 * `DURABLE_OBJECT_JURISDICTION=none`, never set in wrangler.jsonc.
 */
const clockNamespace = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectNamespace<Clock> =>
  env.DURABLE_OBJECT_JURISDICTION === "none"
    ? env.CLOCK
    : env.CLOCK.jurisdiction("eu");

/** The client's one clock for connect. */
export const clock = (
  env: Pick<Env, "CLOCK" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectStub<Clock> => clockNamespace(env).getByName("clock");
