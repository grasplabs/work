// @vitest-environment happy-dom
import {
  aiProviderErrors,
  aiProviders,
  compatibleModelRef,
  featuredModels,
  organizationProviderIds,
  parseCompatibleModelRef,
} from "@grasp-os/shared/ai-providers";
import type {
  AiModelChoiceNow,
  AiPlatformUse,
  AiProviderAdd,
  AiProviderAdded,
  AiProviderListed,
  AiProvidersApi,
  AiProvidersListing,
  AiProviderStatus,
  AiProviderTest,
  AiProviderUpdate,
  AiSource,
  GraspChatsBlocked,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import type { ModelMonthSpend, ModelSettings } from "@grasp-os/shared/models";
import type {
  PersonalAiApi,
  PersonalAiListing,
} from "@grasp-os/shared/personal-ai";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Route as aiPage } from "../routes/_shell.settings.ai-providers.tsx";
import { AiProvidersSettings } from "./ai-providers.tsx";
import { PersonalAiSettings } from "./personal-ai.tsx";

// Settings › AI providers against core's `aiProviders` as the page reaches
// it over RPC (the boundary from the web app), faked: it keeps what an
// admin changes, as masks only, and answers the page's next read with it,
// so what the page shows after a change is what core holds.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await aiPage.options.component?.preload?.();

/** A key as an admin pastes it. */
const pastedKey = "sk-test-0123456789abcdefa3f2";

/** Each provider's catalog, as core offers it. */
const catalogs: Record<OrganizationProviderId, AiProviderListed["models"]> = {
  anthropic: [
    { model: "anthropic/claude-haiku-4-5", name: "Claude Haiku 4.5" },
  ],
  openai: [
    { model: "openai/gpt-5-mini", name: "GPT-5 mini" },
    { model: "openai/gpt-5.4", name: "GPT-5.4" },
    { model: "openai/gpt-4.1", name: "GPT-4.1" },
  ],
  gemini: [{ model: "gemini/gemini-3.8-flash", name: "Gemini 3.8 Flash" }],
  mistral: [{ model: "mistral/mistral-small-latest", name: "Mistral Small" }],
  openrouter: [],
  "openai-compatible": [],
};

/** An endpoint's output limit as core lists it: left out while there is none. */
const limitOf = (limit: number | null | undefined) =>
  limit === null || limit === undefined ? {} : { maxOutputTokens: limit };

/** Core's AI providers, kept as an admin changes them, and each change asked. */
const fakeAiProviders = ({
  connected = [],
  choice: initial = null,
  tested = { ok: true, model: "openai/gpt-5-mini" },
  platform = [],
  organization = true,
  graspAvailable = false,
  graspSpentUsd = 12.5,
  chatsBlocked = null,
  switchFails = false,
  switchHeld = Promise.resolve(),
  check = "works",
  addHeld = Promise.resolve(),
  modelSetupFails = false,
  readFailsAfterAdd = false,
  small: initialSmall = null,
}: {
  /** The model chosen for small tasks; none for Automatic. */
  small?: string | null;
  /** Whether this deployment has Grasp's key for Grasp's AI. */
  organization?: boolean;
  graspAvailable?: boolean;
  /** What this month came to on Grasp's AI, against its limit of $100. */
  graspSpentUsd?: number;
  /** Why a chat on Grasp's AI can't start, as core says it. */
  chatsBlocked?: GraspChatsBlocked | null;
  /** Core refuses to switch whose AI it runs on. */
  switchFails?: boolean;
  /** What core's answer to a switch waits for. */
  switchHeld?: Promise<unknown>;
  /**
   * How core's check of a new key with its provider goes, before it is
   * saved. An endpoint of one's own is saved without a check.
   */
  check?: "works" | "refused" | "unavailable";
  /** What core's answer to an add waits for. */
  addHeld?: Promise<unknown>;
  /** Core saved the key but couldn't add its starting model to the chats. */
  modelSetupFails?: boolean;
  /** The page's first read after a key was added fails. */
  readFailsAfterAdd?: boolean;
  connected?: {
    id?: string;
    provider: OrganizationProviderId;
    label?: string;
    baseUrl?: string;
    maxOutputTokens?: number;
    status?: AiProviderStatus;
    /** When its key was saved; before everything recorded, unless given. */
    savedAt?: number;
  }[];
  choice?: AiModelChoiceNow | null;
  tested?: AiProviderTest;
  platform?: AiPlatformUse[];
} = {}) => {
  const asked: unknown[][] = [];
  let source: AiSource = "own";
  let saves = 0;
  let seq = 0;
  const nextUuid = () => {
    seq += 1;
    return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  };
  const listed = (
    provider: OrganizationProviderId,
    key: string,
    baseUrl: string | null,
    status: AiProviderStatus | null = null,
    custom?: { id?: string; label?: string }
  ): AiProviderListed => ({
    id: custom?.id ?? nextUuid(),
    revision: nextUuid(),
    provider,
    mask: `…${key.slice(-4)}`,
    baseUrl,
    addedAt: 0,
    updatedAt: saves,
    label:
      provider === "openai-compatible" && custom?.label !== undefined
        ? custom.label
        : aiProviders[provider].label,
    whereItRuns: aiProviders[provider].whereItRuns,
    status,
    models: catalogs[provider],
  });
  let providers = connected.map(
    ({ id, provider, label, baseUrl, maxOutputTokens, status, savedAt }) => {
      const saved = listed(
        provider,
        "sk-old-key-0000",
        baseUrl ??
          (provider === "openai-compatible"
            ? "https://models.example.com/v1"
            : null),
        status,
        {
          ...(id === undefined ? {} : { id }),
          ...(label === undefined ? {} : { label }),
        }
      );
      return {
        ...saved,
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
        ...(savedAt === undefined ? {} : { updatedAt: savedAt }),
      };
    }
  );
  let choice: AiModelChoiceNow | null = initial;
  let small = initialSmall;
  let addedYet = false;
  let failRead = readFailsAfterAdd;
  const offeredNow = (model: string) =>
    providers.some((provider) =>
      provider.models.some((each) => each.model === model)
    );
  const automatic = (): string | null => {
    const main = choice?.defaultModel ?? choice?.fallbacks[0];
    const provider = providers.find(
      (each) => main?.startsWith(`${each.provider}/`) === true
    );
    return main === undefined ? null : (provider?.models[0]?.model ?? main);
  };
  const api: AiProvidersApi = {
    list: async (): Promise<AiProvidersListing> => {
      await Promise.resolve();
      if (addedYet && failRead) {
        failRead = false;
        throw new Error("The read failed.");
      }
      const listing: AiProvidersListing = {
        access: { organization, personal: false },
        source,
        grasp: {
          available: graspAvailable,
          model: {
            model: "anthropic/claude-sonnet-5-5",
            name: "Claude Sonnet 5.5",
          },
          small: { model: "openai/gpt-6-luna", name: "GPT-6 Luna" },
          whereItRuns: "Anthropic, United States",
          month: {
            spentUsd: graspSpentUsd,
            limitUsd: 100,
            reached: graspSpentUsd >= 100,
          },
          chatsBlocked,
        },
        providers,
        offered: organizationProviderIds.map((provider) => ({
          provider,
          label: aiProviders[provider].label,
          whereItRuns: aiProviders[provider].whereItRuns,
          models: catalogs[provider],
        })),
        choice,
        small: {
          chosen: small,
          usable: small !== null && offeredNow(small),
          automatic: automatic(),
        },
        platform,
      };
      return listing;
    },
    add: async (request: AiProviderAdd): Promise<AiProviderAdded> => {
      await Promise.resolve();
      asked.push(["add", request]);
      await addHeld;
      if (check === "refused") {
        throw aiProviderErrors.create("ai_provider.key_refused");
      }
      if (check === "unavailable") {
        throw aiProviderErrors.create("ai_provider.check_unavailable");
      }
      addedYet = true;
      saves += 1;
      const checked = request.provider !== "openai-compatible";
      let existing: AiProviderListed | undefined;
      if (request.provider !== "openai-compatible") {
        existing = providers.find((each) => each.provider === request.provider);
      } else if (request.id !== undefined) {
        existing = providers.find((each) => each.id === request.id);
      }
      const added = {
        ...listed(
          request.provider,
          request.key,
          "baseUrl" in request ? request.baseUrl : null,
          null,
          {
            ...(existing === undefined ? {} : { id: existing.id }),
            ...("label" in request ? { label: request.label } : {}),
          }
        ),
        ...limitOf("baseUrl" in request ? request.maxOutputTokens : null),
      };
      providers =
        existing === undefined
          ? [...providers, added]
          : providers.map((each) => (each.id === existing.id ? added : each));
      if (modelSetupFails) {
        throw aiProviderErrors.create("ai_provider.model_setup_failed");
      }
      const starting = featuredModels[request.provider]
        .map((model) =>
          catalogs[request.provider].find((each) => each.model === model)
        )
        .find((each) => each !== undefined);
      if (
        starting === undefined ||
        (choice !== null && choice.defaultModel !== null)
      ) {
        return { ...added, addedModel: null, checked };
      }
      choice = {
        defaultModel: starting.model,
        fallbacks: choice?.fallbacks ?? [],
      };
      return { ...added, addedModel: starting, checked };
    },
    update: async (request: AiProviderUpdate): Promise<AiProviderListed> => {
      await Promise.resolve();
      asked.push(["update", request]);
      const found = providers.find(
        (each) => each.id === request.id && each.revision === request.revision
      );
      if (found === undefined) {
        throw aiProviderErrors.create("ai_provider.key_changed");
      }
      const { maxOutputTokens: kept, ...rest } = found;
      const nextLimit =
        request.maxOutputTokens === undefined ? kept : request.maxOutputTokens;
      const updated: AiProviderListed = {
        ...rest,
        label: request.label ?? found.label,
        ...limitOf(nextLimit),
        revision: nextUuid(),
      };
      providers = providers.map((each) =>
        each.id === found.id ? updated : each
      );
      return updated;
    },
    test: async (keyId: string, model?: string): Promise<AiProviderTest> => {
      await Promise.resolve();
      const found = providers.find((each) => each.id === keyId);
      asked.push(["test", found?.provider ?? keyId, model]);
      return tested;
    },
    setModels: async (next: {
      defaultModel: string;
      fallbacks?: string[];
    }): Promise<void> => {
      await Promise.resolve();
      const normalized = {
        defaultModel: next.defaultModel,
        fallbacks: next.fallbacks ?? [],
      };
      asked.push(["models", normalized]);
      choice = normalized;
    },
    setSmallModel: async (next: string | null): Promise<void> => {
      await Promise.resolve();
      asked.push(["small", next]);
      small = next;
    },
    setSource: async (next: AiSource): Promise<void> => {
      await Promise.resolve();
      asked.push(["source", next]);
      await switchHeld;
      if (switchFails) {
        throw new Error("The switch failed.");
      }
      source = next;
    },
    remove: async (keyId: string, revision?: string): Promise<void> => {
      await Promise.resolve();
      const kept = providers.find((each) => each.id === keyId);
      asked.push(["remove", kept?.provider ?? keyId]);
      if (revision !== undefined && kept?.revision !== revision) {
        return;
      }
      providers = providers.filter((each) => each.id !== keyId);
      const stays = (model: string) => {
        if (kept === undefined) {
          return true;
        }
        const custom = parseCompatibleModelRef(model);
        if (custom !== undefined) {
          return custom.endpointId !== kept.id;
        }
        return !model.startsWith(`${kept.provider}/`);
      };
      choice =
        choice === null
          ? null
          : {
              defaultModel:
                choice.defaultModel !== null && stays(choice.defaultModel)
                  ? choice.defaultModel
                  : null,
              fallbacks: choice.fallbacks.filter(stays),
            };
    },
  };
  return { api, asked };
};

