// @vitest-environment happy-dom

import type { Draft } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { PreviewBundle } from "@grasp-os/shared/previews";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { RpcTarget } from "capnweb";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "../core/core-connection.ts";
import { Route as draftRoute } from "../routes/apps.$app.draft.tsx";
import { press, settled } from "../testing/test-dom.ts";
import { wordsOf } from "../testing/test-words.ts";
import { socketsTo } from "./test-socket.ts";

// The draft's full page, at an address anyone may type: what it says of a
// preview that didn't start names what core said of it only to whom core
// gave the draft, its builders, and to anyone else no more than that it
// didn't load.

// Load the code-split page with this file. On a busy shard its first
// import alone can outlast the test while router.load() is inside act().
await draftRoute.options.component?.preload?.();

let root: Root | undefined;

const app = appIdSchema.parse("invoice-desk");

const draft: Draft = {
  subject: { kind: "app", id: app },
  base: 1,
  changed: ["src/routes/index.tsx"],
  deleted: [],
  definitionChanged: false,
  revision: 1,
  updatedAt: "2026-10-20T08:00:00.000Z",
  updatedBy: "user-1",
};

const refusal = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

/** Core, whose preview doesn't start, giving the draft only to its builder. */
class DraftCore extends RpcTarget {
  readonly userId = "user-1";
  readonly #builds: boolean;
  readonly #found: boolean;
  /** Settles once the page asked for the draft itself. */
  readonly draftAsked = Promise.withResolvers<null>();

  constructor(builds: boolean, found: boolean) {
    super();
    this.#builds = builds;
    this.#found = found;
  }

  authenticate(): this {
    return this;
  }

  whoami(): { userId: string } {
    return { userId: this.userId };
  }

  get apps(): this {
    return this;
  }

  get preview(): this {
    return this;
  }

  get drafts(): this {
    return this;
  }

  async open(): Promise<PreviewBundle> {
    return await Promise.reject(
      this.#found
        ? refusal("page.build_failed", `src/secret.ts:4 of ${this.userId}`)
        : refusal("app.not_found", "There is no such App.")
    );
  }

  async started(): Promise<string> {
    return await Promise.resolve(this.userId);
  }

  async get(): Promise<Draft> {
    this.draftAsked.resolve(null);
    return this.#builds
      ? await Promise.resolve(draft)
      : await Promise.reject(refusal("role.forbidden", "Refused."));
  }

  async watch(): Promise<never> {
    return await (this.#builds
      ? Promise.withResolvers<never>().promise
      : Promise.reject(refusal("role.forbidden", "Refused.")));
  }
}

/** What the draft's full page says, once its preview didn't start. */
const seenBy = async (builds: boolean, found = true) => {
  const answering = new DraftCore(builds, found);
  socketsTo(answering);
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    watchPage: () => {
      // The page never comes back here.
    },
  });
  const rootRoute = createRootRoute();
  // The app's own route, placed as its generated tree places it.
  Object.assign(draftRoute.options, {
    id: "/apps/$app/draft",
    path: "/apps/$app/draft",
    getParentRoute: () => rootRoute,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([draftRoute]),
    history: createMemoryHistory({
      initialEntries: ["/apps/invoice-desk/draft"],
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
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });
  // The draft's own read lands too, whichever came first: core's answers
  // come in the order it gave them, so it is here once a later one is.
  await act(async () => {
    await answering.draftAsked.promise;
    await core.withSession(async (session) => await session.whoami());
  });
  await settled();
  const details = [...host.querySelectorAll("button")].find(
    (each) => wordsOf(each) === "Technical details"
  );
  if (details !== undefined) {
    await press(details);
  }
  const acts = [...host.querySelectorAll("section a, section button")].map(
    (each) => `${wordsOf(each)} ${each.getAttribute("href") ?? ""}`.trim()
  );
  return {
    title: host.querySelector('[role="alert"] h2, h2[data-slot="card-title"]')
      ?.textContent,
    details: details !== undefined,
    secret: host.textContent.includes("src/secret.ts:4"),
    status: host.querySelector("header output")?.textContent,
    // What helps, before the details' own controls.
    acts: acts.slice(
      0,
      details === undefined ? undefined : acts.indexOf("Technical details")
    ),
  };
};

describe("the draft's full page whose preview doesn't start", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("gives its builder what core said", async () => {
    await expect(seenBy(true)).resolves.toStrictEqual({
      title: "The preview didn't start",
      details: true,
      secret: true,
      status: "Draft has a problem",
      acts: ["Try again"],
    });
  });

  it("gives whoever core hasn't confirmed as its builder nothing of it", async () => {
    await expect(seenBy(false)).resolves.toStrictEqual({
      title: "This app couldn't load right now",
      details: false,
      secret: false,
      status: "",
      acts: ["Try again"],
    });
  });

  it("tells someone it isn't shared with that it may not be, or not exist, with a way back to their Apps and nothing to try again", async () => {
    await expect(seenBy(false, false)).resolves.toStrictEqual({
      title: "You can't open this page",
      details: false,
      secret: false,
      status: "",
      acts: ["Back to Apps /apps"],
    });
  });
});
