// @vitest-environment happy-dom
import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import type { ChatListUpdate } from "@grasp-os/shared/chat";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { useGlobalChat } from "./chat/global-chat.tsx";
import { CoreConnection, loadCoreStatus } from "./core/core-connection.ts";
import { frameReadsIn } from "./frame/frame-entered.ts";
import { useOrganizationName } from "./frame/organization-name.tsx";
import { navigation, readAheadFor } from "./navigation.ts";
import { Route as shellRoute } from "./routes/_shell.tsx";
import { coreStandIn } from "./testing/test-core.ts";
import { untilShown } from "./testing/test-dom.ts";

// The shell, its frame and its pages, as the app mounts them, against core
// faked as the frame reaches it. The frame shows what core last said, the
// same in every part that shows it, whatever loaded the shell last. How
// it could go wrong, each tried below: nothing shown once the shell was
// read again (`invalidate`, as a change of language does) and mounted
// afresh, as the app mounts its routes in each language; nothing shown on
// the click of the shell's link read ahead from a page outside it (a
// decision's), or on entering it again after it was read again; the
// chat's models core couldn't read as the shell was entered still
// unreadable after core answered on the next page; a key the banner saw
// fixed shown failing again once the shell is entered again; an
// organization's name core couldn't say never asked again.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The shell's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await shellRoute.options.component?.preload?.();

let root: Root | undefined;

/** The tab's connection, ended as its test ends, which lets go of what it followed. */
let connection: CoreConnection | undefined;

const minute = 60_000;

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

/** The organization's providers: OpenAI, its key refused since an hour ago unless `fixed`. */
const providersWith = (fixed: boolean): AiProvidersListing => ({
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
      provider: "openai",
      mask: "sk-…a3f2",
      baseUrl: null,
      addedAt: Date.now() - 30 * 24 * 60 * minute,
      updatedAt: Date.now() - 30 * 24 * 60 * minute,
      label: "OpenAI",
      whereItRuns: "United States",
      status: fixed
        ? {
            lastOkAt: Date.now(),
            lastFailedAt: null,
            lastFailure: null,
            lastStatus: null,
            failingClass: null,
            failingSince: null,
          }
        : {
            lastOkAt: Date.now() - 61 * minute,
            lastFailedAt: Date.now() - minute,
            lastFailure: "auth",
            lastStatus: 401,
            failingClass: "refused",
            failingSince: Date.now() - 60 * minute,
          },
      models: [],
    },
  ],
  offered: [],
  choice: null,
  small: { chosen: null, usable: false, automatic: null },
  platform: [],
});

/** What core answers, each changed as a test goes on; one that throws, core refusing it. */
interface Said {
  role: Identity["role"];
  organization: () => string;
  models: () => unknown;
  providers: () => AiProvidersListing;
}

/**
 * Core as the frame reaches it: the person, the onboarding behind the
 * company, no chats, and what `said` says; anything else refused, as
 * while core can't be read.
 */
