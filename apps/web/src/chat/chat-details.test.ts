import type { ListedConnection } from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import { internalErrors } from "@grasp-os/shared/errors";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { catalogWaitMs, readChatNames } from "./chat-details.ts";

// What a chat's sources are called: each connection by the name the
// Connectors page gives it, read from core's connection list and its
// catalog; a catalog core refuses, or is slow to send, names each by the
// list alone, and a list it refuses names none.

const connector = "mcp_779f118c28fe4d5abc44822751adce18";

const listed = (
  id: string,
  provider: string,
  more: Partial<ListedConnection> = {}
): ListedConnection => ({
  id,
  source: "native",
  provider,
  name: provider,
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "me",
  connectedByName: "Me",
  accountName: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  ...more,
});

// As connect names each: a suite by its catalog name, a built-in connector
// by its provider, a connector by the name its admin gave it.
const connections = [
  listed("outlook", "microsoft", {
    name: "Microsoft 365",
    accountName: "sanne@acme.test",
  }),
  listed("mail", "gmail", { source: "connector" }),
  listed("tracker", connector, { source: "connector", name: "Issue tracker" }),
];

const catalog: OfferedCatalog = {
  entries: [
    {
      source: "native",
      id: "microsoft",
      name: "Microsoft 365",
      categories: [],
      toolCount: 3,
      logo: null,
      group: "Other",
      auth: "managed",
      offered: true,
    },
    {
      source: "connector",
      id: "gmail",
      name: "Gmail",
      categories: [],
      toolCount: 3,
      logo: null,
      group: "Other",
      auth: "managed",
      offered: true,
    },
  ],
};

const refused = async (): Promise<never> => {
  await Promise.resolve();
  throw internalErrors.create("internal.unexpected");
};

/** The chat's source names, against core's connections faked at the session. */
const namesFrom = async (session: {
  list: () => Promise<ListedConnection[]>;
  catalog: () => Promise<OfferedCatalog>;
}) => {
  const core = {
    withSession: async <T>(
      action: (at: { connections: typeof session }) => Promise<T>
    ): Promise<T> => await action({ connections: session }),
  };
  // SAFETY: a stand-in for the parts of core's API the read uses.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const read = await readChatNames(core as never);
  return read.state === "ready"
    ? Object.fromEntries(
        [...read.data.sourceNames].map(([id, { name }]) => [id, name])
      )
    : read.state;
};

describe(readChatNames, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names each connection as the Connectors page does", async () => {
    await expect(
      namesFrom({
        list: async () => await Promise.resolve(connections),
        catalog: async () => await Promise.resolve(catalog),
      })
    ).resolves.toStrictEqual({
      outlook: "Microsoft 365 (sanne@acme.test)",
      mail: "Gmail",
      tracker: "Issue tracker",
    });
  });

  it("names each by the list alone when core refuses its catalog", async () => {
    await expect(
      namesFrom({
        list: async () => await Promise.resolve(connections),
        catalog: refused,
      })
    ).resolves.toStrictEqual({
      outlook: "Microsoft 365 (sanne@acme.test)",
      mail: "gmail",
      tracker: "Issue tracker",
    });
  });

  it("names each by the list alone when core is slow to send its catalog, inside the read's own deadline", async () => {
    vi.useFakeTimers();
    const names = namesFrom({
      list: async () => await Promise.resolve(connections),
      // A catalog that takes longer than the read may.
      catalog: async () => await Promise.withResolvers<never>().promise,
    });
    await vi.advanceTimersByTimeAsync(catalogWaitMs);

    await expect(names).resolves.toStrictEqual({
      outlook: "Microsoft 365 (sanne@acme.test)",
      mail: "gmail",
      tracker: "Issue tracker",
    });
  });

  it("names none when core refuses the list", async () => {
    await expect(
      namesFrom({
        list: refused,
        catalog: async () => await Promise.resolve(catalog),
      })
    ).resolves.toStrictEqual({});
  });

  it("includes in chatApps only active offered connections the person can reach", async () => {
    const core = {
      withSession: async <T>(
        action: (at: {
          connections: {
            list: () => Promise<ListedConnection[]>;
            catalog: () => Promise<OfferedCatalog>;
          };
        }) => Promise<T>
      ): Promise<T> =>
        await action({
          connections: {
            list: async () =>
              await Promise.resolve([
                listed("own-ok", "hubspot", {
                  source: "connector",
                  scope: "personal",
                  ownerUserId: "me",
                }),
                listed("reauth", "linear", {
                  source: "connector",
                  scope: "personal",
                  ownerUserId: "me",
                  status: "needs_reauth",
                }),
                listed("other-team", "slack", {
                  source: "connector",
                  scope: "shared",
                }),
                listed("my-team", "salesforce", {
                  source: "connector",
                  scope: "shared",
                  inAudience: true,
                }),
                listed("dir", "microsoft-directory", {
                  source: "native",
                  scope: "shared",
                  inAudience: true,
                }),
                listed("hidden", "jira", {
                  source: "connector",
                  scope: "personal",
                  ownerUserId: "me",
                }),
              ]),
            catalog: async () =>
              await Promise.resolve({
                entries: [
                  ...catalog.entries,
                  {
                    source: "connector",
                    id: "hubspot",
                    name: "HubSpot",
                    categories: [],
                    toolCount: 1,
                    logo: null,
                    group: "Other",
                    auth: "managed",
                    offered: true,
                  },
                  {
                    source: "connector",
                    id: "linear",
                    name: "Linear",
                    categories: [],
                    toolCount: 1,
                    logo: null,
                    group: "Other",
                    auth: "managed",
                    offered: true,
                  },
                  {
                    source: "connector",
                    id: "slack",
                    name: "Slack",
                    categories: [],
                    toolCount: 1,
                    logo: null,
                    group: "Other",
                    auth: "managed",
                    offered: true,
                  },
                  {
                    source: "connector",
                    id: "salesforce",
                    name: "Salesforce",
                    categories: [],
                    toolCount: 1,
                    logo: null,
                    group: "Other",
                    auth: "managed",
                    offered: true,
                  },
                  {
                    source: "connector",
                    id: "jira",
                    name: "Jira",
                    categories: [],
                    toolCount: 1,
                    logo: null,
                    group: "Other",
                    auth: "managed",
                    offered: false,
                  },
                ],
              }),
          },
        }),
    };
    // SAFETY: stand-in for core's session in unit test
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const read = await readChatNames(core as never);
    expect(
      read.state === "ready"
        ? read.data.chatApps.map(({ provider }) => provider)
        : read.state
    ).toStrictEqual(["hubspot", "salesforce"]);
  });
});
