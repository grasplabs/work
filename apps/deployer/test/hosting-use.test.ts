/**
 * Each client's hosting use (src/clients/use.ts), read through the
 * deployer's interface as the admin's pages read it, from the fake
 * Cloudflare's GraphQL Analytics API: one query for every client, each
 * client's core and connect and its own databases summed, and a read that
 * fails said as such, never as a count of nothing.
 */
import type { ReadQuery } from "@grasp-os/shared/deployer";
import { clientsNamespace } from "@grasp-os/shared/names";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { adminDatabase } from "../src/db/act.ts";
import { clientResources, clients } from "../src/db/schema.ts";
import { accessJwt, mockAccess } from "./access.ts";
import type { AccountState } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { deployerEmail } from "./cloudflare-api.ts";
import { testStage } from "./grasp-account.ts";
import { livePlacedClient, placedRelease, scriptsOf } from "./placed.ts";
import type { PlacedClient } from "./placed.ts";
import { useStoreSecrets } from "./secrets-store.ts";

const deployerToken = "test-deployer-token-hosting-use-7a41c2";
const cloudflare = mockCloudflareApi(deployerToken);
mockAccess();
const db = adminDatabase(env.DB);

/** Every client's use, or `clientId`'s, as a staff member's page reads it. */
const readUse = async (clientId?: string) => {
  const query: Extract<ReadQuery, { kind: "hostingUse" }> = {
    kind: "hostingUse",
    ...(clientId === undefined ? {} : { clientId }),
  };
  const read = await exports.Deployer.read(
    await accessJwt("staff@grasp.test"),
    query
  );
  if ("refused" in read) {
    throw new Error(`Refused: ${read.refused}`);
  }
  return read.answer;
};

/** The clients a read counted, by id. */
const countedClients = (use: unknown): string[] =>
  Object.keys(
    z.object({ byClient: z.record(z.string(), z.unknown()) }).parse(use)
      .byClient
  );

/** The GraphQL Analytics API calls the fake got in this test. */
const analyticsCalls = () =>
  cloudflare.calls.filter(({ path }) => path === "/graphql");

/** Client `client`'s D1 databases in its account, by id. */
const databasesOf = ({ account, deploymentId }: PlacedClient): string[] =>
  account.d1
    .filter(({ name }) => name.includes(deploymentId))
    .map(({ uuid }) => uuid);

/**
 * What the analytics count for client `client`: `requests` on its core and
 * as many on its connect, a tenth of each failed, a millisecond of CPU and
 * a Durable Object request for each, and `rows` read and written on each
 * of its databases.
 */
const counts = async (
  client: PlacedClient,
  requests: number,
  rows: number
): Promise<void> => {
  const { core, connect } = await scriptsOf(client.clientId);
  for (const script of [core, connect]) {
    client.account.analytics.scripts.set(script, {
      namespace: clientsNamespace(testStage),
      requests,
      errors: requests / 10,
      cpuTimeUs: requests * 1000,
      objectRequests: requests,
    });
  }
  for (const id of databasesOf(client)) {
    client.account.analytics.databases.set(id, {
      rowsRead: rows,
      rowsWritten: rows,
    });
  }
};

