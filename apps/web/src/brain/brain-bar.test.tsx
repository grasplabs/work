// @vitest-environment happy-dom
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../test-dom.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The Brain renders without a page top bar; on a note (`/$noteId`), its
// borderless inline crumbs name the note shown (`current-page.ts`): they
// change in the same frame as the note beneath them, its skeleton
// included, never ahead of it; and leaving the Brain for a page that
// reads first leaves the crumbs as they are until that page's skeleton
// replaces the Brain.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The layout's own code, which its route's component brings in a file of its
// own (the router plugin's code splitting): fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is.
await brainRoute.options.component?.preload?.();

let root: Root | undefined;

/** Whether `selector` matches in the document now. */
const shownNow = (selector: string): boolean =>
  document.querySelector(selector) !== null;

/** Whether any top bar renders (`[data-slot="app-shell-header"]`). */
const hasTopBar = (): boolean =>
  document.querySelector('[data-slot="app-shell-header"]') !== null;

/**
 * The note's borderless crumbs, as read; none when no crumbs show
 * (React hides a page left while the next one's skeleton shows:
 * `display: none`).
 */
const crumbs = (): string | null => {
  const shown = [...document.querySelectorAll('[data-slot="breadcrumb"]')].find(
    (nav) => nav.closest('[style*="display: none"]') === null
  );
  return shown?.textContent ?? null;
};

const NotePage = () => {
  const { noteId } = useParams({ strict: false });
  return <p data-page={noteId}>{noteId}</p>;
};

/**
 * The Brain, on `start`, beside the app's pages: `sources` and
 * `team-service` (`Front office`) show at once; `team-finance` (`Back
 * office`) and an App read before they show until their gate opens,
 * each with its skeleton (`data-skeleton`); `skills` leads on to
 * `team-service`; `team-compliance` (`Back office`) fails to read.
 */
const brainOn = async (start: string) => {
  const gates = {
    note: Promise.withResolvers<boolean>(),
    app: Promise.withResolvers<boolean>(),
  };
  const workspace = testWorkspace();
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
  });
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    // The brain as its layout reads it.
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace) },
    }),
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(placed);
  const page = (path: string, name: string) =>
    createRoute({
      getParentRoute: () => brain,
      path,
      component: () => <p data-page={name}>{name}</p>,
    });
  const note = createRoute({
    getParentRoute: () => brain,
    path: "$noteId",
    loader: async ({ params }) => {
      if (params.noteId === "team-finance") {
        return await gates.note.promise;
      }
      if (params.noteId === "team-compliance") {
        throw new Error("The note couldn't be read");
      }
      return true;
    },
    pendingComponent: () => <p data-skeleton="Finance">Loading</p>,
    errorComponent: () => <p data-failed="Compliance">Not loaded</p>,
    component: NotePage,
  });
  const skills = createRoute({
    getParentRoute: () => brain,
    path: "skills",
    beforeLoad: () => {
      // oxlint-disable-next-line typescript/only-throw-error -- the router redirects on a thrown redirect
      throw redirect({
        to: "/brain/$noteId",
        params: { noteId: "team-service" },
      });
    },
  });
  const app = createRoute({
    getParentRoute: () => shell,
    path: "apps/$app",
    loader: async () => await gates.app.promise,
    pendingComponent: () => <p data-skeleton="App">Loading</p>,
    component: () => <p data-page="App">App</p>,
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        brain.addChildren([page("sources", "Sources"), note, skills]),
        app,
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core: {} },
    // A page's skeleton as soon as a task has passed, never in between.
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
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
  /** Goes to `to`, its params `params`: what ends once its page shows. */
  const go = async (
    to: string,
    params?: Record<string, string>
  ): Promise<void> => {
    let went: Promise<void> = Promise.resolve();
    act(() => {
      went = router.navigate({ to, params });
    });
    await went;
  };
  return { gates, go };
};

describe("the Brain's headerless layout", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("renders without a top bar on subpages such as Sources", async () => {
    await brainOn("/brain/sources");
    expect({
      topBar: hasTopBar(),
      crumbs: crumbs(),
      sources: shownNow('[data-page="Sources"]'),
    }).toStrictEqual({
      topBar: false,
      crumbs: null,
      sources: true,
    });
  });

  it("updates borderless note crumbs when a note that reads first shows its skeleton, not before", async () => {
    const { gates, go } = await brainOn("/brain/team-service");
    const opened = go("/brain/$noteId", { noteId: "team-finance" });
    // Asked for, but Customer service still shows: its crumbs with it.
    const asked = {
      topBar: hasTopBar(),
      crumbs: crumbs(),
      service: shownNow('[data-page="team-service"]'),
    };
    await untilShown('[data-skeleton="Finance"]');
    const skeleton = { topBar: hasTopBar(), crumbs: crumbs() };
    gates.note.resolve(true);
    await act(async () => {
      await opened;
    });

    expect({
      asked,
      skeleton,
      shown: { topBar: hasTopBar(), crumbs: crumbs() },
    }).toStrictEqual({
      asked: { topBar: false, crumbs: "Brain/Front office", service: true },
      skeleton: { topBar: false, crumbs: "Brain/Back office" },
      shown: { topBar: false, crumbs: "Brain/Back office" },
    });
  });

  it("keeps its note crumbs while the Brain shows, leaving it for a page that reads first, until that page's skeleton shows", async () => {
    const { gates, go } = await brainOn("/brain/team-service");
    const left = go("/apps/$app", { app: "invoices" });
    const asked = {
      topBar: hasTopBar(),
      crumbs: crumbs(),
      service: shownNow('[data-page="team-service"]'),
    };
    await untilShown('[data-skeleton="App"]');
    const skeleton = { topBar: hasTopBar(), crumbs: crumbs() };
    gates.app.resolve(true);
    await act(async () => {
      await left;
    });

    expect({ asked, skeleton }).toStrictEqual({
      asked: { topBar: false, crumbs: "Brain/Front office", service: true },
      skeleton: { topBar: false, crumbs: null },
    });
  });

  it("names the note it ends on: after a link that leads on, a note that failed, and two asked for in a row", async () => {
    const { go } = await brainOn("/brain/sources");
    await go("/brain/skills");
    await untilShown('[data-page="team-service"]');
    const ledOn = crumbs();
    await go("/brain/$noteId", { noteId: "team-compliance" });
    await untilShown('[data-failed="Compliance"]');
    const failed = crumbs();
    // Finance, then Customer service before Finance came.
    const first = go("/brain/$noteId", { noteId: "team-finance" });
    await act(async () => {
      await go("/brain/$noteId", { noteId: "team-service" });
    });
    // The first, overtaken, ends as well; on Customer service.
    await act(async () => {
      await first;
    });
    await untilShown('[data-page="team-service"]');

    expect({ ledOn, failed, twoInARow: crumbs() }).toStrictEqual({
      ledOn: "Brain/Front office",
      failed: "Brain/Back office",
      twoInARow: "Brain/Front office",
    });
  });
});
