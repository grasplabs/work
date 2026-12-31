import { canSignInAgain } from "@grasp-os/shared/connections";
import type { ListedConnection } from "@grasp-os/shared/connections";
import { canConnect } from "@grasp-os/shared/connector-catalog";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import type { ConnectionWorkflow } from "@grasp-os/shared/workflows";
import { describe, expect, it } from "vite-plus/test";

import {
  notYetConnected,
  connectionNames,
  find,
  connectorsOf,
  keeps,
  nearestConnectors,
  parseConnectorKey,
  sectionsOf,
  stateOf,
  workflowsOf,
} from "./connectors.ts";

// The Connectors page's one list: what is connected must never drop out
// of it, whatever the catalog lists, and what needs signing in again must
// show as that, whatever else is connected.

type Entry = OfferedCatalog["entries"][number];

const entry = (
  id: string,
  categories: string[],
  {
    source = "native",
    group = "Other",
    name = id.toUpperCase(),
    offered = true,
  }: Partial<Pick<Entry, "source" | "group" | "name" | "offered">> = {}
): Entry => ({
  source,
  id,
  name,
  categories,
  toolCount: 3,
  logo: null,
  group,
  auth: "managed",
  offered,
});

const connection = (
  provider: string,
  scope: ListedConnection["scope"],
  status: ListedConnection["status"],
  createdAt = "2026-10-01T00:00:00.000Z"
): ListedConnection => ({
  id: crypto.randomUUID(),
  source: "native",
  provider,
  name: provider,
  scope,
  status,
  ownerUserId: scope === "personal" ? "me" : null,
  connectedBy: "me",
  connectedByName: "Me",
  accountName: null,
  createdAt,
});

describe(connectorsOf, () => {
  it("keeps a superseded entry for renewal and removal, listing it only with a live account", () => {
    const current = entry("linear", [], {
      source: "connector",
      name: "Linear",
    });
    const old = { ...current, id: "old", supersededBy: current.id };
    const catalog = [current, old];
    const account = {
      ...connection(old.id, "personal", "needs_reauth"),
      source: old.source,
    };
    const disconnected = { ...account, status: "disconnected" as const };
    const overview = connectorsOf(catalog, [disconnected]);
    const detail = connectorsOf(catalog, [], "connector:old");
    const { lapsed, others } = sectionsOf(connectorsOf(catalog, [account]), {
      show: "all",
    });
    const person = { role: "user" };
    expect({
      overview: overview.map(({ id }) => id),
      detail: detail.map(({ id }) => id),
      lapsed: lapsed.map(({ name, listed }) => ({ name, listed })),
      newAccounts: [...lapsed, ...others]
        .filter((each) => canConnect(each, person))
        .map(({ id }) => id),
      renew: canSignInAgain(account, lapsed[0], person),
    }).toStrictEqual({
      overview: ["linear"],
      detail: ["linear", "old"],
      lapsed: [{ name: "Linear", listed: true }],
      newAccounts: ["linear"],
      renew: true,
    });
  });

  it("lists the catalog in its order, each with its connections, newest first", () => {
    const older = connection("microsoft", "personal", "active");
    const newer = connection(
      "microsoft",
      "shared",
      "active",
      "2026-10-02T00:00:00.000Z"
    );
    const listed = connectorsOf(
      [entry("microsoft", ["Email"]), entry("google", ["Email"])],
      [older, newer]
    );
    expect(listed.map(({ key }) => key)).toStrictEqual([
      "native:microsoft",
      "native:google",
    ]);
    expect(listed[0]?.connections).toStrictEqual([newer, older]);
    expect(listed[1]?.connections).toStrictEqual([]);
  });

  it("keeps a connection whose entry the catalog doesn't list, under its product's name or else its provider's ID", () => {
    const listed = connectorsOf(
      [],
      [
        connection("hubspot", "shared", "active"),
        connection("microsoft-directory", "shared", "active"),
      ]
    );
    expect(listed).toMatchObject([
      { key: "native:hubspot", name: "hubspot", listed: false, offered: false },
      {
        key: "native:microsoft-directory",
        name: "Microsoft Entra ID",
        listed: false,
      },
    ]);
  });

  it("keeps a URL account beside its built-in only until disconnected", () => {
    const entries = [entry("linear", [], { source: "connector" })];
    const account: ListedConnection = {
      ...connection("mcp_0123456789abcdef0123456789abcdef", "shared", "active"),
      source: "connector",
    };
    expect(connectorsOf(entries, [account])).toMatchObject([
      { key: "connector:linear", listed: true, connections: [] },
      {
        key: `connector:${account.provider}`,
        listed: false,
        offered: false,
        connections: [account],
      },
    ]);
    expect(
      connectorsOf(entries, [{ ...account, status: "disconnected" }])
    ).toMatchObject([{ key: "connector:linear", connections: [] }]);
  });

  it("leaves out disconnected connections", () => {
    const [microsoft] = connectorsOf(
      [entry("microsoft", [])],
      [connection("microsoft", "personal", "disconnected")]
    );
    expect(microsoft === undefined ? undefined : stateOf(microsoft)).toBe(
      "not_connected"
    );
  });
});

