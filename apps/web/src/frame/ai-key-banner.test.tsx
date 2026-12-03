// @vitest-environment happy-dom
import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, createContext, use } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { formatSince } from "../format.ts";
import { AiKeyBanner, failingUpFront } from "./ai-key-banner.tsx";
import type { FailingProvider } from "./ai-key-banner.tsx";

// The banner over every page while one of the organization's AI provider
// providers fails its calls, from what core's listing says of each one:
// the organization's admins see it, with the way to replace the key;
// members never do, and nobody does once the key works or was replaced.

const minute = 60_000;

/** A listing of OpenAI and Anthropic, OpenAI as `openai` says it fares. */
const listingWith = (
  openai: NonNullable<AiProvidersListing["providers"][number]["status"]>,
  provider: "openai" | "openai-compatible" = "openai"
): AiProvidersListing => ({
  source: "own",
  grasp: {
    available: false,
    model: { model: "anthropic/claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    whereItRuns: "Anthropic, United States",
    month: { spentUsd: 0, limitUsd: 100, reached: false },
  },
  providers: [
    {
      provider,
      mask: "sk-…a3f2",
      baseUrl: null,
      addedAt: Date.now() - 30 * 24 * 60 * minute,
      updatedAt: Date.now() - 30 * 24 * 60 * minute,
      label: provider === "openai" ? "OpenAI" : "Your endpoint",
      whereItRuns: "United States",
      status: openai,
      models: [],
    },
    {
      provider: "anthropic",
      mask: "sk-…b4c1",
      baseUrl: null,
      addedAt: Date.now() - 30 * 24 * 60 * minute,
      updatedAt: Date.now() - 30 * 24 * 60 * minute,
      label: "Anthropic",
      whereItRuns: "United States",
      status: {
        lastOkAt: Date.now(),
        lastFailedAt: null,
        lastFailure: null,
        lastStatus: null,
        failingClass: null,
        failingSince: null,
      },
      models: [],
    },
  ],
  offered: [],
  choice: null,
  small: { chosen: null, usable: false, automatic: null },
  platform: [],
});

const failingSince = Date.now() - 30 * minute;

/** OpenAI's key refused since `failingSince`, its latest refusal a minute ago. */
const refused = {
  lastOkAt: failingSince - minute,
  lastFailedAt: Date.now() - minute,
  lastFailure: "auth",
  lastStatus: 401,
  failingClass: "refused",
  failingSince,
} as const;

/** Not answering since `failingSince`: a 503 last. */
const notAnswering = {
  ...refused,
  lastFailure: "provider_down",
  lastStatus: 503,
  failingClass: "not_answering",
} as const;

/** Limiting requests since `failingSince`: a 429 last. */
const limiting = {
  ...refused,
  lastFailure: "rate_limited",
  lastStatus: 429,
  failingClass: "limiting",
} as const;

const since = formatSince(failingSince);

let root: Root | undefined;

/** Whether the tab is shown, as the page reads it. */
const showTab = (
  visible: boolean,
  /** What says so: `pageshow` alone, as a page restored for Back may. */
  saidBy: "visibilitychange" | "pageshow" = "visibilitychange"
): void => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  if (saidBy === "pageshow") {
    window.dispatchEvent(new Event("pageshow"));
  } else {
    document.dispatchEvent(new Event("visibilitychange"));
  }
};

/** What the shell handed the banner, read as it was entered. */
const Handed = createContext<FailingProvider[] | undefined>(undefined);

/** Someone of the organization with `role`, signed in. */
const personWith = (role: Identity["role"]): Identity => ({
  userId: "user-1",
  email: "someone@example.com",
  name: "Someone",
  teams: [],
  expiresAt: new Date(Date.now() + minute).toISOString(),
  role,
  staff: false,
});

/** Core not answering a read in time. */
const unreachable = async (): Promise<AiProvidersListing> =>
  await Promise.reject(new Error("Grasp can't be reached right now."));

