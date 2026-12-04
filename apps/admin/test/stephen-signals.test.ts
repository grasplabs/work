/**
 * How a client's Setup reads its Stephen from its admin snapshot
 * (src/clients/stephen-signals.ts): what it counts, and which signals are
 * over their bar. Written from how it could mislead staff: a signal over
 * its bar not flagged, or flagged on a quiet day or on too few turns to
 * say anything by; an older core's missing counts read as zero; a sign-in
 * one of the company's or people's connections needs left out.
 */
import type {
  AdminSnapshot,
  AdminStephenSignals,
} from "@grasp-os/shared/admin-snapshot";
import { describe, expect, it } from "vite-plus/test";

import { emptyAdminSnapshot } from "../../deployer/test/snapshots.ts";
import { overBars, signalsOf } from "../src/clients/stephen-signals.ts";
import type { StephenSignals } from "../src/clients/stephen-signals.ts";

/** A day of Stephen with nothing amiss: answers, quick. */
const quiet: AdminStephenSignals = {
  hours: 24,
  refused: 2,
  answered: 40,
  failed: 1,
  busy: 0,
  sendFailed: 0,
  uninstalled: 0,
  p50Ms: 4000,
  p90Ms: 8000,
};

/** A connection of the company's, as its snapshot lists it, standing as `state`. */
const connection = (state: "works" | "again" | "stopped") => ({
  source: "native" as const,
  provider: "microsoft",
  state,
  hidden: false,
  connectedBy: null,
  connectedAt: "2026-11-30T12:00:00.000Z",
  account: null,
  tools: null,
});

describe("how a client's Stephen reads", () => {
  it("counts his day as its core does, sends the platform refused as uninstalled apart, and the connections that need a new sign-in", () => {
    const snapshot: AdminSnapshot = {
      ...emptyAdminSnapshot("Acme"),
      stephen: { ...quiet, sendFailed: 4, uninstalled: 3 },
      integrations: {
        connected: [
          connection("again"),
          connection("works"),
          connection("again"),
        ],
        personal: [
          { source: "native", provider: "microsoft", people: 9, again: 2 },
          { source: "composio", provider: "hubspot", people: 4, again: 1 },
        ],
        needed: [],
        requests: [],
      },
    };

    expect(signalsOf(snapshot)).toStrictEqual({
      ...quiet,
      sendFailed: 1,
      uninstalled: 3,
      companyAgain: 2,
      personalAgain: 3,
    });
  });

  it("reads nothing from a core that doesn't count Stephen yet, never zeros", () => {
    expect({
      older: signalsOf(emptyAdminSnapshot("Older")),
      unread: signalsOf({ ...emptyAdminSnapshot("Unread"), stephen: null }),
    }).toStrictEqual({ older: null, unread: null });
  });
});

describe("each of Stephen's bars", () => {
  const calm: StephenSignals = {
    ...quiet,
    companyAgain: 0,
    personalAgain: 0,
  };

  it("is over for what a person at Grasp should look at, and under for a quiet day", () => {
    const cases: [string, Partial<StephenSignals>][] = [
      ["stephen_refused", { refused: 21 }],
      ["stephen_failing", { failed: 6 }],
      ["stephen_slow", { p90Ms: 15_000 }],
      ["stephen_busy", { busy: 11 }],
      ["stephen_sends_failing", { sendFailed: 1 }],
      ["stephen_uninstalled", { uninstalled: 3 }],
      ["stephen_connections_again", { companyAgain: 1 }],
      ["stephen_connections_again", { personalAgain: 5 }],
    ];

    expect({
      quiet: [...overBars(calm)],
      // Too few turns or answers to say anything by.
      few: [...overBars({ ...calm, answered: 2, failed: 2, p90Ms: 30_000 })],
      each: cases.map(([, changes]) => [...overBars({ ...calm, ...changes })]),
    }).toStrictEqual({
      quiet: [],
      few: [],
      each: cases.map(([kind]) => [kind]),
    });
  });
});
