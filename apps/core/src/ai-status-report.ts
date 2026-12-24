import {
  aiProviderIdSchema,
  providerTroubles,
} from "@grasp-os/shared/ai-providers";
import type { AiProviderId } from "@grasp-os/shared/ai-providers";
import {
  aiStatusReportMaxBytes,
  aiStatusReportMaxSkewMs,
  aiStatusReportPurpose,
  aiStatusReportRequestSchema,
} from "@grasp-os/shared/ai-status-report";
import type {
  AiProviderStatus,
  AiStatusReport,
  PlatformMonthSpend,
} from "@grasp-os/shared/ai-status-report";
import { requestErrors } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import { platformAiFeatures } from "@grasp-os/shared/platform-ai";
import { z } from "zod";

import { readAiSettings } from "./ai-model-choice.ts";
import { graspChatsBlocked } from "./ai-providers.ts";
import { adminSigned } from "./console-signed.ts";
import { errorResponse } from "./errors.ts";
import { parseModelRef } from "./model-catalog.ts";
import { graspAiMonth, platformSpend } from "./model-spend.ts";
import type { PlatformSpendByPeriod } from "./model-spend.ts";
import { healthKeyOf, providerHealthOf } from "./model-usage.ts";
import type { ProviderHealth } from "./model-usage.ts";

// The organization's AI, for the admin alone: which providers it
// connected, its default model's first, and how each one's calls last
// fared, as the gateway noted them from real calls
// (`providerHealthOf`), with how Grasp's own keys fared for its platform
// features, and what those features cost on Grasp's keys this month and
// last (`platformSpend`, from the recorded usage). Staff read it as one line
// on the organization's Setup and as its spend on its AI use; it changes
// nothing. Signed with a key derived for this purpose only
// (console-signed.ts); nothing an App, a
// page or a run reaches serves it. Provider ids, models, times and
// amounts only: never a key, its mask or an endpoint's address, which only
// connect and the organization's admins see, and nothing of what a call
// carried.

/** How `provider`'s calls fared by `kind`'s key, from its recorded health. */
const statusOf = (
  health: readonly ProviderHealth[],
  provider: AiProviderId,
  kind: AiProviderStatus["kind"],
  liveCompatible?: ReadonlySet<string>
): AiProviderStatus => {
  const matches = health.filter((row) => {
    if (row.credential !== kind) {
      return false;
    }
    if (provider === "openai-compatible" && kind === "organization") {
      return liveCompatible?.has(row.provider) === true;
    }
    return row.provider === provider;
  });
  // Pick the most recently active row (preferring any currently failing endpoint).
  const found =
    matches
      .filter((row) => row.failingClass !== null)
      .toSorted((a, b) => (b.lastFailedAt ?? 0) - (a.lastFailedAt ?? 0))[0] ??
    matches.toSorted(
      (a, b) =>
        Math.max(b.lastOkAt ?? 0, b.lastFailedAt ?? 0) -
        Math.max(a.lastOkAt ?? 0, a.lastFailedAt ?? 0)
    )[0];
  return {
    provider,
    kind,
    lastOkAt: found?.lastOkAt ?? null,
    lastFailedAt: found?.lastFailedAt ?? null,
    lastFailure: found?.lastFailure?.slice(0, 64) ?? null,
    failingClass:
      z.enum(providerTroubles).safeParse(found?.failingClass).data ?? null,
    failingSince: found?.failingSince ?? null,
  };
};

/** The most rows a month's spend carries, the dearest first. */
const monthSpendRows = 64;

/** The UTC month `monthsBack` months before `now`'s, such as `2026-09`. */
const periodOf = (now: Date, monthsBack: number): string =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1))
    .toISOString()
    .slice(0, 7);

/** `period`'s rows of what was spent, the dearest first. */
const monthSpend = (
  rows: readonly PlatformSpendByPeriod[],
  period: string
): PlatformMonthSpend => ({
  period,
  rows: rows
    .filter((row) => row.period === period)
    .slice(0, monthSpendRows)
    .map(({ feature, model, micros }) => ({
      // A feature this core doesn't know reads as unrecorded, never as another.
      feature: platformAiFeatures.find((known) => known === feature) ?? null,
      model,
      micros,
    })),
});

/** Millionths in a US dollar: what the report's amounts are in. */
const microsPerDollar = 1_000_000;

/** The organization's providers and Grasp's, as the admin reads them. */
const aiStatus = async (env: Env): Promise<AiStatusReport> => {
  const now = new Date();
  const thisMonth = periodOf(now, 0);
  const lastMonth = periodOf(now, 1);
  const [keys, health, settings, spend, grasp] = await Promise.all([
    env.CONNECT.aiProviderKeys({ scope: "organization" }),
    providerHealthOf(env),
    readAiSettings(env),
    platformSpend(env, [thisMonth, lastMonth]),
    graspAiMonth(env, thisMonth),
  ]);
  const { choice, source } = settings;
  const chatsBlocked =
    source === "grasp"
      ? await graspChatsBlocked(env, settings.grasp, grasp)
      : null;
  const chosen =
    choice?.defaultModel === null || choice === null
      ? undefined
      : parseModelRef(choice.defaultModel)?.provider;
  const connected = [...new Set(keys.map(({ provider }) => provider))]
    // Its default model's provider first; the rest as connect lists them.
    .toSorted(
      (one, other) => Number(other === chosen) - Number(one === chosen)
    );
  const liveCompatible = new Set(
    keys
      .filter((key) => key.provider === "openai-compatible")
      .map((key) => healthKeyOf("openai-compatible", key.id))
  );
  const platform = health.flatMap(({ provider, credential }) => {
    const id = aiProviderIdSchema.safeParse(provider);
    return credential === "platform" && id.success ? [id.data] : [];
  });
  return {
    providers: [
      ...connected.map((provider) =>
        statusOf(health, provider, "organization", liveCompatible)
      ),
      ...platform.map((provider) => statusOf(health, provider, "platform")),
    ],
    platformSpend: {
      thisMonth: monthSpend(spend, thisMonth),
      lastMonth: monthSpend(spend, lastMonth),
    },
    ...(source === "grasp"
      ? {
          graspAi: {
            spentMicros: Math.round(grasp.spentUsd * microsPerDollar),
            limitMicros: Math.round(grasp.limitUsd * microsPerDollar),
            reached: grasp.reached,
            ...(chatsBlocked === null ? {} : { chatsBlocked }),
          },
        }
      : {}),
  };
};

/**
 * The admin's request for the organization's AI: 200 with it, once the
 * request is signed, fresh and well formed; 403 for anything else, logged
 * with why.
 */
export const aiStatusReportResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const asked = await adminSigned(request, env, {
    purpose: aiStatusReportPurpose,
    schema: aiStatusReportRequestSchema,
    maxBytes: aiStatusReportMaxBytes,
    maxSkewMs: aiStatusReportMaxSkewMs,
  });
  if (typeof asked === "string") {
    log.info("ai_status.report_refused", { reason: asked });
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }
  return Response.json(await aiStatus(env), {
    headers: { "cache-control": "no-store" },
  });
};
