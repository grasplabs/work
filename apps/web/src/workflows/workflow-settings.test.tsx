// @vitest-environment happy-dom
import type { SubjectVersion } from "@grasp-os/shared/drafts";
import type {
  MemberRole,
  SubjectMember,
} from "@grasp-os/shared/subject-members";
import type {
  WorkflowResource,
  WorkflowResourceVersion,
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

import {
  memberNames,
  membersKnown,
  useMembersRead,
} from "../drafts/sharing.tsx";
import { workflowSearchOf } from "./page-search.ts";
import {
  WorkflowSectionDialog,
  WorkflowSettings,
} from "./workflow-settings.tsx";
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

/** Its live version, using a connection under each of `aliases`. */
const versionUsing = (...aliases: string[]): WorkflowResourceVersion => ({
  kind: "workflow",
  resourceId: "workflow-1",
  version: 2,
  contractVersion: "1.0.0",
  label: "26.12.2",
  definitionHash: "definition",
  contractHash: "contract",
  manifestHash: "manifest",
  bindings: aliases.map((alias) => ({
    alias,
    kind: "connector",
    contractId: `${alias}@1`,
    fingerprint: alias,
  })),
  modelSteeredWrites: [],
  build: null,
  author: "ada",
  createdAt: "2026-12-01T09:00:00.000Z",
});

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
            hasDefault: true,
            defaultValue: "Purchases",
            schema: { type: "string" },
          },
          {
            name: "strict",
            label: "Stop invoices without a total",
            sensitive: false,
            set: false,
            value: null,
            hasDefault: true,
            defaultValue: false,
            schema: { type: "boolean" },
          },
        ],
      },
    },
    state: undefined,
    startsWith: { inbox: "in@acme.test", args: null },
    triggers:
      role === "builder" ? { state: "ready", data: [mailTrigger] } : undefined,
    askable: { state: "ready", data: false },
    names: { me: "bo", people: new Map([["ada", "Ada"]]) },
    who: role === "builder" ? ["Finance"] : undefined,
    identity: { userId: "bo", role: "builder" },
    admin: false,
    waitingAccess: undefined,
    onAccessChanged: () => {
      // Nothing is approved here.
    },
    status: "Live",
    pause: null,
  };
};

/**
 * Settings as the page holds it, its dialog the one the address names:
 * whom the workflow is shared with read by the page's own read, again
 * each time Who can use it closes.
 */
const SettingsAt = ({ read }: { read: WorkflowRead }) => {
  const search = useRouterState({
    select: (state) => workflowSearchOf(state.location.search),
  });
  const [shares, setShares] = useState(0);
  const members = membersKnown(
    useMembersRead({ kind: "workflow", id: "workflow-1" }, shares)
  );
  const held = {
    ...read,
    who: members === undefined ? undefined : memberNames(members),
  };
  return (
    <>
      {search.view === "settings" ? <WorkflowSettings read={held} /> : null}
      <WorkflowSectionDialog
        onSharingClosed={() => {
          setShares((before) => before + 1);
        }}
        read={held}
        section={search.section}
        view={search.view}
      />
    </>
  );
};

/** Someone the workflow is shared with: a team by its name. */
const team = (name: string): SubjectMember => ({
  type: "team",
  id: name.toLowerCase(),
  name,
  role: "user",
  addedBy: "ada",
  addedAt: "2026-10-30T09:00:00.000Z",
});

/**
 * Settings at `address`, for a reader in `role`; `address` may be the
 * addresses visited so far, the last one shown.
 */
const shown = async (
  role: MemberRole,
  address: string | string[],
  {
    failsFirst = false,
    listed = [],
    ...changed
  }: {
    failsFirst?: boolean;
    listed?: SubjectVersion[];
  } & Partial<WorkflowRead> = {}
) => {
  const asked: string[] = [];
  /** Whom it is shared with, as core answers now, and how often it was read. */
  const shared = { with: ["Finance"], reads: 0 };
  const workflowResources = {
    members: {
      list: async (id: string): Promise<SubjectMember[]> => {
        await Promise.resolve();
        if (id === "workflow-1") {
          shared.reads += 1;
        }
        return shared.with.map(team);
      },
    },
    startForm: async (id: string): Promise<WorkflowStartForm> => {
      await Promise.resolve();
      asked.push(`startForm ${id}`);
      if (failsFirst && asked.length === 1) {
        throw new Error("The start form couldn't be read.");
      }
      return form;
    },
  };
  const versions = {
    list: async (): Promise<SubjectVersion[]> => await Promise.resolve(listed),
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
        versions: typeof versions;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources, versions }),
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
    component: () => <SettingsAt read={{ ...readFor(role), ...changed }} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({
      initialEntries: [address].flat(),
      initialIndex: [address].flat().length - 1,
    }),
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
    shared,
    router,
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

