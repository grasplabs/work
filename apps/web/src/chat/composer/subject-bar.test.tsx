// @vitest-environment happy-dom
import type { App } from "@grasp-os/shared/apps";
import type { ChatWork } from "@grasp-os/shared/chat";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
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

import { workOf } from "../builds.tsx";
import type { NamedWork } from "../builds.tsx";
import type { ChatScope } from "../chat-scope.ts";
import { useSubjectBar } from "./subject-bar.tsx";

// What the chat is about and what it worked on, on the band above its box:
// what it is bound to, or else the App it changed last, a way into its
// workspace, which a chat about something else never follows; the rest behind "+N", the latest first, each a way into its
// own; building only where the running turn wrote its draft.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** App `app`, named `name`, whose draft the chat last wrote at `updatedAt`. */
const drafted = (app: string, name: string, updatedAt: string): NamedWork => {
  const work: ChatWork = { kind: "app", id: app, updatedAt, callId: null };
  return { work, name };
};

const drafts = [
  drafted("app-ledger", "Ledger", "2026-11-08T09:00:00.000Z"),
  drafted("app-intake", "Intake", "2026-11-08T11:00:00.000Z"),
  drafted("app-desk", "Desk", "2026-11-08T10:00:00.000Z"),
];

/** App `id`, named `name`, as the person's list of Apps holds it. */
const appNamed = (id: string, name: string): App => ({
  id: appIdSchema.parse(id),
  name,
  description: "",
  owner: "user-owner",
  responsible: "user-owner",
  audience: null,
  blueprint: null,
  currentVersion: 1,
  liveLabel: "26.11.1",
  archived: false,
  link: null,
  process: null,
  createdAt: "2026-10-01T09:00:00.000Z",
});

/** Workflow `id`, named `name`, as the person's list of workflows holds it. */
const workflowNamed = (id: string, name: string): WorkflowResource => ({
  id,
  namespace: "grasp",
  name,
  title: null,
  owner: "user-owner",
  currentVersion: 1,
  liveLabel: "26.12.1",
  role: "builder",
  process: null,
  paused: false,
  createdAt: "2026-10-01T09:00:00.000Z",
});

/** What the chat worked on, as core lists it: `kind` `id`, by its ID alone. */
const work = (kind: ChatWork["kind"], id: string): ChatWork => ({
  kind,
  id,
  updatedAt: "2026-11-08T09:00:00.000Z",
  callId: null,
});

let root: Root | undefined;

/** The band's line and "+N", as the box draws them in its banner. */
const Bar = (props: Parameters<typeof useSubjectBar>[0]) => {
  const bar = useSubjectBar(props);
  return bar === undefined ? null : (
    <div data-slot="prompt-input-subject-bar">
      <span data-slot="line">{bar.line}</span>
      {bar.more}
    </div>
  );
};

const shown = async (
  bound: ChatScope["bound"],
  worked: NamedWork[],
  since?: string
) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <Bar
          chatId="chat-1"
          since={since}
          bound={bound}
          viewing={undefined}
          work={worked}
        />
      ),
    }),
    history: createMemoryHistory(),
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
};

const bar = (): Element => {
  const found = document.querySelector(
    '[data-slot="prompt-input-subject-bar"]'
  );
  if (found === null) {
    throw new Error("No bar");
  }
  return found;
};

/** The bar's line: what leads it, a link or a name, whether it says it builds, and "+N". */
const line = () => {
  const link = bar().querySelector("a");
  return {
    lead: (link ?? bar().querySelector('[data-slot="line"]'))?.textContent,
    building: bar().textContent.includes("Building…"),
    href: link?.getAttribute("href") ?? null,
    more: bar().querySelector("button")?.textContent ?? null,
  };
};

/** Opens "+N" and reads what it lists: each by name and where it goes. */
const listed = async () => {
  const more = bar().querySelector("button");
  if (more === null) {
    throw new Error("Nothing more");
  }
  await act(async () => {
    more.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 })
    );
    more.click();
    await Promise.resolve();
  });
  return [...document.querySelectorAll('[role="menuitem"]')].map((item) => ({
    name: item.textContent,
    href: item.getAttribute("href"),
  }));
};

describe(useSubjectBar, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("leads with the App the chat changed last, building where the running turn wrote it, and lists the rest behind +N, latest first", async () => {
    await shown(undefined, drafts, "2026-11-08T10:30:00.000Z");
    const first = line();

    expect({ first, rest: await listed() }).toStrictEqual({
      first: {
        lead: "Intake",
        building: true,
        href: "/apps/app-intake?env=draft",
        more: "+2",
      },
      rest: [
        { name: "Desk", href: "/apps/app-desk?env=draft" },
        { name: "Ledger", href: "/apps/app-ledger?env=draft" },
      ],
    });
  });

  it("shows nothing building while the running turn has written no App", async () => {
    await shown(undefined, drafts, "2026-11-08T12:00:00.000Z");

    expect(line()).toStrictEqual({
      lead: "Intake",
      building: false,
      href: "/apps/app-intake?env=draft",
      more: "+2",
    });
  });

  it("leads with what the chat is about, not a link where it is built, and lists the rest of what the chat worked on", async () => {
    await shown(
      { kind: "app", id: "app-desk", name: "Desk", here: true },
      drafts
    );
    const first = line();

    expect({ first, rest: await listed() }).toStrictEqual({
      first: { lead: "Desk", building: false, href: null, more: "+2" },
      rest: [
        { name: "Intake", href: "/apps/app-intake?env=draft" },
        { name: "Ledger", href: "/apps/app-ledger?env=draft" },
      ],
    });
  });

  it("lists only what the person's own lists hold, never one removed since or lost, which core names by its ID alone", async () => {
    const named = workOf({
      builds: {
        apps: [appNamed("app-desk", "Desk")],
        workflows: [workflowNamed("flow-intake", "Intake")],
        worked: [
          work("app", "app-removed"),
          work("app", "app-desk"),
          work("workflow", "flow-lost"),
          work("workflow", "flow-intake"),
        ],
      },
      failure: undefined,
      retrying: false,
      retry: () => {
        // Never asked here.
      },
    });
    await shown(undefined, named);
    const first = line();

    expect({ first, rest: await listed() }).toStrictEqual({
      first: {
        lead: "Desk",
        building: false,
        href: "/apps/app-desk?env=draft",
        more: "+1",
      },
      rest: [
        {
          name: "Intake",
          href: "/workflows/flow-intake",
        },
      ],
    });
  });

  it("shows the subject alone where the chat worked on nothing else", async () => {
    await shown({ kind: "app", id: "app-desk", name: "Desk", here: true }, []);

    expect(line()).toStrictEqual({
      lead: "Desk",
      building: false,
      href: null,
      more: null,
    });
  });
});
