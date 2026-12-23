// @vitest-environment happy-dom
import type {
  Permission,
  PermissionRequest,
} from "@grasp-os/shared/permissions";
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

import { AppFunctionAccess } from "./app-function-access.tsx";

// Asking for a workflow's access to one function of an App, over core's
// permissions as the page reaches them: only by a press, for exactly that
// function, under a name none of the workflow's others has, and never
// twice.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const act$ = async (run: () => void): Promise<void> => {
  await act(async () => {
    run();
    for (let turn = 0; turn < 40; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

type Held = Pick<Permission, "actions" | "binding" | "chat" | "status"> & {
  object: PermissionRequest["object"];
};

const held = (more: Partial<Held> = {}): Held => ({
  object: { type: "app", appId: "app_notes", function: "fn_create" },
  actions: ["call"],
  binding: "NOTES",
  chat: null,
  status: "requested",
  ...more,
});

/** The line for `fn_create` of Notes, on a core that holds `permissions`. */
const opened = async (
  permissions: Held[],
  /** Whether a read, by how many came before it, or a request's answer is lost. */
  lost: { read?: (before: number) => boolean; answer?: boolean } = {}
) => {
  const requests: PermissionRequest[] = [];
  let reads = 0;
  const session = {
    permissions: {
      list: async () => {
        reads += 1;
        return lost.read?.(reads - 1) === true
          ? await Promise.reject(new Error("Away"))
          : await Promise.resolve([...permissions]);
      },
      request: async (request: PermissionRequest) => {
        requests.push(request);
        permissions.push(
          held({ object: request.object, binding: request.binding })
        );
        // Kept by core, though its answer never came.
        return lost.answer === true
          ? await Promise.reject(new Error("Away"))
          : await Promise.resolve(permissions.at(-1));
      },
    },
  };
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <AppFunctionAccess
          called={{ app: "app_notes", function: "fn_create" }}
          locked={false}
          name="notes"
          workflow="wf_1"
        />
      ),
    }),
    context: {
      core: {
        withSession: async (action: (given: unknown) => Promise<unknown>) =>
          await action(session),
      },
    },
  });
  await act$(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  return requests;
};

const button = () => document.querySelector("button");

/** Presses the button: whether why it failed then shows, and what the button says. */
const pressed = async () => {
  await act$(() => {
    button()?.click();
  });
  return [
    document.querySelector("[role='alert']") !== null,
    button()?.textContent,
  ];
};

const asked = "Waiting for approval to use this App.";

describe("access to an App's function", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("is asked for by a press alone, for that very function, and then says so where focus is", async () => {
    // Its access to another function, and one taken back, are no access to this.
    const requests = await opened([
      held({
        object: { type: "app", appId: "app_notes", function: "fn_list" },
        status: "active",
      }),
      held({ binding: "NOTES_2", status: "revoked" }),
    ]);
    const before = requests.length;
    await act$(() => {
      button()?.focus();
      button()?.click();
      // Pressed twice before the page drew the first.
      button()?.click();
    });

    expect({
      before,
      requests: requests.map(({ binding: _binding, ...request }) => request),
      // Its own, whatever this person can't see the names of.
      named: requests.map(({ binding }) =>
        /^NOTES_[0-9A-F]{8}$/u.test(binding)
      ),
      said: document.body.textContent,
      focused: document.activeElement?.textContent,
      left: button(),
    }).toStrictEqual({
      before: 0,
      requests: [
        {
          subject: { type: "workflow", workflowId: "wf_1" },
          object: { type: "app", appId: "app_notes", function: "fn_create" },
          actions: ["call"],
        },
      ],
      named: [true],
      said: asked,
      focused: asked,
      left: null,
    });
  });

  it("asks for nothing someone else asked for meanwhile", async () => {
    const permissions: Held[] = [];
    const requests = await opened(permissions);
    permissions.push(held());
    await act$(() => {
      button()?.click();
    });

    expect([requests, document.body.textContent]).toStrictEqual([[], asked]);
  });

  it("keeps why asking failed and the way to ask, which never asks twice", async () => {
    // The answer is lost, and so is a read right after it.
    const requests = await opened([], {
      answer: true,
      read: (before) => before === 2,
    });
    const failed = [await pressed(), await pressed()];
    await pressed();

    expect({
      failed,
      asked: requests.length,
      said: document.body.textContent,
    }).toStrictEqual({
      failed: [
        [true, "Ask for access"],
        [true, "Ask for access"],
      ],
      asked: 1,
      said: asked,
    });
  });

  it("says where access can't be checked, and checks again", async () => {
    await opened([held()], { read: (before) => before === 0 });
    const away = document.body.textContent;
    await act$(() => {
      button()?.click();
    });

    expect([away, document.body.textContent]).toStrictEqual([
      "Grasp couldn't check access to this App just now.Try again",
      asked,
    ]);
  });

  it("says nothing once it has it, and only that it waits while asked for", async () => {
    await opened([held({ status: "active" })]);
    const active = document.body.textContent;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened([held()]);

    expect([active, document.body.textContent, button()]).toStrictEqual([
      "",
      asked,
      null,
    ]);
  });
});
