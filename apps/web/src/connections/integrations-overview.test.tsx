// @vitest-environment happy-dom
import type { ListedConnection } from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import type { Identity } from "@grasp-os/shared/rpc";
import { durations } from "@grasp-os/ui/lib/tokens.values";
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
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { ConnectorRow, ConnectorRows } from "./connector-row.tsx";
import { IntegrationItem } from "./integration-item.tsx";
import { integrationsOf } from "./integrations.ts";
import type { Integration } from "./integrations.ts";
import { RecommendedApps } from "./recommended-apps.tsx";
import { nothingKnown, recommendedOf } from "./recommended.ts";
import type { Known } from "./recommended.ts";

// The Connectors overview as people meet it: Recommended names the apps
// to connect first, each with its reason; every app is one row that opens
// its own page. A check marks a working connector, + starts a connection,
// and a lock means an admin connects it.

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
  categories: ["Messaging", "Productivity"],
  toolCount: 3,
  logo: null,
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

const person = (change: Partial<Identity>): Identity => ({
  userId: "u1",
  email: "ada@example.com",
  name: "Ada",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T00:00:00.000Z",
  ...change,
});

let root: Root | undefined;

const admin = person({ role: "admin", userId: "u1" });
const member = person({ role: "user", userId: "u2" });

/** The rows, each opening its app's own page directly. */
const Rows = ({
  integrations,
  identity,
}: {
  integrations: readonly Integration[];
  identity: Identity;
}) => (
  <ConnectorRows
    label="Apps"
    rows={integrations.map((integration) => ({
      key: integration.key,
      name: integration.name,
      row: <ConnectorRow identity={identity} integration={integration} />,
    }))}
  />
);

