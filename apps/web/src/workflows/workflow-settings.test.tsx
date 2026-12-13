// @vitest-environment happy-dom
import type { MemberRole } from "@grasp-os/shared/subject-members";
import type {
  WorkflowResource,
  WorkflowStartForm,
} from "@grasp-os/shared/workflow-resources";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { workflowSearchOf } from "./page-search.ts";
import { WorkflowSettings } from "./workflow-settings.tsx";
import type { WorkflowRead } from "./workflow-settings.tsx";

// A workflow's Settings through its page's address, against core's
// workflowResources as the page reaches them over RPC, faked: one column
// whose rows say what each part holds from what the page read, each
// opening its dialog by the address's `section`, which closing drops;
// What it asks for reads a run's inputs only once it opens; and Sharing
// is its builders' alone, whatever the address asks.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

const mailTrigger: WorkflowTrigger = {
  id: "trigger-1",
  kind: "schedule",
  owner: "ada",
  principal: "ada",
  workflowId: "workflow-1",
  enabled: true,
  createdAt: "2026-10-30T09:00:00.000Z",
  start: "active",
  config: {
    schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Amsterdam" },
    input: {},
    missedOccurrences: "coalesce",
  },
  nextAt: null,
  address: null,
  source: null,
  stopped: false,
  events: null,
  eventAction: null,
  eventDescription: null,
  eventChanged: false,
};

const form: WorkflowStartForm = {
  version: 2,
  args: {
    type: "object",
    properties: { supplier: { type: "string" } },
    required: ["supplier"],
  },
};

/** What the page read of the workflow, for a reader in `role`. */
const readFor = (role: MemberRole): WorkflowRead => {
  const resource: WorkflowResource = {
    id: "workflow-1",
    namespace: "acme",
    name: "invoices",
    title: "Invoice intake",
    owner: "ada",
    currentVersion: 2,
    liveLabel: "26.12.2",
    role,
    process: null,
    paused: false,
    createdAt: "2026-12-01T09:00:00.000Z",
  };
  return {
    resource,
    savedAt: null,
    versions: { state: "ready", data: [] },
    params: {
      state: "ready",
      data: {
        revision: 1,
        params: [
          {
            name: "ledger",
            label: "Ledger",
            sensitive: false,
            set: false,
            value: null,
            schema: { type: "string" },
          },
          {
            name: "strict",
            label: "Stop invoices without a total",
            sensitive: false,
            set: false,
            value: null,
            schema: { type: "boolean" },
          },
        ],
      },
    },
    state: undefined,
    triggers:
      role === "builder" ? { state: "ready", data: [mailTrigger] } : undefined,
    askable: { state: "ready", data: false },
    names: { me: "bo", people: new Map([["ada", "Ada"]]) },
    who: role === "builder" ? ["Finance"] : undefined,
    identity: { userId: "bo", role: "builder" },
    admin: false,
    status: "Live",
    pause: null,
  };
};

/**
 * Whom the workflow is shared with as the page reads it again once Who
 * can use it closes: what was shared in the dialog.
 */
const reread: { sharedWith: string[] } = { sharedWith: [] };

/** Settings, its dialog the one the address names, as the page holds it. */
const SettingsAt = ({ read }: { read: WorkflowRead }) => {
  const section = useRouterState({
    select: (state) => workflowSearchOf(state.location.search).section,
  });
  const [who, setWho] = useState(read.who);
  return (
    <WorkflowSettings
      onSharingClosed={() => {
        setWho(reread.sharedWith);
      }}
      read={{ ...read, who }}
      section={section}
    />
  );
};