describe(connectionNames, () => {
  const connector = "mcp_779f118c28fe4d5abc44822751adce18";

  it("names each connection as the Connectors page does: its app's name, with its account's", () => {
    const outlook = {
      ...connection("microsoft", "personal", "active"),
      accountName: "sanne@acme.test",
    };
    const tracker = {
      ...connection(connector, "shared", "active"),
      source: "connector" as const,
      name: "Tracker",
    };
    expect(
      connectionNames(
        [
          entry("microsoft", [], { name: "Microsoft 365" }),
          entry(connector, [], { source: "connector", name: "Issue tracker" }),
        ],
        [outlook, tracker]
      )
    ).toStrictEqual(
      new Map([
        [outlook.id, "Microsoft 365 (sanne@acme.test)"],
        [tracker.id, "Issue tracker"],
      ])
    );
  });

  it("names a connector the catalog doesn't list by the name its admin gave it, never its ID", () => {
    const tracker = {
      ...connection(connector, "shared", "active"),
      source: "connector" as const,
      name: "Issue tracker",
    };
    expect(connectionNames([], [tracker]).get(tracker.id)).toBe(
      "Issue tracker"
    );
  });

  it("leaves a connector known by nothing but its ID unnamed", () => {
    const tracker = {
      ...connection(connector, "shared", "active"),
      source: "connector" as const,
    };
    expect(connectionNames([], [tracker]).has(tracker.id)).toBeFalsy();
  });

  it("names an app the catalog doesn't list by its product, else by its vendor's own ID", () => {
    const directory = connection("microsoft-directory", "shared", "active");
    const gmail = {
      ...connection("gmail", "personal", "active"),
      source: "connector" as const,
    };
    const names = connectionNames([], [directory, gmail]);
    expect([names.get(directory.id), names.get(gmail.id)]).toStrictEqual([
      "Microsoft Entra ID",
      "gmail",
    ]);
  });
});

const stateWith = (...connections: ListedConnection[]) => {
  const [connector] = connectorsOf([entry("microsoft", [])], connections);
  return connector === undefined ? undefined : stateOf(connector);
};

describe(stateOf, () => {
  it("says it needs signing in again before anything else", () => {
    expect(
      stateWith(
        connection("microsoft", "shared", "active"),
        connection("microsoft", "personal", "needs_reauth")
      )
    ).toBe("needs_reauth");
  });

  it("says shared before personal", () => {
    expect(
      stateWith(
        connection("microsoft", "personal", "active"),
        connection("microsoft", "shared", "active")
      )
    ).toBe("shared");
    expect(stateWith(connection("microsoft", "personal", "active"))).toBe(
      "personal"
    );
  });
});

