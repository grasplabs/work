// @vitest-environment happy-dom
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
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
import type { AnyRouter } from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { TriggerBlock } from "./overview.ts";
import { BarStatus, PauseControl, WorkflowStatus } from "./workflow-status.tsx";

// Pausing a workflow from General in its Settings, against core's
// workflowResources faked as core answers them: Pause asks first, saying
// what a pause loses for good, with the safe answer focused; the yes
// pauses it at once and the page shows it paused, focus on Resume, which
// took Pause's place; Keep it running changes nothing; and a pause core
// refuses says why in the question, which stays open with its answers to
// give again, nothing paused, and asked again starts without that reason.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

/** The workflow, live, as core reads it now. */
let stored: WorkflowResource;

/** How often core was asked to pause it. */
let pauses = 0;

/** Why core refuses the next pause, if it does. */
let refusal: string | undefined;

/** Why core refuses the next resume, if it does. */
let resumeRefusal: string | undefined;

const workflowResources = {
  get: async (): Promise<WorkflowResource> => await Promise.resolve(stored),
  pause: async (): Promise<WorkflowResource> => {
    await Promise.resolve();
    pauses += 1;
    if (refusal !== undefined) {
      const why = refusal;
      refusal = undefined;
      throw new Error(why);
    }
    stored = { ...stored, paused: true };
    return stored;
  },
  resume: async (): Promise<WorkflowResource> => {
    await Promise.resolve();
    if (resumeRefusal !== undefined) {
      const why = resumeRefusal;
      resumeRefusal = undefined;
      throw new Error(why);
    }
    stored = { ...stored, paused: false };
    return stored;
  },
};

const core = {
  withSession: async <T,>(
    action: (session: {
      workflowResources: typeof workflowResources;
    }) => Promise<T>
  ): Promise<T> => await action({ workflowResources }),
};

const isWorkflow = (value: unknown): value is WorkflowResource =>
  typeof value === "object" && value !== null && "paused" in value;

/** General of the workflow's Settings: how it stands, and Pause or Resume. */
const General = () => {
  const loaded: unknown = useRouterState<AnyRouter>({
    select: ({ matches }) => matches.at(-1)?.loaderData,
  });
  const read = isWorkflow(loaded) ? loaded : stored;
  const [changed, setChanged] = useState<WorkflowResource>();
  const { paused } = changed ?? read;
  return (
    <>
      <p>{paused ? "Status: paused" : "Status: running"}</p>
      <PauseControl
        live={1}
        name="Invoices"
        onChange={setChanged}
        paused={paused}
        workflow={read.id}
      />
    </>
  );
};

/**
 * General opened on the workflow, `paused` or not as core reads it: reads
 * it again (`reread`) as the page does once it changes elsewhere.
 */
const opened = async (paused = false) => {
  stored = {
    id: "wf-invoices",
    namespace: "acme",
    name: "invoices",
    title: "Invoices",
    owner: "ada",
    currentVersion: 1,
    liveLabel: "26.12.1",
    role: "builder",
    paused,
    createdAt: "2026-12-01T09:00:00.000Z",
  };
  pauses = 0;
  refusal = undefined;
  resumeRefusal = undefined;
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows/$workflow",
    loader: async () => await workflowResources.get(),
    component: General,
  });
  const opening = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({
      initialEntries: ["/workflows/wf-invoices?view=settings"],
    }),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={opening} />
      </I18nProvider>
    );
    await opening.load();
  });
  await settled();
  return {
    reread: async (): Promise<void> => {
      await act(async () => {
        await opening.invalidate();
      });
      await settled();
    },
  };
};

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === name
  );

/** Presses the button `name`, focused first as a press does. */
const press = async (name: string): Promise<void> => {
  const pressed = button(name);
  if (pressed === undefined) {
    throw new TypeError(`No ${name} button`);
  }
  await act(async () => {
    pressed.focus();
    pressed.click();
    await Promise.resolve();
  });
  await settled();
};

