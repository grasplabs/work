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
import { act, StrictMode, useSyncExternalStore } from "react";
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

import type { CoreConnection } from "../core-connection.ts";
import { formatSince } from "../format.ts";
import { tabOn } from "../test-core.ts";
import { AiKeyBanner, providersRead } from "./ai-key-banner.tsx";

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
  access: { organization: true, personal: false },
  source: "own",
  grasp: {
    available: false,
    model: { model: "anthropic/claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    small: { model: "openai/gpt-6-luna", name: "GPT-6 Luna" },
    whereItRuns: "Anthropic, United States",
    month: { spentUsd: 0, limitUsd: 100, reached: false },
    chatsBlocked: null,
  },
  providers: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      revision: "00000000-0000-4000-8000-000000000011",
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
      id: "00000000-0000-4000-8000-000000000002",
      revision: "00000000-0000-4000-8000-000000000012",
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

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

/** Core listing what `listing` says at the time, each read counted. */
const coreListing = (listing: () => AiProvidersListing) => {
  let reads = 0;
  const core = tabOn({
    aiProviders: {
      list: async () => {
        reads += 1;
        return await Promise.resolve(listing());
      },
    },
  });
  return { core, reads: () => reads };
};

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

/** The role of whoever is signed in, as the banner is drawn: changed by `promote`. */
let shownRole: Identity["role"] = "admin";
const redraws = new Set<() => void>();
const onRedraw = (redraw: () => void): (() => void) => {
  redraws.add(redraw);
  return () => {
    redraws.delete(redraw);
  };
};

/** The banner for someone with `role` over `core`, in a router as the frame has it. */
const mounted = async (
  core: CoreConnection,
  role: Identity["role"],
  { strict = false } = {}
) => {
  shownRole = role;
  const host = document.createElement("div");
  document.body.append(host);
  const Banner = () => {
    const now = useSyncExternalStore(onRedraw, () => shownRole);
    return <AiKeyBanner core={core} identity={personWith(now)} />;
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: Banner }),
    history: createMemoryHistory(),
  });
  const app = (
    <I18nProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nProvider>
  );
  await router.load();
  act(() => {
    root = createRoot(host);
    root.render(strict ? <StrictMode>{app}</StrictMode> : app);
  });
  return {
    host,
    /** Whoever is signed in is made an admin, as the frame hears. */
    promote: () => {
      act(() => {
        shownRole = "admin";
        for (const redraw of redraws) {
          redraw();
        }
      });
    },
  };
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

/** What the page says once `ms` passed on the faked clock. */
const saidAfter = async (ms: number): Promise<string> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  return document.body.textContent;
};

/** What the banner says for `identity`, core listing `listing`, as the frame's loader read it. */
const bannerFor = async (
  listing: AiProvidersListing,
  identity: Pick<Identity, "role">
): Promise<{ said: string; links: string[] }> => {
  const { core } = coreListing(() => listing);
  await providersRead(core);
  const { host } = await mounted(core, identity.role);
  await settled();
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
        said: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › Organization AI.`,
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
        said: `OpenAI isn't answering since ${since}.If it lasts, check status.openai.com (opens in a new tab) or switch provider.`,
        links: ["https://status.openai.com"],
      },
      ownEndpoint: {
        said: `Your endpoint isn't answering since ${since}.If it lasts, switch provider.`,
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

  it("shows what the frame's loader read from its first render, reading nothing more of its own, though React runs its effects twice in development", async () => {
    const { core, reads } = coreListing(() => listingWith(refused));
    await providersRead(core);

    const { host } = await mounted(core, "admin", { strict: true });

    expect({ firstRender: host.textContent, reads: reads() }).toStrictEqual({
      firstRender: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › Organization AI.`,
      reads: 1,
    });
  });

  it("reads once, and shows what it read, when the frame's read is older than a minute as it mounts, though React runs its effects twice in development", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let now = listingWith({
      ...refused,
      failingClass: null,
      failingSince: null,
    });
    const { core, reads } = coreListing(() => now);
    await providersRead(core);
    // More than a minute later, the key is refused.
    vi.setSystemTime(Date.now() + minute + 1);
    now = listingWith(refused);

    const { host } = await mounted(core, "admin", { strict: true });
    await settled();

    expect({ said: host.textContent, reads: reads() }).toStrictEqual({
      said: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › Organization AI.`,
      reads: 2,
    });
  });

  it("keeps showing a refused key through a minute's read that fails", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let answering = true;
    const { core, reads } = coreListing(() => {
      if (!answering) {
        throw new Error("Core couldn't say just now.");
      }
      return listingWith(refused);
    });
    await act(async () => {
      await mounted(core, "admin");
    });
    const shown = await saidAfter(0);
    answering = false;
    const failedRead = await saidAfter(minute);

    expect({ reads: reads(), kept: failedRead === shown }).toStrictEqual({
      reads: 2,
      kept: true,
    });
    expect(shown).toContain("OpenAI is refusing your key");
  });

  it("reads at once for someone made an admin while the frame shows, without waiting for the minute", async () => {
    const { core, reads } = coreListing(() => listingWith(refused));
    const banner = await mounted(core, "user");
    await settled();
    const asMember = { said: banner.host.textContent, reads: reads() };

    banner.promote();
    await settled();

    expect({
      asMember,
      asAdmin: { said: banner.host.textContent, reads: reads() },
    }).toStrictEqual({
      asMember: { said: "", reads: 0 },
      asAdmin: {
        said: `OpenAI is refusing your key since ${since}.Check or replace it in Settings › Organization AI.`,
        reads: 1,
      },
    });
  });

  it("asks again every minute while the tab is shown, nothing while it is hidden, and at once as it is shown again, by a page restored for Back too", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      showTab(true);
      vi.useRealTimers();
    });
    const { core, reads: readsSoFar } = coreListing(() => listingWith(refused));
    await act(async () => {
      await mounted(core, "admin");
    });
    const counted: number[] = [];
    /** `ms` pass, then how many reads there were. */
    const after = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      counted.push(readsSoFar());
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

  it("says nothing of the organization's own key while its AI runs on Grasp's AI", async () => {
    const onGrasp = await bannerFor(
      { ...listingWith(refused), source: "grasp" },
      { role: "admin" }
    );

    expect(onGrasp).toStrictEqual({ said: "", links: [] });
  });
});
