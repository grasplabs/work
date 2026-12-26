// @vitest-environment happy-dom
import type { App } from "@grasp-os/shared/apps";
import type { ChatWork } from "@grasp-os/shared/chat";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useChatBuilds, workOf } from "./builds.tsx";

// What a chat worked on as its page reads it (`useChatBuilds`, `workOf`):
// the work its follow sent (`ChatUpdate.worked`), named from the person's
// Apps and workflows as the page reaches them over RPC, faked. The list
// names an App Build it made a moment ago, which the person's Apps hold
// by the time the page reads them.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** App `id`, named `name`, as the person's list of Apps holds it. */
const appNamed = (id: string, name: string): App => ({
  id: appIdSchema.parse(id),
  name,
  description: "",
  owner: "user-owner",
  responsible: "user-owner",
  audience: null,
  blueprint: null,
  currentVersion: null,
  liveLabel: null,
  archived: false,
  link: null,
  process: null,
  createdAt: "2026-11-30T09:00:00.000Z",
});

const madeAt = "2026-11-30T09:00:00.000Z";

/** What the chat worked on, as core lists it: by its ID alone. */
const workOn = (id: string, updatedAt = madeAt): ChatWork => ({
  kind: "app",
  id,
  updatedAt,
  callId: "plan",
});

/** What the chat's follow sent it worked on: Desk, made a moment ago, and an App no list holds. */
const worked: readonly ChatWork[] = [workOn("app-desk"), workOn("app-removed")];

/**
 * Core whose person's Apps are `apps`; every call the page makes of its
 * chats is kept in `chatCalls`, as none should be.
 */
const fakeCore = (apps: App[]) => {
  const chatCalls: string[] = [];
  const reads = { apps: 0 };
  const session = {
    apps: {
      list: async () => {
        reads.apps += 1;
        return await Promise.resolve(apps);
      },
    },
    workflowResources: {
      list: async (): Promise<WorkflowResource[]> => await Promise.resolve([]),
    },
    chats: new Proxy(
      {},
      {
        get: (_target, method): unknown => {
          chatCalls.push(String(method));
          return Reflect.get({}, method);
        },
      }
    ),
  };
  return {
    chatCalls,
    reads,
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
};

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** Sends the page what the chat worked on now, as the chat's follow does. */
let follow: (now: readonly ChatWork[]) => void = () => {};

/** What the chat worked on, by name, as its page lists it, while its agent works. */
const Page = () => {
  const [now, setNow] = useState(worked);
  useEffect(() => {
    follow = setNow;
  }, []);
  const read = useChatBuilds("chat-1", true, now);
  return (
    <ul>
      {workOf(read).map(({ work, name }) => (
        <li key={work.id}>{`${name} ${work.updatedAt}`}</li>
      ))}
    </ul>
  );
};

const listed = (): (string | null)[] =>
  [...document.querySelectorAll("li")].map(({ textContent }) => textContent);

/** The names of what the chat worked on, as its page lists them once it is opened. */
const namesOn = async (core: ReturnType<typeof fakeCore>) => {
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  await settled();
  return listed();
};

describe(useChatBuilds, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("names an App the chat worked on that was made a moment ago, and leaves out one no list holds, reading nothing of the chat itself", async () => {
    const core = fakeCore([
      appNamed("app-ledger", "Ledger"),
      appNamed("app-desk", "Desk"),
    ]);

    expect({
      names: await namesOn(core),
      chatCalls: core.chatCalls,
    }).toStrictEqual({ names: [`Desk ${madeAt}`], chatCalls: [] });
  });

  it("shows each write as it comes, and reads the lists again only once the agent works on another App", async () => {
    const core = fakeCore([
      appNamed("app-ledger", "Ledger"),
      appNamed("app-desk", "Desk"),
    ]);
    await namesOn(core);
    const later = "2026-11-30T09:05:00.000Z";
    act(() => {
      follow([workOn("app-desk", later), workOn("app-removed")]);
    });
    await settled();
    const written = { names: listed(), reads: core.reads.apps };
    act(() => {
      follow([
        workOn("app-desk", later),
        workOn("app-removed"),
        workOn("app-ledger", later),
      ]);
    });
    await settled();

    expect({
      written,
      another: { names: listed(), reads: core.reads.apps },
    }).toStrictEqual({
      written: { names: [`Desk ${later}`], reads: 1 },
      another: { names: [`Desk ${later}`, `Ledger ${later}`], reads: 2 },
    });
  });
});
