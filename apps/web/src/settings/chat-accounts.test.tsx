// @vitest-environment happy-dom
import { agentErrors } from "@grasp-os/shared/agent";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ChatAppsSection } from "./chat-accounts.tsx";

// Settings › Security › Chat apps: a link a chat app sent, waiting for the
// person to confirm it; and Your conversations in chat apps, where the
// person deletes what Grasp keeps of their conversations with Stephen in
// chat apps (`channelAccounts.forgetConversations`), against core's API as
// the page reaches it over RPC, faked to answer as `answer` says.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** No chat accounts linked, as core read them. */
const noAccounts: ComponentProps<typeof ChatAppsSection>["chat"] = {
  state: "ready",
  data: { accounts: [] },
};

/**
 * The section on `chat`, with core answering a delete as `answer` does,
 * and the link waiting in this tab shown when `waiting`; how often core
 * was asked.
 */
const shown = async (
  answer: () => Promise<number>,
  chat: ComponentProps<typeof ChatAppsSection>["chat"] = noAccounts,
  waiting = false
) => {
  const asked: number[] = [];
  const session = {
    channelAccounts: {
      forgetConversations: async (): Promise<number> => {
        asked.push(asked.length + 1);
        return await answer();
      },
    },
  };
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const rootRoute = createRootRoute({
    component: () => <ChatAppsSection chat={chat} waiting={waiting} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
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
  await settled();
  return asked;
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

const press = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name
  );
  if (button === undefined) {
    throw new TypeError(`No button ${name}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  await settled();
};

const text = (): string => document.body.textContent ?? "";

describe("Settings › Security › Chat apps › a link a chat app sent", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says whose account it would link, by its name and address in the chat app, so a link someone forwarded doesn't pass for theirs", async () => {
    await shown(
      async () => await Promise.resolve(0),
      {
        state: "ready",
        data: {
          accounts: [],
          pending: {
            secret: "a-link-secret",
            preview: {
              state: "open",
              offer: {
                platform: "slack",
                platformUserId: "U0ADA",
                name: "Ada Lovelace",
                email: "ada@acme.test",
                expiresAt: "2026-12-05T10:15:00.000Z",
              },
            },
          },
        },
      },
      true
    );

    expect({
      named: text().includes("Link the Slack account of Ada Lovelace?"),
      addressed: text().includes(
        "Grasp sent this link to ada@acme.test in Slack. Link it only if that address is yours"
      ),
    }).toStrictEqual({ named: true, addressed: true });
  });
});

describe("Settings › Security › Chat apps › Your conversations in chat apps", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("deletes them only once the person confirms, and says how many went", async () => {
    const asked = await shown(async () => await Promise.resolve(2));

    await press("Delete");
    const beforeConfirming = [...asked];
    await press("Delete for good");

    expect({
      beforeConfirming,
      asked,
      said: text().includes("2 conversations deleted."),
    }).toStrictEqual({ beforeConfirming: [], asked: [1], said: true });
  });

  it("says one is still being answered, in the page's words, when one is", async () => {
    await shown(async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.conversation_answering");
    });

    await press("Delete");
    await press("Delete for good");

    expect({
      answering: text().includes(
        "Stephen is still answering one of your conversations. Try again in a moment."
      ),
      deleted: text().includes("deleted."),
    }).toStrictEqual({ answering: true, deleted: false });
  });

  it("says a delete is already under way, in the page's words, when one is", async () => {
    await shown(async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.delete_under_way");
    });

    await press("Delete");
    await press("Delete for good");

    expect(text()).toContain(
      "Your conversations are being deleted. If any remain, try again in a moment."
    );
  });

  it("shows why core refused it otherwise", async () => {
    await shown(async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.chat_not_found");
    });

    await press("Delete");
    await press("Delete for good");

    expect(text()).toContain(
      agentErrors.create("agent.chat_not_found").message
    );
  });

  it("says in the card why the linked accounts couldn't be read, rather than showing none", async () => {
    await shown(async () => await Promise.resolve(0), {
      state: "refused",
      message: "Core refused the read.",
    });

    const card = [...document.querySelectorAll("section")].find(
      (each) =>
        document.querySelector(
          `[id="${each.getAttribute("aria-labelledby") ?? ""}"]`
        )?.textContent === "Chat apps"
    );
    expect(card?.textContent).toContain("Core refused the read.");
  });
});