/** What the banner says for `identity`, core listing `listing`. */
const bannerFor = async (
  listing: AiProvidersListing,
  identity: Pick<Identity, "role">
): Promise<{ said: string; links: string[] }> => {
  const host = document.createElement("div");
  document.body.append(host);
  // In a router, as the shell has it: the banner's links are the app's.
  const rootRoute = createRootRoute({
    component: () => (
      <AiKeyBanner
        providers={async () => await Promise.resolve(listing)}
        identity={{
          userId: "user-1",
          email: "admin@example.com",
          name: "Admin",
          teams: [],
          staff: false,
          expiresAt: new Date(Date.now() + minute).toISOString(),
          ...identity,
        }}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
  });
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
  const said = host.textContent ?? "";
  const links = [...host.querySelectorAll("a")].map(
    (link) => link.getAttribute("href") ?? ""
  );
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
  return { said, links };
};

describe("the AI key banner", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("tells the organization's admins that a provider refuses the key since when, with the way to check or replace it, and nobody else", async () => {
    const admin = await bannerFor(listingWith(refused), { role: "admin" });
    const member = await bannerFor(listingWith(refused), { role: "user" });

    expect({ admin, member }).toStrictEqual({
      admin: {
        said: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › AI and spend.`,
        links: ["/settings/ai-providers"],
      },
      member: { said: "", links: [] },
    });
  });

  it("says a provider isn't answering, with its own status page where it has one, and one that limits requests, by what was seen", async () => {
    const asAdmin = { role: "admin" } as const;
    const down = await bannerFor(listingWith(notAnswering), asAdmin);
    const ownEndpoint = await bannerFor(
      listingWith(notAnswering, "openai-compatible"),
      asAdmin
    );
    const limited = await bannerFor(listingWith(limiting), asAdmin);

    expect({ down, ownEndpoint, limited }).toStrictEqual({
      down: {
        said: `OpenAI isn't answering since ${since}.This is usually an outage on their side; Grasp keeps retrying. If it lasts, check status.openai.com (opens in a new tab) or switch provider.`,
        links: ["https://status.openai.com"],
      },
      ownEndpoint: {
        said: `Your endpoint isn't answering since ${since}.This is usually an outage on their side; Grasp keeps retrying. If it lasts, switch provider.`,
        links: [],
      },
      limited: {
        said: `OpenAI is limiting requests since ${since} (rate or spending limit at OpenAI).`,
        links: [],
      },
    });
  });

  it("says nothing once a call works again or the key was replaced", async () => {
    const replaced = await bannerFor(
      listingWith({ ...refused, failingClass: null, failingSince: null }),
      { role: "admin" }
    );

    expect(replaced).toStrictEqual({ said: "", links: [] });
  });

  it("comes with the page when read before it showed, and keeps it when the page is loaded again without a read", async () => {
    const asAdmin = personWith("admin");
    let reads = 0;
    const host = document.createElement("div");
    document.body.append(host);
    const Banner = () => (
      <AiKeyBanner
        failing={use(Handed)}
        identity={asAdmin}
        // Core never answers the banner's own read: what shows is what was
        // read before the page showed.
        providers={async () => {
          reads += 1;
          return await Promise.withResolvers<never>().promise;
        }}
      />
    );
    // In a router, as the shell has it, handed what the shell read.
    const router = createRouter({
      routeTree: createRootRoute({ component: Banner }),
      history: createMemoryHistory(),
    });
    const pageWith = (failing?: FailingProvider[]) => (
      <I18nProvider i18n={i18n}>
        <Handed value={failing}>
          <RouterProvider router={router} />
        </Handed>
      </I18nProvider>
    );
    // Read as the shell was entered.
    const entered = await failingUpFront(
      asAdmin,
      async () => await Promise.resolve(listingWith(refused))
    );
    await act(async () => {
      root = createRoot(host);
      root.render(pageWith(entered));
      await router.load();
    });
    const asEntered = host.textContent;
    // Loaded again (`invalidate`): the shell reads nothing then.
    act(() => {
      root?.render(pageWith());
    });

    expect({ asEntered, reloaded: host.textContent, reads }).toStrictEqual({
      asEntered: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › AI and spend.`,
      reloaded: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › AI and spend.`,
      reads: 0,
    });
  });

  it("asks again every minute while the tab is shown, nothing while it is hidden, and at once as it is shown again, by a page restored for Back too", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      showTab(true);
      vi.useRealTimers();
    });
    let reads = 0;
    const host = document.createElement("div");
    document.body.append(host);
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <AiKeyBanner
            identity={personWith("admin")}
            providers={async () => {
              reads += 1;
              return await Promise.resolve(listingWith(refused));
            }}
          />
        ),
      }),
      history: createMemoryHistory(),
    });
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nProvider>
      );
      await router.load();
    });
    const counted: number[] = [];
    /** `ms` pass, then how many reads there were. */
    const after = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      counted.push(reads);
    };

    await after(minute);
    act(() => {
      showTab(false);
    });
    await after(60 * minute);
    act(() => {
      showTab(true);
    });
    await after(0);
    await after(minute);
    // Hidden again, and restored with only `pageshow` to say so.
    act(() => {
      showTab(false);
    });
    await after(60 * minute);
    act(() => {
      showTab(true, "pageshow");
    });
    await after(0);
    await after(minute);

    expect(counted).toStrictEqual([2, 2, 3, 4, 4, 5, 6]);
  });

  it("is read before the page only for the organization's admins, and otherwise left to the banner, as when core doesn't answer", async () => {
    const listing = async () => await Promise.resolve(listingWith(refused));

    expect({
      member: await failingUpFront(personWith("user"), listing),
      adminOffline: await failingUpFront(personWith("admin"), unreachable),
    }).toStrictEqual({ member: undefined, adminOffline: undefined });
  });

  it("says nothing of the organization's own key while its AI runs on Grasp's AI", async () => {
    const onGrasp = await bannerFor(
      { ...listingWith(refused), source: "grasp" },
      { role: "admin" }
    );

    expect(onGrasp).toStrictEqual({ said: "", links: [] });
  });
});