const opened = async (
  connections: ListedConnection[],
  identity: Identity = admin,
  known: Known = nothingKnown,
  more: readonly Entry[] = []
) => {
  const integrations = integrationsOf(
    [
      entry("microsoft", "Microsoft 365"),
      // Known also by the products it reaches, as connect sends them.
      {
        ...entry("google", "Google Workspace"),
        products: ["Gmail", "Google Calendar", "Google Drive"],
      },
      // Only an admin connects it, for everyone.
      { ...entry("acme-crm", "Acme CRM", "connector"), sharedOnly: true },
      entry("ledger", "Ledger", "connector"),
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
        <RecommendedApps
          identity={identity}
          recommended={recommendedOf(integrations, known)}
        />
        <Rows identity={identity} integrations={integrations} />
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

/** Presses `control` (a row, or the control at its end), for where it sent the page. */
const pressed = async (
  router: Awaited<ReturnType<typeof opened>>["router"],
  control: HTMLElement | null | undefined
): Promise<{ path: string; app: string | null }> => {
  if (control === null || control === undefined) {
    throw new Error("No such control to press");
  }
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
  return {
    path: router.state.location.pathname,
    app: new URLSearchParams(router.state.location.searchStr).get("app"),
  };
};

/** The rows of the list named `label`, by what a reader hears of each. */
const rowsOf = (host: HTMLElement, label: string): HTMLElement[] => [
  ...host.querySelectorAll<HTMLElement>(`ul[aria-label="${label}"] li`),
];

/** The row of `name` in the list named `label`. */
const rowOf = (
  host: HTMLElement,
  label: string,
  name: string
): HTMLElement | undefined =>
  rowsOf(host, label).find((each) => heard(each).startsWith(name));

/** The name of each control or status at a row's end, as a reader hears it. */
const endOf = (row: HTMLElement | undefined): string[] =>
  [...(row?.querySelectorAll("button, [role=img][aria-label]") ?? [])].map(
    (each) => each.getAttribute("aria-label") ?? ""
  );

/** The open tooltip on the page, where one is open. */
const openTooltip = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')].find(
    (each) => !each.hasAttribute("hidden") && each.dataset.open !== undefined
  );

/** Every description `element` names through `aria-describedby`. */
const describedBy = (element: HTMLElement): string =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map(
      (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
    )
    .join(" ");

/** Checks what `target` says on keyboard focus and pointer hover, and leaves neither open. */
const tipOf = async (target: HTMLElement) => {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    target.focus();
    await Promise.resolve();
  });
  const onFocus = {
    tooltip: openTooltip()?.textContent,
    description: describedBy(target),
  };

  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await act(async () => {
    target.blur();
    vi.advanceTimersByTime(durations.tooltipLeave + 50);
    await Promise.resolve();
  });
  const afterBlur = openTooltip();

  await act(async () => {
    target.dispatchEvent(
      new PointerEvent("pointerenter", { pointerType: "mouse" })
    );
    vi.advanceTimersByTime(durations.tooltipDelay + 50);
    await Promise.resolve();
  });
  const onHover = {
    tooltip: openTooltip()?.textContent,
    description: describedBy(target),
  };
  await act(async () => {
    target.dispatchEvent(
      new PointerEvent("pointerleave", { pointerType: "mouse" })
    );
    vi.advanceTimersByTime(durations.tooltipLeave + 50);
    await Promise.resolve();
  });
  vi.useRealTimers();

  return { onFocus, afterBlur, onHover };
};

describe("the Connectors overview", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("recommends the apps to connect first, each with its one reason", async () => {
    const { host } = await opened([], admin, {
      suites: ["microsoft"],
      tools: [
        { name: "Ledger", teamIds: ["t-finance", "t-ops"] },
        // A product a suite reaches names the suite.
        { name: "Gmail", teamIds: ["t-ops"] },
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
    expect(rowsOf(host, "Recommended").map((row) => heard(row))).toStrictEqual([
      "Microsoft 365You work in Microsoft 365",
      "LedgerIn Finance and Operations documents",
      "Google WorkspaceIn Operations documents",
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
  });

  it("says beside a name only what needs someone, and under it which account does, else what it is for", async () => {
    const { host } = await opened([
      connection("microsoft", { id: "c-ms-shared" }),
      connection("microsoft", {
        id: "c-ms-spare",
        scope: "personal",
        ownerUserId: "u1",
        status: "needs_reauth",
        accountName: "ada@acme.test",
      }),
      connection("google", { id: "c-g-shared", status: "needs_reauth" }),
    ]);
    const rows = rowsOf(host, "Apps");
    expect(rows.map(heard)).toStrictEqual([
      // One account beside one that works: which, and how it stands, in
      // its settings' word, in place of what the app is for.
      "Microsoft 365Needs youada@acme.test is signed out.",
      // One of Grasp's own says what it is for; any other, its category.
      "Google WorkspaceNeeds sign-inGmail, Google Calendar, and Drive files",
      "Acme CRMChat",
      "LedgerChat",
    ]);
    expect(rows.map(endOf)).toStrictEqual([
      [],
      [],
      ["Connect Acme CRM"],
      ["Connect Ledger"],
    ]);
  });

  it("tells someone who can't sign in again who can, and never a member their own lapsed connection waits for an admin", async () => {
    // An app at the company's own name under the vendor's, which takes a
    // key: its owner disconnects it and connects it again.
    const books: Entry = {
      ...entry("books", "Books", "connector"),
      source: "native",
      auth: "key",
      hosts: [{ template: "{company}.books.test", under: "books.test" }],
    };
    const { host } = await opened(
      [
        connection("google", { status: "needs_reauth" }),
        {
          id: "c-books",
          source: "native",
          provider: "books",
          name: "books",
          scope: "personal",
          status: "needs_reauth",
          ownerUserId: member.userId,
          connectedBy: member.userId,
          connectedByName: "Sanne",
          accountName: "books-1",
          createdAt: "2026-10-01T08:00:00.000Z",
        },
      ],
      member,
      nothingKnown,
      [books]
    );
    expect({
      google: heard(rowOf(host, "Apps", "Google") ?? host),
      books: heard(rowOf(host, "Apps", "Books") ?? host),
    }).toStrictEqual({
      google:
        "Google WorkspaceWaiting for an adminGmail, Google Calendar, and Drive files",
      books: "BooksConnect againChat",
    });
  });

  it("keeps the connected check inside the link that opens the connector's page", async () => {
    const { host, router } = await opened([connection("google")]);
    const google = rowOf(host, "Apps", "Google");
    expect(
      google?.querySelector('a [role="img"]')?.getAttribute("aria-label")
    ).toBe("Connected");
    await expect(
      pressed(router, google?.querySelector("a"))
    ).resolves.toStrictEqual({
      path: "/connectors/native%3Agoogle",
      app: null,
    });
    await act(async () => {
      await router.navigate({ to: "/connectors" });
    });
    await expect(
      pressed(router, rowOf(host, "Apps", "Acme")?.querySelector("a"))
    ).resolves.toStrictEqual({
      path: "/connectors/connector%3Aacme-crm",
      app: null,
    });
  });

  it("shows a check for a working connector, + to connect and a lock for admin-only connections", async () => {
    const { host } = await opened([connection("google")], member);
    expect({
      microsoft: endOf(rowOf(host, "Apps", "Microsoft")),
      google: endOf(rowOf(host, "Apps", "Google")),
      acme: endOf(rowOf(host, "Apps", "Acme")),
    }).toStrictEqual({
      microsoft: ["Connect Microsoft 365"],
      google: ["Connected"],
      acme: ["An admin connects this for the company."],
    });
  });

  it("shows a kind's first rows, then one line naming what follows that opens the kind whole", async () => {
    const names = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
    const integrations = integrationsOf(
      names.map((name) =>
        entry(name.toLowerCase(), `App ${name}`, "connector")
      ),
      []
    );
    const rootRoute = createRootRoute({ component: Outlet });
    const page = createRoute({
      getParentRoute: () => rootRoute,
      path: "/connectors/",
      component: () => (
        <ConnectorRows
          group="Chat"
          label="Chat"
          rows={integrations.map((integration) => ({
            key: integration.key,
            name: integration.name,
            row: integration.name,
          }))}
        />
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
    const more = [...host.querySelectorAll("a")].at(-1);
    expect({
      rows: rowsOf(host, "Chat").length,
      more: more?.textContent,
      to: more?.getAttribute("href"),
    }).toStrictEqual({
      rows: 6,
      more: "See App G, App H, and 1 more",
      to: "/connectors?group=Chat",
    });
  });

  it("mutes a connector not offered instead of labelling it, explains why on focus and hover, and still opens its page", async () => {
    const notion: Entry = {
      ...entry("notion", "Notion", "connector"),
      offered: false,
    };
    const memberTip = "Not offered in your company. Ask an admin to enable it.";
    const adminTip = "Not offered in your company yet. Open to enable it.";

    const forMember = await opened([], member, nothingKnown, [notion]);
    const memberRow = rowOf(forMember.host, "Apps", "Notion");
    const memberLink = memberRow?.querySelector<HTMLAnchorElement>("a");
    if (memberLink === null || memberLink === undefined) {
      throw new Error("No link on Notion row");
    }
    const memberTips = await tipOf(memberLink);
    const memberNav = await pressed(forMember.router, memberLink);
    expect({
      heard: heard(memberRow ?? forMember.host),
      muted:
        memberRow?.querySelector<HTMLElement>("[data-connector-row]")?.dataset
          .notOffered !== undefined,
      end: endOf(memberRow),
      tips: memberTips,
      nav: memberNav,
    }).toStrictEqual({
      heard: "NotionSearch and update pages, wikis, and databases",
      muted: true,
      end: [],
      tips: {
        onFocus: { tooltip: memberTip, description: memberTip },
        afterBlur: undefined,
        onHover: { tooltip: memberTip, description: memberTip },
      },
      nav: { path: "/connectors/connector%3Anotion", app: null },
    });

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    const forAdmin = await opened([], admin, nothingKnown, [notion]);
    const adminRow = rowOf(forAdmin.host, "Apps", "Notion");
    const adminLink = adminRow?.querySelector<HTMLAnchorElement>("a");
    if (adminLink === null || adminLink === undefined) {
      throw new Error("No link on Notion row");
    }
    const adminTips = await tipOf(adminLink);
    const adminNav = await pressed(forAdmin.router, adminLink);
    expect({
      heard: heard(adminRow ?? forAdmin.host),
      muted:
        adminRow?.querySelector<HTMLElement>("[data-connector-row]")?.dataset
          .notOffered !== undefined,
      end: endOf(adminRow),
      tips: adminTips,
      nav: adminNav,
    }).toStrictEqual({
      heard: "NotionSearch and update pages, wikis, and databases",
      muted: true,
      end: [],
      tips: {
        onFocus: { tooltip: adminTip, description: adminTip },
        afterBlur: undefined,
        onHover: { tooltip: adminTip, description: adminTip },
      },
      nav: { path: "/connectors/connector%3Anotion", app: null },
    });
  });

  it("keeps a connected connector active when it is no longer offered, and mutes an unoffered IntegrationItem with the same tooltip", async () => {
    const notion: Entry = {
      ...entry("notion", "Notion", "connector"),
      auth: "key",
      offered: false,
    };
    const [connected] = integrationsOf(
      [notion],
      [
        connection("notion", {
          source: "connector",
          suite: undefined,
        }),
      ]
    );
    const [unoffered] = integrationsOf([notion], []);
    const [uncategorized] = integrationsOf(
      [{ ...notion, id: "blank", name: "Blank", group: "Other" }],
      []
    );
    if (
      connected === undefined ||
      unoffered === undefined ||
      uncategorized === undefined
    ) {
      throw new Error("Missing integrations");
    }
    const rootRoute = createRootRoute({ component: Outlet });
    const page = createRoute({
      getParentRoute: () => rootRoute,
      path: "/connectors/",
      component: () => (
        <>
          <Rows identity={admin} integrations={[connected]} />
          <div data-item="">
            <IntegrationItem identity={member} integration={unoffered} />
          </div>
          <div data-blank-item="">
            <IntegrationItem identity={member} integration={uncategorized} />
          </div>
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

    const connectedRow = rowOf(host, "Apps", "Notion");
    const item = host.querySelector<HTMLElement>("[data-item]");
    const blankItem = host.querySelector<HTMLElement>("[data-blank-item]");
    const itemLink = item?.querySelector<HTMLAnchorElement>("a");
    if (
      item === null ||
      blankItem === null ||
      itemLink === null ||
      itemLink === undefined
    ) {
      throw new Error("Missing IntegrationItem");
    }
    const itemTips = await tipOf(itemLink);
    const itemNav = await pressed(router, itemLink);
    const memberTip = "Not offered in your company. Ask an admin to enable it.";
    expect({
      connectedMuted:
        connectedRow?.querySelector<HTMLElement>("[data-connector-row]")
          ?.dataset.notOffered !== undefined,
      connectedEnd: endOf(connectedRow),
      itemHasNotOfferedBadge: item.textContent.includes("Not offered"),
      itemHasKeyBadge: item.textContent.includes("Connects with a key"),
      itemNativeTitle: itemLink.getAttribute("title"),
      itemTips,
      itemNav,
      blankDescription: blankItem.querySelector(
        '[data-slot="item-description"]'
      ),
    }).toStrictEqual({
      connectedMuted: false,
      connectedEnd: ["Connected"],
      itemHasNotOfferedBadge: false,
      itemHasKeyBadge: false,
      itemNativeTitle: null,
      itemTips: {
        onFocus: { tooltip: memberTip, description: memberTip },
        afterBlur: undefined,
        onHover: { tooltip: memberTip, description: memberTip },
      },
      itemNav: { path: "/connectors/connector%3Anotion", app: null },
      blankDescription: null,
    });
  });
});
