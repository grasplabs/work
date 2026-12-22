// @vitest-environment happy-dom
import type {
  BindingApproval,
  ServedAsks,
} from "@grasp-os/shared/binding-approvals";
import type {
  WorkflowResourceVersion,
  WorkflowVersionBinding,
} from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../load-from-core.tsx";
import { useWaitingAccess, WaitingAccessNotice } from "./waiting-access.tsx";

// Whether a workflow just published can run yet, as its page says it: by
// the approvals core lists, faked, and by the very rule core starts a run
// by. Read as a version goes live and where Settings shows it, never for a
// visit, and again once What it may use closes, as something was approved
// there.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const binding = (
  alias: string,
  kind: WorkflowVersionBinding["kind"]
): WorkflowVersionBinding => ({
  alias,
  kind,
  contractId: `contract/${alias}`,
  fingerprint: `hash-${alias}`,
});

const uses = [
  binding("model", "model"),
  binding("crm", "connector"),
  binding("review", "decision"),
];

const versionOf = (
  version: number,
  bindings: WorkflowVersionBinding[]
): WorkflowResourceVersion => ({
  kind: "workflow",
  resourceId: "workflow-1",
  version,
  contractVersion: `1.0.${version}`,
  label: `26.12.${version}`,
  definitionHash: "d",
  contractHash: "c",
  manifestHash: "m",
  bindings,
  modelSteeredWrites: [],
  build: { hash: "b" },
  author: "ada",
  createdAt: "2026-12-01T09:00:00.000Z",
});

/** An active approval of `alias`, reviewed for `reviewedVersion`. */
const approved = (
  { alias, kind }: WorkflowVersionBinding,
  reviewedVersion: number
): BindingApproval => ({
  id: `${alias}-${reviewedVersion}`,
  subject: { type: "workflow", id: "workflow-1" },
  alias,
  kind,
  contractId: `contract/${alias}`,
  declarationHash: `hash-${alias}`,
  fingerprint: null,
  target: { kind: "connector", permissionId: "p", contract: "crm@1" },
  reviewedVersion,
  status: "active",
  approvedBy: "admin",
  approvedAt: "2026-12-01T09:00:00.000Z",
  revokedBy: null,
  revokedAt: null,
});

interface Shown {
  live: number | null;
  bindings: WorkflowVersionBinding[];
  settings: boolean;
  files: boolean;
  /** Whether only people start it. */
  byHand: boolean;
  /** Whether what starts it was opened. */
  starts: boolean;
  admin: boolean;
  role: "builder" | "user";
  /** The versions the page read; those with the live one where unset. */
  versions?: Loaded<WorkflowResourceVersion[]> | undefined;
}

/** What the page shows now, as its address and core have it. */
const page = (() => {
  let now: Shown = {
    live: null,
    bindings: uses,
    settings: false,
    files: false,
    byHand: false,
    starts: false,
    admin: false,
    role: "builder",
  };
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set: (change: Partial<Shown>) => {
      now = { ...now, ...change };
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
})();

const Page = () => {
  const { live, bindings, settings, files, byHand, admin, role, versions } =
    useSyncExternalStore(page.subscribe, page.get);
  const access = useWaitingAccess({
    resource: { id: "workflow-1", role, currentVersion: live },
    versions: versions ?? {
      state: "ready",
      data: live === null ? [] : [versionOf(live, bindings)],
    },
    admin,
    view: settings ? "settings" : undefined,
    section: files ? "files" : undefined,
  });
  return (
    <>
      <WaitingAccessNotice
        access={access}
        admin={admin}
        onFiles={() => {
          page.set({ files: true });
        }}
        byHand={byHand}
        onStarts={() => {
          page.set({ starts: true });
        }}
      />
      <output>{access.waiting ?? "unknown"}</output>
    </>
  );
};

let root: Root | undefined;

const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** The page opened on `start`, with core listing `core.approvals`, or failing. */
const opened = async (
  start: Partial<Shown>,
  approvals: BindingApproval[],
  asks: ServedAsks[] = []
) => {
  const core: {
    approvals: BindingApproval[];
    fails: boolean;
    reads: number;
    /** The versions read by themselves, and whether core answers with them. */
    versionsAsked: unknown[];
    versionFails: boolean;
    /** Whom the live version asks to decide, as core says it. */
    asks: ServedAsks[];
    /** Whose approvals were asked for last. */
    subject?: unknown;
  } = {
    approvals,
    fails: false,
    reads: 0,
    versionsAsked: [],
    versionFails: false,
    asks,
  };
  page.set({
    live: null,
    bindings: uses,
    settings: false,
    files: false,
    byHand: false,
    starts: false,
    admin: false,
    role: "builder",
    versions: undefined,
    ...start,
  });
  const session = {
    versions: {
      get: async (item: unknown, version: number) => {
        core.versionsAsked.push([item, version]);
        await Promise.resolve();
        if (core.versionFails) {
          throw new Error("Core isn't answering.");
        }
        return versionOf(version, page.get().bindings);
      },
    },
    bindingApprovals: {
      asks: async () => await Promise.resolve(core.asks),
      list: async (subject: unknown) => {
        core.reads += 1;
        core.subject = subject;
        await Promise.resolve();
        if (core.fails) {
          throw new Error("Core isn't answering.");
        }
        return core.approvals;
      },
    },
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory(),
    context: {
      core: {
        withSession: async <T,>(
          action: (reached: typeof session) => Promise<T>
        ): Promise<T> => await action(session),
      },
    },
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
  return core;
};

const change = async (to: Partial<Shown>): Promise<void> => {
  await act(async () => {
    page.set(to);
    await settled();
  });
};

const press = async (name: string): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent.includes(name))
      ?.click();
    await settled();
  });
};

