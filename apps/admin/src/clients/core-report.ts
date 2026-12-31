/**
 * Asking a client's core for a report, as the grid asks for the onboarding
 * summary (onboarding.ts): through the router (`adminCaller`), signed with
 * a key both derive from the client's admin call secret for that report
 * alone. Core answers what the report's schema says.
 */
import "@tanstack/react-start/server-only";
import { failureCode } from "@grasp-os/shared/deployer/failure-code";
import { answerWithin } from "@grasp-os/shared/deployer/live-reads";
import { log } from "@grasp-os/shared/log";
import type { z } from "zod";

import { signedCoreFetch } from "./admin-call.ts";
import type { AdminCaller, ClientCore } from "./admin-call.ts";
import { healthTimeoutMs } from "./org-live.ts";

/** What asking a client's core takes. */
export interface CoreReportRequest {
  core: ClientCore;
  signal: AbortSignal;
}

/**
 * What client core answers at `report.path`, signed for with a key derived
 * for `report.purpose` alone; null when its core didn't give it (refused
 * it, has no such report, or answered what isn't this release's report).
 * Throws when the request fails without an answer.
 */
export const signedCoreReport = async <T>(
  { core, signal }: CoreReportRequest,
  report: {
    path: string;
    purpose: string;
    schema: z.ZodType<T>;
    /** What the request carries besides when it was sent. */
    fields?: Record<string, unknown>;
  }
): Promise<T | null> => {
  const response = await signedCoreFetch(core, {
    path: report.path,
    purpose: report.purpose,
    request: { ...report.fields, sentAt: new Date().toISOString() },
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  try {
    const parsed = report.schema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

/**
 * Asks active client `clientId`'s core through the router (`coreOf`, for
 * the clients one request calls), as `ask` does, within the grid's
 * deadline; null when it can't be asked (no domain, a secret missing, no
 * such client) or doesn't answer, logged as `<what>.unread`. Never throws
 * for its core.
 */
export const askClientCore = async <T>(
  coreOf: AdminCaller | null,
  clientId: string,
  what: string,
  ask: (request: CoreReportRequest) => Promise<T | null>
): Promise<T | null> =>
  await answerWithin(
    healthTimeoutMs,
    async (signal) => {
      const call = coreOf === null ? null : await coreOf(clientId);
      if (call === null) {
        return null;
      }
      try {
        return await ask({ core: call, signal });
      } catch (error) {
        log.warn(`${what}.unread`, { clientId, error: failureCode(error) });
        return null;
      }
    },
    null
  );
