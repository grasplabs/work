import type { GraspChatsBlocked } from "@grasp-os/shared/ai-providers";
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";
import { describe, expect, it } from "vite-plus/test";

import { graspAiLine } from "../src/admin/ai-status-words.ts";

/** A core's report with `graspAi` as given, and nothing else to say. */
const reportOf = (graspAi?: AiStatusReport["graspAi"]): AiStatusReport => ({
  providers: [],
  platformSpend: {
    thisMonth: { period: "2026-12", rows: [] },
    lastMonth: { period: "2026-11", rows: [] },
  },
  ...(graspAi === undefined ? {} : { graspAi }),
});

/** A core's line under its limit, no chat able to start for `chatsBlocked`. */
const line = (chatsBlocked: GraspChatsBlocked) =>
  graspAiLine(
    reportOf({
      spentMicros: 3_000_000,
      limitMicros: 100_000_000,
      reached: false,
      chatsBlocked,
    })
  );

describe("a company's use of Grasp's AI, as its Setup says it", () => {
  it("says what the month came to against its limit, and that its AI is stopped once it reached it", () => {
    expect({
      under: graspAiLine(
        reportOf({
          spentMicros: 12_340_000,
          limitMicros: 100_000_000,
          reached: false,
        })
      ),
      reached: graspAiLine(
        reportOf({
          spentMicros: 100_020_000,
          limitMicros: 100_000_000,
          reached: true,
        })
      ),
    }).toStrictEqual({
      under: "$12.34 of $100.00",
      reached:
        "$100.02, at its limit of $100.00: its AI is stopped until next month, or until its admin connects a key of its own.",
    });
  });

  it("says why a new chat can't start under the limit", () => {
    expect([line("limit"), line("spent"), line("held")]).toStrictEqual([
      "$3.00 of $100.00: the limit is less than one chat reserves, so no chat can start.",
      "$3.00 of $100.00: too little is left for a new chat to start.",
      "$3.00 of $100.00: other requests hold the rest, so no new chat can start. Those under review are on its AI use page.",
    ]);
  });

  it("says nothing of a company on its own key, or one that couldn't be asked", () => {
    expect([graspAiLine(reportOf()), graspAiLine(null)]).toStrictEqual([
      null,
      null,
    ]);
  });
});
