import { describe, expect, it } from "vite-plus/test";

import { aiStatusReportSchema } from "../src/ai-status-report.ts";

// A client's AI as its core reports it to Grasp's admin (pure parsing):
// the admin reads the current release's report alone.

const row = (provider: string) => ({
  provider,
  kind: "platform",
  lastOkAt: 1_700_000_000_000,
  lastFailedAt: null,
  lastFailure: null,
  failingClass: null,
  failingSince: null,
});

const platformSpend = {
  thisMonth: { period: "2026-12", rows: [] },
  lastMonth: { period: "2026-11", rows: [] },
};

/** Whether the admin reads `report` as a core's AI status. */
const read = (report: unknown): boolean =>
  aiStatusReportSchema.safeParse(report).success;

describe("a core's AI status report, as the admin reads it", () => {
  it("reads the current report, and refuses one naming a provider it doesn't know, or lacking what the current one sends", () => {
    const {
      failingClass: _class,
      failingSince: _since,
      ...older
    } = row("openai");

    expect({
      current: read({ providers: [row("openai")], platformSpend }),
      unknownProvider: read({
        providers: [row("openai"), row("kugelaudio")],
        platformSpend,
      }),
      noSpend: read({ providers: [row("openai")] }),
      noFailingClass: read({ providers: [older], platformSpend }),
    }).toStrictEqual({
      current: true,
      unknownProvider: false,
      noSpend: false,
      noFailingClass: false,
    });
  });
});
