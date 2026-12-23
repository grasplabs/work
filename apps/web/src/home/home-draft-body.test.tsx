// @vitest-environment happy-dom
import type { Card } from "@grasp-os/shared/teammates";
import { teammateErrors } from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { tabOn } from "../test-core.ts";
import { HomeDraftBody } from "./home-draft-body.tsx";

// Teammates' drafts on Home, which may be many: core is asked for each
// only once its card is near the view, and each leads to itself on its
// teammate's own page.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const draftOf = (n: number): TeammateDraftItem["draft"] => ({
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000001" as Card["teammateId"],
  generation: 1,
  draftId: `draft-${n}`,
  revision: 1,
  name: "Ada",
  hue: "leaf",
  shape: "oval",
  starter: "answers",
  ownerId: "user-1",
  ownerName: null,
  reviewerRole: "owner",
  requester: null,
  copied: null,
  subject: `Question ${n}`,
  contact: null,
  failure: null,
  state: "review",
});

let root: Root | undefined;

/** What is read of what came into view. */
type Heard = (entries: { isIntersecting: boolean; target: Element }[]) => void;

/** What is watched for coming into view, and who hears of it. */
const watched = new Map<Element, () => void>();

/** Watches nothing by itself: `scrollTo` says what came into view. */
class Watcher {
  readonly heard: Heard;
  constructor(heard: Heard) {
    this.heard = heard;
  }
  observe(element: Element) {
    watched.set(element, () => {
      this.heard([{ isIntersecting: true, target: element }]);
    });
  }
  // oxlint-disable-next-line class-methods-use-this -- as the browser's
  unobserve(element: Element) {
    watched.delete(element);
  }
  // oxlint-disable-next-line class-methods-use-this -- as the browser's
  disconnect() {
    // Each test scrolls to a card once.
  }
}

/** Brings the card of draft `n` into view. */
const scrollTo = async (n: number) => {
  await act(async () => {
    for (const [element, seen] of watched) {
      if (element.closest(`[data-card="${n}"]`) !== null) {
        seen();
      }
    }
    await Promise.resolve();
  });
};

/** Three drafts on Home, over `core`. */
const shown = async (core: ReturnType<typeof tabOn>) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () =>
        [1, 2, 3].map((n) => (
          <div data-card={n} key={n}>
            <HomeDraftBody
              draft={draftOf(n)}
              onSettled={() => {
                // None is settled here.
              }}
              you="user-1"
            />
          </div>
        )),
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
};

/** Each link shown: its words, and where it goes. */
const links = () =>
  [...document.querySelectorAll("a")].map((link) => [
    link.textContent,
    link.getAttribute("href"),
  ]);

/** The way to draft `n` on its teammate's own page. */
const wayTo = (n: number) => [
  "Open Ada",
  `/teammates?item=${draftOf(n).teammateId}&draft=draft-${n}`,
];

describe(HomeDraftBody, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    watched.clear();
    vi.unstubAllGlobals();
  });

  it("leads to each draft's teammate, and asks core for a draft once its card comes near the view", async () => {
    vi.stubGlobal("IntersectionObserver", Watcher);
    const asked: string[] = [];
    const core = tabOn({
      teammates: {
        draft: async ({ draftId }: { draftId: string }) => {
          asked.push(draftId);
          return await Promise.withResolvers<never>().promise;
        },
      },
    });
    await shown(core);
    expect(asked).toStrictEqual([]);

    await scrollTo(2);
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["draft-2"]);
    });
    // The way to each is there whether or not it was read.
    expect(links()).toStrictEqual([1, 2, 3].map(wayTo));
  });

  it("leads nowhere from a draft that is gone", async () => {
    vi.stubGlobal("IntersectionObserver", Watcher);
    await shown(
      tabOn({
        teammates: {
          draft: async () =>
            await Promise.reject(teammateErrors.create("teammate.not_found")),
        },
      })
    );
    await scrollTo(2);
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "This request is no longer available."
      );
    });
    expect(links()).toStrictEqual([1, 3].map(wayTo));
  });
});
