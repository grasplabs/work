// @vitest-environment happy-dom
import type {
  ModelMonthSpend,
  ModelSettings,
  PersonalMonthSpend,
} from "@grasp-os/shared/models";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../load-from-core.tsx";
import { PersonalSpendCard, SpendCard } from "./ai-spend.tsx";

// Settings › Company AI › Spend, on what core's `models.spend()` and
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
  souls: [],
  moreSouls: false,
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

describe("Settings › Company AI › Spend", () => {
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
          total: 0.006,
          days: [
            { date: "2026-11-01", amount: 0.004 },
            { date: "2026-11-02", amount: 0.002 },
          ],
          chat: 0.006,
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
      total: text.includes("<$0.01"),
      chart:
        document.querySelector(
          '[aria-label="Spend so far this month, day by day"]'
        ) !== null,
      breakdown: document.querySelector("table") !== null,
    }).toStrictEqual({ total: true, chart: false, breakdown: false });
  });

  it("ranks where the month's spend went, with each one's cost and share, Souls of one name by their role and owner, and what's left as Other", () => {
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
          souls: [
            {
              teammateId: "finn",
              name: "Finn",
              role: "Answers customers",
              ownerName: "Ann",
              amount: 7,
              replies: 4.5,
            },
            {
              teammateId: "pim-of-ann",
              name: "Pim",
              role: "Writes quotes",
              ownerName: "Ann",
              amount: 0.996,
              replies: 0.996,
            },
            {
              teammateId: "pim-of-nobody",
              name: "Pim",
              role: "Books demos",
              ownerName: null,
              amount: 0.004,
              replies: 0,
            },
          ],
          moreSouls: false,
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
      ["4", "FinnReplies $4.50, chats and routines $2.50", "$7.00", "3.5%"],
      ["5", "Other", "$1.98", "1.0%"],
      [
        "6",
        "Pim · Writes quotes · AnnReplies $1.00, chats and routines $0.00",
        "$1.00",
        "0.5%",
      ],
      ["7", "Sync in CRM", "$0.02", "<0.1%"],
      [
        "8",
        "Pim · Books demosReplies $0.00, chats and routines <$0.01",
        "<$0.01",
        "<0.1%",
      ],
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

const shownPersonal = (spend: Loaded<PersonalMonthSpend>): string => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <PersonalSpendCard spend={spend} />
      </I18nProvider>
    );
  });
  return host.textContent ?? "";
};

describe("Settings › My AI › Spend", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("hides charts and breakdowns while both My AI and the company's AI spend are under a cent", () => {
    const text = shownPersonal({
      state: "ready",
      data: {
        month: "2026-11",
        personal: { total: 0.002, models: [], more: false },
        workspace: { total: 0, chat: 0, workflows: 0, apps: 0 },
        days: [{ date: "2026-11-01", personal: 0.002, workspace: 0 }],
      },
    });
    expect({
      myAi: text.includes("My AI this month"),
      workspace: text.includes("Your company’s AI this month"),
      chart:
        document.querySelector(
          '[aria-label="Your AI spend so far this month, day by day"]'
        ) !== null,
      tables: document.querySelectorAll("table").length,
    }).toStrictEqual({
      myAi: true,
      workspace: true,
      chart: false,
      tables: 0,
    });
  });

  it("shows My AI and the company's AI separately with independent breakdowns and a two-series chart", () => {
    const text = shownPersonal({
      state: "ready",
      data: {
        month: "2026-11",
        personal: {
          total: 15,
          models: [
            { model: "anthropic/claude-opus-5-5", amount: 12 },
            { model: "openai/gpt-5.4", amount: 3 },
          ],
          more: true,
        },
        workspace: {
          total: 10,
          chat: 6,
          workflows: 2,
          apps: 1,
        },
        days: [
          { date: "2026-11-01", personal: 5, workspace: 4 },
          { date: "2026-11-02", personal: 10, workspace: 6 },
        ],
      },
    });
    const personalTable = [
      ...(document
        .querySelector(
          'table[aria-label="Where your My AI spend went this month"]'
        )
        ?.querySelectorAll("tr") ?? []),
    ].map((row) => [...row.children].map((cell) => cell.textContent));
    const workspaceTable = [
      ...(document
        .querySelector(
          'table[aria-label="Where your spend on your company’s AI went this month"]'
        )
        ?.querySelectorAll("tr") ?? []),
    ].map((row) => [...row.children].map((cell) => cell.textContent));

    expect({
      personalTotal: text.includes("$15.00"),
      workspaceTotal: text.includes("$10.00"),
      moreModels: text.includes("More models spent less."),
      personalTable,
      workspaceTable,
    }).toStrictEqual({
      personalTotal: true,
      workspaceTotal: true,
      moreModels: true,
      personalTable: [
        ["#", "My AI", "Cost", "Share"],
        ["1", "Opus 5.5", "$12.00", "80.0%"],
        ["2", "GPT-5.4", "$3.00", "20.0%"],
      ],
      workspaceTable: [
        ["#", "Your company’s AI", "Cost", "Share"],
        ["1", "Chat", "$6.00", "60.0%"],
        ["2", "Workflows", "$2.00", "20.0%"],
        ["3", "Apps", "$1.00", "10.0%"],
        ["4", "Other", "$1.00", "10.0%"],
      ],
    });
  });

  it("renders a not-loaded notice when personal spend fails to load", async () => {
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <PersonalSpendCard
            spend={{ state: "refused", message: "Core refused the read." }}
          />
        ),
      }),
      history: createMemoryHistory(),
      context: { core: { onReach: () => () => {} } },
    });
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nProvider>
      );
      await router.load();
    });
    expect(host.textContent).toContain("Core refused the read.");
  });
});
