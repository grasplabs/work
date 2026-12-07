// @vitest-environment happy-dom
import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import { ItemGrid } from "@grasp-os/ui/components/item";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { IntegrationTile } from "./integration-tile.tsx";
import { IntegrationsBand } from "./integrations-band.tsx";
import { integrationsOf } from "./integrations.ts";
import type { Integration } from "./integrations.ts";
import { RecommendedApps } from "./recommended-apps.tsx";
import { nothingKnown, recommendedOf } from "./recommended.ts";
import type { Known } from "./recommended.ts";

// The Integrations overview as people meet it: the slim band says how
// many apps are connected; Recommended names the apps to connect first,
// each with its reason; every app is the library's tile, saying where it
// stands, that opens it over the page.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

type Entry = OfferedCatalog["entries"][number];

const entry = (
  id: string,
  name: string,
  source: Entry["source"] = "native"
): Entry => ({
  source,
  id,
  name,
  categories: ["chat"],
  toolCount: 3,
  logo: null,
  description: `${name}, in a sentence.`,
  group: "Chat",
  auth: "managed",
  offered: true,
  // A native entry here is a suite's, as connect marks it.
  ...(source === "native" && { suite: true }),
});

const connection = (
  provider: string,
  change: Partial<ListedConnection> = {}
): ListedConnection => ({
  id: `c-${provider}`,
  source: "native",
  provider,
  // A native connection here is a suite's, as connect marks it.
  suite: true,
  name: provider,
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "u1",
  connectedByName: "Sanne",
  accountName: null,
  createdAt: "2026-10-01T08:00:00.000Z",
  ...change,
});

let root: Root | undefined;

/** The overview's header and tiles at `/connectors`, and the router, to read where a press went. */
const admin = { role: "admin", userId: "u1" } as const;
const member = { role: "user", userId: "u2" } as const;

/** The tiles, each opening its app over the page as the overview does (`?app=`). */
const Tiles = ({
  integrations,
  identity,
}: {
  integrations: readonly Integration[];
  identity: { role: "admin" | "user"; userId: string };
}) => {
  const navigate = useNavigate({ from: "/connectors/" });
  return (
    <ItemGrid aria-label="Apps">
      {integrations.map((integration) => (
        <IntegrationTile
          identity={identity}
          integration={integration}
          key={integration.key}
          onOpen={(key) => {
            void navigate({ search: { app: key } });
          }}
          open={false}
        />
      ))}
    </ItemGrid>
  );
};

/** A connector the company's builders made in Grasp, as connect lists it once approved. */
const companyBuilt: Entry = {
  source: "native",
  id: `cc_${"b".repeat(32)}`,
  name: "Billing",
  companyBuilt: true,
  categories: [],
  toolCount: 4,
  logo: null,
  description: null,
  group: "Other",
  auth: "key",
  offered: true,
};

const opened = async (
  connections: ListedConnection[],
  identity: { role: "admin" | "user"; userId: string } = admin,
  known: Known = nothingKnown,
  more: Entry[] = []
) => {
  const integrations = integrationsOf(
    [
      entry("microsoft", "Microsoft 365"),
      entry("google", "Google Workspace"),
      entry("acme-crm", "Acme CRM", "composio"),
      entry("ledger", "Ledger", "composio"),
      ...more,
    ],
    connections
  );
  const rootRoute = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => rootRoute,
    path: "/connectors/",
    component: () => (
      <>
        <IntegrationsBand identity={identity} integrations={integrations} />
        <RecommendedApps
          identity={identity}
          onOpen={() => {
            // Opening is the tiles' own, tested below.
          }}
          open={undefined}
          recommended={recommendedOf(integrations, known)}
        />
        <Tiles identity={identity} integrations={integrations} />
      </>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/connectors/"] }),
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
  return { host, router };
};

/** What a reader hears of `element`: its text, leaving out what is hidden from them (an app's mark). */
const heard = (element: HTMLElement): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent ?? "";
};

/** Where pressing `control` (a link, or a tile's button) sent the page: the app it opened. */
const appAfter = async (
  router: Awaited<ReturnType<typeof opened>>["router"],
  control: HTMLElement | null | undefined
): Promise<string | null> => {
  await act(async () => {
    control?.click();
    await Promise.resolve();
  });
  return new URLSearchParams(router.state.location.searchStr).get("app");
};