describe("filters, search and sections", () => {
  const [microsoft, google, hubspot] = connectorsOf(
    [
      entry("microsoft", ["Email"], { group: "Email and calendar" }),
      entry("google", ["Email"], { group: "Email and calendar" }),
      entry("hubspot", ["CRM"], { group: "CRM" }),
    ],
    [connection("google", "personal", "needs_reauth")]
  );
  const all = [microsoft, google, hubspot].filter(
    (connector) => connector !== undefined
  );

  const kept = (filter: Parameters<typeof keeps>[0]) =>
    all.filter((connector) => keeps(filter, connector)).map(({ id }) => id);

  it("keeps what each filter names: everything, what is connected, or one kind", () => {
    expect(kept({ show: "all" })).toStrictEqual([
      "microsoft",
      "google",
      "hubspot",
    ]);
    expect(kept({ show: "connected" })).toStrictEqual(["google"]);
    expect(kept({ show: "group", group: "CRM" })).toStrictEqual(["hubspot"]);
  });

  it("finds by name before what an app is for, whatever the case", () => {
    expect(find(all, "GOO").map(({ id }) => id)).toStrictEqual(["google"]);
    expect(find(all, "onedrive").map(({ id }) => id)).toStrictEqual([
      "microsoft",
    ]);
    // Google by its name, Microsoft by its kind and what it is for.
    expect(find(all, "e").map(({ id }) => id)).toStrictEqual([
      "google",
      "microsoft",
    ]);
  });

  it("matches every tag independently of the primary category", () => {
    const tagged = connectorsOf(
      [entry("example", ["Messaging", "Productivity"], { group: "Chat" })],
      []
    );
    expect(find(tagged, "messaging")).toStrictEqual(tagged);
    expect(find(tagged, "productivity")).toStrictEqual(tagged);
  });

  it("opens on the apps most companies look for, then the catalog's order", () => {
    const listed = connectorsOf(
      ["zeta", "alpha", "notion", "google", "microsoft"].map((id) =>
        entry(id, [])
      ),
      []
    );

    expect(find(listed).map(({ id }) => id)).toStrictEqual([
      "microsoft",
      "google",
      "notion",
      "zeta",
      "alpha",
    ]);
  });

  it("finds a suite by a product it reaches, among the apps found by name", () => {
    const suites = connectorsOf(
      [
        {
          ...entry("microsoft", ["Email"], { name: "Microsoft 365" }),
          products: ["Outlook", "OneDrive", "SharePoint"],
        },
        {
          ...entry("google", ["Email"], { name: "Google Workspace" }),
          products: ["Gmail", "Google Calendar", "Google Drive"],
        },
        entry("outlook", ["Email"], { name: "Outlook", source: "connector" }),
        entry("gmail_tracker", ["Email"], {
          name: "Gmail Tracker",
          source: "connector",
        }),
      ],
      []
    );
    expect({
      outlook: find(suites, "outlook").map(({ key }) => key),
      calendar: find(suites, "google calendar").map(({ key }) => key),
      // The suite the product names first, before an app whose name starts so.
      gmail: find(suites, "Gmail").map(({ key }) => key),
      products: suites.map(({ products }) => products),
    }).toStrictEqual({
      outlook: ["connector:outlook", "native:microsoft"],
      calendar: ["native:google"],
      gmail: ["native:google", "connector:gmail_tracker"],
      products: [
        ["Outlook", "OneDrive", "SharePoint"],
        ["Gmail", "Google Calendar", "Google Drive"],
        undefined,
        undefined,
      ],
    });
  });

  it("puts the apps most companies look for first when nothing is typed", () => {
    const [linear, zapier] = connectorsOf(
      [entry("zapier", []), entry("linear", [])],
      []
    ).toReversed();
    expect(
      find([zapier, linear].filter((connector) => connector !== undefined)).map(
        ({ id }) => id
      )
    ).toStrictEqual(["linear", "zapier"]);
  });
});