describe("each client's hosting use", () => {
  useStoreSecrets({ deployer: deployerToken });
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("reads every client's in one query: its core and connect, its Durable Objects and its own databases, summed", async () => {
    const release = await placedRelease("feat(core): count its use");
    const acme = await livePlacedClient(cloudflare, release);
    const globex = await livePlacedClient(cloudflare, release);
    await counts(acme, 1000, 50);
    await counts(globex, 20, 4);
    const databases = databasesOf(acme).length;
    expect(databases).toBeGreaterThan(0);
    const before = analyticsCalls().length;

    const use = await readUse();

    expect(analyticsCalls()).toHaveLength(before + 1);
    expect(use).toMatchObject({
      state: "read",
      byClient: {
        [acme.clientId]: {
          requests: 2000,
          errors: 200,
          cpuMs: 2000,
          objectRequests: 2000,
          rowsRead: 50 * databases,
          rowsWritten: 50 * databases,
        },
        [globex.clientId]: {
          requests: 40,
          errors: 4,
          cpuMs: 40,
          objectRequests: 40,
          rowsRead: 4 * databases,
          rowsWritten: 4 * databases,
        },
      },
    });
  });

  it("counts nothing of a script of the same name in another namespace", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): count only its own namespace")
    );
    await counts(acme, 10, 0);
    const { core } = await scriptsOf(acme.clientId);
    const counted = acme.account.analytics.scripts.get(core);
    acme.account.analytics.scripts.set(core, {
      ...(counted ?? {
        requests: 0,
        errors: 0,
        cpuTimeUs: 0,
        objectRequests: 0,
      }),
      namespace: clientsNamespace("staging"),
    });

    const use = await readUse(acme.clientId);

    expect(use).toMatchObject({
      byClient: { [acme.clientId]: { requests: 10 } },
    });
  });

  it("asks Cloudflare of one client's own scripts and databases alone when its page reads it", async () => {
    const release = await placedRelease("feat(core): count one client");
    const acme = await livePlacedClient(cloudflare, release);
    const globex = await livePlacedClient(cloudflare, release);
    await counts(acme, 10, 1);
    await counts(globex, 10, 1);

    const use = await readUse(acme.clientId);

    const { core, connect } = await scriptsOf(acme.clientId);
    const asked = z
      .object({
        variables: z.object({
          scripts: z.array(z.string()),
          databases: z.array(z.string()),
        }),
      })
      .parse(analyticsCalls().at(-1)?.body).variables;
    expect(asked.scripts.toSorted()).toStrictEqual([core, connect].toSorted());
    expect(asked.databases.toSorted()).toStrictEqual(
      databasesOf(acme).toSorted()
    );
    expect(countedClients(use)).toStrictEqual([acme.clientId]);
  });

  it("counts nothing for a client whose analytics have no samples yet, and leaves out one with nothing deployed", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): a quiet client")
    );
    const now = new Date();
    await db.insert(clients).values({
      id: "added-not-deployed",
      name: "Added",
      createdAt: now,
      updatedAt: now,
    });

    const use = await readUse();

    expect(use).toMatchObject({
      state: "read",
      byClient: {
        [acme.clientId]: {
          requests: 0,
          errors: 0,
          cpuMs: 0,
          objectRequests: 0,
          rowsRead: 0,
          rowsWritten: 0,
        },
      },
    });
    expect(countedClients(use)).not.toContain("added-not-deployed");
  });

  it("asks for a span with both ends, inside the 30 days a dataset answers", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): count a bounded span")
    );
    await counts(acme, 10, 1);

    const use = await readUse(acme.clientId);

    const { since, until } = z
      .object({ variables: z.object({ since: z.string(), until: z.string() }) })
      .parse(analyticsCalls().at(-1)?.body).variables;
    const day = 24 * 60 * 60 * 1000;
    const span = Date.parse(until) - Date.parse(since);
    expect(use).toMatchObject({ state: "read" });
    expect(span < 30 * day && span > 29 * day).toBeTruthy();
  });

  it("asks the fleet's Workers by the namespace alone, and one client's by its own scripts", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): count by namespace")
    );
    await counts(acme, 10, 1);
    const workersFilter = () =>
      /workersInvocationsAdaptive\([^)]*\)/u.exec(
        z.object({ query: z.string() }).parse(analyticsCalls().at(-1)?.body)
          .query
      )?.[0] ?? "";

    await readUse();
    const fleet = workersFilter();
    await readUse(acme.clientId);
    const one = workersFilter();

    expect({
      fleet: fleet.includes("scriptName_in"),
      one: one.includes("scriptName_in"),
      namespace: [fleet, one].every((each) =>
        each.includes("dispatchNamespaceName")
      ),
    }).toStrictEqual({ fleet: false, one: true, namespace: true });
  });

  it("stops counting a client once its scripts are deleted, asking Cloudflare nothing of them, and leaves out a dataset with nothing to ask", async () => {
    const release = await placedRelease("feat(core): count what is left");
    const gone = await livePlacedClient(cloudflare, release);
    const kept = await livePlacedClient(cloudflare, release);
    await counts(gone, 10, 1);
    await counts(kept, 10, 1);
    await db
      .update(clientResources)
      .set({ deletedAt: new Date() })
      .where(eq(clientResources.clientId, gone.clientId));
    // Its databases deleted, its scripts not (yet).
    await db
      .update(clientResources)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(clientResources.clientId, kept.clientId),
          eq(clientResources.kind, "d1_database")
        )
      );
    const before = analyticsCalls().length;

    const alone = await readUse(gone.clientId);
    const askedAlone = analyticsCalls().length - before;
    const fleet = await readUse();
    const keptAlone = await readUse(kept.clientId);
    const { query } = z
      .object({ query: z.string() })
      .parse(analyticsCalls().at(-1)?.body);

    expect({
      alone,
      askedAlone,
      fleet: countedClients(fleet).includes(gone.clientId),
      kept: keptAlone,
      databasesAsked: query.includes("d1AnalyticsAdaptiveGroups"),
    }).toStrictEqual({
      alone: { state: "read", byClient: {} },
      askedAlone: 0,
      fleet: false,
      kept: {
        state: "read",
        byClient: {
          [kept.clientId]: {
            requests: 20,
            errors: 2,
            cpuMs: 20,
            objectRequests: 20,
            rowsRead: 0,
            rowsWritten: 0,
          },
        },
      },
      databasesAsked: false,
    });
  });

  it("says it can't be read when one dataset fails beside the others, never a zero for it", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): count when a dataset fails")
    );
    await counts(acme, 10, 1);
    acme.account.analytics.failing.add("databases");
    try {
      await expect(readUse(acme.clientId)).resolves.toStrictEqual({
        state: "unread",
      });
    } finally {
      acme.account.analytics.failing.clear();
    }
  });

  it("says it can't be read when Cloudflare refuses the query or the token can't read the account, never as a count of nothing", async () => {
    const acme = await livePlacedClient(
      cloudflare,
      await placedRelease("feat(core): count when Cloudflare refuses")
    );
    await counts(acme, 10, 1);

    cloudflare.failNext(({ path }) => path === "/graphql", 400);
    await expect(readUse(acme.clientId)).resolves.toStrictEqual({
      state: "unread",
    });

    const grasp: AccountState = acme.account;
    grasp.members.delete(deployerEmail);
    try {
      await expect(readUse(acme.clientId)).resolves.toStrictEqual({
        state: "unread",
      });
    } finally {
      grasp.members.set(deployerEmail, "accepted");
    }
  });
});
