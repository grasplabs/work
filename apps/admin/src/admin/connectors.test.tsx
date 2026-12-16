// @vitest-environment happy-dom
import type {
  AdminConnection,
  AdminSnapshot,
} from "@grasp-os/shared/admin-snapshot";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import { describe, expect, it } from "vite-plus/test";

import {
  daysAgo,
  emptyAdminSnapshot,
  readySnapshot,
} from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  gridRow,
  openAdmin,
  settle,
  summaryOf,
  until,
} from "../../test/app.tsx";

// Finding what needs a look on an organization's Connectors and among the
// apps every company asked Grasp for, as the browser shows them from what
// the companies' cores answered (test/client-admins.test.ts reads them).

const acme = gridRow({ id: "acme", name: "Acme" });

/** Past its sign-in: its directory is in, every team's lead named. */
const signedIn = (snapshot: AdminSnapshot): AdminSnapshot => ({
  ...snapshot,
  roster: {
    teams: [{ id: "sales", name: "Sales", lead: "lea", does: "", off: false }],
    people: [
      {
        id: "lea",
        name: "Lea Lund",
        email: "",
        team: "sales",
        title: "",
        away: false,
      },
    ],
  },
});

/** A company connection to `provider`, as core sends it. */
const connection = (
  provider: string,
  state: AdminConnection["state"] = "works"
): AdminConnection => ({
  source: "connector",
  provider,
  state,
  hidden: false,
  connectedBy: "Anna de Vries",
  connectedAt: daysAgo(3),
  account: null,
});

/** Acme's Connectors, its core reporting `connected` and a workflow waiting on HubSpot. */
const openConnectors = async (connected: AdminConnection[]) => {
  const snapshot: AdminSnapshot = {
    ...signedIn(emptyAdminSnapshot("Acme")),
    integrations: {
      connected,
      personal: [
        { source: "native", provider: "microsoft", people: 4, again: 1 },
        { source: "native", provider: "google", people: 2, again: 0 },
      ],
      needed: [
        {
          workflow: { id: "workflow-crm", name: "CRM sync" },
          alias: "crm",
          app: { source: "connector", provider: "hubspot" },
          state: "missing",
        },
      ],
      requests: [],
    },
  };
  return await openAdmin("/organizations/acme/connectors", {
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({ client: acme, snapshot }),
  });
};

/** The words of the part headed `id`; empty while it isn't there. */
const partOf = (id: string): string =>
  document.querySelector(`section[aria-labelledby="${id}"]`)?.textContent ?? "";

/** The apps in the company's connections table, in its order. */
const tableApps = (): string[] =>
  [
    ...document.querySelectorAll(
      'table[aria-label="Organization connections"] tbody th'
    ),
  ].map((cell) => cell.firstElementChild?.firstElementChild?.textContent ?? "");

/** The search field, while the page offers one. */
const search = () =>
  document.querySelector<HTMLInputElement>('main input[type="search"]');

/** Types `words` into the search, as a person does. */
const find = async (words: string) => {
  await act(() => {
    const input = search();
    if (input !== null) {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, words);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    }
  });
  await settle();
};