describe("the Connectors overview", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("sums up the connected apps: how many need someone", async () => {
    const { host } = await opened([
      connection("microsoft", { scope: "personal", ownerUserId: "u1" }),
      connection("google", { status: "needs_reauth" }),
    ]);
    expect(host.querySelector("h2")?.textContent).toBe(
      "Connect the apps your work runs on"
    );
    expect(host.querySelector("section")?.textContent).toContain(
      "1 app needs you"
    );
  });

  it("recommends the apps to connect first, each with its one reason", async () => {
    const { host } = await opened([], admin, {
      suites: ["microsoft"],
      tools: [
        { name: "Ledger", teamIds: ["t-finance", "t-ops"] },
        { name: "Spreadsheets", teamIds: ["t-finance"] },
      ],
      teams: [
        { id: "t-finance", name: "Finance" },
        { id: "t-ops", name: "Operations" },
      ],
      requests: [
        // One request keeps every asker; the same name asked again counts
        // each person once.
        {
          name: "Acme CRM",
          askers: [
            { userId: "u2", askedAt: "2026-11-01T00:00:00.000Z" },
            { userId: "u3", askedAt: "2026-11-02T00:00:00.000Z" },
          ],
        },
        {
          name: "AcmeCRM",
          askers: [{ userId: "u2", askedAt: "2026-11-03T00:00:00.000Z" }],
        },
      ],
    });
    const recommended = [
      ...host.querySelectorAll<HTMLElement>('ul[aria-label="Recommended"] li'),
    ];
    expect(recommended.map((tile) => heard(tile))).toStrictEqual([
      "Microsoft 365You work in Microsoft 365",
      "LedgerIn Finance and Operations documents",
      "Acme CRMAsked for by 2 people",
    ]);
    expect(host.textContent).toContain(
      "From your Microsoft 365, your documents and what people asked for."
    );
  });

  it("recommends nothing already connected, and shows no run without a reason", async () => {
    const { host } = await opened([connection("microsoft")], admin, {
      ...nothingKnown,
      suites: ["microsoft"],
    });
    expect(host.querySelector('ul[aria-label="Recommended"]')).toBeNull();
    expect(host.querySelector("section")?.textContent).toContain("1 connected");
  });

  it("tells someone who can't sign in again who can, with nothing to press", async () => {
    const { host } = await opened(
      [connection("google", { status: "needs_reauth" })],
      member
    );
    const tile = [
      ...host.querySelectorAll<HTMLElement>('ul[aria-label="Apps"] li'),
    ].find((each) => heard(each).startsWith("Google Workspace"));
    expect(tile === undefined ? "" : heard(tile)).toBe(
      "Google WorkspaceWaiting for an admin"
    );
    expect(host.querySelector("section")?.textContent).toContain(
      "1 app waits for an admin"
    );
  });

  it("opens an app over the page from its tile, saying where a connected one stands", async () => {
    const { host, router } = await opened([
      connection("google", { status: "needs_reauth" }),
    ]);
    const tiles = [
      ...host.querySelectorAll<HTMLElement>('ul[aria-label="Apps"] li'),
    ];
    expect(tiles.map((tile) => heard(tile))).toStrictEqual([
      "Microsoft 3653 tools",
      "Google WorkspaceSign in again",
      "Acme CRM3 tools",
      "Ledger3 tools",
    ]);
    await expect(
      appAfter(router, tiles[2]?.querySelector("button"))
    ).resolves.toBe("composio:acme-crm");
  });

  it("says a connector the company built is theirs until it is connected, then where it stands", async () => {
    const unconnected = await opened([], admin, nothingKnown, [companyBuilt]);
    const tileOf = (host: HTMLElement) =>
      [...host.querySelectorAll<HTMLElement>('ul[aria-label="Apps"] li')].find(
        (each) => heard(each).startsWith("Billing")
      );
    const before = tileOf(unconnected.host);
    const mark = before?.querySelector('[data-slot="brand-icon"]');
    const shown = {
      tile: before === undefined ? "" : heard(before),
      letter: mark?.textContent,
      pictures: mark?.querySelectorAll("img").length,
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const connected = await opened(
      [
        // Its own provider, no suite's.
        {
          id: "c-billing",
          source: "native",
          provider: companyBuilt.id,
          name: "Billing",
          scope: "shared",
          status: "active",
          ownerUserId: null,
          connectedBy: "u1",
          connectedByName: "Sanne",
          accountName: null,
          createdAt: "2026-10-01T08:00:00.000Z",
        },
      ],
      admin,
      nothingKnown,
      [companyBuilt]
    );
    const after = tileOf(connected.host);

    expect({
      ...shown,
      connected: after === undefined ? "" : heard(after),
    }).toStrictEqual({
      tile: "BillingBuilt by your company",
      letter: "B",
      pictures: 0,
      connected: "BillingConnected",
    });
  });

  it("says an app needs someone when a spare account ran out, and how to fix the one relied on", async () => {
    const { host } = await opened([
      connection("microsoft", { id: "c-ms-shared" }),
      connection("microsoft", {
        id: "c-ms-spare",
        scope: "personal",
        ownerUserId: "u1",
        status: "needs_reauth",
      }),
      connection("google", { id: "c-g-shared", status: "needs_reauth" }),
      connection("google", {
        id: "c-g-own",
        scope: "personal",
        ownerUserId: "u1",
      }),
    ]);
    const tiles = [
      ...host.querySelectorAll<HTMLElement>('ul[aria-label="Apps"] li'),
    ];
    expect(tiles.map((tile) => heard(tile))).toStrictEqual([
      "Microsoft 365Needs you",
      "Google WorkspaceSign in again",
      "Acme CRM3 tools",
      "Ledger3 tools",
    ]);
    expect(host.querySelector("section")?.textContent).toContain(
      "2 apps need you"
    );
  });
});
