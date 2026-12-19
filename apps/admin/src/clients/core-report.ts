/**
 * Asking a client's core for a report, as the grid asks for the onboarding
 * summary (onboarding.ts): through the router (`adminCaller`), signed with
 * a key both derive from the client's admin call secret for that report
 * alone. Core answers what the report's schema says.
 */
import "@tanstack/react-start/server-only";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { failureCode } from "@grasp-os/shared/deployer/failure-code";
import { within } from "@grasp-os/shared/deployer/live-reads";
import { toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import type { z } from "zod";

import type { AdminCaller } from "./admin-call.ts";
import { healthTimeoutMs } from "./org-live.ts";

const encoder = new TextEncoder();

/** What asking a client's core takes. */
export interface CoreReportRequest {
  core: CoreAddress;
  /** The client's admin call secret, the signing key's source. */
  callSecret: string;
  signal: AbortSignal;
}

/**
 * What client core answers at `report.path`, signed for with a key derived
 * for `report.purpose` alone; null when its core didn't give it (refused
 * it, has no such report, or answered what isn't this release's report).
 * Throws when the request fails without an answer.
 */
export const signedCoreReport = async <T>(
  { core, callSecret, signal }: CoreReportRequest,
  report: {
    path: string;
    purpose: string;
    schema: z.ZodType<T>;
    /** What the request carries besides when it was sent. */
    fields?: Record<string, unknown>;
  }
): Promise<T | null> => {
  const body = JSON.stringify({
    ...report.fields,
    sentAt: new Date().toISOString(),
  });
  const key = await hkdfHmacKey(callSecret, report.purpose, ["sign"]);
  const signature = toHex(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)))
  );
  const response = await core.fetch(`${core.origin}${report.path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: signature,
    },
    body,
    signal,
    // A redirect is no answer from core: it's never followed, and reads as
    // unknown, so a signed request never goes anywhere else.
    redirect: "manual",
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
  await within(
    healthTimeoutMs,
    async (signal) => {
      const call = coreOf === null ? null : await coreOf(clientId);
      if (call === null) {
        return null;
      }
      try {
        return await ask({
          core: call.address,
          callSecret: call.callSecret,
          signal,
        });
      } catch (error) {
        log.warn(`${what}.unread`, { clientId, error: failureCode(error) });
        return null;
      }
    },
    null
  );
