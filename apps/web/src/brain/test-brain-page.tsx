import type { Workspace } from "@grasp-os/shared/brain";
import type { ChatMessage, ChatUpdate } from "@grasp-os/shared/chat";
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

import { FrameLevels } from "../frame/sidebar.tsx";
import { Route as noteRoute } from "../routes/_shell.brain.$noteId.tsx";
import { Route as indexRoute } from "../routes/_shell.brain.index.tsx";
import { Route as sectionRoute } from "../routes/_shell.brain.sections.$sectionId.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { useBrainSection } from "./brain-section.tsx";
import { buildBrain } from "./brain.ts";

// The Brain's own pages mounted for a DOM test, as the app's router has
// them under the shell: the brain's layout, the whole brain or a region,
// the list of a section and a note's own page; and a core whose chat shows
// Grasp's thinking in the brain.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The pages' own code, which their routes' components bring in files of their
// own (the router plugin's code splitting): fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is.
await brainRoute.options.component?.preload?.();
await indexRoute.options.component?.preload?.();
await sectionRoute.options.component?.preload?.();
await noteRoute.options.component?.preload?.();

let root: Root | undefined;

const identity: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/** The page the person came to the Brain from, where Back leads. */
const elsewhere = { href: "/chat", pathname: "/chat", search: {} };

/** The sidebar while the Brain is open: its level, as the frame draws it. */
const BrainSidebar = () => (
  <FrameLevels section={useBrainSection(identity, elsewhere)}>
    {null}
  </FrameLevels>
);

/** The Brain's own pages, at `start`, from `workspace`: the whole brain, a part's page and a note's. */
export const brainOn = async (
  start: string,
  workspace: Workspace,
  core: object = {},
  role = "member"
) => {
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <BrainSidebar />
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: someone signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role } }),
  });
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace) },
    }),
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(placed);
  const indexAt = { path: "/", getParentRoute: () => brain };
  // SAFETY: as above.
  const index = indexRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    indexAt as Parameters<typeof indexRoute.update>[0]
  );
  const sectionAt = {
    path: "sections/$sectionId",
    getParentRoute: () => brain,
  };
  // SAFETY: as above.
  const section = sectionRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    sectionAt as Parameters<typeof sectionRoute.update>[0]
  );
  const noteAt = { path: "$noteId", getParentRoute: () => brain };
  // SAFETY: as above.
  const note = noteRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    noteAt as Parameters<typeof noteRoute.update>[0]
  );
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([index, section, note])]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core },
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
  return router;
};

/** A chat in which Grasp showed its thinking in the brain, on a core that answers its watch. */
export const coreWithThinking = () => {
  const at = "2026-12-10T09:00:00.000Z";
  const messages: ChatMessage[] = [
    { id: 1, role: "user", text: "Same pain anywhere?", at },
    {
      id: 2,
      role: "result",
      callId: "c1",
      text: "Shown in the brain.",
      failed: false,
      thinking: {
        text: "Reading what each team says slows it down",
        notes: ["team-service", "team-mortgage"],
        shape: "same-pain",
        move: "teams",
      },
      at,
    },
  ];
  const chats = {
    watch: async (
      _chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      onUpdate({
        messages,
        partial: null,
        running: false,
        stopped: null,
        cutOff: false,
        worked: [],
        seenUpTo: 2,
      });
      return await Promise.withResolvers<never>().promise;
    },
    markRead: async () => await Promise.resolve(0),
  };
  return {
    withSession: async <T,>(
      run: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await run({ chats }),
  };
};

/** Takes the pages a test mounted down again. */
export const unmountBrain = () => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};
