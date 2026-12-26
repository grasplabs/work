// @vitest-environment happy-dom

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
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { MentionLinks } from "./brain-article/mention-links.tsx";

// A team's claim from the interviews (GRA-1084, GRA-1987) is how the
// team works, as its people told it, put together: wherever the Brain names it, it reads in
// plain words, never in quotation marks as one person's. Anyone's own words stay
// quoted.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const claimId = "onb-st-0123456789abcdef0123456789abcdef";
const claimText = "Tickets come in through Zendesk";
const ownId = "st-inbox";
const ownText = "Every email is routed by hand";

/** `node` on a page with the brain's note route, as the app has it. */
const shown = async (node: ReactElement): Promise<HTMLElement> => {
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => node,
  });
  const note = createRoute({
    getParentRoute: () => rootRoute,
    path: "/brain/$noteId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page, note]),
    history: createMemoryHistory(),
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
  return host;
};

describe("a team's claim, wherever the Brain names it", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("lists it among the statements naming a note in plain words, beside someone's quoted words", async () => {
    const host = await shown(
      <MentionLinks
        mentions={[
          {
            statementId: claimId,
            sourceId: "onb-src-ops",
            text: claimText,
            own: false,
          },
          {
            statementId: ownId,
            sourceId: "src-service",
            text: ownText,
            own: false,
          },
        ]}
      />
    );
    expect(
      [...host.querySelectorAll("a")].map((link) => link.textContent)
    ).toStrictEqual([claimText, `“${ownText}”`]);
  });
});
