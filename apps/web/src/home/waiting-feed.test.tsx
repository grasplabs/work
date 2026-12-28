import type { PendingAction } from "@grasp-os/shared/held-actions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { readUnlessFresh } from "../frame/frame-read.ts";
import { Route as homeRoute } from "../routes/_shell.inbox.tsx";
import { tabOn } from "../testing/test-core.ts";
import { countOpenHomeItems } from "./home-items.ts";
import { useWaitingFeed, waitingFor } from "./waiting-feed.tsx";

// The sidebar's Home count against core's feed of what waits, faked as the
// page reaches it over RPC: what waits open, without what the person put
// off or dismissed; reading it marks no notification read, as only Home
// does; it doesn't blank when
// the shell hears who is signed in again, as it does every half minute;
// and it counts what the role the frame shows decides, whatever role the
// connection last heard.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Home's loader is in the page's own chunk: loaded before the first test,
// however long a cold transform takes.
await homeRoute.options.component?.preload?.();

let root: Root | undefined;

const app = appIdSchema.parse("app-invoices");
const at = "2026-11-17T09:00:00.000Z";

const identity: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-01T09:00:00.000Z",
};

const action: PendingAction = {
  id: "write-1",
  subject: { type: "app", appId: app },
  appVersion: 3,
  mode: "interactive",
  context: { type: "app", appId: app },
  permissionId: "permission-1",
  connectionId: "connection-1",
  connectionName: "Microsoft 365",
  resource: null,
  action: "send_mail",
  description: { title: "Send an email", fields: [], complete: true },
  idempotencyKey: "key-1",
  input: "{}",
  inputHash: "0".repeat(64),
  requestedAt: at,
  binding: null,
};

const feedOf = (items: WaitingFeed["items"]): WaitingFeed => ({
  readAt: at,
  items,
  itemStates: {},
  unread: [],
  unreadNotifications: items.filter((item) => item.kind === "openQuestion")
    .length,
});

const heldWrite: WaitingFeed["items"][number] = {
  kind: "heldWrite",
  id: "heldWrite:write-1",
  at,
  urgent: true,
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: ["approve", "decline"],
  action,
};

const question: WaitingFeed["items"][number] = {
  kind: "openQuestion",
  id: "openQuestion:note-1",
  at,
  urgent: false,
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: [],
  notification: {
    id: "note-1",
    type: "gap_asked",
    gap: "gap-1",
    question: "Who signs off on travel?",
    owner: "Finance",
    at,
    read: false,
  },
};

const admin: Identity = { ...identity, role: "admin" };

/** A share of a skill with the company, waiting on the organization's admins. */
const skillShare: WaitingFeed["items"][number] = {
  kind: "skillShare",
  id: "skillShare:share-1",
  at,
  urgent: false,
  waitsOn: { type: "admin" },
  verdicts: [],
  share: {
    id: "share-1",
    name: "Travel claims",
    audience: { kind: "company" },
    status: "pending",
    requestedAt: at,
    requestedBy: { userId: "user-2", name: "Bram" },
    decidedAt: null,
    version: null,
    superseded: false,
  },
};

/** Who the frame is drawn for, as the shell last heard it: changed by `heard`. */
let drawnFor: Identity = identity;
const redraws = new Set<() => void>();
const onRedraw = (redraw: () => void): (() => void) => {
  redraws.add(redraw);
  return () => {
    redraws.delete(redraw);
  };
};

const shown = async (
  feed: WaitingFeed,
  who: Identity = identity,
  /** Who core said is signed in when the connection last asked. */
  heardAs: Identity = who
) => {
  drawnFor = who;
  let lists = 0;
  const markRead = vi.fn<(ids: string[], upTo: string) => Promise<void>>(
    async () => {
      await Promise.resolve();
    }
  );
  const core = tabOn({
    whoami: async () => await Promise.resolve(heardAs),
    waiting: {
      list: async () => {
        lists += 1;
        return await Promise.resolve(feed);
      },
    },
    notifications: { markRead },
  });
  const Frame = () => {
    const drawn = useSyncExternalStore(onRedraw, () => drawnFor);
    const read = useWaitingFeed(drawn);
    // As the sidebar counts it.
    return (
      <output>{read === undefined ? "" : countOpenHomeItems(read)}</output>
    );
  };
  const rootRoute = createRootRoute({ component: Frame });
  const router: AnyRouter = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/" }),
      createRoute({ getParentRoute: () => rootRoute, path: "/inbox" }),
    ]),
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
  return {
    markRead,
    lists: () => lists,
    /** The shell heard who is signed in again: the same person, a new answer. */
    heard: () => {
      act(() => {
        drawnFor = { ...drawnFor };
        for (const redraw of redraws) {
          redraw();
        }
      });
    },
  };
};

const counted = (): string =>
  document.querySelector("output")?.textContent ?? "";

describe("the sidebar's Home count", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("counts what waits on the person", async () => {
    await shown(feedOf([heldWrite, question]));
    await vi.waitFor(() => {
      expect(counted()).toBe("2");
    });
  });

  it("marks no notification read by listing it", async () => {
    const { markRead } = await shown(feedOf([question]));
    await vi.waitFor(() => {
      expect(counted()).toBe("1");
    });
    expect(markRead).not.toHaveBeenCalled();
  });

  it("counts nothing the person put off or dismissed", async () => {
    await shown(
      {
        ...feedOf([heldWrite, question]),
        itemStates: {
          [question.id]: {
            status: "snoozed",
            snoozeUntil: "2026-11-18T09:00:00.000Z",
            updatedAt: at,
          },
        },
      },
      admin
    );
    await vi.waitFor(() => {
      expect(counted()).toBe("1");
    });
  });

  it("counts none when nothing waits", async () => {
    await shown(feedOf([]));
    await vi.waitFor(() => {
      expect(counted()).toBe("0");
    });
  });

  it("keeps the count shown, reading nothing more, when the shell hears again who is signed in", async () => {
    const frame = await shown(feedOf([heldWrite, question]));
    await vi.waitFor(() => {
      expect(counted()).toBe("2");
    });

    frame.heard();

    expect({ counted: counted(), lists: frame.lists() }).toStrictEqual({
      counted: "2",
      lists: 1,
    });
  });

  it("counts what an admin decides for someone shown as admin, before the connection hears they were made one", async () => {
    await shown(feedOf([heldWrite, skillShare]), admin, identity);
    await vi.waitFor(() => {
      expect(counted()).toBe("2");
    });
  });

  it("counts nothing an admin decides for someone shown as a builder, before the connection hears they no longer are one", async () => {
    await shown(feedOf([heldWrite, skillShare]), identity, admin);
    await vi.waitFor(() => {
      expect(counted()).toBe("1");
    });
  });

  it("waits for the read Home has under way instead of asking core again", async () => {
    const asked = Promise.withResolvers<null>();
    const held = Promise.withResolvers<WaitingFeed>();
    const list = vi.fn<() => Promise<WaitingFeed>>(async () => {
      asked.resolve(null);
      return await held.promise;
    });
    const core = tabOn({
      whoami: async () => await Promise.resolve(identity),
      waiting: { list },
    });
    const { loader } = homeRoute.options;
    if (typeof loader !== "function") {
      throw new TypeError("Home reads nothing");
    }
    // SAFETY: Home's loader takes only these two of its context.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const home: unknown = loader({ context: { core, identity } } as never);
    await asked.promise;
    const sidebar = readUnlessFresh(core, waitingFor(identity.role));
    held.resolve(feedOf([heldWrite]));
    await Promise.all([home, sidebar]);

    expect(list).toHaveBeenCalledOnce();
  });
});
