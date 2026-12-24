import { describe, expect, it } from "vite-plus/test";

import { aiStatusReportSchema } from "../src/ai-status-report.ts";

// A client's AI as its core reports it to Grasp's admin (pure parsing):
// the admin reads the current release's report, and a newer core's, as
// production's admin and its cores' releases deploy on their own.

const row = (provider: string) => ({
  provider,
  kind: "organization",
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
  it("reads the current report and a newer core's provider as its id, and refuses one lacking what the current one sends", () => {
    const {
      failingClass: _class,
      failingSince: _since,
      ...older
    } = row("openai");

    const newer = aiStatusReportSchema.safeParse({
      // The default model's provider first: one this admin doesn't know.
      providers: [row("kugelaudio"), row("openai")],
      platformSpend,
    });

    expect({
      current: read({ providers: [row("openai")], platformSpend }),
      newer: newer.data?.providers.map(({ provider }) => provider),
      unreadProvider: read({ providers: [row("")], platformSpend }),
      noSpend: read({ providers: [row("openai")] }),
      noFailingClass: read({ providers: [older], platformSpend }),
    }).toStrictEqual({
      current: true,
      newer: ["kugelaudio", "openai"],
      unreadProvider: false,
      noSpend: false,
      noFailingClass: false,
    });
  });
});