/** The question Pause asks, while it is open: its words, what it says went wrong, and its answers. */
const question = () => {
  const dialog = document.querySelector('[role="alertdialog"]');
  if (dialog === null) {
    return null;
  }
  const answer = (name: string) => {
    const found = [...dialog.querySelectorAll("button")].find(
      (each) => each.textContent.trim() === name
    );
    if (found === undefined) {
      return "none";
    }
    return found.disabled ? "off" : "on";
  };
  return {
    says: dialog.querySelector("p")?.textContent ?? "",
    alert: dialog.querySelector('[role="alert"]')?.textContent ?? "",
    focused: document.activeElement?.textContent?.trim() ?? "",
    keep: answer("Keep it running"),
    pause: answer("Pause it"),
  };
};

/** The text of what has keyboard focus: "page" for nothing. */
const focused = (): string =>
  document.activeElement === null || document.activeElement === document.body
    ? "page"
    : document.activeElement.textContent.trim();

/** What the page says of the workflow, and which of Pause and Resume it offers. */
const page = () => ({
  status: document.querySelector("p")?.textContent ?? "",
  offers: button("Resume") === undefined ? "Pause" : "Resume",
});

describe("pausing a workflow from its settings", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("asks first, saying what a pause loses for good, and the yes pauses it at once, focus on Resume, and Resume back on Pause", async () => {
    await opened();
    await press("Pause");
    const asked = question();
    await press("Pause it");
    const paused = { after: question(), page: page(), focus: focused() };
    await press("Resume");

    expect({
      asked,
      pauses,
      paused,
      resumed: { page: page(), focus: focused() },
    }).toStrictEqual({
      asked: {
        says: "Nothing new starts while it's paused. Scheduled times that pass are skipped, and emails and events that come in are dropped, not started later. Resuming it doesn't bring them back.",
        alert: "",
        focused: "Keep it running",
        keep: "on",
        pause: "on",
      },
      pauses: 1,
      paused: {
        after: null,
        page: { status: "Status: paused", offers: "Resume" },
        focus: "Resume",
      },
      resumed: {
        page: { status: "Status: running", offers: "Pause" },
        focus: "Pause",
      },
    });
  });

  it("changes nothing when its builder keeps it running", async () => {
    await opened();
    await press("Pause");
    await press("Keep it running");

    expect({
      pauses,
      after: question(),
      page: page(),
      focus: focused(),
    }).toStrictEqual({
      pauses: 0,
      after: null,
      page: { status: "Status: running", offers: "Pause" },
      focus: "Pause",
    });
  });

  it("says why in the question when core refuses the pause, its answers there to give again, and pauses nothing", async () => {
    await opened();
    refusal = "Grasp couldn't reach the workflow. Try again.";
    await press("Pause");
    await press("Pause it");
    const asked = question();

    expect({
      asked:
        asked === null
          ? null
          : { alert: asked.alert, keep: asked.keep, pause: asked.pause },
      page: page(),
      paused: stored.paused,
    }).toStrictEqual({
      asked: {
        alert: "Grasp couldn't reach the workflow. Try again.",
        keep: "on",
        pause: "on",
      },
      page: { status: "Status: running", offers: "Pause" },
      paused: false,
    });
  });

  it("asks again without the reason a refused pause gave before", async () => {
    await opened();
    refusal = "Grasp couldn't reach the workflow. Try again.";
    await press("Pause");
    await press("Pause it");
    const refused = question()?.alert;
    await press("Keep it running");
    await press("Pause");

    expect({ refused, again: question()?.alert }).toStrictEqual({
      refused: "Grasp couldn't reach the workflow. Try again.",
      again: "",
    });
  });

  it("says why beside Resume when core refuses to resume it, and nothing of it once it runs again, nor once it is paused again", async () => {
    const { reread } = await opened(true);
    resumeRefusal = "Grasp couldn't reach the workflow. Try again.";
    await press("Resume");
    const refused = document.querySelector('[role="alert"]')?.textContent;
    // Someone else resumes it, and the page reads it again.
    stored = { ...stored, paused: false };
    await reread();
    const running = {
      page: page(),
      alert: document.querySelector('[role="alert"]')?.textContent,
    };
    // Later, someone else pauses it again.
    stored = { ...stored, paused: true };
    await reread();

    expect({
      refused,
      running,
      pausedAgain: {
        page: page(),
        alert: document.querySelector('[role="alert"]')?.textContent,
      },
    }).toStrictEqual({
      refused: "Grasp couldn't reach the workflow. Try again.",
      running: {
        page: { status: "Status: running", offers: "Pause" },
        alert: undefined,
      },
      pausedAgain: {
        page: { status: "Status: paused", offers: "Resume" },
        alert: undefined,
      },
    });
  });
});