let root: Root | undefined;

/** The page on what `api` holds, for the organization's own admin when `editable`. */
const shown = async (
  api: ReturnType<typeof fakeAiProviders>["api"],
  editable = true
): Promise<void> => {
  const core = {
    withSession: async <T,>(
      action: (session: { aiProviders: typeof api }) => Promise<T>
    ): Promise<T> => await action({ aiProviders: api }),
  };
  const rootRoute = createRootRoute({
    loader: async () => await api.list(),
    component: () => (
      <AiProvidersSettings
        editable={editable}
        listing={rootRoute.useLoaderData()}
      />
    ),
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
};

const personalPage = async (
  initial: {
    access?: boolean;
    enabled?: boolean;
    defaultModel?: string | null;
    providers?: AiProviderListed[];
  } = {}
) => {
  const access = initial.access ?? true;
  let enabled = initial.enabled ?? false;
  let defaultModel: string | null = initial.defaultModel ?? null;
  let providers: AiProviderListed[] = [...(initial.providers ?? [])];
  let seq = 100;
  const nextUuid = () => {
    seq += 1;
    return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  };
  const calls: unknown[][] = [];
  const api: PersonalAiApi = {
    list: async (): Promise<PersonalAiListing> =>
      await Promise.resolve({
        access,
        enabled,
        defaultModel,
        providers,
        offered: access
          ? organizationProviderIds.map((provider) => ({
              provider,
              label: aiProviders[provider].label,
              whereItRuns: aiProviders[provider].whereItRuns,
              models: catalogs[provider],
            }))
          : [],
      }),
    add: async (request) => {
      calls.push(["add", request]);
      let existing: AiProviderListed | undefined;
      if (request.provider !== "openai-compatible") {
        existing = providers.find((each) => each.provider === request.provider);
      } else if (request.id !== undefined) {
        existing = providers.find((each) => each.id === request.id);
      }
      const saved: AiProviderListed = {
        id: existing?.id ?? nextUuid(),
        revision: nextUuid(),
        provider: request.provider,
        label:
          request.provider === "openai-compatible"
            ? request.label
            : aiProviders[request.provider].label,
        whereItRuns: aiProviders[request.provider].whereItRuns,
        mask: `…${request.key.slice(-4)}`,
        baseUrl: "baseUrl" in request ? request.baseUrl : null,
        ...limitOf("baseUrl" in request ? request.maxOutputTokens : null),
        addedAt: existing?.addedAt ?? 0,
        updatedAt: 1,
        status: null,
        models: catalogs[request.provider],
      };
      providers =
        existing === undefined
          ? [...providers, saved]
          : providers.map((each) => (each.id === existing.id ? saved : each));
      const starting = featuredModels[request.provider]
        .map((model) =>
          catalogs[request.provider].find((each) => each.model === model)
        )
        .find((each) => each !== undefined);
      let addedModel = null;
      if (defaultModel === null && starting !== undefined) {
        defaultModel = starting.model;
        enabled = true;
        addedModel = starting;
      }
      return await Promise.resolve({
        ...saved,
        addedModel,
        checked: request.provider !== "openai-compatible",
      });
    },
    update: async (request) => {
      calls.push(["update", request]);
      const found = providers.find(
        (each) => each.id === request.id && each.revision === request.revision
      );
      if (found === undefined) {
        throw aiProviderErrors.create("ai_provider.key_changed");
      }
      const { maxOutputTokens: kept, ...before } = found;
      const nextLimit =
        request.maxOutputTokens === undefined ? kept : request.maxOutputTokens;
      const updated: AiProviderListed = {
        ...before,
        label: request.label ?? found.label,
        ...limitOf(nextLimit),
        revision: nextUuid(),
      };
      providers = providers.map((each) =>
        each.id === found.id ? updated : each
      );
      return await Promise.resolve(updated);
    },
    test: async (keyId, model) => {
      calls.push(["test", keyId, model]);
      return await Promise.resolve({
        ok: true,
        model: model ?? "openai/gpt-5-mini",
      });
    },
    remove: async (keyId, revision) => {
      calls.push(["remove", keyId, revision]);
      providers = providers.filter((each) => each.id !== keyId);
      if (providers.length === 0) {
        enabled = false;
        defaultModel = null;
      }
      await Promise.resolve();
    },
    setChoice: async (choice) => {
      calls.push(["setChoice", choice]);
      ({ enabled, defaultModel } = choice);
      await Promise.resolve();
    },
    spend: async () =>
      await Promise.resolve({
        month: "2026-11",
        personal: { total: 0, models: [], more: false },
        workspace: { total: 0, chat: 0, workflows: 0, apps: 0 },
        days: [{ date: "2026-11-01", personal: 0, workspace: 0 }],
      }),
  };
  const core = {
    withSession: async <T,>(
      action: (session: { personalAi: PersonalAiApi }) => Promise<T>
    ) => await action({ personalAi: api }),
  };
  const rootRoute = createRootRoute({
    loader: async () => await api.list(),
    component: () => <PersonalAiSettings listing={rootRoute.useLoaderData()} />,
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
  return calls;
};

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

/** An element's words as people get them: not the ones it hides from them. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return copy.textContent.trim();
};

const press = async (element: HTMLElement): Promise<void> => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** Escape, where the focus is. */
const escape = async (): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

/** The words an element is labelled by (`aria-labelledby`), if any. */
const labelledBy = (element: Element): string | null =>
  element
    .getAttribute("aria-labelledby")
    ?.split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`))
    .map((part) => (part === null ? "" : wordsOf(part)))
    .join(" ") ?? null;

/** The button named `name`, by its label, what labels it, or its text. */
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name ||
      labelledBy(each) === name ||
      wordsOf(each) === name
  );
  if (found === undefined) {
    throw new TypeError(`No button ${name}`);
  }
  return found;
};

/** The control labelled `label`, by its `<label>`. */
const labelled = (label: string): Element => {
  const found = [...document.querySelectorAll("label")].find(
    (each) => wordsOf(each) === label
  );
  const control =
    found === undefined
      ? null
      : document.querySelector(`[id="${found.htmlFor}"]`);
  if (control === null) {
    throw new TypeError(`No control labelled ${label}`);
  }
  return control;
};

/** The field labelled `label`. */
const textField = (label: string): HTMLInputElement => {
  const found = labelled(label);
  if (!(found instanceof HTMLInputElement)) {
    throw new TypeError(`${label} is no field`);
  }
  return found;
};

/** The choice labelled `label`: the control that opens its list. */
const choice = (label: string): HTMLElement => {
  const found = labelled(label);
  if (!(found instanceof HTMLElement) || found.role !== "combobox") {
    throw new TypeError(`${label} is no choice`);
  }
  return found;
};

/** Puts `value` in `field`, and React hears it. */
const typed = (field: HTMLInputElement, value: string): void => {
  const prototype = Reflect.getPrototypeOf(field) ?? {};
  Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

/** Sets `value` in `field`, as React hears a person type it. */
const enter = async (field: HTMLInputElement, value: string): Promise<void> => {
  await act(async () => {
    typed(field, value);
    await Promise.resolve();
  });
  await settled();
};

/** Pastes `value` into `field`, as the keys do: the event, then the words. */
const paste = async (field: HTMLInputElement, value: string): Promise<void> => {
  await act(async () => {
    const data = new DataTransfer();
    data.setData("text", value);
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    field.dispatchEvent(event);
    typed(field, value);
    await Promise.resolve();
  });
  await settled();
};

/** The options `control` offers, once it is opened: in its own list, not one still closing. */
const optionsOf = async (control: HTMLElement): Promise<HTMLElement[]> => {
  await press(control);
  const list = document.querySelector(
    `[id="${control.getAttribute("aria-controls") ?? ""}"]`
  );
  return [
    ...(list ?? document).querySelectorAll<HTMLElement>('[role="option"]'),
  ];
};

/** Chooses the option named `name` in the choice labelled `label`, as a person does. */
const pick = async (label: string, name: string): Promise<void> => {
  const offered = await optionsOf(choice(label));
  const option = offered.find((each) => wordsOf(each) === name);
  if (option === undefined) {
    throw new TypeError(`${label} offers no ${name}`);
  }
  await press(option);
};

/** The dialog open now, if any. */
const openDialog = (): Element | null =>
  document.querySelector('[role="dialog"]');

/** The dialog's button named `name`, by its words or its label. */
const dialogButton = (name: string): HTMLButtonElement => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find(
    (each) => wordsOf(each) === name || each.getAttribute("aria-label") === name
  );
  if (found === undefined) {
    throw new TypeError(`No ${name} in the dialog`);
  }
  return found;
};

/** The question asked before a switch, while it is open: its words, and its button named `name`. */
const question = (): {
  says: string;
  answer: (name: string) => HTMLElement;
} => {
  const dialog = document.querySelector('[role="alertdialog"]');
  if (dialog === null) {
    throw new TypeError("Nothing is asked");
  }
  return {
    says: wordsOf(dialog),
    answer: (name) => {
      const found = [...dialog.querySelectorAll("button")].find(
        (each) => wordsOf(each) === name
      );
      if (found === undefined) {
        throw new TypeError(`No answer ${name}`);
      }
      return found;
    },
  };
};

/** Switches whose AI it runs on, with the button named `name`, and confirms. */
const switchTo = async (name: string): Promise<void> => {
  await press(button(name));
  await press(question().answer(name));
  // The question is gone before the next one is asked.
  await vi.waitFor(() => {
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
};

/** What is asked before a switch away from `from`, on a page set up as `setup`. */
const warning = async (
  setup: Parameters<typeof fakeAiProviders>[0],
  from: AiSource
): Promise<string> => {
  const { api } = fakeAiProviders({ graspAvailable: true, ...setup });
  await api.setSource(from);
  await shown(api);
  await press(
    button(from === "own" ? "Switch to Grasp AI" : "Switch to Organization AI")
  );
  const { says } = question();
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return says;
};

/** What a choice shows: a combobox's text, else its words. */
const shownIn = (control: Element): string =>
  control instanceof HTMLInputElement ? control.value : wordsOf(control);

/** The hold's confirmation, which a click on it opens: its yes. */
const confirmation = async (): Promise<HTMLElement> =>
  await vi.waitFor(() => {
    const yes = document.querySelector<HTMLElement>("[data-agent-confirm]");
    if (yes === null) {
      throw new TypeError("No confirmation");
    }
    return yes;
  });

/** Advanced routing's row: the button that folds it, named by it and, while folded, how it stands. */
const routing = (): { row: HTMLButtonElement; open: boolean; says: string } => {
  const name = "Advanced routing";
  const row = [...document.querySelectorAll("button")].find((each) =>
    wordsOf(each).startsWith(name)
  );
  if (row === undefined) {
    throw new TypeError(`No ${name}`);
  }
  return {
    row,
    open: row.getAttribute("aria-expanded") === "true",
    says: wordsOf(row).slice(name.length).trim(),
  };
};

/** Opens Advanced routing, where the fallbacks and the small-task model are. */
const openRouting = async (): Promise<void> => {
  const { row, open } = routing();
  if (!open) {
    await press(row);
  }
};

/** Opens `label`'s Manage dialog, where its key is checked, replaced and removed. */
const manage = async (label: string): Promise<void> => {
  await press(button(`Manage ${label}`));
};

/** Checks `label`'s key again from its Manage dialog. */
const testKey = async (label: string): Promise<void> => {
  await manage(label);
  await press(dialogButton("Check again"));
};

/** Removes `label`'s key from its Manage dialog: a click on the hold asks, and its yes removes. */
const deleteKey = async (label: string): Promise<void> => {
  await manage(label);
  await press(dialogButton("Remove key"));
  await press(await confirmation());
};

/** Sends `key` from the key field labelled `label`, as Enter does once it is typed in. */
const sendKey = async (label: string, key: string): Promise<void> => {
  const field = textField(label);
  await enter(field, key);
  await act(async () => {
    field.form?.requestSubmit();
    await Promise.resolve();
  });
  await settled();
};

/** Replaces `label`'s key in its Manage dialog. */
const replaceKey = async (label: string, key: string): Promise<void> => {
  await manage(label);
  await sendKey("New key", key);
};

/** The page's text, without its markup. */
/** What the page shows: its words, and the values in its fields that only read. */
const text = (): string =>
  [
    document.body.textContent ?? "",
    ...[...document.querySelectorAll("input")].map((input) => input.value),
  ].join(" ");

/** How Grasp's AI's card stands once the month came to `graspSpentUsd`. */
const graspStanding = async (graspSpentUsd: number) => {
  const { api } = fakeAiProviders({ graspAvailable: true, graspSpentUsd });
  await api.setSource("grasp");
  await shown(api);
  const card = document.querySelector('[aria-label="AI source"]');
  const bar = card?.querySelector('[role="meter"]');
  const said = {
    model: card?.textContent.includes("Claude Sonnet 5.5"),
    named: bar ? labelledBy(bar) : null,
    now: bar?.getAttribute("aria-valuenow"),
    max: bar?.getAttribute("aria-valuemax"),
    value: bar?.getAttribute("aria-valuetext"),
    active: card?.textContent.includes("Active"),
    near: card?.textContent.includes("Approaching monthly limit"),
    stopped: text().includes("It resets next month."),
  };
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  return said;
};

describe("Settings › AI providers", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("connects multiple personal providers and switches the default model without sending a key again", async () => {
    const calls = await personalPage();
    await press(button("OpenAI"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));
    expect(text()).toContain("•••• a3f2");
    await press(button("Add a provider"));
    await press(button("Anthropic"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));
    await press(button("Done"));
    await pick("Default model", "GPT-4.1");
    expect(calls).toStrictEqual([
      ["add", { provider: "openai", key: pastedKey }],
      ["add", { provider: "anthropic", key: pastedKey }],
      ["setChoice", { enabled: true, defaultModel: "openai/gpt-4.1" }],
    ]);
  });

  it("supports multiple named OpenAI-compatible endpoints and editing metadata without re-pasting the key", async () => {
    const endpointId = "00000000-0000-4000-8000-000000000201";
    const revision = "00000000-0000-4000-8000-000000000202";
    const calls = await personalPage({
      enabled: true,
      defaultModel: compatibleModelRef(endpointId, "org/model"),
      providers: [
        {
          id: endpointId,
          revision,
          provider: "openai-compatible",
          label: "Azure EU",
          whereItRuns: aiProviders["openai-compatible"].whereItRuns,
          mask: "…a3f2",
          baseUrl: "https://models.example.com/v1",
          maxOutputTokens: 4096,
          addedAt: 0,
          updatedAt: 1,
          status: null,
          models: [],
        },
      ],
    });
    // Add a second custom endpoint via Add a provider (tile remains available).
    await press(button("Add a provider"));
    await press(button("OpenAI Compatible"));
    await enter(textField("Name"), "Local vLLM");
    await enter(textField("Address"), "https://vllm.example.com/v1");
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));
    expect(text()).toContain("Azure EU");
    expect(text()).toContain("Local vLLM");
    // Update Azure EU's label and output limit without re-pasting the key.
    await manage("Azure EU");
    await enter(textField("Name"), "Azure West EU");
    await enter(textField("Output token limit"), "8000");
    await press(dialogButton("Save settings"));
    expect(calls).toStrictEqual([
      [
        "add",
        {
          provider: "openai-compatible",
          label: "Local vLLM",
          baseUrl: "https://vllm.example.com/v1",
          key: pastedKey,
        },
      ],
      [
        "update",
        {
          id: endpointId,
          revision,
          label: "Azure West EU",
          maxOutputTokens: 8000,
        },
      ],
    ]);
  });

  it("lets a member explicitly switch off and remove a personal key after access is revoked", async () => {
    const keyId = "00000000-0000-4000-8000-000000000301";
    const revision = "00000000-0000-4000-8000-000000000302";
    const calls = await personalPage({
      access: false,
      enabled: true,
      defaultModel: "gemini/gemini-3.8-flash",
      providers: [
        {
          id: keyId,
          revision,
          provider: "gemini",
          label: "Gemini",
          whereItRuns: aiProviders.gemini.whereItRuns,
          mask: "…a3f2",
          baseUrl: null,
          addedAt: 0,
          updatedAt: 1,
          status: null,
          models: catalogs.gemini,
        },
      ],
    });
    expect(text()).toContain(
      "To continue, select “Use Workspace AI” or delete your keys."
    );
    await press(button("Use Workspace AI"));
    await manage("Gemini");
    await press(dialogButton("Remove key"));
    await press(await confirmation());
    expect(calls).toStrictEqual([
      [
        "setChoice",
        { enabled: false, defaultModel: "gemini/gemini-3.8-flash" },
      ],
      ["remove", keyId, revision],
    ]);
  });

  it("connects the first provider from its tile in one add, which core checks, and shows only its mask and the model the chats start on", async () => {
    const { api, asked } = fakeAiProviders();
    await shown(api);
    // Nothing connected: the providers as tiles, and the endpoint on its own line.
    const offered = [
      "Anthropic",
      "OpenAI",
      "Gemini",
      "Mistral",
      "OpenRouter",
      "Use an OpenAI-compatible endpoint",
    ].map((name) => button(name).disabled);
    expect({
      offered,
      asks: text().includes("Use an OpenAI-compatible endpoint"),
    }).toStrictEqual({
      offered: [false, false, false, false, false, false],
      asks: true,
    });

    // Where each runs, on its tile.
    expect(text()).toContain("United States");
    await press(button("OpenAI"));
    const key = textField("Key");
    expect({ type: key.type, placeholder: key.placeholder }).toStrictEqual({
      type: "password",
      placeholder: "sk-proj-…",
    });
    await enter(key, pastedKey);
    await press(button("Connect"));

    const row =
      document.querySelector('ul[aria-label="Connected providers"]')
        ?.textContent ?? "";
    expect({
      asked,
      listed: row.includes("OpenAI"),
      masked: row.includes("•••• a3f2"),
      main: shownIn(choice("Main model")),
    }).toStrictEqual({
      // Core checks the key with OpenAI before it keeps it: nothing else is asked.
      asked: [["add", { provider: "openai", key: pastedKey }]],
      listed: true,
      masked: true,
      // The model core started the chats on, with the key.
      main: "GPT-5.4",
    });
    // The key itself is nowhere on the page: not in its text or markup, nor in a field.
    expect({
      markup: document.body.innerHTML.includes(pastedKey),
      fields: [...document.querySelectorAll("input")].some(
        ({ value }) => value === pastedKey
      ),
    }).toStrictEqual({ markup: false, fields: false });
  });

  it("keeps no key its provider refuses: says why under the key, and clears it", async () => {
    const { api, asked } = fakeAiProviders({ check: "refused" });
    await shown(api);

    await press(button("Anthropic"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));

    // Why, under the key field and tied to it, and the key cleared. (The
    // field isn't marked wrong: Damsko's Connect API key block doesn't yet,
    // a registry gap.)
    const key = textField("Key");
    const described = (key.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`))
      .map((each) => (each === null ? "" : wordsOf(each)));
    expect({
      asked,
      why: described.includes("That key didn't work. Paste another one."),
      // A key that did not work is not kept in the page.
      cleared: key.value,
      connected: document.querySelector('ul[aria-label="Connected providers"]'),
    }).toStrictEqual({
      asked: [["add", { provider: "anthropic", key: pastedKey }]],
      why: true,
      cleared: "",
      connected: null,
    });
  });

  it("says a key that couldn't be checked was not saved, and to try again, never that it is wrong", async () => {
    const { api, asked } = fakeAiProviders({ check: "unavailable" });
    await shown(api);

    await press(button("Anthropic"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));

    expect({
      asked,
      said: text().includes("Couldn't check the key just now. Try again."),
      wrong: text().includes("That key didn't work."),
      connected: document.querySelector('ul[aria-label="Connected providers"]'),
    }).toStrictEqual({
      asked: [["add", { provider: "anthropic", key: pastedKey }]],
      said: true,
      wrong: false,
      connected: null,
    });
  });

  it("keeps a checked key when the page's read after it fails, and says the read failed", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      readFailsAfterAdd: true,
    });
    await shown(api);

    await press(button("Add a provider"));
    await press(button("Anthropic"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));
    const { providers } = await api.list();

    expect({
      kept: providers.map(({ provider }) => provider),
      said: text().includes("The read failed."),
    }).toStrictEqual({ kept: ["openai", "anthropic"], said: true });
  });

  it("shows a saved key as connected when its model couldn't join the chats, and says to choose one", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      modelSetupFails: true,
    });
    await shown(api);

    await press(button("Add a provider"));
    await press(button("Anthropic"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));

    const rows = [
      ...document.querySelectorAll(
        'ul[aria-label="Connected providers"] > li:not([role="none"])'
      ),
    ].map((row) => row.textContent ?? "");
    expect({
      rows: rows.map((row) => row.includes("Anthropic")),
      said: text().includes("The key was saved. Choose a model in Settings."),
      ready: text().includes("Its key was accepted and saved."),
    }).toStrictEqual({ rows: [false, true], said: true, ready: false });
  });

  it("limits an endpoint's answers as it is connected, keeps the limit when its key is replaced, and leaves it to the provider once blank", async () => {
    const { api, asked } = fakeAiProviders();
    await shown(api);
    const endpoint = {
      provider: "openai-compatible",
      label: "Azure EU",
      key: pastedKey,
      baseUrl: "https://models.example.com/v1",
    };
    const limit = () => textField("Output token limit");

    await press(button("Use an OpenAI-compatible endpoint"));
    await enter(textField("Name"), endpoint.label);
    await enter(textField("Address"), endpoint.baseUrl);
    await enter(textField("Key"), pastedKey);
    await enter(limit(), "12.5");
    await press(button("Connect"));
    const sentEarly = [...asked];
    await enter(limit(), "4096");
    await press(button("Connect"));

    const listed = await api.list();
    const [created] = listed.providers;
    await replaceKey("Azure EU", pastedKey);
    const afterFirst = await api.list();
    const [replaced] = afterFirst.providers;
    await escape();
    await vi.waitFor(() => {
      expect(openDialog()).toBeNull();
    });
    await manage("Azure EU");
    const kept = limit().value;
    await enter(limit(), "");
    await sendKey("New key", pastedKey);

    expect({ sentEarly, kept, asked }).toStrictEqual({
      sentEarly: [],
      kept: "4,096",
      asked: [
        ["add", { ...endpoint, maxOutputTokens: 4096 }],
        [
          "add",
          {
            ...endpoint,
            id: created?.id,
            revision: created?.revision,
            maxOutputTokens: 4096,
          },
        ],
        ["add", { ...endpoint, id: created?.id, revision: replaced?.revision }],
      ],
    });
  });

  it("connects an OpenAI-compatible endpoint from the line under the tiles, asking its name and address first", async () => {
    const { api, asked } = fakeAiProviders();
    await shown(api);

    await press(button("Use an OpenAI-compatible endpoint"));
    // No name or address yet: nothing is sent, and the fields say what they need.
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));
    const sentEarly = [...asked];
    await enter(textField("Name"), "Local vLLM");
    await enter(textField("Address"), "https://models.example.com/v1");
    await press(button("Connect"));

    expect(sentEarly).toStrictEqual([]);
    // Tested once a model it serves is named: none is yet.
    expect(asked).toStrictEqual([
      [
        "add",
        {
          provider: "openai-compatible",
          label: "Local vLLM",
          key: pastedKey,
          baseUrl: "https://models.example.com/v1",
        },
      ],
    ]);
    expect(text()).toContain("Your endpoint's model");
    expect(document.body.innerHTML).not.toContain(pastedKey);
  });

  it("adds another provider in the Add a provider sheet: the rest by where they run, its key checked by core, then connected", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
    });
    await shown(api);

    await press(button("Add a provider"));
    const sheet = {
      groups: [
        ...document.querySelectorAll('[data-slot="add-connection-tiles"] h3'),
      ].map(wordsOf),
      tiles: [...document.querySelectorAll<HTMLElement>("[data-provider]")].map(
        (each) => each.dataset.provider
      ),
    };
    expect(sheet).toStrictEqual({
      groups: [
        "European Union",
        "United States",
        "Global",
        "Your own endpoint",
      ],
      tiles: [
        "mistral",
        "anthropic",
        "openrouter",
        "gemini",
        "openai-compatible",
      ],
    });

    await press(button("Anthropic"));
    const key = textField("Key");
    const getKey = [...document.querySelectorAll("a")].find((each) =>
      wordsOf(each).startsWith("Get a key from Anthropic")
    );
    expect({
      type: key.type,
      placeholder: key.placeholder,
      getKey: getKey?.getAttribute("href"),
    }).toStrictEqual({
      type: "password",
      placeholder: "sk-ant-…",
      getKey: "https://console.anthropic.com/settings/keys",
    });
    await enter(key, pastedKey);
    await press(button("Connect"));

    const rows = [
      ...document.querySelectorAll(
        'ul[aria-label="Connected providers"] > li:not([role="none"])'
      ),
    ].map((row) => row.textContent ?? "");
    expect({
      asked,
      connected: text().includes("Anthropic is connected"),
      rows: rows.map(
        (row) => row.includes("Anthropic") || row.includes("OpenAI")
      ),
      masked: rows.some((row) => row.includes("•••• a3f2")),
      kept: document.body.innerHTML.includes(pastedKey),
    }).toStrictEqual({
      asked: [["add", { provider: "anthropic", key: pastedKey }]],
      connected: true,
      rows: [true, true],
      masked: true,
      kept: false,
    });

    // Back from the connected step, the provider just connected is never
    // added again: that would replace its working key.
    await press(button("All providers"));
    await press(button("Anthropic"));
    await enter(textField("Key"), "sk-ant-another-key-9999");
    await press(button("Connect"));
    expect({
      asked: asked.length,
      why: text().includes("Anthropic is connected already."),
    }).toStrictEqual({ asked: 1, why: true });
  });

  it("keeps no key its provider refuses in the Add a provider sheet: says why under the key, and clears it", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      check: "refused",
    });
    await shown(api);

    await press(button("Add a provider"));
    await press(button("Anthropic"));
    await enter(textField("Key"), pastedKey);
    await press(button("Connect"));

    const key = textField("Key");
    const described = (key.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`))
      .map((each) => (each === null ? "" : wordsOf(each)));
    const rows = [
      ...document.querySelectorAll(
        'ul[aria-label="Connected providers"] > li:not([role="none"])'
      ),
    ].map((row) => row.textContent ?? "");
    expect({
      asked,
      invalid: key.getAttribute("aria-invalid"),
      why: described.includes("That key didn't work. Paste another one."),
      cleared: key.value,
      rows: rows.map((row) => row.includes("Anthropic")),
    }).toStrictEqual({
      asked: [["add", { provider: "anthropic", key: pastedKey }]],
      invalid: "true",
      why: true,
      cleared: "",
      rows: [false],
    });
  });

  it("tells someone who can't connect a provider that the organization's admins do", async () => {
    const { api } = fakeAiProviders();
    await shown(api, false);

    expect({
      said: text().includes(
        "The organization's own admins connect its AI provider here."
      ),
      buttons: document.querySelectorAll("button").length,
    }).toStrictEqual({ said: true, buttons: 0 });
  });

  it("checks a saved key again with one call, and says it works or why not", async () => {
    const working = fakeAiProviders({ connected: [{ provider: "openai" }] });
    await shown(working.api);
    await testKey("OpenAI");
    expect(working.asked).toStrictEqual([["test", "openai", undefined]]);
    await vi.waitFor(() => {
      expect(text()).toContain("Working · key ends in 0000");
    });

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const failing = fakeAiProviders({
      connected: [{ provider: "openai" }],
      tested: { ok: false, model: "openai/gpt-5-mini", code: "model.failed" },
    });
    await shown(failing.api);
    await testKey("OpenAI");
    await vi.waitFor(() => {
      expect(text()).toContain(
        "Not working · Grasp couldn't get an answer from the AI model. Try again."
      );
    });
  });

  it("says how each provider's calls went: working, not working and why, or not used yet", async () => {
    const at = Date.UTC(2026, 9, 29, 9, 30);
    const { api } = fakeAiProviders({
      connected: [
        {
          provider: "anthropic",
          status: {
            lastOkAt: at,
            lastFailedAt: null,
            lastFailure: null,
            lastStatus: null,
            failingClass: null,
            failingSince: null,
          },
        },
        {
          provider: "openai",
          status: {
            lastOkAt: at,
            lastFailedAt: at + 60_000,
            lastFailure: "auth",
            lastStatus: 401,
            failingClass: "refused",
            failingSince: at + 60_000,
          },
        },
        { provider: "mistral" },
        {
          // Failed before the key now kept was saved: the old key's.
          provider: "gemini",
          status: {
            lastOkAt: null,
            lastFailedAt: at,
            lastFailure: "auth",
            lastStatus: 401,
            failingClass: null,
            failingSince: null,
          },
          savedAt: at + 1,
        },
      ],
    });
    await shown(api);
    const rows = [
      ...document.querySelectorAll(
        'ul[aria-label="Connected providers"] > li:not([role="none"])'
      ),
    ].map((row) => row.textContent ?? "");

    expect({
      working: (rows[0] ?? "").includes("Working"),
      failing: /It refused the key\..*Not working/u.test(rows[1] ?? ""),
      unused: (rows[2] ?? "").includes("Not used yet"),
      replaced: (rows[3] ?? "").includes("Not used yet"),
    }).toStrictEqual({
      working: true,
      failing: true,
      unused: true,
      replaced: true,
    });
  });

  it("chooses the main model, then orders its fallbacks", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
    });
    await shown(api);

    await pick("Main model", "GPT-5.4");
    await openRouting();
    await pick("Add a fallback", "GPT-4.1");
    await pick("Add a fallback", "GPT-5 mini");
    await press(button("Move GPT-5 mini up"));
    await press(button("Remove GPT-4.1 from the fallbacks"));

    expect(asked).toStrictEqual([
      ["models", { defaultModel: "openai/gpt-5.4", fallbacks: [] }],
      [
        "models",
        { defaultModel: "openai/gpt-5.4", fallbacks: ["openai/gpt-4.1"] },
      ],
      [
        "models",
        {
          defaultModel: "openai/gpt-5.4",
          fallbacks: ["openai/gpt-4.1", "openai/gpt-5-mini"],
        },
      ],
      [
        "models",
        {
          defaultModel: "openai/gpt-5.4",
          fallbacks: ["openai/gpt-5-mini", "openai/gpt-4.1"],
        },
      ],
      [
        "models",
        { defaultModel: "openai/gpt-5.4", fallbacks: ["openai/gpt-5-mini"] },
      ],
    ]);
    expect(
      document.querySelector('ol[aria-label="Fallback models"]')?.textContent
    ).toContain("GPT-5 mini");
  });

  it("folds the fallbacks and the small-task model under one row, which says how they stand, and says small tasks go to a cheaper model only while they do", async () => {
    const cheaper = "Small background tasks automatically use";
    const standing = async (
      setup: Parameters<typeof fakeAiProviders>[0]
    ): Promise<{ open: boolean; says: string; cheaper: boolean }> => {
      const { api } = fakeAiProviders({
        connected: [{ provider: "openai" }],
        ...setup,
      });
      await shown(api);
      const { open, says } = routing();
      const said = { open, says, cheaper: text().includes(cheaper) };
      act(() => {
        root?.unmount();
      });
      document.body.replaceChildren();
      return said;
    };
    const defaultModel = "openai/gpt-5.4";

    expect([
      await standing({ choice: { defaultModel, fallbacks: [] } }),
      await standing({
        choice: { defaultModel, fallbacks: ["openai/gpt-4.1"] },
      }),
      await standing({
        choice: { defaultModel, fallbacks: ["openai/gpt-4.1"] },
        small: "openai/gpt-4.1",
      }),
      // Automatic's is the main model itself.
      await standing({
        choice: { defaultModel: "openai/gpt-5-mini", fallbacks: [] },
      }),
    ]).toStrictEqual([
      { open: false, says: "Automatic", cheaper: true },
      {
        open: false,
        says: "1 fallback · Automatic small tasks",
        cheaper: true,
      },
      {
        open: false,
        says: "1 fallback · GPT-4.1 for small tasks",
        cheaper: false,
      },
      { open: false, says: "Automatic", cheaper: false },
    ]);
  });

  it("says nothing of small tasks on the fold once the main model's provider is removed and no model is left for them", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: { defaultModel: null, fallbacks: [] },
    });
    await shown(api);

    expect(routing().says).toBe("No fallbacks");
  });

  it("opens Advanced routing on a small-task model that can't be used, says so once folded, and leaves it open once another is chosen", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: { defaultModel: "openai/gpt-5.4", fallbacks: [] },
      small: "anthropic/claude-haiku-4-5",
    });
    await shown(api);
    const atFirst = routing().open;
    await press(routing().row);
    const folded = routing().says;
    await openRouting();
    await pick("Small-task model", "GPT-4.1");

    expect({ atFirst, folded, afterwards: routing().open }).toStrictEqual({
      atFirst: true,
      folded: "Small-task model unavailable",
      afterwards: true,
    });
  });

  it("chooses the model for small tasks: Automatic, named by the model it goes to, or one of the connected providers'; one that can't be used stays shown, with a warning", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "anthropic" }, { provider: "openai" }],
      choice: { defaultModel: "openai/gpt-5.4", fallbacks: [] },
    });
    await shown(api);
    await openRouting();
    const automatic = shownIn(choice("Small-task model"));

    await pick("Small-task model", "Claude Haiku 4.5");
    const chosen = shownIn(choice("Small-task model"));
    await pick("Small-task model", "Automatic: GPT-5 mini");
    await pick("Small-task model", "Claude Haiku 4.5");
    const warnedWhileUsable = text().includes("isn't available anymore");
    await deleteKey("Anthropic");

    expect({
      automatic,
      chosen,
      warnedWhileUsable,
      afterRemoval: shownIn(choice("Small-task model")),
      warned: text().includes(
        "The model you chose for small tasks isn't available anymore, so Automatic is used."
      ),
      small: asked.filter(([what]) => what === "small"),
    }).toStrictEqual({
      automatic: "Automatic: GPT-5 mini",
      chosen: "Claude Haiku 4.5",
      warnedWhileUsable: false,
      afterRemoval: "Claude Haiku 4.5",
      warned: true,
      small: [
        ["small", "anthropic/claude-haiku-4-5"],
        ["small", null],
        ["small", "anthropic/claude-haiku-4-5"],
      ],
    });
  });

  it("shows the model for small tasks, and the warning while it can't be used, to someone who can't change it; and Grasp's model, not to be changed, while the organization runs on Grasp's AI", async () => {
    const unusable = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: { defaultModel: "openai/gpt-5.4", fallbacks: [] },
      small: "anthropic/claude-haiku-4-5",
    });
    await shown(unusable.api, false);
    const readOnly = {
      shown: textField("Small-task model").value,
      warned: text().includes(
        "The model you chose for small tasks isn't available anymore"
      ),
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const onGrasp = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: { defaultModel: "openai/gpt-5.4", fallbacks: [] },
      small: "anthropic/claude-haiku-4-5",
      graspAvailable: true,
    });
    await onGrasp.api.setSource("grasp");
    await shown(onGrasp.api);
    const field = textField("Small-task model");

    expect({
      readOnly,
      onGrasp: {
        shown: field.value,
        changeable: !field.readOnly,
        warned: text().includes("isn't available anymore"),
      },
    }).toStrictEqual({
      readOnly: { shown: "Claude Haiku 4.5", warned: true },
      onGrasp: { shown: "GPT-6 Luna", changeable: false, warned: false },
    });
  });

  it("replaces a key, and removes it once the admin confirms the hold", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
    });
    await shown(api);

    await replaceKey("OpenAI", pastedKey);
    expect(text()).toContain("•••• a3f2");
    expect(document.body.innerHTML).not.toContain(pastedKey);

    await escape();
    await vi.waitFor(() => {
      expect(openDialog()).toBeNull();
    });
    await manage("OpenAI");
    await press(dialogButton("Remove key"));
    expect(asked.filter(([what]) => what === "remove")).toStrictEqual([]);
    await press(await confirmation());

    expect(asked).toStrictEqual([
      ["add", { provider: "openai", key: pastedKey }],
      ["remove", "openai"],
    ]);
    expect(text()).toContain("Use an OpenAI-compatible endpoint");
  });

  it("sends a pasted key at once, and only once where Enter follows the paste", async () => {
    const held = Promise.withResolvers<boolean>();
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      addHeld: held.promise,
    });
    await shown(api);
    await press(button("Add a provider"));
    await press(button("Anthropic"));
    const field = textField("Key");

    await paste(field, pastedKey);
    await act(async () => {
      field.form?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      held.resolve(true);
      await Promise.resolve();
    });
    await settled();

    expect({
      asked,
      connected: text().includes("Anthropic is connected"),
      again: text().includes("connected already"),
    }).toStrictEqual({
      asked: [["add", { provider: "anthropic", key: pastedKey }]],
      connected: true,
      again: false,
    });
  });

  it("keeps the key in place where the one pasted over it is refused, and says why under the field", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      check: "refused",
    });
    await shown(api);
    await manage("OpenAI");

    await paste(textField("New key"), pastedKey);

    const { providers } = await api.list();
    expect({
      asked,
      why: text().includes("That key didn't work. Paste another one."),
      field: textField("New key").value,
      kept: providers.map(({ mask }) => mask),
    }).toStrictEqual({
      asked: [["add", { provider: "openai", key: pastedKey }]],
      why: true,
      field: "",
      kept: ["…0000"],
    });
  });

  it("opens Manage from how the provider stands each time, and lets an earlier success close no later dialog", async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
    const { api } = fakeAiProviders({ connected: [{ provider: "openai" }] });
    await shown(api);

    await replaceKey("OpenAI", pastedKey);
    const worked = openDialog()?.textContent ?? "";
    // Closed before its own close comes, and opened again.
    await escape();
    await vi.waitFor(() => {
      expect(openDialog()).toBeNull();
    });
    await manage("OpenAI");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    const reopened = openDialog()?.textContent ?? "";
    expect({
      worked: worked.includes("Key accepted and saved."),
      open: openDialog() !== null,
      reopened: reopened.includes("Key ends in a3f2"),
      said: reopened.includes("Key accepted and saved."),
    }).toStrictEqual({
      worked: true,
      open: true,
      reopened: true,
      said: false,
    });
  });

  it("says a key saved without a check, and calls it accepted nowhere", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai-compatible" }],
    });
    await shown(api);

    await replaceKey("OpenAI Compatible", pastedKey);

    await vi.waitFor(() => {
      expect(openDialog()).toBeNull();
    });
    expect({
      said: text().includes("The key was saved without a check."),
      accepted: text().includes("Key accepted and saved."),
    }).toStrictEqual({ said: true, accepted: false });
  });

  it("deletes only the key its dialog shows: one someone saved since stays, and the page says nothing was deleted", async () => {
    const { api } = fakeAiProviders({ connected: [{ provider: "openai" }] });
    await shown(api);
    // The admin opens Manage on the key ending 0000 ...
    await manage("OpenAI");
    // ... while another admin replaces it (another tab, another person).
    await api.add({
      provider: "openai",
      key: "sk-another-admins-new-key-b7c9",
    });
    await press(dialogButton("Remove key"));
    await press(await confirmation());

    const { providers } = await api.list();
    expect({
      kept: providers.map(({ mask }) => mask),
      shown: text().includes("•••• b7c9"),
      said: text().includes(
        "Someone saved a new OpenAI key since you opened it, so nothing was deleted."
      ),
    }).toStrictEqual({ kept: ["…b7c9"], shown: true, said: true });
  });

  it("offers none of a removed provider's models, and asks for a new default before the fallbacks change when its was the default", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [
        { provider: "anthropic" },
        { provider: "openai" },
        { provider: "mistral" },
      ],
      choice: {
        defaultModel: "anthropic/claude-haiku-4-5",
        fallbacks: ["openai/gpt-4.1", "mistral/mistral-small-latest"],
      },
    });
    await shown(api);
    const remove = deleteKey;

    await openRouting();
    // A fallback's provider removed: a later change sends none of its models.
    await remove("Mistral");
    await pick("Add a fallback", "GPT-5 mini");
    // The default's provider removed: the fallbacks wait for a new default.
    await remove("Anthropic");
    const waiting = {
      defaultModel: shownIn(choice("Main model")),
      canRemoveFallback: !button("Remove GPT-4.1 from the fallbacks").disabled,
      asksForDefault: text().includes("Choose a new main model"),
    };
    await pick("Main model", "GPT-5.4");

    expect(waiting).toStrictEqual({
      defaultModel: "",
      canRemoveFallback: false,
      asksForDefault: true,
    });
    expect(asked.filter(([what]) => what === "models")).toStrictEqual([
      [
        "models",
        {
          defaultModel: "anthropic/claude-haiku-4-5",
          fallbacks: ["openai/gpt-4.1", "openai/gpt-5-mini"],
        },
      ],
      [
        "models",
        {
          defaultModel: "openai/gpt-5.4",
          fallbacks: ["openai/gpt-4.1", "openai/gpt-5-mini"],
        },
      ],
    ]);
  });

  it("offers a custom model another admin chose meanwhile, once the page reads again", async () => {
    const endpointId = "00000000-0000-4000-8000-000000000401";
    const { api } = fakeAiProviders({
      connected: [{ id: endpointId, provider: "openai-compatible" }],
      choice: {
        defaultModel: compatibleModelRef(endpointId, "llama-a"),
        fallbacks: [],
      },
    });
    await shown(api);
    // Another admin chooses a model this page never named.
    await api.setModels({
      defaultModel: compatibleModelRef(endpointId, "llama-b"),
      fallbacks: [],
    });
    // Any change here reads the providers again.
    await testKey("OpenAI Compatible");

    const picked = choice("Main model");
    const shownNow = shownIn(picked);
    const offered = await optionsOf(picked);
    expect({
      value: shownNow,
      offered: offered.map(wordsOf),
    }).toStrictEqual({
      value: "llama-b",
      offered: ["llama-b"],
    });
  });

  it("opens Manage on the output limit another admin saved meanwhile, even with the same key at the same moment, once the page reads again", async () => {
    const endpointId = "00000000-0000-4000-8000-000000000402";
    const { api } = fakeAiProviders({
      connected: [{ id: endpointId, provider: "openai-compatible" }],
      choice: {
        defaultModel: compatibleModelRef(endpointId, "llama-a"),
        fallbacks: [],
      },
    });
    let maxOutputTokens = 1000;
    await shown({
      ...api,
      list: async () => {
        const listing = await api.list();
        return {
          ...listing,
          // All else of the key stays: its mask and when it was saved.
          providers: listing.providers.map((each) => ({
            ...each,
            maxOutputTokens,
          })),
        };
      },
    });
    await manage("OpenAI Compatible");
    const before = textField("Output token limit").value;
    maxOutputTokens = 2000;
    // The check reads the providers again.
    await press(dialogButton("Check again"));
    await escape();
    await vi.waitFor(() => {
      expect(openDialog()).toBeNull();
    });
    await manage("OpenAI Compatible");

    expect({
      before,
      after: textField("Output token limit").value,
    }).toStrictEqual({ before: "1,000", after: "2,000" });
  });

  it("shows no earlier check's failure for a key that replaced the one checked", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      tested: { ok: false, model: "openai/gpt-5-mini", code: "model.failed" },
    });
    await shown(api);
    await testKey("OpenAI");
    await vi.waitFor(() => {
      expect(text()).toContain("Not working");
    });

    await sendKey("New key", pastedKey);

    expect(text()).not.toContain("Not working");
  });

  it("switches the organization's AI to Grasp's AI and back, each only once confirmed, saying what it does for everyone", async () => {
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: { defaultModel: "openai/gpt-5.4", fallbacks: [] },
      graspAvailable: true,
    });
    await shown(api);
    // The way to switch is in the row that says which it is.
    const card = document.querySelector('[aria-label="AI source"]');
    expect(card?.contains(button("Switch to Grasp AI"))).toBeTruthy();

    // Cancelled, nothing changes.
    await press(button("Switch to Grasp AI"));
    const toGrasp = question().says;
    await press(question().answer("Cancel"));
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    });
    expect({
      asked: [...asked],
      still: text().includes("Your organization pays its provider directly."),
    }).toStrictEqual({ asked: [], still: true });

    await switchTo("Switch to Grasp AI");
    const onGrasp = text();
    await press(button("Switch to Organization AI"));
    const toOwn = question().says;
    expect(asked).toStrictEqual([["source", "grasp"]]);
    await press(question().answer("Switch to Organization AI"));

    expect({
      asked,
      toGrasp: [
        toGrasp.includes(
          "Grasp AI becomes the default for chats, apps, and workflows, using Claude Sonnet 5.5, and GPT-6 Luna for small tasks, up to $100.00 a month."
        ),
        toGrasp.includes("Your provider keys stay saved"),
      ],
      onGrasp: [
        onGrasp.includes("Managed by Grasp."),
        onGrasp.includes("GPT-6 Luna"),
      ],
      toOwn: toOwn.includes(
        "Your organization pays its provider directly for requests using GPT-5.4."
      ),
      back: text().includes("Your organization pays its provider directly."),
    }).toStrictEqual({
      asked: [
        ["source", "grasp"],
        ["source", "own"],
      ],
      toGrasp: [true, true],
      onGrasp: [true, true],
      toOwn: true,
      back: true,
    });
  });

  it("warns before a switch that would stop AI: no provider, no main model, or Grasp's limit reached", async () => {
    await expect(warning({}, "grasp")).resolves.toContain(
      "You have no provider connected, so AI stops"
    );
    await expect(
      warning({ connected: [{ provider: "openai" }] }, "grasp")
    ).resolves.toContain("You haven’t chosen a main model, so AI stops");
    await expect(
      warning({ graspSpentUsd: 0, chatsBlocked: "limit" }, "own")
    ).resolves.toContain(
      "Chats using Grasp AI can’t start because the monthly limit of $100.00 is lower"
    );
    await expect(warning({ graspSpentUsd: 100 }, "own")).resolves.toContain(
      "is already reached."
    );
  });

  it("sends small tasks to Grasp's model on Grasp's AI, folded and open, even with no main model of the organization's own", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: { defaultModel: null, fallbacks: [] },
      graspAvailable: true,
    });
    await api.setSource("grasp");
    await shown(api);

    expect({
      folded: routing().says,
      row: textField("Small-task model").value,
    }).toStrictEqual({
      folded: "GPT-6 Luna for small tasks",
      row: "GPT-6 Luna",
    });
  });

  it("holds the question open while it switches, Cancel and Escape included, says why it is refused, and asks afresh the next time", async () => {
    const held = Promise.withResolvers<null>();
    const { api, asked } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      graspAvailable: true,
      switchFails: true,
      switchHeld: held.promise,
    });
    await shown(api);
    await press(button("Switch to Grasp AI"));
    const fresh = question().says;
    await press(question().answer("Switch to Grasp AI"));
    await press(question().answer("Cancel"));
    await escape();
    const cancels = !question().answer("Cancel").hasAttribute("disabled");

    await act(async () => {
      held.resolve(null);
      await held.promise;
    });
    await settled();
    const refused = question().says;
    await escape();
    await vi.waitFor(() => {
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    });
    await press(button("Switch to Grasp AI"));

    expect({
      asked,
      cancels,
      refused: refused.includes("The switch failed."),
      still: text().includes("Your organization pays its provider directly."),
      again: question().says,
    }).toStrictEqual({
      asked: [["source", "grasp"]],
      cancels: false,
      refused: true,
      still: true,
      again: fresh,
    });
  });

  it("shows Grasp's AI's model and the month's use against its limit, and that it is active only while it answers", async () => {
    const always = { model: true, named: "Monthly usage", max: "100" };

    expect([
      await graspStanding(12.5),
      await graspStanding(80),
      await graspStanding(104.2),
    ]).toStrictEqual([
      {
        ...always,
        now: "12.5",
        value: "$12.50 of $100.00",
        active: true,
        near: false,
        stopped: false,
      },
      // Near the limit, in words, not by the bar's colour alone.
      {
        ...always,
        now: "80",
        value: "$80.00 of $100.00",
        active: true,
        near: true,
        stopped: false,
      },
      // The last call went past the limit: the bar is full, the words exact.
      {
        ...always,
        now: "100",
        value: "$104.20 of $100.00",
        active: false,
        near: false,
        stopped: true,
      },
    ]);
  });

  it.each([
    ["limit", "is lower than the amount one chat request reserves"],
    ["spent", "The limit resets next month."],
    ["held", "is reserved for requests that are still running or under review"],
  ] as const)(
    "isn't active while chats can't start (%s), and says why without calling all of Grasp's AI off",
    async (chatsBlocked, why) => {
      const { api } = fakeAiProviders({
        graspAvailable: true,
        graspSpentUsd: 0,
        chatsBlocked,
      });
      await api.setSource("grasp");
      await shown(api);
      const card = document.querySelector('[aria-label="AI source"]');
      const said = card?.textContent ?? "";

      expect({
        active: said.includes("Active"),
        why: said.includes(why),
        others: said.includes("Smaller requests may still work."),
        reached: said.includes("You’ve reached"),
      }).toStrictEqual({
        active: false,
        why: true,
        others: true,
        reached: false,
      });
    }
  );

  it("asks for a provider only while nothing answers, not while it runs on Grasp's AI", async () => {
    const { api } = fakeAiProviders({ graspAvailable: true });
    await shown(api);
    const asks = () => text().includes("Use an OpenAI-compatible endpoint");
    const onOwn = asks();
    await switchTo("Switch to Grasp AI");

    expect({
      onOwn,
      onGrasp: asks(),
      none: text().includes("No providers connected yet."),
    }).toStrictEqual({
      onOwn: true,
      onGrasp: false,
      none: true,
    });
  });

  it("says nothing of Grasp's AI where the deployment doesn't offer it", async () => {
    const { api } = fakeAiProviders();
    await shown(api);
    expect(text()).not.toContain("Your AI runs on");
    expect(document.querySelector('[aria-label="AI source"]')).toBeNull();
  });

  it("lets an organization switch away from a disabled provider without offering to switch back", async () => {
    const { api, asked } = fakeAiProviders({
      organization: false,
      graspAvailable: true,
    });
    await shown(api);
    expect(text()).toContain(
      "Organization AI is disabled. Switch to Grasp AI, or contact Grasp support to restore it."
    );
    await switchTo("Switch to Grasp AI");
    expect(asked).toStrictEqual([["source", "grasp"]]);
    expect(text()).toContain("Managed by Grasp.");
    expect(text()).not.toContain("Switch to Organization AI");
    expect(text()).not.toContain("Add a provider");
  });

  it("shows whose AI it runs on, with no way to switch, to anyone who can't", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      graspAvailable: true,
    });
    await api.setSource("grasp");
    await shown(api, false);

    expect({
      source: text().includes("Managed by Grasp."),
      month: text().includes("$12.50 of $100.00"),
      switches: [...document.querySelectorAll("button")].filter((each) =>
        wordsOf(each).startsWith("Switch to")
      ).length,
    }).toStrictEqual({ source: true, month: true, switches: 0 });
  });

  it("shows the providers and models without a way to change them to anyone who can't", async () => {
    const { api } = fakeAiProviders({
      connected: [{ provider: "openai" }],
      choice: {
        defaultModel: "openai/gpt-5.4",
        fallbacks: ["openai/gpt-5-mini"],
      },
    });
    await shown(api, false);

    expect(text()).toContain("•••• 0000");
    expect(text()).toContain("GPT-5.4");
    expect(text()).toContain("GPT-5 mini");
    // A field that only reads is no way to change it.
    expect(
      document.querySelectorAll("input:not([readonly]), select")
    ).toHaveLength(0);
    // Only the fold, which shows more: nothing that manages, tests or changes.
    expect([...document.querySelectorAll("button")]).toStrictEqual([
      routing().row,
    ]);
  });
});

/** Settings › Organization AI through its route, for an admin, core answering from `api`. */
const pageShown = async (
  api: ReturnType<typeof fakeAiProviders>["api"]
): Promise<void> => {
  const models = {
    // A month with something spent, a cent and more.
    spend: async (): Promise<ModelMonthSpend> =>
      await Promise.resolve({
        month: "2026-11",
        total: 1.25,
        days: [{ date: "2026-11-01", amount: 1.25 }],
        chat: 1.25,
        workflows: [],
        more: false,
        souls: [],
        moreSouls: false,
      }),
    settings: async (): Promise<ModelSettings> =>
      await Promise.resolve({
        models: [],
        month: "2026-11",
        bindings: { listed: [], more: false },
      }),
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        aiProviders: typeof api;
        models: typeof models;
      }) => Promise<T>
    ): Promise<T> => await action({ aiProviders: api, models }),
  };
  const top = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
  });
  const placedAt = {
    id: "/settings/ai-providers",
    path: "/settings/ai-providers",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = aiPage.update(placedAt as Parameters<typeof aiPage.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({
      initialEntries: ["/settings/ai-providers"],
    }),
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
};

describe("Settings › Organization AI, as its route puts it together", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows an admin the organization's providers, its models and what this month cost, on one page", async () => {
    const { api } = fakeAiProviders({ connected: [{ provider: "mistral" }] });
    await pageShown(api);
    const page = document.body.textContent;
    // The providers and the main model, one group under one title.
    const group = [...document.querySelectorAll("section")].find(
      (each) => labelledBy(each) === "AI providers"
    );

    expect({
      providers: group?.textContent.includes("Mistral"),
      models: group?.textContent.includes("Main model"),
      spent: page.includes("Estimated spend this month"),
    }).toStrictEqual({ providers: true, models: true, spent: true });
  });
});
