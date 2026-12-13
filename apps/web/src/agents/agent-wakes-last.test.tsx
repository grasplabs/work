import type { AgentWake } from "@grasp-os/shared/agents";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { WakeRow } from "./agent-wakes.tsx";

/** A wake-up that last fired with `outcome`. */
const wake = (cron: string, outcome: string): AgentWake => ({
  id: "wake-1",
  agentId: "agent-1",
  cron,
  timeZone: "Europe/Amsterdam",
  personId: "user-1",
  opening: "What's new?",
  state: "on",
  nextAt: null,
  lastAt: "2026-11-30T08:00:00.000Z",
  lastOutcome: outcome,
});

const said = (cron: string, outcome = "started"): string =>
  renderToStaticMarkup(
    <I18nProvider i18n={i18n}>
      <WakeRow
        wake={wake(cron, outcome)}
        can
        person="Anna"
        change={async () => await Promise.resolve(true)}
      />
    </I18nProvider>
  );

describe("a schedule's row", () => {
  it("shows each supported rhythm and its time in words", () => {
    expect(said("0 9 * * 1-5")).toContain("Every weekday at 09:00");
    expect(said("5 23 * * *")).toContain("Every day at 23:05");
    expect(said("30 7 * * 1")).toContain("Every Monday at 07:30");
  });

  it("shows other schedules exactly as core keeps them", () => {
    for (const cron of ["0 9 1 * *", "0 */2 * * *", "0 9 * * 2"]) {
      expect(said(cron)).toContain(cron);
    }
  });

  it("distinguishes an agent still busy from an unknown failure", () => {
    expect(said("0 9 * * 1-5", "agent.busy")).toContain(": it was still busy");
    expect(said("0 9 * * 1-5", "something.else")).toContain(
      ": something went wrong"
    );
  });
});
