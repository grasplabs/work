// @vitest-environment happy-dom
import type {
  AiProviderAdd,
  AiProviderAdded,
  AiProvidersListing,
  AiProviderTest,
  AiSource,
} from "@grasp-os/shared/ai-providers";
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
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { TopErrorBar } from "../frame/top-error.tsx";
import { tabOn } from "../testing/test-core.ts";
import { AiChoice } from "./ai-choice.tsx";

// The setup's AI step against core's `aiProviders`, faked: what it asks
// core to do once a key is pasted, by how the key's test goes.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const model = "anthropic/claude-sonnet-5-5";

const anthropic = {
  provider: "anthropic",
  label: "Anthropic",
  whereItRuns: "Anthropic, United States",
  models: [{ model, name: "Claude Sonnet 5.5" }],
} satisfies AiProvidersListing["offered"][number];

/** On Grasp's AI, so a key of their own that answers switches to it. */
const listing: AiProvidersListing = {
  access: { organization: true, personal: false },
  source: "grasp",
  grasp: {
    available: true,
    model: { model, name: "Claude Sonnet 5.5" },
    small: { model: "openai/gpt-6-luna", name: "GPT-6 Luna" },
    whereItRuns: "Anthropic, United States",
    month: { spentUsd: 0, limitUsd: 100, reached: false },
    chatsBlocked: null,
  },
  providers: [],
  offered: [anthropic],
  choice: null,
  small: { chosen: null, usable: false, automatic: null },
  platform: [],
};

/** One turn of the page's timers, and what it renders. */
const turn = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const settled = async (): Promise<void> => {
  await turn();
  await turn();
  await turn();
  await turn();
  await turn();
};

/**
 * A key pasted for Anthropic on the step, on a core whose test of it goes
 * as `tested`; with `replaced`, the provider had a key before. What core
 * was asked, whether the step went on, and what it says.
 */
const keyId = "00000000-0000-4000-8000-000000000001";
const keyRev = "00000000-0000-4000-8000-000000000011";

const pasted = async ({
  tested,
  replaced = false,
  choice = null,
}: {
  tested: AiProviderTest;
  replaced?: boolean;
  /** The models chosen before the step; core adds none over them. */
  choice?: AiProvidersListing["choice"];
}) => {
  const asked: unknown[][] = [];
  let ready = 0;
  const core = tabOn({
    aiProviders: {
      add: async ({ provider }: AiProviderAdd): Promise<AiProviderAdded> => {
        asked.push(["add", provider]);
        return await Promise.resolve({
          ...anthropic,
          id: keyId,
          revision: keyRev,
          mask: "…a3f2",
          baseUrl: null,
          // Core's: the two are one time only where the save created the key.
          addedAt: replaced ? 1 : 2,
          updatedAt: 2,
          status: null,
          addedModel:
            choice === null ? { model, name: "Claude Sonnet 5.5" } : null,
          checked: true,
        });
      },
      test: async (id: string, tried?: string) => {
        asked.push(["test", id, tried]);
        return await Promise.resolve(tested);
      },
      remove: async (id: string, revision?: string) => {
        asked.push(["remove", id, revision]);
        await Promise.resolve();
      },
      setModels: async (chosen: unknown) => {
        asked.push(["setModels", chosen]);
        await Promise.resolve();
      },
      setSource: async (source: AiSource) => {
        asked.push(["setSource", source]);
        await Promise.resolve();
      },
    },
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <TopErrorBar />
          <AiChoice
            ai={{ listing: { ...listing, choice }, ready: false }}
            onConnecting={() => {
              // The step's Continue is not part of this.
            }}
            onReady={() => {
              ready += 1;
            }}
            onReplaced={() => {
              // Nor is its button to replace the key.
            }}
            onWay={() => {
              // Their own key is already the way shown.
            }}
            replacing={false}
            way="own"
          />
        </>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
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
  // The tile's press: the one button of the one provider offered.
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>(
        '[data-slot="connect-api-key"] li button'
      )
      ?.click();
    await Promise.resolve();
  });
  await settled();
  const field = host.querySelector<HTMLInputElement>('input[name="key"]');
  if (field === null) {
    throw new TypeError("The step asks for no key");
  }
  // As a paste goes: the event, then the words.
  await act(async () => {
    const data = new DataTransfer();
    data.setData("text", "sk-ant-test-0123456789a3f2");
    field.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      })
    );
    const prototype = Reflect.getPrototypeOf(field) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      field,
      "sk-ant-test-0123456789a3f2"
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
  return { asked, ready, said: document.body.textContent ?? "" };
};

const refused: AiProviderTest = {
  ok: false,
  model,
  code: "model.provider_key_failed",
};

describe("a key pasted on the setup's AI step", () => {
  beforeEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("chooses the model that answers, keeping the fallbacks, and switches to the organization's own key", async () => {
    const fallbacks = ["mistral/mistral-small-latest"];
    const { asked, ready } = await pasted({
      tested: { ok: true, model },
      choice: { defaultModel: "openai/gpt-5.4", fallbacks },
    });

    expect({ asked, ready }).toStrictEqual({
      asked: [
        ["add", "anthropic"],
        ["test", keyId, model],
        ["setModels", { defaultModel: model, fallbacks }],
        ["setSource", "own"],
      ],
      ready: 1,
    });
  });

  it("takes a key it added back when no model answers on it, and switches nothing", async () => {
    const { asked, ready, said } = await pasted({ tested: refused });

    expect({
      asked,
      ready,
      said: said.includes("That key can’t answer yet, so it wasn’t kept."),
    }).toStrictEqual({
      asked: [
        ["add", "anthropic"],
        ["test", keyId, model],
        ["remove", keyId, keyRev],
      ],
      ready: 0,
      said: true,
    });
  });

  it("never removes a key that was there before", async () => {
    const { asked, ready, said } = await pasted({
      tested: refused,
      replaced: true,
    });

    expect({
      asked,
      ready,
      said: said.includes("The key was saved, but it can’t answer yet."),
    }).toStrictEqual({
      asked: [
        ["add", "anthropic"],
        ["test", keyId, model],
      ],
      ready: 0,
      said: true,
    });
  });
});
