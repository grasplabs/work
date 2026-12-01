// @vitest-environment happy-dom
import { setTimeout as sleep } from "node:timers/promises";

import type { BindingApprovalItem } from "@grasp-os/shared/waiting";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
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

import { ItemDetail } from "./item-detail.tsx";
import { inboxItems } from "./items.ts";
import type { Waiting } from "./waiting.ts";

// A workflow's bindings that wait on an admin, in the inbox, against core's
// workflowResources as the page reaches them over RPC, faked: each binding
// core offers targets for is approved with exactly the chosen target, for
// the version shown; a connector it offers none for leads to the
// workflow's page, where such kinds are offered targets, and a binding
// nothing serves says it needs a grant; neither offers anything to press.
// Opened in place of an item just answered, Approve waits a moment; once
// an approval is through or refused, the inbox is told it landed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const readAt = "2026-10-30T12:00:00.000Z";

const item: BindingApprovalItem = {
  kind: "bindingApproval",
  id: "bindingApproval:workflow-quotes:2",
  at: null,
  urgent: true,
  waitsOn: { type: "admin" },
  verdicts: [],
  pending: {
    workflow: { id: "workflow-quotes", name: "Quotes" },
    version: 2,
    bindings: [
      {
        alias: "summary",
        kind: "model",
        contractId: "summary-v1",
        offered: [
          {
            target: { kind: "model", model: "openai/gpt-5" },
            label: "openai/gpt-5",
          },
          {
            target: { kind: "model", model: "anthropic/claude" },
            label: "anthropic/claude",
          },
        ],
      },
      {
        alias: "crm",
        kind: "connector",
        contractId: "crm/contacts",
        offered: [],
      },
      {
        alias: "docs",
        kind: "brain",
        contractId: "docs-v1",
        offered: [],
      },
    ],
  },
};

/**
 * The item's detail, with what core was asked to approve: `arriving` in
 * place of an item just answered; `refused`, core refuses each approval.
 */
const shown = async ({
  arriving = false,
  refused = false,
}: { arriving?: boolean; refused?: boolean } = {}) => {
  const approved: { id: string; input: unknown }[] = [];
  const workflowResources = {
    approveBinding: async (id: string, input: unknown) => {
      await Promise.resolve();
      approved.push({ id, input });
      if (refused) {
        throw workflowResourceErrors.create("workflow.binding_conflict");
      }
      return {};
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> => await action({ workflowResources }),
  };
  const waiting = {
    held: { state: "ready", data: [] },
    outcomes: { state: "ready", data: [] },
    notifications: {
      state: "ready",
      data: { page: { notifications: [], unread: 0 } },
    },
    reconnect: { state: "ready", data: [] },
    requests: undefined,
    decisions: { state: "ready", data: [] },
    heldStarts: { state: "ready", data: [] },
    bindings: { state: "ready", data: [item] },
  } satisfies Waiting;
  const [shownItem] = inboxItems(
    waiting,
    { role: "admin", staff: false, name: "Ada Admin" },
    readAt
  );
  if (shownItem === undefined) {
    throw new Error("No item");
  }
  const said: string[] = [];
  const told = { landed: 0, refused: 0 };
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <ItemDetail
        arriving={arriving}
        gone={false}
        item={shownItem}
        onLanded={() => {
          told.landed += 1;
        }}
        onRefused={() => {
          told.refused += 1;
        }}
        onSaid={(line) => {
          said.push(line);
        }}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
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
  return { approved, said, told, title: shownItem.title };
};

/** Lets an approval and the read after it settle. */
const settle = async () => {
  await act(async () => {
    await sleep(0);
  });
};

/** The button named `name`. */
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === name
  );

describe("a workflow's bindings in the inbox", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("approves a binding with exactly the target chosen, for the version shown", async () => {
    const { approved, said, title } = await shown();
    // The target is chosen as a person does: the list opened, its option pressed.
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="What summary reaches"]')
        ?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((each) => each.textContent?.trim() === "anthropic/claude")
        ?.click();
      await Promise.resolve();
    });
    await act(async () => {
      button("Approve summary")?.click();
      await Promise.resolve();
    });

    expect({ title, approved, said }).toStrictEqual({
      title: "Approve what Quotes reaches",
      approved: [
        {
          id: "workflow-quotes",
          input: {
            alias: "summary",
            target: { kind: "model", model: "anthropic/claude" },
            reviewed: { version: 2 },
          },
        },
      ],
      said: ["Approved: summary of Quotes."],
    });
  });

  it("leads to the workflow's page for a connector it offers no target for, and says a binding nothing serves needs a grant, with nothing to press", async () => {
    await shown();

    expect({
      approve: [button("Approve crm"), button("Approve docs")],
      grant: document.body.textContent.includes(
        "Nothing this workflow has access to can be used for this. Give the workflow the access it needs, or try again later."
      ),
      leads: [...document.querySelectorAll("a")]
        .filter(
          (link) =>
            link.textContent.trim() === "Approve it on the workflow's page"
        )
        .map((link) => link.getAttribute("href")),
    }).toStrictEqual({
      approve: [undefined, undefined],
      grant: true,
      leads: ["/workflows/workflow-quotes?view=settings&section=files"],
    });
  });

  it("holds Approve a moment when it opens in place of an item just answered, and says why", async () => {
    const { approved } = await shown({ arriving: true });
    const arrived = {
      disabled: button("Approve summary")?.disabled,
      pause: document.body.textContent.includes(
        "Its answers can be used in a moment"
      ),
    };
    await act(async () => {
      button("Approve summary")?.click();
      await Promise.resolve();
    });
    const pressedEarly = approved.length;
    // Longer than the pause the arriving item's answers hold for.
    await act(async () => {
      await sleep(1100);
    });

    expect({
      arrived,
      pressedEarly,
      later: button("Approve summary")?.disabled,
    }).toStrictEqual({
      arrived: { disabled: true, pause: true },
      pressedEarly: 0,
      later: false,
    });
  });

  it.each([
    { refused: false, landed: 1, kept: 0, alerts: 0 },
    { refused: true, landed: 1, kept: 1, alerts: 1 },
  ])(
    "tells the inbox an approval landed, so focus that fell goes to the item's heading (refused: $refused)",
    async ({ refused, ...expected }) => {
      const { told } = await shown({ refused });
      await act(async () => {
        button("Approve summary")?.click();
        await Promise.resolve();
      });
      await settle();

      expect({
        landed: told.landed,
        kept: told.refused,
        alerts: document.querySelectorAll("[role='alert']").length,
      }).toStrictEqual(expected);
    }
  );
});