/** Presses the button whose words are `name` in the page's main part. */
const press = async (name: string) => {
  await act(() => {
    [...document.querySelectorAll("main button")]
      .find((button) => button.textContent?.trim() === name)
      ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
  await settle();
};

/** Opens the choice named `label` (its button says "Label: chosen") and chooses `option`. */
const choose = async (label: string, option: string) => {
  const trigger = () =>
    [...document.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label")?.startsWith(`${label}: `) === true
    );
  await act(() => {
    trigger()?.click();
  });
  const item = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (each) => each.textContent?.trim() === option
    );
  await until(() => item() !== undefined);
  await act(() => {
    item()?.click();
  });
  await settle();
};

/** What the count beside the search says. */
const countNow = (): string =>
  document.querySelector('main [aria-live="polite"]')?.textContent ?? "";

describe("an organization's Connectors", () => {
  it("lists what is still to connect first, and the connection to sign in again ahead of those that work", async () => {
    await openConnectors([
      connection("google_drive"),
      connection("notion", "again"),
    ]);
    const parts = [
      ...document.querySelectorAll("main section[aria-labelledby]"),
    ].map((part) => part.getAttribute("aria-labelledby"));

    expect({
      parts,
      apps: tableApps(),
      waits: partOf("still").includes("Needed by CRM sync"),
      // A short list needs no search.
      search: search(),
    }).toStrictEqual({
      parts: ["still", "connected", "own"],
      apps: ["Notion", "Google Drive"],
      waits: true,
      search: null,
    });
  });

  it("finds an app in every list once they are long, shows only what needs a look, and shows all again", async () => {
    await openConnectors([
      connection("google_drive"),
      connection("notion", "again"),
      connection("slack"),
      connection("trello"),
      connection("asana"),
    ]);
    const all = countNow();
    await find("hub");
    const hub = {
      count: countNow(),
      still: partOf("still").includes("Hubspot"),
      connected: partOf("connected").includes("No matching connections."),
      own: partOf("own").includes("No matching connections."),
    };
    await find("");
    await choose("Show", "Needs attention");
    const attention = {
      apps: tableApps(),
      own: partOf("own"),
    };
    await find("nothing like this");
    await press("Show all");

    expect({
      all,
      hub,
      attention: {
        apps: attention.apps,
        microsoft: attention.own.includes("Microsoft 365"),
        google: attention.own.includes("Google Workspace"),
      },
      cleared: { search: search()?.value, apps: tableApps().length },
    }).toStrictEqual({
      // Five connections, two apps of people's own, one still to connect.
      all: "8 rows",
      hub: { count: "1 of 8 rows", still: true, connected: true, own: true },
      attention: { apps: ["Notion"], microsoft: true, google: false },
      cleared: { search: "", apps: 5 },
    });
  });
});

/** A company that asked Grasp for `apps`, as its core answered. */
const asking = (id: string, name: string, apps: readonly string[]) => {
  const client: GridRow = gridRow({
    id,
    name,
    hostname: `${id}.grasp.test`,
  });
  return {
    client,
    admin: answeredAdmin({
      client,
      snapshot: {
        ...readySnapshot(name),
        asked: apps.map((app, index) => ({
          id: `${id}-${index}`,
          name: app,
          askedAt: daysAgo(apps.length - index),
        })),
      },
    }),
  };
};

/** The apps the table lists, in its order. */
const listedApps = (): string[] =>
  [...document.querySelectorAll("main table tbody th")].map(
    (cell) => cell.textContent ?? ""
  );

describe("the apps every company asked for", () => {
  it("finds the apps a company asked for by its name, lists them by name, and says when nothing matches", async () => {
    const globex = asking("globex", "Globex", [
      "Twinfield",
      "Exact Online",
      "AFAS",
      "Moneybird",
    ]);
    const initech = asking("initech", "Initech", [
      "Exact Online",
      "Visma",
      "Yuki",
      "Zenvoices",
    ]);
    const companies = [globex, initech];
    await openAdmin("/connectors", {
      fetchClientGrid: companies.map(({ client }) => client),
      fetchClientAdmins: companies.map(({ admin }) => admin),
      fetchClientSummaries: companies.map(({ admin }) => summaryOf(admin)),
      fetchPlatformSpend: null,
    });
    const most = listedApps();
    await find("initech");
    const initechs = listedApps();
    await find("");
    await choose("Sort", "By name");
    const byName = listedApps();
    await find("nobody");
    const none = document.querySelector("main")?.textContent ?? "";
    await press("Show all");

    expect({
      // Two companies asked for Exact Online: it leads.
      first: most[0],
      initechs,
      byName,
      none: none.includes("No matching apps or organizations."),
      all: listedApps().length,
    }).toStrictEqual({
      first: "Exact Online",
      initechs: ["Exact Online", "Visma", "Yuki", "Zenvoices"],
      byName: [
        "AFAS",
        "Exact Online",
        "Moneybird",
        "Twinfield",
        "Visma",
        "Yuki",
        "Zenvoices",
      ],
      none: true,
      all: 7,
    });
  });
});