const frameCore = (said: Said): CoreConnection => {
  const answers: Record<string, (...args: never[]) => unknown> = {
    "onboarding.behind": () => true,
    "organization.get": () => ({
      name: said.organization(),
      timeZone: "UTC",
      dataRegion: "eu",
      signInDomains: [],
      inbox: null,
      logo: null,
    }),
    "chats.offered": () => said.models(),
    "aiProviders.list": () => said.providers(),
    "chats.watchList": (onUpdate: (update: ChatListUpdate) => void) => {
      onUpdate({
        kind: "first",
        chats: [],
        archived: 0,
        searchComplete: true,
      });
      return {
        release: async () => {
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing to let go of.
        },
      };
    },
  };
  const session = new Proxy(
    {},
    {
      get: (_, part) =>
        part === "whoami"
          ? async () =>
              await Promise.resolve({
                userId: "user-1",
                email: "user-1@acme.test",
                name: "Anna",
                role: said.role,
                teams: [],
                staff: false,
                expiresAt: "2099-01-01T00:00:00.000Z",
              })
          : new Proxy(
              {},
              {
                get:
                  (__, method) =>
                  async (...args: never[]) => {
                    await Promise.resolve();
                    const answer = answers[`${String(part)}.${String(method)}`];
                    if (answer === undefined) {
                      throw new Error("Not in this test");
                    }
                    return answer(...args);
                  },
              }
            ),
    }
  );
  return new CoreConnection({
    onSessionEnded: () => {
      // The page would load again; nothing here.
    },
    connect: () =>
      coreStandIn({ authenticate: async () => await Promise.resolve(session) })
        .api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
};

/** A page of the shell, saying whether the chat's models and organization were read. */
const ShellPage = ({ core, name }: { core: CoreConnection; name: string }) => {
  const { modelsUnavailable } = useGlobalChat();
  const organization = useOrganizationName(core);
  return (
    <p
      data-models={modelsUnavailable?.why ?? "offered"}
      data-organization={organization}
      data-page={name}
    >
      {name}
    </p>
  );
};

/**
 * The app's shell with two pages in it (`/`, `/b`), and a page outside it
 * (`/outside`) that reads the frame as a decision's does, with a link to
 * the first, opened on the first for whoever
 * core says, and mounted as the app mounts its routes; `remount` mounts
 * them afresh, as in another language (app-routes.tsx). How often the
 * shell's loader ran to read ahead is counted (`readAhead`).
 */
const opened = async (said: Partial<Said> = {}) => {
  const answers: Said = {
    role: "user",
    organization: () => "Acme",
    models: () => ({ models: [], efforts: {} }),
    providers: () => providersWith(true),
    ...said,
  };
  const core = frameCore(answers);
  connection = core;
  const top = createRootRoute({ component: Outlet });
  const { loader } = shellRoute.options;
  let readAhead = 0;
  // SAFETY: a place in the tree, as routeTree.gen.ts gives the shell, and
  // its own loader, counted as it reads ahead.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const shell: AnyRoute = shellRoute.update({
    id: "_shell",
    getParentRoute: () => top,
    loader: async (context: { preload: boolean }): Promise<void> => {
      readAhead += context.preload ? 1 : 0;
      if (typeof loader === "function") {
        // SAFETY: what the router hands the shell's loader, passed on whole.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        await loader(context as never);
      }
    },
  } as never);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren(
        ["/", "/b"].map((path) =>
          createRoute({
            getParentRoute: () => shell,
            path,
            component: () => <ShellPage core={core} name={path} />,
          })
        )
      ),
      createRoute({
        getParentRoute: () => top,
        path: "/outside",
        // As a decision's page reads the frame it shows.
        loader: async (): Promise<void> => {
          const { identity } = await loadCoreStatus(core);
          if (identity !== undefined) {
            await frameReadsIn(core, identity);
          }
        },
        component: () => <Link to="/">To the start</Link>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: {
      core,
      readAhead: (identity: Identity) => {
        readAheadFor(router, identity);
      },
    },
    ...navigation(),
    // Read ahead at once on pointing, not after the router's 50 ms.
    defaultPreloadDelay: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  const mount = (key: string): void => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider key={key} router={router} />
      </I18nProvider>
    );
  };
  await act(async () => {
    root = createRoot(host);
    mount("en");
    await router.load();
  });
  await settled();
  return {
    readAhead: () => readAhead,
    remount: async (): Promise<void> => {
      act(() => {
        mount("nl");
      });
      await settled();
    },
    go: async (to: "/" | "/b" | "/outside"): Promise<void> => {
      act(() => {
        router.history.push(to);
      });
      await settled();
    },
    invalidate: async (): Promise<void> => {
      await act(async () => {
        await router.invalidate();
      });
      await settled();
    },
  };
};

/** Whether the first page shows, and the frame's sidebar beside it. */
const shown = () => ({
  page: document.querySelector('[data-page="/"]') !== null,
  frame: document.querySelector('[data-sidebar="sidebar"]') !== null,
});

/** What the frame says now. */
const frameSays = () => ({
  models: document.querySelector<HTMLElement>("[data-models]")?.dataset.models,
  organization: document.querySelector<HTMLElement>("[data-organization]")
    ?.dataset.organization,
  banner: document.body.textContent.includes("OpenAI is refusing your key"),
});

