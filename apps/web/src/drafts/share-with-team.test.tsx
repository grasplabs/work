// @vitest-environment happy-dom
import type { DraftCheck, DraftRead } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { ShareWithTeam } from "./share-with-team.tsx";

// Publish's dialog on a workflow's page, against core's drafts as the page
// reaches them over RPC, faked: where it stands names the version live by
// its label (`YY.MM.N`), as an App's does.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** Who is signed in: the workflow's builder. */
const ada: Identity = {
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

/** A workflow's draft over version 3, its definition changed. */
const draft: DraftRead = {
  subject: { kind: "workflow", id: "workflow-1" },
  base: 3,
  changed: [],
  deleted: [],
  definitionChanged: true,
  revision: 4,
  updatedAt: "2026-12-01T09:00:00.000Z",
  updatedBy: "ada",
  liveOutdated: false,
};

/** Shows the bar for workflow-1, live at version 3 labelled `label`. */
const shown = async (
  label: string | null,
  {
    alone = true,
    draftBlocked = false,
  }: { alone?: boolean; draftBlocked?: boolean } = {}
): Promise<void> => {
  const drafts = {
    check: async (): Promise<DraftCheck> => {
      await Promise.resolve();
      return { revision: 4, passed: true, problems: [] };
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { drafts: typeof drafts }) => Promise<T>
    ): Promise<T> => await action({ drafts }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  // The shell, whose context names who is signed in, with Grasp's chat
  // beside the page, as the app's has it.
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity: ada }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => (
      <ShareWithTeam
        alone={alone}
        draft={draft}
        draftBlocked={draftBlocked}
        members={[]}
        running={false}
        shared={{
          subject: { kind: "workflow", id: "workflow-1" },
          name: "Invoices",
          owner: "ada",
          live: 3,
          liveLabel: label,
        }}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory(),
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
};

/** Opens Publish's dialog. */
const openPublish = async (): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent.trim() === "Publish")
      ?.click();
    await settled();
  });
};

/** Where Publish's dialog says it stands: its first fact. */
const stands = (): string | undefined =>
  document
    .querySelector(
      '[data-slot="dialog-content"] [data-slot="key-value-list"] dd'
    )
    ?.textContent.trim();

describe("Publish's dialog on a workflow's page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("names the version live by its label, as an App's", async () => {
    await shown("26.12.3");
    await openPublish();

    expect(stands()).toBe("Live, 26.12.3; changes not live yet");
  });

  it("renders Share and Publish as text-only buttons on wide bars while keeping the narrow icon button", async () => {
    await shown("26.12.3", { alone: false });

    const buttons = [...document.querySelectorAll("button")];
    const share = buttons.find((each) => each.textContent.trim() === "Share");
    const publishWide = buttons.find(
      (each) => each.textContent.trim() === "Publish"
    );
    const publishNarrow = buttons.find(
      (each) =>
        each.textContent.trim() === "" &&
        each.getAttribute("aria-label") === "Publish"
    );

    expect({
      shareVariant: share?.dataset.variant,
      shareHasIcon: share?.querySelector("svg") !== null,
      publishVariant: publishWide?.dataset.variant,
      publishHasIcon: publishWide?.querySelector("svg") !== null,
      narrowVariant: publishNarrow?.dataset.variant,
      narrowSize: publishNarrow?.dataset.size,
      narrowHasIcon: publishNarrow?.querySelector("svg") !== null,
    }).toStrictEqual({
      shareVariant: "outline",
      shareHasIcon: false,
      publishVariant: "default",
      publishHasIcon: false,
      narrowVariant: "default",
      narrowSize: "icon-sm",
      narrowHasIcon: true,
    });
  });

  it("keeps wide Publish quiet and text-only while keeping the narrow icon when publishing is blocked", async () => {
    await shown("26.12.3", { alone: false, draftBlocked: true });

    const buttons = [...document.querySelectorAll("button")];
    const publishWide = buttons.find(
      (each) => each.textContent.trim() === "Publish"
    );
    const publishNarrow = buttons.find(
      (each) =>
        each.textContent.trim() === "" &&
        each.getAttribute("aria-label") === "Publish"
    );

    expect({
      variant: publishWide?.dataset.variant,
      hasIcon: publishWide?.querySelector("svg") !== null,
      narrowVariant: publishNarrow?.dataset.variant,
      narrowHasIcon: publishNarrow?.querySelector("svg") !== null,
    }).toStrictEqual({
      variant: "outline",
      hasIcon: false,
      narrowVariant: "outline",
      narrowHasIcon: true,
    });
  });
});