/** What the Who can use it row says. */
const sharingRow = (): string | undefined =>
  openers().find((row) => row.startsWith("Who can use it"));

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
      input: document.body.textContent.includes("SupplierText"),
    }).toStrictEqual({
      rows: [
        "When it runs: 1 trigger on",
        "What it asks for: 2 settings",
        "What it may use: Details",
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

  it.each([
    ["Settings", "?view=settings&section=parameters", "settings"],
    ["the Flow", "?section=parameters", undefined],
  ])(
    "opens the dialog its address names over %s, and leaves that view once closed",
    async (_name, search, view) => {
      const { section, router } = await shown(
        "builder",
        `/workflows/workflow-1${search}`
      );
      const title = dialogTitle();
      await act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        await settled();
      });

      expect({
        title,
        after: section(),
        open: dialogTitle(),
        view: router.state.location.search.view,
      }).toStrictEqual({
        title: "What it asks for",
        after: undefined,
        open: undefined,
        view,
      });
    }
  );

  it("says on What it may use that something waits for approval, and nothing of it where none is known to", async () => {
    await shown("builder", "/workflows/workflow-1?view=settings", {
      waitingAccess: 2,
    });
    const waits = openers().find((row) => row.startsWith("What it may use"));
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown("builder", "/workflows/workflow-1?view=settings", {
      waitingAccess: undefined,
    });

    expect({
      waits,
      unknown: openers().find((row) => row.startsWith("What it may use")),
    }).toStrictEqual({
      waits: "What it may use: Waiting for approval",
      unknown: "What it may use: Details",
    });
  });

  it.each<{
    name: string;
    read: Partial<WorkflowRead>;
    asks: string;
    uses: string;
  }>([
    {
      name: "a live version's inputs apart from its settings, and its permissions",
      read: {
        startsWith: { inbox: null, args: form.args },
        versions: { state: "ready", data: [versionUsing("mail", "ledger")] },
        waitingAccess: 0,
      },
      asks: "1 input and 2 settings",
      uses: "2 permissions",
    },
    {
      name: "that a live version takes no inputs and needs no approval",
      read: {
        startsWith: { inbox: null, args: { type: "object", properties: {} } },
        params: { state: "ready", data: { revision: 1, params: [] } },
        versions: { state: "ready", data: [versionUsing()] },
      },
      asks: "No inputs",
      uses: "No permissions",
    },
    {
      name: "only that there is more where neither could be read",
      read: {
        startsWith: { inbox: null, args: undefined },
        params: { state: "offline" },
        versions: { state: "offline" },
      },
      asks: "Details",
      uses: "Details",
    },
  ])("says on its rows $name", async ({ read, asks, uses }) => {
    await shown("builder", "/workflows/workflow-1?view=settings", read);

    expect(
      openers().filter((row) => /^What it (?:asks|may)/u.test(row))
    ).toStrictEqual([`What it asks for: ${asks}`, `What it may use: ${uses}`]);
  });

  it("says on its rows that both show once it is published, and offers neither to open before it is", async () => {
    await shown("builder", "/workflows/workflow-1?view=settings", {
      resource: {
        ...readFor("builder").resource,
        currentVersion: null,
        liveLabel: null,
      },
    });

    expect({
      openers: openers().filter((row) => /^What it (?:asks|may)/u.test(row)),
      rows: [...document.querySelectorAll('[data-orientation="responsive"]')]
        .map((row) => row.textContent)
        .filter((row) => /^What it (?:asks|may)/u.test(row)),
    }).toStrictEqual({
      openers: [],
      rows: [
        "What it asks forShown once published",
        "What it may useShown once published",
      ],
    });
  });

  it("gives someone who only uses it no Sharing, even when the address asks for it", async () => {
    await shown("user", "/workflows/workflow-1?view=settings&section=sharing");

    expect({ open: dialogTitle(), rows: openers() }).toStrictEqual({
      open: undefined,
      rows: [
        "When it runs: Details",
        "What it asks for: 2 settings",
        "What it may use: Details",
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
    const failed = !document.body.textContent.includes("SupplierText");
    await act(async () => {
      [...document.querySelectorAll("button")]
        .findLast((each) => each.textContent.includes("Try again"))
        ?.click();
      await settled();
    });

    expect({
      failed,
      asked,
      input: document.body.textContent.includes("SupplierText"),
    }).toStrictEqual({
      failed: true,
      asked: ["startForm workflow-1", "startForm workflow-1"],
      input: true,
    });
  });

  it("says in History why a version is refused: to publish it again, or that it is damaged", async () => {
    await shown("user", "/workflows/workflow-1?view=settings&section=history", {
      listed: [
        {
          ...versionUsing(),
          refused: { code: "workflow.version_corrupt", message: "Damaged." },
        },
        {
          ...versionUsing(),
          version: 1,
          refused: { code: "version.outdated", message: "Outdated." },
        },
      ],
    });
    const says = document.querySelector('[role="dialog"]')?.textContent ?? "";
    const damaged = says.indexOf("Can't be read: contact Grasp support");
    const outdated = says.indexOf("Needs publishing again after an update");
    expect(damaged).toBeGreaterThan(-1);
    expect(outdated).toBeGreaterThan(damaged);
  });

  it("reads whom it is shared with again once Who can use it closes, by Escape or by Back", async () => {
    const byEscape = await shown(
      "builder",
      "/workflows/workflow-1?view=settings&section=sharing"
    );
    const before = { row: sharingRow(), reads: byEscape.shared.reads };
    byEscape.shared.with = ["Finance", "Sales"];
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await settled();
    });
    const afterEscape = {
      row: sharingRow(),
      readAgain: byEscape.shared.reads > before.reads,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    // Who can use it reached by a link, its Settings the page before it.
    const byBack = await shown("builder", [
      "/workflows/workflow-1?view=settings",
      "/workflows/workflow-1?view=settings&section=sharing",
    ]);
    const opened = dialogTitle();
    const shownWith = byBack.shared.reads;
    byBack.shared.with = ["Finance", "Sales"];
    await act(async () => {
      byBack.router.history.back();
      await settled();
    });

    expect({
      before: before.row,
      afterEscape,
      afterBack: {
        opened,
        open: dialogTitle(),
        row: sharingRow(),
        readAgain: byBack.shared.reads > shownWith,
      },
    }).toStrictEqual({
      before: "Who can use it: Finance",
      afterEscape: {
        row: "Who can use it: Finance and Sales",
        readAgain: true,
      },
      afterBack: {
        opened: "Who can use it",
        open: undefined,
        row: "Who can use it: Finance and Sales",
        readAgain: true,
      },
    });
  });
});
