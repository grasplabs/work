// @vitest-environment happy-dom
import type { ChatSummary } from "@grasp-os/shared/chat";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DeleteChatDialog } from "./delete-chat-dialog.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const board: ChatSummary = {
  id: "board",
  title: "Board report",
  createdAt: "2026-11-01T08:00:00.000Z",
  lastAt: "2026-11-01T08:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
};

/** Shows the dialog as its callers do: gone once it closes. */
const Page = () => {
  const [open, setOpen] = useState(true);
  return open ? (
    <DeleteChatDialog active={false} chat={board} onOpenChange={setOpen} open />
  ) : null;
};

const dialog = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="alertdialog"]');

const press = async (label: string): Promise<void> => {
  const button = [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === label
  );
  if (button === undefined) {
    throw new Error(`The dialog has no ${label}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

describe("deleting a chat", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("stays open while the chat is being deleted, so it can say that it failed", async () => {
    const removing = Promise.withResolvers<never>();
    const core = {
      withSession: async (action: (session: unknown) => Promise<unknown>) =>
        await action({
          chats: { remove: async () => await removing.promise },
        }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Page }),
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
    const asked = dialog()?.textContent;
    await press("Delete");
    await press("Cancel");
    const meanwhile = dialog()?.textContent;
    await act(async () => {
      removing.reject(new Error("Out of reach."));
      await Promise.resolve();
    });
    const failed = dialog()?.textContent;
    await press("Cancel");

    expect({
      meanwhile,
      said: failed !== undefined && failed !== asked,
      closed: dialog() === null,
    }).toStrictEqual({ meanwhile: asked, said: true, closed: true });
  });
});
