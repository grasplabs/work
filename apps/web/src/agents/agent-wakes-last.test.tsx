import type { AgentWake } from "@grasp-os/shared/agents";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { useLast } from "./agent-wakes.tsx";

/** A wake-up that last fired with `outcome`. */
const wake = (outcome: string): AgentWake => ({
  id: "wake-1",
  agentId: "agent-1",
  cron: "0 9 * * 1-5",
  timeZone: "Europe/Amsterdam",
  personId: "user-1",
  opening: "What's new?",
  state: "on",
  nextAt: null,
  lastAt: "2026-11-30T08:00:00.000Z",
  lastOutcome: outcome,
});

/** What a schedule's row says of how it last went. */
const Last = ({ outcome }: { outcome: string }) => {
  const last = useLast();
  return <>{last(wake(outcome))}</>;
};

const said = (outcome: string): string =>
  renderToStaticMarkup(
    <I18nProvider i18n={i18n}>
      <Last outcome={outcome} />
    </I18nProvider>
  );

// How a schedule's last run went: each known reason in its own words, the
// generic line only for one the page doesn't know.
describe("a schedule's last run", () => {
  it("says it didn't run because the agent was still busy, not that something went wrong", () => {
    expect({
      busy: said("agent.busy").endsWith(": it was still busy"),
      unknown: said("something.else").endsWith(": something went wrong"),
    }).toStrictEqual({ busy: true, unknown: true });
  });
});
