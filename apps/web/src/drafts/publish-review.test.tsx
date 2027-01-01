// @vitest-environment happy-dom
import { draftErrors } from "@grasp-os/shared/drafts";
import type { DraftCheck, DraftRead, DraftTold } from "@grasp-os/shared/drafts";
import type { Identity } from "@grasp-os/shared/rpc";
import type { Subject } from "@grasp-os/shared/subject";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { ShareWithTeam } from "./share-with-team.tsx";
import { noChatWork, useDraft } from "./use-draft.ts";

// Publish over a draft that is written while its page is open, the page
// following it as a workflow's does (`useDraft`), against core's drafts
// API as the page reaches it over RPC, faked: core checks the draft as it
// is then, whatever revision the page has read.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const subject: Subject = { kind: "workflow", id: "workflow-1" };

const ada: Identity = {
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

/** The draft at `revision`, with changes unless `published`. */
const draftAt = (revision: number, published: boolean): DraftRead => ({
  subject,
  base: 3,
  changed: [],
  deleted: [],
  definitionChanged: !published,
  revision,
  updatedAt: "2026-12-01T09:00:00.000Z",
  updatedBy: "ada",
  liveOutdated: false,
});

let root: Root | undefined;

/** Lets every reply already on its way arrive. */
const settled = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  setTimeout(() => {
    resolve(true);
  }, 10);
  await promise;
};

/** The bar over the draft as the page follows it, which reads it again as Publish says. */
const Page = () => {
  const { draft, unread, reread } = useDraft(subject, noChatWork);
  return (
    <ShareWithTeam
      draft={draft}
      unread={unread}
      members={{ state: "ready", data: [] }}
      onShared={reread}
      running={false}
      shared={{
        subject: { kind: "workflow", id: "workflow-1" },
        name: "Invoices",
        owner: "ada",
        live: 3,
        liveLabel: "26.12.3",
      }}
    />
  );
};

/** Opens the page over core's draft at revision 4, which core may refuse to read from the start. */
const opened = async (refused = false) => {
  let now = 4;
  let refusing = refused;
  let tell: ((told: DraftTold) => void) | undefined;
  const reads: number[] = [];
  const checks: number[] = [];
  const published: number[] = [];
  const session = {
    drafts: {
      get: async (): Promise<DraftRead> => {
        await Promise.resolve();
        if (refusing) {
          throw new Error("Refused.");
        }
        reads.push(now);
        return draftAt(now, published.includes(now));
      },
      watch: async (_subject: Subject, onTold: (told: DraftTold) => void) => {
        tell = onTold;
        await Promise.resolve();
        return {
          release: async () => {
            await Promise.resolve();
          },
          [Symbol.dispose]: () => {},
        };
      },
      check: async (): Promise<DraftCheck> => {
        checks.push(now);
        const revision = now;
        await Promise.resolve();
        return { revision, passed: true, problems: [] };
      },
      publish: async (_subject: Subject, revision: number) => {
        await Promise.resolve();
        if (revision !== now) {
          throw draftErrors.create("draft.conflict");
        }
        published.push(revision);
        return { version: 4 };
      },
    },
  };
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity: ada }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: Page,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory(),
    context: { core },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
    await settled();
  });
  return {
    reads,
    checks,
    published,
    /** Writes the draft and tells the page's watch. */
    write: async () => {
      await act(async () => {
        now += 1;
        tell?.({ revision: now });
        await settled();
      });
    },
    /** Writes the draft, its telling lost on the way to the page. */
    writeUntold: () => {
      now += 1;
    },
    /** Whether core refuses the page's reads of the draft from here on. */
    refuse: (from: boolean) => {
      refusing = from;
    },
  };
};

/** Presses the last button called `name`: the one on top. */
const press = async (name: string): Promise<void> => {
  const found = [...document.querySelectorAll("button")].findLast((each) =>
    each.textContent.trim().startsWith(name)
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  await act(async () => {
    found.click();
    await settled();
  });
};

/** What Publish says of its check, and whether it can be pressed. */
const says = () => {
  const popover = document.querySelector('[data-slot="popover-content"]');
  const buttons = [...(popover?.querySelectorAll("button") ?? [])];
  return {
    check: popover?.querySelector("output")?.textContent,
    alerts: [
      ...(popover?.querySelectorAll('[data-slot="alert-title"]') ?? []),
    ].map(({ textContent }) => textContent),
    canPublish: buttons.some(
      (each) =>
        each.textContent.trim().startsWith("Publish changes") && !each.disabled
    ),
  };
};

/** The button in the bar that opens Publish. */
const opener = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === "Publish"
  );

