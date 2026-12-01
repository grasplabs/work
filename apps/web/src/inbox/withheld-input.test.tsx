// @vitest-environment happy-dom
import type { UnknownOutcome } from "@grasp-os/shared/connect";
import {
  connectionIdSchema,
  runIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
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

// A run's call of unknown outcome in the inbox, as core lists it
// (GRA-1999): while the run may still read what it read, its input is
// there to read; once core withholds it, the inbox shows why, nothing of
// it, and only what sends nothing: "It happened".

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const readAt = "2026-11-17T12:00:00.000Z";
const workflowId = workflowResourceIdSchema.parse("workflow-mail");
const context = {
  type: "workflowRun" as const,
  workflowId,
  runId: runIdSchema.parse("run-1"),
};
const input = JSON.stringify({ to: "ben@acme.test", subject: "Invoice 42" });

/** A send of the run whose answer was lost, as core lists it. */
const lostSend: UnknownOutcome = {
  key: {
    subject: { type: "workflow", workflowId },
    connectionId: connectionIdSchema.parse("connection-1"),
    action: "mail.send",
    idempotencyKey: "run-1:send:task",
  },
  connectionName: "Outlook",
  resource: null,
  input,
  sentAt: "2026-11-17T10:00:00.000Z",
  claim: 1,
  origin: {
    mode: "workflow",
    appVersion: null,
    permissionId: "permission-1",
    context,
  },
  cursor: "1.a",
};

/** A button's words as a screen reader hears them: what is hidden from it left out. */
const wordsOf = (element: HTMLElement): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
};

/** What `node`, rendered in a router, shows: its text and its buttons, by label, each whether it is off. */
const rendered = async (node: () => React.ReactNode) => {
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: node,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory(),
    context: { core: {} },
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
  const buttons = [...host.querySelectorAll("button")];
  return {
    text: host.textContent ?? "",
    // Each act by its label, whether it is off.
    actions: Object.fromEntries(
      buttons
        .map(
          (button) =>
            [
              wordsOf(button),
              // Out of use, or out of use but reached by Tab to hear why.
              button.disabled ||
                button.getAttribute("aria-disabled") === "true",
            ] as const
        )
        .filter(([label]) =>
          ["Confirm", "Decline", "It happened", "It didn't happen"].includes(
            label
          )
        )
    ),
  };
};

/** The inbox item of `lost`, opened. */
const opened = async ({ lost = [] }: { lost?: UnknownOutcome[] }) => {
  const waiting = {
    held: { state: "ready", data: [] },
    outcomes: { state: "ready", data: lost },
    notifications: {
      state: "ready",
      data: { page: { notifications: [], unread: 0 } },
    },
    reconnect: { state: "ready", data: [] },
    requests: undefined,
    decisions: { state: "ready", data: [] },
    heldStarts: { state: "ready", data: [] },
    bindings: { state: "ready", data: [] },
  } satisfies Waiting;
  const [item] = inboxItems(
    waiting,
    { role: "user", staff: false, name: "Ada" },
    readAt
  );
  if (item === undefined) {
    throw new Error("No item");
  }
  return await rendered(() => (
    <ItemDetail
      arriving={false}
      gone={false}
      item={item}
      onLanded={() => {}}
      onRefused={() => {}}
      onSaid={() => {}}
    />
  ));
};

describe("a run's lost write in the inbox", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says a lost write can't be shown for now while it can't be checked, and only takes that it happened", async () => {
    const { input: _input, ...unshown } = lostSend;
    const { text, actions } = await opened({
      lost: [{ ...unshown, input: null, withheld: "unchecked" }],
    });

    expect({
      shows: text.includes("Invoice 42"),
      says: text.includes("What was sent can't be shown right now."),
      saysGone: text.includes("no longer kept"),
      actions,
    }).toStrictEqual({
      shows: false,
      says: true,
      saysGone: false,
      actions: { "It happened": false, "It didn't happen": true },
    });
  });
});
