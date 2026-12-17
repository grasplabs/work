// @vitest-environment happy-dom
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { AgentsSkeleton } from "../agents/skeletons.tsx";
import { BrainPending } from "../brain/brain-pending.tsx";
import { IntegrationsSkeleton } from "../connections/integrations-skeleton.tsx";
import { HomePending } from "../home/home-pending.tsx";
import { PageSkeletonSettings } from "./skeletons/settings.tsx";

// The pages while they wait for their reads. What could go wrong: a page
// draws a placeholder for what it knows already (its title, its pills), or
// shows someone who isn't an admin an admin's way to change things; or a
// screen reader isn't told the page is loading.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const me: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Anna Bakker",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

let root: Root;

/** Opens `path`, whose page is still `waiting`, as `identity`. */
const open = async (
  path: string,
  waiting: ReactElement,
  identity: Identity = me
) => {
  const top = createRootRouteWithContext<{ identity: Identity }>()({
    component: Outlet,
  });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "/_shell",
    component: Outlet,
  });
  const [pathname = path] = path.split("?");
  const page = createRoute({
    getParentRoute: () => shell,
    path: pathname,
    component: (): ReactElement => waiting,
  });
  const router = createRouter({
    context: { identity },
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: top.addChildren([shell.addChildren([page])]),
  });
  await router.load();
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

const heading = () => document.querySelector("h1")?.textContent;

const words = (selector: string) =>
  [...document.querySelectorAll(selector)].map((each) => each.textContent);

describe("a page that waits for its reads", () => {
  beforeEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    document.body.replaceChildren();
  });

  it("greets the person by name on Home", async () => {
    await open("/", <HomePending />);
    expect(heading()).toContain("Anna");
  });

  it("titles Agents", async () => {
    await open("/agents", <AgentsSkeleton admin organization={false} />);
    expect(heading()).toBe("Agents");
  });

  it("titles Connectors with its pills, and offers a person what they may do there", async () => {
    await open("/connectors/", <IntegrationsSkeleton />, {
      ...me,
      role: "user",
    });
    expect({
      heading: heading(),
      pills: words("[role=tab]"),
      asks: words("button").includes("Request app"),
    }).toStrictEqual({
      heading: "Connectors",
      pills: ["All", "Connected", "Company", "Personal"],
      asks: true,
    });
  });

  it.each([
    ["/brain/memories", "Memories"],
    ["/brain/skills", "Skills"],
    ["/brain/sources", "Sources"],
    ["/brain/opportunities", "Opportunities"],
  ])("titles the Brain's page at %s", async (path, title) => {
    await open(path, <BrainPending />);
    expect(heading()).toBe(title);
  });

  it("names a settings section's parts it knows, and says they are loading", async () => {
    await open(
      "/settings/billing",
      <PageSkeletonSettings
        sections={[
          { rows: 2, title: "Plan" },
          { rows: 1, title: false },
        ]}
      />
    );
    expect({
      titles: words("h2"),
      busy: document.querySelectorAll("[aria-busy=true]").length > 0,
    }).toStrictEqual({ titles: ["Plan"], busy: true });
  });
});