/** The end of Publish where it is a sheet. */
const footer = () =>
  document.querySelector(
    '[data-slot="dialog-content"] [data-slot="dialog-footer"]'
  );

const passed = { check: "Checks passed", alerts: [], canPublish: true };

describe("Publish over a draft written while its page is open", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("checks each write its watch tells once, and publishes the last", async () => {
    const { write, checks, published } = await opened();
    await press("Publish");
    await write();
    const shown = says();
    await press("Publish changes");

    expect({ shown, checks, published }).toStrictEqual({
      shown: passed,
      checks: [4, 5],
      published: [5],
    });
  });

  it("closes without publishing", async () => {
    const { published } = await opened();
    await press("Publish");
    const shown = says().check;
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          '[data-slot="popover-content"] [aria-label="Close"]'
        )
        ?.click();
      await settled();
    });

    expect({
      shown,
      open: document.querySelector('[data-slot="popover-content"]') !== null,
      published,
    }).toStrictEqual({ shown: "Checks passed", open: false, published: [] });
  });

  it("takes a write its watch lost with one check, and publishes it", async () => {
    const { writeUntold, reads, checks, published } = await opened();
    writeUntold();
    await press("Publish");
    const shown = says();
    await press("Publish changes");

    expect({ shown, reads, checks, published }).toStrictEqual({
      shown: passed,
      // As Publish opens, as its check is of a later draft, and once it is live.
      reads: [4, 5, 5, 5],
      checks: [5],
      published: [5],
    });
  });

  it("offers Try again, and never Publish, while the draft it checked can't be read", async () => {
    const { writeUntold, refuse, checks } = await opened();
    writeUntold();
    refuse(true);
    await press("Publish");
    const refused = says();
    refuse(false);
    await press("Try again");

    expect({ refused, again: says(), checks }).toStrictEqual({
      refused: {
        check: "",
        alerts: [
          "Grasp couldn't finish checking your changes. Try again in a moment.",
        ],
        canPublish: false,
      },
      again: passed,
      checks: [5, 5],
    });
  });

  it("says why a draft that could never be read isn't there and reads it again when asked, saying nothing of its changes until it has", async () => {
    const { refuse, checks, published } = await opened(true);
    const reachable = opener()?.disabled === false;
    await press("Publish");
    const claims = document.body.textContent.includes("Nothing has changed");
    const first = says();
    await press("Try again");
    const second = says();
    refuse(false);
    await press("Try again");
    const read = says();
    await press("Publish changes");

    const unread = {
      check: "",
      // An error of no code is a connection that dropped.
      alerts: ["Grasp can't be reached right now. Try again in a moment."],
      canPublish: false,
    };
    expect({
      reachable,
      claims,
      first,
      second,
      read,
      checks,
      published,
    }).toStrictEqual({
      reachable: true,
      claims: false,
      first: unread,
      second: unread,
      read: passed,
      checks: [4],
      published: [4],
    });
  });

  it("checks a write its watch lost after the check, once core refuses to publish over it", async () => {
    const { writeUntold, checks, published } = await opened();
    await press("Publish");
    writeUntold();
    await press("Publish changes");
    const { check, canPublish } = says();
    await press("Publish changes");

    expect({ check, canPublish, checks, published }).toStrictEqual({
      check: "Checks passed",
      canPublish: true,
      checks: [4, 5],
      published: [5],
    });
  });

  it("publishes once from a phone's sheet however often it is pressed, saying over its button why it couldn't", async () => {
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const list = media(query);
      if (query === "(width < 40rem)") {
        Object.defineProperty(list, "matches", { value: true });
      }
      return list;
    });
    const { writeUntold, published } = await opened();
    await press("Publish");
    writeUntold();
    await press("Publish changes");
    const refused = footer()?.querySelector('[role="alert"]') !== null;
    await act(async () => {
      const publish = [...(footer()?.querySelectorAll("button") ?? [])].find(
        (each) => each.textContent.trim().startsWith("Publish changes")
      );
      publish?.click();
      publish?.click();
      await settled();
    });

    expect({ refused, published, open: footer() !== null }).toStrictEqual({
      refused: true,
      published: [5],
      open: false,
    });
  });
});