describe(parseConnectorKey, () => {
  it("reads a source and an ID, and nothing else", () => {
    expect(parseConnectorKey("connector:hubspot")).toStrictEqual({
      source: "connector",
      id: "hubspot",
    });
    expect(parseConnectorKey("hubspot")).toBeUndefined();
    expect(parseConnectorKey("other:hubspot")).toBeUndefined();
    expect(parseConnectorKey("native:a:b")).toBeUndefined();
  });
});

describe("notYetConnected and nearestConnectors", () => {
  const listed = connectorsOf(
    [
      entry("microsoft", [], { name: "Microsoft 365" }),
      entry("microsoft_365", [], {
        source: "connector",
        name: "Microsoft 365",
      }),
      entry("hubspot", [], { source: "connector", name: "HubSpot" }),
      entry("hubspot_ads", [], { source: "connector", name: "HubSpot Ads" }),
      entry("google_sheets", [], {
        source: "connector",
        name: "Google Sheets",
      }),
    ],
    [connection("microsoft", "shared", "active")]
  );

  it("leaves out what the company is connected to, even under another entry", () => {
    expect(notYetConnected(listed).map(({ id }) => id)).toStrictEqual([
      "hubspot",
      "hubspot_ads",
      "google_sheets",
    ]);
  });

  it("finds the nearest apps by name, the shortest first, however it is typed", () => {
    expect(
      nearestConnectors(notYetConnected(listed), "hub spot").map(({ id }) => id)
    ).toStrictEqual(["hubspot", "hubspot_ads"]);
    expect(
      nearestConnectors(notYetConnected(listed), "google_sheets")
    ).toHaveLength(1);
  });

  it("finds an app whose name the typed one holds, but not a short fragment", () => {
    expect(
      nearestConnectors(notYetConnected(listed), "Google Sheets for finance")
    ).toHaveLength(1);
    expect(nearestConnectors(notYetConnected(listed), "hu")).toStrictEqual([]);
  });

  it("leaves out an app that isn't offered", () => {
    const unoffered = connectorsOf(
      [
        entry("hubspot", [], {
          source: "connector",
          name: "HubSpot",
          offered: false,
        }),
      ],
      []
    );
    expect(notYetConnected(unoffered)).toStrictEqual([]);
  });

  it("keeps the app named exactly, however many shorter names it holds", () => {
    const many = connectorsOf(
      ["Sales", "Force", "Sale", "Salesforce"].map((name) =>
        entry(name.toLowerCase(), [], { source: "connector", name })
      ),
      []
    );
    expect(
      nearestConnectors(many, "salesforce", 1).map(({ name }) => name)
    ).toStrictEqual(["Salesforce"]);
  });

  it("finds a suite by a product it reaches, before an app whose name holds it, and by a part of a product", () => {
    const offered = connectorsOf(
      [
        entry("outlook_sync", [], {
          source: "connector",
          name: "Outlook Sync",
        }),
        {
          ...entry("microsoft", [], { name: "Microsoft 365" }),
          products: ["Outlook", "OneDrive", "SharePoint", "Microsoft Teams"],
        },
      ],
      []
    );
    expect({
      outlook: nearestConnectors(offered, "outlook").map(({ id }) => id),
      teams: nearestConnectors(offered, "Teams").map(({ id }) => id),
    }).toStrictEqual({
      outlook: ["microsoft", "outlook_sync"],
      teams: ["microsoft"],
    });
  });

  it("offers at most the number asked for", () => {
    expect(
      nearestConnectors(notYetConnected(listed), "hubspot", 1)
    ).toHaveLength(1);
  });
});

const independent = (name: string): ConnectionWorkflow => ({
  id: `workflow-${name}`,
  name,
  title: null,
});

/** Each section's apps, by ID. */
const ids = (sections: ReturnType<typeof sectionsOf>) => ({
  lapsed: sections.lapsed.map(({ id }) => id),
  connected: sections.connected.map(({ id }) => id),
  unused: sections.unused.map(({ id }) => id),
  others: sections.others.map(({ id }) => id),
});