/** How a workflow stands, as each test sets it: live, able to run, for a builder who is no admin. */
interface Stood {
  live: number | null;
  paused?: boolean;
  unapproved?: number;
  blocked?: TriggerBlock;
  builder?: boolean;
  admin?: boolean;
}

/** Where a workflow stands: in words in its Settings, and in its bar, with where that leads. */
const standing = async ({
  live,
  paused = false,
  unapproved = 0,
  blocked,
  builder = true,
  admin = false,
}: Stood) => {
  const stands = {
    live,
    paused,
    unapproved,
    blocked: blocked ?? null,
    builder,
    admin,
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <p>
            <WorkflowStatus {...stands} />
          </p>
          <header>
            <BarStatus {...stands} view="runs" workflow="wf-invoices" />
          </header>
        </>
      ),
    }),
    history: createMemoryHistory(),
  });
  const host = document.createElement("div");
  const shown = createRoot(host);
  await act(async () => {
    shown.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  // Its first words: the mark that stands for them in a narrow bar follows.
  const bar = host.querySelector("header [data-slot=badge]");
  const said = {
    settings: host.querySelector("p")?.textContent,
    bar: bar?.textContent,
    leads: decodeURIComponent(bar?.getAttribute("href") ?? ""),
  };
  act(() => {
    shown.unmount();
  });
  return said;
};

describe("where a workflow stands", () => {
  it("is a draft until a version is live, then live, whoever it is shared with", async () => {
    expect([
      await standing({ live: null }),
      await standing({ live: 1 }),
      await standing({ live: null, builder: false }),
    ]).toStrictEqual([
      { settings: "Draft", bar: "Draft", leads: "" },
      { settings: "Live", bar: "Live", leads: "" },
      { settings: "Not live yet", bar: "Draft", leads: "" },
    ]);
  });

  it("says what keeps it from running, and its bar leads to where that is put right, over the view shown", async () => {
    const schedule: TriggerBlock = { kind: "schedule", why: "waiting" };
    expect([
      await standing({ live: 1, paused: true, unapproved: 2 }),
      await standing({ live: 1, unapproved: 2, blocked: schedule }),
      await standing({ live: 1, blocked: schedule }),
      await standing({ live: 1, blocked: schedule, admin: true }),
      await standing({ live: 1, blocked: { kind: "email", why: "refused" } }),
    ]).toStrictEqual([
      {
        settings: "Paused",
        bar: "Paused",
        leads: "/workflows/wf-invoices?view=settings",
      },
      {
        settings: "Can’t run until an admin approves what it uses",
        bar: "Needs approval",
        leads: "/workflows/wf-invoices?view=runs&section=files",
      },
      {
        settings: "Waiting for an admin to allow its schedule",
        bar: "Schedule approval",
        leads: "/workflows/wf-invoices?view=runs&section=triggers",
      },
      {
        settings: "Waiting for an admin to allow its scheduleAllow it",
        bar: "Schedule approval",
        leads: "/inbox",
      },
      {
        settings: "Its trigger can't start it",
        bar: "Trigger blocked",
        leads: "/workflows/wf-invoices?view=runs&section=triggers",
      },
    ]);
  });

  it("leads nowhere someone who only uses it can do nothing", async () => {
    expect([
      await standing({ live: 1, paused: true, builder: false }),
      await standing({ live: 1, unapproved: 2, builder: false }),
    ]).toStrictEqual([
      { settings: "Paused", bar: "Paused", leads: "" },
      {
        settings: "Can’t run until an admin approves what it uses",
        bar: "Needs approval",
        leads: "",
      },
    ]);
  });
});