/** Settings at `address`, for a reader in `role`. */
const shown = async (
  role: MemberRole,
  address: string,
  { failsFirst = false }: { failsFirst?: boolean } = {}
) => {
  const asked: string[] = [];
  const workflowResources = {
    startForm: async (id: string): Promise<WorkflowStartForm> => {
      await Promise.resolve();
      asked.push(`startForm ${id}`);
      if (failsFirst && asked.length === 1) {
        throw new Error("The start form couldn't be read.");
      }
      return form;
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources }),
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows/$workflow",
    validateSearch: workflowSearchOf,
    component: () => <SettingsAt read={readFor(role)} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
  return {
    asked,
    section: () => router.state.location.search.section,
  };
};

/** The rows that open a dialog, by what they say. */
const openers = (): string[] =>
  [...document.querySelectorAll("button[aria-label]")]
    .map((each) => each.getAttribute("aria-label") ?? "")
    .filter((name) =>
      /^(?:When it runs|What it asks for|What it may use|Who can use it|History)/u.test(
        name
      )
    );

/** The open dialog's title, if one is open. */
const dialogTitle = (): string | undefined =>
  document.querySelector('[role="dialog"] h2')?.textContent.trim();

describe("a workflow's settings, through its page's address", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says on each row what it holds, from what the page read, and reads what a run asks for only once its dialog opens", async () => {
    const { asked, section } = await shown(
      "builder",
      "/workflows/workflow-1?view=settings"
    );
    const rows = openers();
    const askedBefore = [...asked];
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label^="What it asks for"]'
        )
        ?.click();
      await settled();
    });

    expect({
      rows,
      askedBefore,
      opened: section(),
      title: dialogTitle(),
      asked,
      input: document.body.textContent.includes("supplierText"),
    }).toStrictEqual({
      rows: [
        "When it runs: 1 trigger on",
        "What it asks for: 2 parameters",
        "What it may use",
        "Who can use it: Finance",
        "History: 26.12.2 is live",
      ],
      askedBefore: [],
      opened: "parameters",
      title: "What it asks for",
      asked: ["startForm workflow-1"],
      input: true,
    });
  });

  it("opens the dialog its address names, and drops it from the address once closed", async () => {
    const { section } = await shown(
      "builder",
      "/workflows/workflow-1?view=settings&section=parameters"
    );
    const title = dialogTitle();
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });

    expect({ title, after: section(), open: dialogTitle() }).toStrictEqual({
      title: "What it asks for",
      after: undefined,
      open: undefined,
    });
  });

  it("gives someone who only uses it no Sharing, even when the address asks for it", async () => {
    await shown("user", "/workflows/workflow-1?view=settings&section=sharing");

    expect({ open: dialogTitle(), rows: openers() }).toStrictEqual({
      open: undefined,
      rows: [
        "When it runs",
        "What it asks for: 2 parameters",
        "What it may use",
        "History: 26.12.2 is live",
      ],
    });
  });

  it("reads what a run asks for again on Try again, after a read that failed", async () => {
    const { asked } = await shown(
      "builder",
      "/workflows/workflow-1?view=settings&section=parameters",
      { failsFirst: true }
    );
    const failed = !document.body.textContent.includes("supplierText");
    await act(async () => {
      [...document.querySelectorAll("button")]
        .findLast((each) => each.textContent.includes("Try again"))
        ?.click();
      await settled();
    });

    expect({
      failed,
      asked,
      input: document.body.textContent.includes("supplierText"),
    }).toStrictEqual({
      failed: true,
      asked: ["startForm workflow-1", "startForm workflow-1"],
      input: true,
    });
  });

  it("says whom it is shared with as the page reads it again once Who can use it closes", async () => {
    reread.sharedWith = ["Finance", "Sales"];
    await shown(
      "builder",
      "/workflows/workflow-1?view=settings&section=sharing"
    );
    const before = openers().find((row) => row.startsWith("Who can use it"));
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });

    expect({
      before,
      after: openers().find((row) => row.startsWith("Who can use it")),
    }).toStrictEqual({
      before: "Who can use it: Finance",
      after: "Who can use it: Finance and Sales",
    });
  });
});