describe(sectionsOf, () => {
  const used = connection("microsoft", "shared", "active");
  const idle = connection("slack", "personal", "active");
  const lapsed = connection("google", "shared", "needs_reauth");
  const all = connectorsOf(
    [
      entry("microsoft", ["Email"], { group: "Email and calendar" }),
      entry("slack", ["Chat"], { group: "Chat" }),
      entry("google", ["Email"], { group: "Email and calendar" }),
      entry("hubspot", ["CRM"], { group: "CRM" }),
    ],
    [used, idle, lapsed]
  );
  const uses = [
    { connectionId: used.id, workflows: [independent("Digest")] },
    { connectionId: lapsed.id, workflows: [independent("Calendar")] },
  ];

  it("puts each app under where it stands: its relied-on connection lapsed, used, unused, or not connected", () => {
    expect(
      ids(sectionsOf(all, { show: "all" }, undefined, uses))
    ).toStrictEqual({
      lapsed: ["google"],
      connected: ["microsoft"],
      unused: ["slack"],
      others: ["hubspot"],
    });
  });

  it("calls nothing unused until it is known which workflows use what", () => {
    expect(ids(sectionsOf(all, { show: "all" }))).toStrictEqual({
      lapsed: ["google"],
      connected: ["microsoft", "slack"],
      unused: [],
      others: ["hubspot"],
    });
  });

  it("keeps only what the filter and the search leave", () => {
    expect(
      ids(sectionsOf(all, { show: "connected" }, undefined, uses))
    ).toStrictEqual({
      lapsed: ["google"],
      connected: ["microsoft"],
      unused: ["slack"],
      others: [],
    });
    expect(
      ids(
        sectionsOf(
          all,
          { show: "group", group: "Email and calendar" },
          "goo",
          uses
        )
      )
    ).toStrictEqual({
      lapsed: ["google"],
      connected: [],
      unused: [],
      others: [],
    });
  });

  it("calls an app lapsed when any of its connections ran out, a spare beside one that works too", () => {
    const working = connection("notion", "shared", "active");
    const spare = connection("notion", "shared", "needs_reauth");
    const ownOnly = connection("zoom", "personal", "needs_reauth");
    const usedSpare = connection("jira", "personal", "needs_reauth");
    const jiraShared = connection("jira", "shared", "active");
    const apps = connectorsOf(
      [entry("notion", []), entry("zoom", []), entry("jira", [])],
      [working, spare, ownOnly, usedSpare, jiraShared]
    );
    const workflows = [
      { connectionId: usedSpare.id, workflows: [independent("Sync")] },
      { connectionId: working.id, workflows: [independent("Notes")] },
    ];
    expect(
      ids(sectionsOf(apps, { show: "all" }, undefined, workflows))
    ).toStrictEqual({
      lapsed: ["notion", "zoom", "jira"],
      connected: [],
      unused: [],
      others: [],
    });
  });
});

describe(workflowsOf, () => {
  it("lists each workflow that uses any of an app's connections once, by name", () => {
    const shared = connection("microsoft", "shared", "active");
    const personal = connection("microsoft", "personal", "active");
    const elsewhere = connection("google", "shared", "active");
    const [microsoft] = connectorsOf(
      [entry("microsoft", [])],
      [shared, personal, elsewhere]
    );
    const uses = [
      {
        connectionId: shared.id,
        workflows: [independent("Remind"), independent("Digest")],
      },
      {
        connectionId: personal.id,
        workflows: [independent("Send"), independent("Remind")],
      },
      { connectionId: elsewhere.id, workflows: [independent("Calendar")] },
    ];
    expect(
      microsoft === undefined ? undefined : workflowsOf(microsoft, uses)
    ).toStrictEqual([
      independent("Digest"),
      independent("Remind"),
      independent("Send"),
    ]);
  });
});
