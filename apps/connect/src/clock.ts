import { errorFields, log } from "@grasp-os/shared/log";
import { ClockObject } from "@grasp-os/workerflow/clock";
import type { ClockReport, ClockTask } from "@grasp-os/workerflow/clock";

import { expireHeldActions } from "./calls/pending.ts";
import { pruneCallChanges } from "./calls/recorded-changes.ts";
import { resealAiProviderKeys } from "./credentials/ai-provider-keys.ts";
import { purgeExpiredChatSecrets } from "./credentials/chat-secrets.ts";
import { purgeExpiredFlows } from "./credentials/oauth.ts";
import { pruneGivenUpRevocations } from "./credentials/revocations-by-hand.ts";
import {
  resealOwedRevokes,
  retryRevocations,
} from "./credentials/revocations.ts";
import { resealTokens } from "./credentials/tokens.ts";
import { resealConnectorSecrets } from "./mcp/server-providers.ts";
import { pruneWebSearchUsage } from "./web-search/index.ts";

// The client's clock for connect (spec 43.5, @grasp-os/workerflow/clock):
// connect's cleanup and rotation tasks, each run once a minute with its own
// durable state, on the clock's alarm. Connect has no cron: a Workers for
// Platforms user Worker can't. Core's clock arms this one every minute, if
// nothing has (core's src/clock/clock.ts).

/** Every task connect's clock runs. */
export const clockTasks: readonly ClockTask<Env>[] = [
  { name: "chat.secrets", period: "minute", run: purgeExpiredChatSecrets },
  // OAuth flows nobody finished.
  { name: "oauth.flows", period: "minute", run: purgeExpiredFlows },
  // Revokes at a provider a disconnect couldn't make
  // (src/credentials/revocations.ts).
  { name: "oauth.revocations", period: "minute", run: retryRevocations },
  // Given-up revokes listed long enough
  // (src/credentials/revocations-by-hand.ts).
  { name: "oauth.given_up", period: "minute", run: pruneGivenUpRevocations },
  // Held writes from a chat platform whose company's day is over.
  { name: "held.ended", period: "minute", run: expireHeldActions },
  // Web searches of past days (src/web-search/index.ts).
  { name: "web_search.usage", period: "minute", run: pruneWebSearchUsage },
  // What calls changed, as long as the audit log keeps an event.
  { name: "calls.changes", period: "minute", run: pruneCallChanges },
  // What a rotated key sealed, sealed again: each kind connect keeps for
  // longer than a while (src/credentials/vault.ts).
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
