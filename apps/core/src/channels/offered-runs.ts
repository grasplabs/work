import { chatChannelSchema } from "@grasp-os/shared/chat";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { chatWorkflowOffers } from "../db/core/schema.ts";
import { inertInMessage } from "./inert.ts";
import { countSignal } from "./signals.ts";
import { channelLocales, say } from "./words.ts";
import type { ChannelLocale } from "./words.ts";

// A run a press on one of Stephen's cards started (workflow-offers.ts),
// told where it was pressed once it ends, and how: kept apart from the
// offers, as what ends a run (workflows/resource-runs.ts) can't import
// what starts one.

/** The line for how a run ended; none while it hasn't. */
const endLine = (
  status: string
): "runCompleted" | "runFailed" | "runStopped" | undefined => {
  switch (status) {
    case "completed": {
      return "runCompleted";
    }
    case "failed": {
      return "runFailed";
    }
    case "cancelled": {
      return "runStopped";
    }
    default: {
      return undefined;
    }
  }
};

const localeOf = (locale: string | null): ChannelLocale =>
  channelLocales.find((each) => each === locale) ?? "en";

/**
 * Tells where its offer was pressed that run `run` ended, and how, once:
 * for a run a press on one of Stephen's cards started. Best effort, after
 * the end is written: a line that can't be sent is logged, never retried,
 * and never fails what ended the run.
 */
export const tellOfferedRunEnd = async (
  env: Env,
  run: { id: string; status: string }
): Promise<void> => {
  const line = endLine(run.status);
  if (line === undefined) {
    return;
  }
  try {
    const told = await drizzle(env.DB)
      .update(chatWorkflowOffers)
      .set({ toldAt: new Date() })
      .where(
        and(
          eq(chatWorkflowOffers.runId, run.id),
          isNull(chatWorkflowOffers.toldAt),
          isNotNull(chatWorkflowOffers.threadId)
        )
      )
      .returning();
    if (told.length === 0) {
      return;
    }
    // What posts brings the Chat SDK and Slack's client, which core loads
    // when first used, not with every run (GRA-1349).
    const [{ postableLine }, { channelPoster }] = await Promise.all([
      import("./cards.tsx"),
      import("./poster.ts"),
    ]);
    for (const offer of told) {
      if (offer.threadId === null) {
        continue;
      }
      const platform = chatChannelSchema.parse(offer.platform);
      // oxlint-disable-next-line no-await-in-loop -- at most one per run
      const poster = await channelPoster(env, platform, offer.threadId);
      // The workflow's name as the line shows it, inert (inert.ts).
      const workflow = inertInMessage(platform)(offer.workflowName);
      const said = say(line, localeOf(offer.locale), { workflow });
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await poster.post(postableLine(platform, said));
      } catch (error) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await countSignal(env, platform, "send_failed");
        throw error;
      }
    }
  } catch (error) {
    log.warn("channel.run_end_untold", {
      runId: run.id,
      ...errorFields(error),
    });
  }
};
