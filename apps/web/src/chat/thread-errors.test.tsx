// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ChatThread } from "./thread.tsx";

// A failed answer as the thread shows it: why it failed in people's
// words for every code the model gateway sends, never the gateway's own
// message; cut off where those words would only say to try again, and for
// anything else; and the way to pick the turn up where it stopped.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const at = "2026-10-22T10:00:00.000Z";

/** Each of the model gateway's error codes, which the type keeps complete. */
const everyCode: Readonly<Record<ModelErrorCode, true>> = {
  "model.invalid_call": true,
  "model.grasp_limit_reached": true,
  "model.unconfigured": true,
  "model.no_provider": true,
  "model.provider_key_failed": true,
  "model.provider_unavailable": true,
  "model.not_allowed": true,
  "model.rate_limited": true,
  "model.provider_out_of_credit": true,
  "model.answer_too_long": true,
  "model.failed": true,
  "model.request_refused": true,
  "model.invalid_output": true,
  "model.timeout": true,
  "model.declined": true,
  "model.context_too_long": true,
};

/** The codes, as the model gateway's error family has them. */
const gatewayCodes = Object.keys(everyCode).flatMap((code) => {
  const known = modelErrors.codeOf({ code });
  return known === undefined ? [] : [known];
});

/** No AI provider to call: a state with the way out, not an error. */
const noProvider = "model.no_provider";

/** Models not set up at all: the same state, as connecting a provider sets them up. */
const unconfigured = "model.unconfigured";

/**
 * A question and an answer that failed with each of `failures`, as core
 * sends them: the wire may carry a code this page doesn't know, or none.
 */
const failedWith = (failures: readonly unknown[]): ChatMessage[] =>
  failures.flatMap((failure, index) => {
    const answer: ChatMessage = {
      id: index * 2 + 2,
      role: "assistant",
      text: "",
      code: [],
      tools: [],
      end: "failed",
      at,
    };
    if (failure !== undefined) {
      Reflect.set(answer, "failure", failure);
    }
    return [{ id: index * 2 + 1, role: "user", text: "Any news?", at }, answer];
  });

let root: Root | undefined;

/** Someone signed in, as the app's frame knows them. */
const signedIn = (role: Identity["role"], staff = false): Identity => ({
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role,
  teams: [],
  staff,
  expiresAt: "2026-10-23T00:00:00.000Z",
});

/** The thread showing `messages`, in the app's frame for `identity`. */
const showThread = async (
  messages: ChatMessage[],
  identity: Identity = signedIn("user"),
  onRetry: () => void = () => {
    // The test reads what the thread says, not a retry.
  },
  onContinue?: () => void
): Promise<void> => {
  const rootRoute = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity }),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => (
      <ChatThread
        sourceNames={new Map()}
        chatId="chat-1"
        loaded
        messages={messages}
        onRetry={onRetry}
        onContinue={onContinue}
        output={null}
        partial={null}
        running={false}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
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
};

/** Takes the thread away again. */
const cleared = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/** What the thread says about each failed answer in `messages`, in order. */
const alertsFor = async (messages: ChatMessage[]): Promise<string[]> => {
  await showThread(messages);
  // What each alert says went wrong, apart from the way to ask again under it.
  const said = [...document.querySelectorAll('[role="alert"]')].map((alert) =>
    alert.textContent.trim()
  );
  cleared();
  return said;
};

/**
 * What the thread says about each failed answer in `messages`, in order,
 * and where the links in it go, for the signed-in `identity`.
 */
const shownFor = async (
  messages: ChatMessage[],
  identity: Identity
): Promise<{ said: string[]; links: string[] }> => {
  await showThread(messages, identity);
  const alerts = [...document.querySelectorAll('[role="alert"]')];
  // What each alert says went wrong, apart from the way to ask again under it.
  const said = alerts.map((alert) => alert.textContent.trim());
  const links = alerts.flatMap((alert) =>
    [...alert.querySelectorAll("a")].map(
      (link) => link.getAttribute("href") ?? ""
    )
  );
  cleared();
  return { said, links };
};

/** What the thread shows for an answer that failed with `failure`, for `identity`. */
const noProviderFor = async (identity: Identity, failure = noProvider) => {
  await showThread(failedWith([failure]), identity);
  const shown = {
    text: document.body.textContent ?? "",
    alerts: document.querySelectorAll('[role="alert"]').length,
    link:
      document
        .querySelector('a[href="/settings/ai-providers"]')
        ?.textContent?.trim() ?? null,
  };
  cleared();
  return shown;
};

/** A gateway error code, as "model.rate_limited". */
const gatewayCode = /model\.[a-z_]+/u;

const unreachable = "Grasp could not be reached. Try again.";

const cutOff = "The answer was cut off.";

/** The ways on a failed answer offers: its buttons' words. */
const waysOn = (): string[] =>
  [...document.querySelectorAll("button")]
    .map((button) => button.textContent.trim())
    .filter((words) => ["Continue", "Try again", "Ask again"].includes(words));

