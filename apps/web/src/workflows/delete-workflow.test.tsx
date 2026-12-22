import type { MemberRole } from "@grasp-os/shared/subject-members";
// @vitest-environment happy-dom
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

import { LeaveConfirmDialog } from "../pages/leave-confirm-dialog.tsx";
import { DeleteWorkflow } from "./delete-workflow.tsx";
import { useLeaveUnsaved } from "./use-leave-unsaved.ts";

// Deleting a workflow from its page, against core's workflowResources as
// the page reaches them over RPC, faked: nothing is deleted until the
// builder confirms; an admin may release its name as it goes; what core
// refuses is said and the page stays; a release core refuses says the
// workflow is gone but its name isn't free; and anyone who doesn't build
// it is offered nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** A step of the workflow with something typed that can't be saved, as its page guards it. */
const Unfinished = () => {
  const leave = useLeaveUnsaved({ state: "stuck", onShow: () => {} });
  return <LeaveConfirmDialog {...leave} />;
};

/** Whether the page asks before it is left. */
const asksToLeave = (): boolean =>
  [...document.querySelectorAll('[role="alertdialog"]')].some((each) =>
    each.textContent.includes("Leave this page?")
  );

/** The section for a reader in `role`, core refusing as `refuses` says. */
const shown = async (
  role: MemberRole,
  admin: boolean,
  refuses: { delete?: string; release?: string } = {},
  unfinished = false
) => {
  const asked: unknown[] = [];
  const workflowResources = {
    delete: async (id: string) => {
      await Promise.resolve();
      asked.push({ delete: id });
      if (refuses.delete !== undefined) {
        throw new Error(refuses.delete);
      }
    },
    releaseName: async (name: string) => {
      await Promise.resolve();
      asked.push({ releaseName: name });
      if (refuses.release !== undefined) {
        throw new Error(refuses.release);
      }
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources }),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <>
        <DeleteWorkflow
          admin={admin}
          resource={{ id: "workflow-1", name: "invoices", title: null, role }}
        />
        {unfinished ? <Unfinished /> : null}
      </>
    ),
  });
  const list = createRoute({
    getParentRoute: () => rootRoute,
    path: "/workflows",
    component: () => <p>The workflows</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, list]),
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
  return {
    asked,
    at: () => router.state.location.pathname,
    leave: async () => {
      await act(async () => {
        router.history.push("/workflows");
        await settled();
      });
    },
  };
};

/**
 * A button's words, as shown: a Damsko Button that says how its press went
 * stacks its words over the words for each state, in one cell, the words
 * first; the others are what it keeps for its width.
 */
const shownWords = (each: Element): string =>
  (
    each.querySelector(
      "[data-slot=button-content] > span:first-child:not(:only-child)"
    ) ?? each
  ).textContent.trim();

/** Presses the button whose text is `text` (the last one: a dialog's own comes last). */
const press = async (text: string): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .findLast((each) => shownWords(each) === text)
      ?.click();
    await settled();
  });
};

/** Ticks the release box. */
const tickRelease = async (): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLElement>('[role="checkbox"]')?.click();
    await settled();
  });
};

describe("deleting a workflow from its page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("deletes it only once a builder confirms, then goes to the workflows, offering no release to a builder who isn't an admin", async () => {
    const { asked, at } = await shown("builder", false);
    await press("Delete");
    const beforeConfirming = [...asked];
    const offersRelease = document.body.textContent.includes(
      "Also free up its name"
    );
    await press("Delete the workflow");

    expect({ beforeConfirming, offersRelease, asked, at: at() }).toStrictEqual({
      beforeConfirming: [],
      offersRelease: false,
      asked: [{ delete: "workflow-1" }],
      at: "/workflows",
    });
  });

  it("leaves a workflow it deleted without asking about what was typed there, as leaving it otherwise does", async () => {
    const { at, leave } = await shown("builder", false, {}, true);
    await leave();
    const before = { asks: asksToLeave(), at: at() };
    await press("Stay");
    await press("Delete");
    await press("Delete the workflow");

    expect({
      before,
      after: { asks: asksToLeave(), at: at() },
    }).toStrictEqual({
      before: { asks: true, at: "/" },
      after: { asks: false, at: "/workflows" },
    });
  });

  it("releases its name too, after deleting it, when an admin asks", async () => {
    const { asked, at } = await shown("builder", true);
    await press("Delete");
    await tickRelease();
    await press("Delete the workflow");

    expect({ asked, at: at() }).toStrictEqual({
      asked: [{ delete: "workflow-1" }, { releaseName: "invoices" }],
      at: "/workflows",
    });
  });

  it("says what core refuses, releasing nothing and staying on the page", async () => {
    const bound =
      "This workflow can't be deleted: another workflow or a trigger still uses it.";
    const { asked, at } = await shown("builder", true, { delete: bound });
    await press("Delete");
    await tickRelease();
    await press("Delete the workflow");

    expect({
      asked,
      at: at(),
      said: document.body.textContent.includes(bound),
    }).toStrictEqual({
      asked: [{ delete: "workflow-1" }],
      at: "/",
      said: true,
    });
  });

  it("says the workflow is gone but its name isn't free when core refuses the release", async () => {
    const pinned =
      "This name is still used by another workflow, a trigger, an App or a run that hasn't ended. You can free it up once nothing uses it.";
    const { at } = await shown("builder", true, { release: pinned });
    await press("Delete");
    await tickRelease();
    await press("Delete the workflow");

    expect({
      at: at(),
      said: document.body.textContent.includes(
        `The workflow is deleted, but its name couldn't be freed up: ${pinned}`
      ),
    }).toStrictEqual({ at: "/", said: true });
  });

  it("offers someone who doesn't build it nothing", async () => {
    await shown("user", true);

    expect(document.body.textContent).not.toContain("Delete");
  });
});
