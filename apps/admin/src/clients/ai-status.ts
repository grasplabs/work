/**
 * A client's AI as its core reports it (core's src/staff/ai-status-report.ts):
 * the providers its organization connected and how their real calls last
 * fared, read live at `aiStatusReportPath`, signed for
 * (src/clients/core-report.ts), and said in one line
 * (src/admin/ai-status-words.ts); with what Grasp's own AI features cost
 * on its keys (src/clients/platform-spend.ts).
 * Read only: staff see it, the organization's admins change it in their
 * own Settings. Never a key or its mask: core doesn't send one.
 */
import "@tanstack/react-start/server-only";
import {
  aiStatusReportPath,
  aiStatusReportPurpose,
  aiStatusReportSchema,
} from "@grasp-os/shared/ai-status-report";
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";

import { adminCaller } from "./admin-call.ts";
import type { AdminCaller } from "./admin-call.ts";
import { askClientCore, signedCoreReport } from "./core-report.ts";
import { directoryEntryOf } from "./directory.ts";

/** Client `clientId`'s AI, as its core reports it now (`coreOf`); null when it doesn't answer. */
export const readAiStatus = async (
  coreOf: AdminCaller | null,
  clientId: string
): Promise<AiStatusReport | null> =>
  await askClientCore(
    coreOf,
    clientId,
    "ai_status",
    async (request) =>
      await signedCoreReport(request, {
        path: aiStatusReportPath,
        purpose: aiStatusReportPurpose,
        schema: aiStatusReportSchema,
      })
  );

/** Active client `clientId`'s AI, as its core reports it; null when unknown or it isn't active. */
export const clientAiStatus = async (
  env: Env,
  clientId: string
): Promise<AiStatusReport | null> => {
  const client = await directoryEntryOf(env, clientId);
  if (client?.status !== "active") {
    return null;
  }
  return await readAiStatus(await adminCaller(env, [client]), clientId);
};
