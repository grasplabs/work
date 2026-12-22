// @vitest-environment happy-dom
import type { ModelMonthSpend, ModelSettings } from "@grasp-os/shared/models";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../load-from-core.tsx";
import { SpendCard } from "./ai-spend.tsx";

// Settings › Organization AI › Spend, on what core's `models.spend()` and
// `models.settings()` answered: the month's total, and where it went,
// with the Apps' part from the settings.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Nothing spent this month: the total alone, no breakdown to draw. */
const quietMonth: ModelMonthSpend = {
  month: "2026-11",
  total: 0,
  days: [{ date: "2026-11-01", amount: 0 }],
  chat: 0,
  workflows: [],
  more: false,
};

/** The card's words, on `spend` and `settings`. */
const shown = (
  spend: Loaded<ModelMonthSpend>,
  settings: Loaded<ModelSettings>
): string => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SpendCard settings={settings} spend={spend} />
      </I18nProvider>
    );
  });
  return host.textContent ?? "";
};

describe("Settings › Organization AI › Spend", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says the Apps' spend couldn't be loaded, and why, rather than leaving it out unsaid", () => {
    const text = shown(
      { state: "ready", data: quietMonth },
      { state: "refused", message: "Core refused the read." }
    );

    expect({
      total: text.includes("$0.00"),
      said: text.includes(
        "What Apps spent couldn't be loaded, so it's left out here. Core refused the read."
      ),
    }).toStrictEqual({ total: true, said: true });
  });

  it("draws no chart and no breakdown while the month's spend is under a cent", () => {
    const text = shown(
      {
        state: "ready",
        data: {
          ...quietMonth,
          total: 0.0004,
          days: [{ date: "2026-11-01", amount: 0.0004 }],
          chat: 0.0004,
        },
      },
      {
        state: "ready",
        data: {
          models: [],
          month: "2026-11",
          bindings: { listed: [], more: false },
        },
      }
    );

    expect({
      total: text.includes("$0.00"),
      chart:
        document.querySelector(
          '[aria-label="Spend so far this month, day by day"]'
        ) !== null,
      breakdown: document.querySelector("table") !== null,
    }).toStrictEqual({ total: true, chart: false, breakdown: false });
  });

  it("ranks where the month's spend went, with each one's cost and share, and what's left as Other", () => {
    shown(
      {
        state: "ready",
        data: {
          month: "2026-11",
          total: 200,
          days: [{ date: "2026-11-01", amount: 200 }],
          chat: 60,
          workflows: [
            {
              appId: null,
              appName: null,
              workflowId: "digest",
              name: "Weekly digest",
              amount: 90,
              runs: 4,
            },
            {
              appId: "crm",
              appName: "CRM",
              workflowId: "sync",
              name: "Sync",
              amount: 0.02,
              runs: 1,
            },
          ],
          more: false,
        },
      },
      {
        state: "ready",
        data: {
          models: [],
          month: "2026-11",
          bindings: {
            listed: [
              {
                appId: "invoices",
                appName: "Invoices",
                alias: "main",
                model: "openai/gpt-5.4",
                thisMonth: 40,
              },
            ],
            more: false,
          },
        },
      }
    );
    const table = document.querySelector(
      'table[aria-label="Where it went this month"]'
    );
    const rows = [...(table?.querySelectorAll("tr") ?? [])].map((row) =>
      [...row.children].map((cell) => cell.textContent)
    );

    expect(rows).toStrictEqual([
      ["#", "Breakdown", "Cost", "Share"],
      ["1", "Weekly digest", "$90.00", "45.0%"],
      ["2", "Chat", "$60.00", "30.0%"],
      ["3", "Invoices", "$40.00", "20.0%"],
      ["4", "Other", "$9.98", "5.0%"],
      ["5", "Sync in CRM", "$0.02", "<0.1%"],
    ]);
  });

  it("says a month at $0.00 is an estimate that leaves out custom endpoints, once the Apps' spend was read", () => {
    const text = shown(
      { state: "ready", data: quietMonth },
      {
        state: "ready",
        data: {
          models: [],
          month: "2026-11",
          bindings: { listed: [], more: false },
        },
      }
    );

    expect({
      total: text.includes("$0.00"),
      estimate: text.includes("Estimated spend this month"),
      leftOut: text.includes(
        "OpenAI Compatible endpoints are not included. Their provider bills you separately."
      ),
      missing: text.includes("couldn't be loaded"),
    }).toStrictEqual({
      total: true,
      estimate: true,
      leftOut: true,
      missing: false,
    });
  });
});