const notice = (): string | undefined =>
  document.querySelector('[data-slot="alert"]')?.textContent;

const waiting = (): string | undefined =>
  document.querySelector("output")?.textContent;

const notices = (): (string | null)[] =>
  [...document.querySelectorAll('[data-slot="alert"]')].map(
    (each) => each.textContent
  );

/** Where the notice leads to the workflow's steps, if it does. */
const stepsLink = (): string | null =>
  document.querySelector('[data-slot="alert"] a')?.getAttribute("href") ?? null;

const gone = "Published, but it asks someone who can no longer answer";

/** Version `version` asks one who left, its approval as it was. */
const asksGone = (version: number): ServedAsks => ({
  alias: "review",
  version,
  approval: "review-1",
  asked: [{ decider: "person:bo", name: null, state: "gone" }],
  chosenByRun: false,
});

const cannotRun = "Published, but it can't run yet";

describe("whether a workflow just published can run yet", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("knows what waits as a live workflow is visited, and says it over the page once a version goes live, a connection approved for an earlier version among it", async () => {
    // The model's approval serves every version of the same declaration.
    const core = await opened({ live: 1 }, [
      approved(binding("model", "model"), 1),
      approved(binding("crm", "connector"), 1),
      approved(binding("review", "decision"), 1),
    ]);
    const visited = { notice: notice(), waiting: waiting(), reads: core.reads };
    await change({ live: 2 });

    expect({
      visited,
      reads: core.reads,
      subject: core.subject,
      waiting: waiting(),
    }).toStrictEqual({
      visited: { notice: undefined, waiting: "0", reads: 1 },
      reads: 2,
      subject: { type: "workflow", id: "workflow-1" },
      waiting: "1",
    });
    expect(notice()).toContain(cannotRun);
    expect(notice()).toContain("It still needs 1 approval from an admin.");
  });

  it("says a first version that can run is ready, with the way to what starts it where only people do, until it is closed", async () => {
    await opened(
      { live: null, byHand: true },
      uses.map((each) => approved(each, 1))
    );
    await change({ live: 1 });
    const ready = notice();
    await press("Choose what starts it");
    const { starts } = page.get();
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-slot="alert"] button[aria-label]'
        )
        ?.click();
      await settled();
    });

    expect(ready).toContain("Published and ready to run");
    expect({ starts, after: notice() }).toStrictEqual({
      starts: true,
      after: undefined,
    });
  });

  it("says nothing where everything is approved, and reads nothing where the version uses nothing", async () => {
    const all = await opened(
      { live: null },
      uses.map((each) => approved(each, 1))
    );
    await change({ live: 1 });
    const served = { notice: notice(), reads: all.reads };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const none = await opened({ live: null, bindings: [] }, []);
    await change({ live: 1 });

    expect({ served, notice: notice(), reads: none.reads }).toStrictEqual({
      served: { notice: undefined, reads: 1 },
      notice: undefined,
      reads: 0,
    });
  });

  it("says a version published with everything approved asks someone its approval leaves out", async () => {
    const core = await opened(
      { live: 1 },
      uses.map((each) => approved(each, each.kind === "connector" ? 2 : 1))
    );
    core.asks = [
      {
        alias: "review",
        version: 2,
        approval: "review-1",
        asked: [
          { decider: "team:finance", name: "Finance", state: "uncovered" },
        ],
        chosenByRun: false,
      },
    ];
    await change({ live: 2 });
    const before = notice();
    await press("See what it needs");

    expect(before).toContain("Published, but its approval leaves someone out");
    expect(before).not.toContain(cannotRun);
    expect({ files: page.get().files, waiting: waiting() }).toStrictEqual({
      files: true,
      waiting: "unknown",
    });
  });

  it("says a version asks someone who can't answer any more, though everything is approved, as it is published and wherever it is visited, and leads to its steps", async () => {
    const core = await opened(
      { live: 1 },
      uses.map((each) => approved(each, each.kind === "connector" ? 2 : 1))
    );
    core.asks = [asksGone(2)];
    await change({ live: 2 });
    const published = { notices: notices(), steps: stepsLink() };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened(
      { live: 2 },
      uses.map((each) => approved(each, 2)),
      [asksGone(2)]
    );
    const visit = { notices: notices(), steps: stepsLink() };
    await change({ settings: true });

    expect({
      published,
      visit,
      settings: { notices: notices(), steps: stepsLink() },
      waiting: waiting(),
    }).toStrictEqual({
      // Its steps are there already.
      published: { notices: [expect.stringContaining(gone)], steps: null },
      visit: { notices: [expect.stringContaining(gone)], steps: null },
      settings: {
        notices: [expect.stringContaining(gone)],
        steps: "/workflows/workflow-1",
      },
      waiting: "0",
    });
  });

  it("says apart what waits for approval and that someone it asks can't answer any more, never of an earlier version", async () => {
    const core = await opened({ live: 1 }, []);
    core.asks = [{ ...asksGone(2), approval: null }];
    await change({ live: 2 });
    const both = notices();
    core.asks = [asksGone(2)];
    await change({ live: 3 });

    expect({ both, later: notices() }).toStrictEqual({
      both: [expect.stringContaining(cannotRun), expect.stringContaining(gone)],
      later: [expect.stringContaining(cannotRun)],
    });
  });

  it("leads an admin to What it may use, and goes once what waited was approved there", async () => {
    const core = await opened({ live: null, admin: true }, []);
    await change({ live: 1 });
    const before = notice();
    await press("See what it needs");
    const { files } = page.get();
    core.approvals = uses.map((each) => approved(each, 1));
    await change({ files: false });

    expect(before).toContain("It still needs 3 approvals, which you can give.");
    expect({ files, after: notice(), reads: core.reads }).toStrictEqual({
      files: true,
      after: undefined,
      reads: 2,
    });
  });

  it("says it couldn't check, never that it can or can't run, and checks again when asked", async () => {
    const core = await opened({ live: null }, []);
    core.fails = true;
    await change({ live: 1 });
    const failed = { notice: notice(), waiting: waiting() };
    core.fails = false;
    await press("Try again");

    expect(failed.notice).toContain(
      "Grasp couldn't check whether it can run yet"
    );
    expect(failed.notice).not.toContain(cannotRun);
    expect(failed.waiting).toBe("unknown");
    expect(notice()).toContain(cannotRun);
  });

  it("reads the live version itself where the page's versions failed or lack it, and nothing again once they have it", async () => {
    const failed = await opened(
      { live: null, versions: { state: "offline" } },
      []
    );
    await change({ live: 1 });
    const unread = { notice: notice(), waiting: waiting() };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const lacks = await opened(
      { live: 1, versions: { state: "ready", data: [versionOf(1, [])] } },
      []
    );
    await change({ live: 2 });
    const missing = { notice: notice(), waiting: waiting() };
    await change({ versions: undefined });

    for (const shown of [unread, missing]) {
      expect(shown.notice).toContain(cannotRun);
      expect(shown.waiting).toBe("3");
    }
    expect({
      asked: [failed.versionsAsked, lacks.versionsAsked],
      reads: lacks.reads,
      after: notice(),
    }).toStrictEqual({
      asked: [
        [[{ kind: "workflow", id: "workflow-1" }, 1]],
        [[{ kind: "workflow", id: "workflow-1" }, 2]],
      ],
      reads: 1,
      after: missing.notice,
    });
  });

  it("says it couldn't check while the live version can't be read, and reads it again when asked", async () => {
    const core = await opened(
      { live: null, bindings: [], versions: { state: "offline" } },
      []
    );
    core.versionFails = true;
    await change({ live: 1 });
    const unread = { notice: notice(), waiting: waiting() };
    core.versionFails = false;
    await press("Try again");

    expect(unread.notice).toContain(
      "Grasp couldn't check whether it can run yet"
    );
    expect(unread.waiting).toBe("unknown");
    // It turned out to use nothing: nothing is said of it.
    expect({ notice: notice(), waiting: waiting() }).toStrictEqual({
      notice: undefined,
      waiting: "0",
    });
  });

  it("reads nothing for someone who only uses it", async () => {
    const core = await opened({ live: 1, role: "user", settings: true }, []);
    await change({ live: 2 });

    expect({ reads: core.reads, notice: notice() }).toStrictEqual({
      reads: 0,
      notice: undefined,
    });
  });

  it("knows it for Settings without a line over the page", async () => {
    await opened({ live: 1, settings: true }, []);

    expect({ waiting: waiting(), notice: notice() }).toStrictEqual({
      waiting: "3",
      notice: undefined,
    });
  });
});