describe("the shell", () => {
  afterEach(() => {
    // The page first, then its connection: torn down in the order opposite
    // to the one they were made in, so the connection's end changes no page.
    act(() => {
      root?.unmount();
    });
    root = undefined;
    connection?.end("signed-out");
    connection = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("shows the frame and the page when mounted afresh after it was read again, as after a change of language", async () => {
    const tab = await opened();
    await tab.invalidate();

    await tab.remount();

    expect(shown()).toStrictEqual({ page: true, frame: true });
  });

  it("shows the frame and the page on the click of its link read ahead from a page outside it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const tab = await opened();
    await tab.go("/outside");
    // Past the router's 30 s a read ahead keeps: pointing at the link
    // reads the shell again.
    vi.setSystemTime(Date.now() + 30_001);
    const link = await untilShown("a");
    act(() => {
      link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await settled();
    const readAhead = tab.readAhead();

    await act(async () => {
      link.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
      await Promise.resolve();
    });
    await settled();

    expect({ readAhead, ...shown() }).toStrictEqual({
      readAhead: 1,
      page: true,
      frame: true,
    });
  });

  it("shows the frame and the page when entered again after it was read again and left", async () => {
    const tab = await opened();
    await tab.invalidate();
    await tab.go("/outside");

    await tab.go("/");

    expect(shown()).toStrictEqual({ page: true, frame: true });
  });

  it("offers the chat's models on the next page once core answers, where it couldn't read them as the shell was entered", async () => {
    let reachable = false;
    const tab = await opened({
      models: () => {
        if (!reachable) {
          throw new Error("Core couldn't say just now.");
        }
        return { models: [], efforts: {} };
      },
    });
    const entered = frameSays().models;
    reachable = true;

    await tab.go("/b");

    expect({ entered, next: frameSays().models }).toStrictEqual({
      entered: "read",
      next: "provider",
    });
  });

  it("keeps offering the chat's models through a read again that fails, as it shows what it read last", async () => {
    let reads = 0;
    let reachable = true;
    const tab = await opened({
      models: () => {
        reads += 1;
        if (!reachable) {
          throw new Error("Core couldn't say just now.");
        }
        return { models: [], efforts: {} };
      },
    });
    const entered = frameSays().models;
    reachable = false;

    // A change on the page: the frame reads again.
    await tab.invalidate();

    expect({ entered, reads, after: frameSays().models }).toStrictEqual({
      entered: "provider",
      reads: 2,
      after: "provider",
    });
  });

  it("shows a key the banner saw fixed as fixed when the shell is entered again, never failing again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    let fixed = false;
    const tab = await opened({
      role: "admin",
      providers: () => providersWith(fixed),
    });
    const entered = frameSays().banner;
    fixed = true;
    // The banner's minute: it reads again, and sees the key fixed.
    act(() => {
      vi.advanceTimersByTime(minute);
    });
    await settled();
    const afterMinute = frameSays().banner;
    await tab.go("/outside");
    // Everything the shell shows as it is entered again.
    let failingAgain = false;
    const watching = new MutationObserver(() => {
      failingAgain ||= frameSays().banner;
    });
    watching.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });

    await tab.go("/");
    watching.disconnect();

    expect({ entered, afterMinute, failingAgain, back: shown() }).toStrictEqual(
      {
        entered: true,
        afterMinute: false,
        failingAgain: false,
        back: { page: true, frame: true },
      }
    );
  });

  it("asks the organization's name again on the next read of the shell, where core couldn't say it as the shell was entered", async () => {
    let says = false;
    const tab = await opened({
      organization: () => {
        if (!says) {
          throw new Error("Core couldn't say just now.");
        }
        return "Acme";
      },
    });
    const entered = frameSays().organization;
    says = true;

    await tab.invalidate();

    expect({ entered, again: frameSays().organization }).toStrictEqual({
      entered: "Grasp",
      again: "Acme",
    });
  });
});