describe("a failed answer", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says why in people's words for every code the model gateway sends", async () => {
    const errors = gatewayCodes.filter(
      (code) => code !== noProvider && code !== unconfigured
    );
    const said = await alertsFor(failedWith(errors));
    const gatewayWords = new Set(
      errors.map((code) => modelErrors.create(code).message)
    );

    expect(said).toHaveLength(Object.keys(everyCode).length - 2);
    expect(
      said.filter(
        (words) =>
          words === "" ||
          words === unreachable ||
          gatewayCode.test(words) ||
          gatewayWords.has(words)
      )
    ).toStrictEqual([]);
  });

  it("shows the way to connect an AI provider while none is, never an error: to Settings for the organization's own admin, who to ask for anyone else", async () => {
    const admin = await noProviderFor(signedIn("admin"));
    const member = await noProviderFor(signedIn("user"));
    const staff = await noProviderFor(signedIn("admin", true));
    // Models not set up at all: the same way out, never "have Grasp set them up".
    const unset = await noProviderFor(signedIn("admin"), unconfigured);

    expect(admin).toMatchObject({ alerts: 0, link: "Go to AI providers" });
    expect(admin.text).toContain("Connect an AI provider");
    expect(unset).toMatchObject({ alerts: 0, link: "Go to AI providers" });
    expect(unset.text).not.toContain("have Grasp");
    for (const other of [member, staff]) {
      expect(other).toMatchObject({ alerts: 0, link: null });
      expect(other.text).toContain("Ask your admin to connect an AI provider.");
    }
  });

  it("still asks the question again once a provider is connected, without typing it again", async () => {
    let retried = 0;
    await showThread(failedWith([noProvider]), signedIn("admin"), () => {
      retried += 1;
    });
    const again = [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Try again"
    );
    act(() => {
      again?.click();
    });

    expect({ shown: again !== undefined, retried }).toStrictEqual({
      shown: true,
      retried: 1,
    });
  });

  it("says the AI provider is refusing the key, with the way to check or replace it for the organization's own admins and who to ask for anyone else", async () => {
    const failed = failedWith(["model.provider_key_failed"]);

    const shown = {
      admin: await shownFor(failed, signedIn("admin")),
      member: await shownFor(failed, signedIn("user")),
      staff: await shownFor(failed, signedIn("admin", true)),
    };

    const askAdmin = {
      said: [
        "Your AI provider is refusing your key. Ask your admin to check or replace it in Settings › AI providers.",
      ],
      links: [],
    };
    expect(shown).toStrictEqual({
      admin: {
        said: [
          "Your AI provider is refusing your key. Check or replace it in Settings › AI providers",
        ],
        links: ["/settings/ai-providers"],
      },
      member: askAdmin,
      staff: askAdmin,
    });
  });

  it("picks a turn cut off up where it stopped: Continue under an answer cut off, Try again under one whose words say what else helps first (a rate limit, the provider's outage or silence), and nothing under a decline or a chat past the model's window", async () => {
    let continued = 0;
    const offered = async (failure: ModelErrorCode) => {
      await showThread(
        failedWith([failure]),
        signedIn("user"),
        undefined,
        () => {
          continued += 1;
        }
      );
      const shown = {
        said: document.querySelector('[role="alert"]')?.textContent.trim(),
        ways: waysOn(),
      };
      for (const button of document.querySelectorAll("button")) {
        if (shown.ways.includes(button.textContent.trim())) {
          act(() => {
            button.click();
          });
        }
      }
      cleared();
      return shown;
    };

    expect({
      failed: await offered("model.failed"),
      timeout: await offered("model.timeout"),
      rateLimited: await offered("model.rate_limited"),
      outage: await offered("model.provider_unavailable"),
      declined: await offered("model.declined"),
      tooLong: await offered("model.context_too_long"),
      continued,
    }).toStrictEqual({
      failed: { said: cutOff, ways: ["Continue"] },
      timeout: {
        said: "Your AI provider sent nothing for too long, so Grasp gave up on this answer. Try again.",
        ways: ["Try again"],
      },
      rateLimited: {
        said: "Your AI provider is limiting requests (a rate or spending limit at the provider). Try again in a while.",
        ways: ["Try again"],
      },
      outage: {
        said: "Your AI provider isn't answering. This is usually an outage on their side; try again in a while.",
        ways: ["Try again"],
      },
      declined: { said: "The model declined to answer this.", ways: [] },
      tooLong: {
        said: "This chat is too long for the model. Start a new chat to go on.",
        ways: [],
      },
      continued: 4,
    });
  });

  it("offers no way on under a failed answer its turn can't pick up, nor asks the question again from there", async () => {
    await showThread(failedWith(["model.failed", "model.rate_limited"]));

    expect({
      said: [...document.querySelectorAll('[role="alert"]')].map((alert) =>
        alert.textContent.trim()
      ),
      ways: waysOn(),
    }).toStrictEqual({
      said: [
        cutOff,
        "Your AI provider is limiting requests (a rate or spending limit at the provider). Try again in a while.",
      ],
      ways: [],
    });
  });

  it("says an answer a code it doesn't know ended, or none, was cut off", async () => {
    await expect(
      alertsFor(
        failedWith([
          "model.something_new",
          "<html><body>502 Bad Gateway</body></html>",
          undefined,
        ])
      )
    ).resolves.toStrictEqual([cutOff, cutOff, cutOff]);
  });
});
