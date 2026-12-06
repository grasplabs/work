import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { clientGrid } from "../../deployer/src/clients/grid.ts";
import { act, adminDatabase } from "../../deployer/src/db/act.ts";
import { clientProvisions, clients } from "../../deployer/src/db/schema.ts";
import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { companiesOf } from "../src/admin/platform.ts";
import { defaultLiveOptions, gridLive } from "../src/clients/org-live.ts";
import type { LiveOptions } from "../src/clients/org-live.ts";
import { mockCloudflare } from "./cloudflare.ts";

const token = "test-deployer-token-grid-4b7d21";
const cloudflare = mockCloudflare(token);
mockAccess();
const db = adminDatabase(env.DB);
const staff = { email: "staff@grasp.test" };

/** A release a placed client runs, imported. */
const importedRelease = async (notes: string): Promise<string> =>
  await placedRelease(notes);

/** A client recorded as provisioning leaves it. */
const recordClient = async (
  status: "provisioning" | "active"
): Promise<{ clientId: string }> => {
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await act(
    db,
    staff,
    [
      db.insert(clients).values({
        id: clientId,
        name: `Acme ${clientId}`,
        status,
        createdAt: now,
        updatedAt: now,
      }),
    ],
    { action: "client.create", clientId }
  );
  return { clientId };
};

/** An active client placed in the stage's destination, live on `releaseId`. */
const liveClient = async (releaseId: string) =>
  await livePlacedClient(cloudflare, releaseId);

/** Client `clientId`'s row in `grid`. */
const rowOf = (grid: GridRow[], clientId: string): GridRow | undefined =>
  grid.find(({ id }) => id === clientId);

/** How many requests `client`'s core got in this test. */
const requestsTo = (client: { clientId: string }): number =>
  cloudflare
    .coreRequests()
    .filter(({ clientId }) => clientId === client.clientId).length;

/** Reading live columns as the grid does, answers not kept between tests. */
const uncached: LiveOptions = { ...defaultLiveOptions, cache: false };

describe("the client grid", () => {
  useStoreSecrets({ deployer: token });
  // Only each test's own clients are live: an earlier test's accounts are
  // gone from the fake.
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows each client's release, channel and its operation's latest run from what the admin recorded, reading no account", async () => {
    const release = await importedRelease("feat(core): on the grid");
    const acme = await liveClient(release);
    const failing = await liveClient(release);
    // Its operation's latest run failed: a deploy that failed, as Platform
    // lists it under what needs a look.
    await db
      .update(clientProvisions)
      .set({ status: "failed", error: "cloudflare_400_10000" })
      .where(eq(clientProvisions.clientId, failing.clientId));
    const waiting = await recordClient("provisioning");
    const calls = cloudflare.calls.length;

    const grid = await clientGrid(env);

    expect({
      acme: rowOf(grid, acme.clientId),
      failing: rowOf(grid, failing.clientId),
      waiting: rowOf(grid, waiting.clientId),
      calls: cloudflare.calls.length - calls,
    }).toMatchObject({
      acme: {
        status: "active",
        channel: "stable",
        release,
        hostname: `${acme.clientId}.grasp.test`,
        lastDeploy: { releaseId: release, status: "done" },
      },
      // What makes Platform list it as needing a look: live, its last
      // deploy of its release failed, and no pass retrying it.
      failing: {
        status: "active",
        lastDeploy: { releaseId: release, status: "failed" },
        rollout: { retried: null },
      },
      waiting: { status: "provisioning", lastDeploy: null },
      calls: 0,
    });
  });

  it("reads a live placed client's drift, shared secrets, health and onboarding, and nothing for one that isn't live", async () => {
    const release = await importedRelease("feat(core): live on the grid");
    const acme = await liveClient(release);
    const waiting = await recordClient("provisioning");

    const live = await gridLive(env, await accessJwt(staff.email), uncached);

    expect({
      acme: live[acme.clientId],
      waiting: live[waiting.clientId],
    }).toStrictEqual({
      acme: {
        drift: "in_sync",
        sharedSecretsCurrent: true,
        reach: "reachable",
        onboarding: {
          stage: "none",
          day: null,
          days: null,
          known: 0,
          needs: 0,
        },
      },
      waiting: undefined,
    });
  });

  it("reaches a core through the router, at its hostname, as everyone's request does: no route once the map lacks it, unreachable while the router can't reach it", async () => {
    const release = await importedRelease("feat(core): through the router");
    const acme = await liveClient(release);
    const host = `${acme.clientId}.grasp.test`;
    const entry = await env.ROUTER_HOSTS.get(host, "json");
    const { generation } = z.object({ generation: z.int() }).parse(entry);

    const reached = await gridLive(env, await accessJwt(staff.email), uncached);
    // Then its entry names a script the namespace doesn't have.
    await env.ROUTER_HOSTS.put(
      host,
      JSON.stringify({
        clientId: acme.clientId,
        script: "grasp-gone",
        generation,
      })
    );
    const gone = await gridLive(env, await accessJwt(staff.email), uncached);
    // Then the map has no entry for it.
    await env.ROUTER_HOSTS.delete(host);
    const unmapped = await gridLive(
      env,
      await accessJwt(staff.email),
      uncached
    );

    expect({
      reached: reached[acme.clientId]?.reach,
      gone: gone[acme.clientId]?.reach,
      unmapped: unmapped[acme.clientId]?.reach,
      // Its health asked at its hostname, through the router alone.
      asked: cloudflare
        .routerCalls()
        .filter(({ url }) => url === `https://${host}/health`).length,
    }).toStrictEqual({
      reached: "reachable",
      gone: "unreachable",
      unmapped: "no_route",
      asked: 3,
    });
  });

  it("reads the admin key from Secrets Store as often for three clients' cores as for one", async () => {
    const release = await importedRelease("feat(core): one key a page");
    const placed = [
      await liveClient(release),
      await liveClient(release),
      await liveClient(release),
    ];
    // The admin's env, its ADMIN_KEY counting each read.
    let reads = 0;
    const counted: SecretsStoreSecret = {
      get: async () => {
        reads += 1;
        return await env.ADMIN_KEY.get();
      },
    };
    const counting = new Proxy(env, {
      get: (target, name): unknown =>
        name === "ADMIN_KEY" ? counted : Reflect.get(target, name),
    });

    await gridLive(
      counting,
      await accessJwt(staff.email),
      uncached,
      placed[0]?.clientId
    );
    const forOne = reads;
    reads = 0;
    const live = await gridLive(
      counting,
      await accessJwt(staff.email),
      uncached
    );

    expect({
      reads,
      reach: placed.map(({ clientId }) => live[clientId]?.reach),
    }).toStrictEqual({
      reads: forOne,
      reach: ["reachable", "reachable", "reachable"],
    });
  });

  it("shows a core whose health check doesn't answer in time as not answering, with the warning, though its drift reads", async () => {
    const release = await importedRelease("feat(core): slow to answer");
    const acme = await liveClient(release);
    // Its health check through the router never answers: the admin stops
    // waiting for it. Drift's own read of its health, over the namespace,
    // answers.
    acme.core.held = async (url, via) => {
      if (url.pathname === "/health" && via === "router") {
        await Promise.withResolvers<never>().promise;
      }
    };

    const grid = await clientGrid(env, acme.clientId);
    const live = await gridLive(
      env,
      await accessJwt(staff.email),
      uncached,
      acme.clientId
    );
    const [company] = companiesOf(grid, live);

    expect({
      reach: live[acme.clientId]?.reach,
      drift: live[acme.clientId]?.drift,
      standing: company?.standing,
      needs: company?.needs,
    }).toStrictEqual({
      reach: "unreachable",
      drift: "in_sync",
      standing: "attention",
      needs: [{ kind: "unreachable" }],
    });
  });

  it("reads a few clients at a time, stops one that takes too long, aborting its requests, keeps each whole answer a minute, and reads one with anything unknown again", async () => {
    const release = await importedRelease("feat(core): many live");
    const all = [];
    for (let index = 0; index < 4; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one deploy at a time
      const client = await liveClient(release);
      all.push(client);
    }
    const [slow, unread, ...whole] = all;
    // An unknown answer for a client that answers, kept a moment ago as
    // the admin kept them before: never served.
    const [stale] = whole;
    const kept = await caches.open("grid-live");
    await kept.put(
      `https://grid-live.admin.invalid/${encodeURIComponent(stale?.clientId ?? "")}`,
      Response.json(
        {
          drift: "unknown",
          sharedSecretsCurrent: null,
          reach: "unknown",
          onboarding: null,
        },
        { headers: { "cache-control": "max-age=60" } }
      )
    );
    // The slow client's core doesn't answer until the test lets it.
    const held = Promise.withResolvers<boolean>();
    const slowArrived = Promise.withResolvers<boolean>();
    if (slow !== undefined) {
      slow.core.held = async () => {
        slowArrived.resolve(true);
        await held.promise;
      };
    }
    // The fake answers every other request at once, so two clients' reads
    // overlap only if one is held open: the first request to another of
    // these cores waits until a second client's has arrived (the slow
    // one's, or another's), whichever order the clients are read in. Two
    // reads at a time hold two cores at once; one at a time never lets the
    // second arrive, and the held row fails its deadline.
    let firstOther: string | undefined;
    const secondArrived = Promise.withResolvers<boolean>();
    const heldFirst = (clientId: string) => async () => {
      firstOther ??= clientId;
      if (firstOther === clientId) {
        await Promise.race([slowArrived.promise, secondArrived.promise]);
      } else {
        secondArrived.resolve(true);
      }
    };
    for (const other of [unread, ...whole]) {
      if (other !== undefined) {
        other.core.held = heldFirst(other.clientId);
      }
    }
    // Another's core names no version for its connect, once: its drift
    // can't be told.
    if (unread !== undefined) {
      unread.core.connectAnswersFirst = [null];
    }
    const options: LiveOptions = {
      ...defaultLiveOptions,
      concurrency: 2,
      // Long enough for any client that answers, on a busy machine too.
      rowDeadlineMs: 2000,
      cache: true,
    };

    const reading = gridLive(env, await accessJwt(staff.email), options);
    const first = await reading;
    const peak = cloudflare.peakCores();
    const aborted = cloudflare.abortedCoreRequests();
    // Every core answers at once from here on.
    held.resolve(true);
    const callsBefore = whole.map((client) => requestsTo(client));
    const again = await gridLive(env, await accessJwt(staff.email), options);
    const callsAfter = whole.map((client) => requestsTo(client));

    expect({
      peak,
      // Its stalled request was aborted, not left running past the deadline.
      aborted: aborted > 0,
      first: {
        slow: first[slow?.clientId ?? ""],
        unread: first[unread?.clientId ?? ""],
        whole: whole.map(({ clientId }) => first[clientId]?.reach),
      },
      again: {
        // Not kept while unknown: read again, now that they answer.
        slow: again[slow?.clientId ?? ""],
        unread: again[unread?.clientId ?? ""],
        whole: whole.map(({ clientId }) => again[clientId]?.reach),
      },
      // Kept: the second read asked their cores nothing.
      calls: callsAfter.map(
        (count, index) => count - (callsBefore[index] ?? 0)
      ),
    }).toMatchObject({
      peak: 2,
      aborted: true,
      first: {
        slow: {
          drift: "unknown",
          sharedSecretsCurrent: null,
          reach: "unknown",
          onboarding: null,
        },
        unread: { drift: "unknown", reach: "reachable" },
        whole: whole.map(() => "reachable"),
      },
      again: {
        slow: { drift: "in_sync", reach: "reachable" },
        unread: { drift: "in_sync", reach: "reachable" },
        whole: whole.map(() => "reachable"),
      },
      calls: whole.map(() => 0),
    });
  });

  it("reads a client's onboarding from its core, signed for, numbers only, says when its core can't be asked, and never follows one that redirects", async () => {
    const release = await importedRelease("feat(core): onboarding on the grid");
    const onboarding = await liveClient(release);
    const older = await liveClient(release);
    const moved = await liveClient(release);
    moved.core.onboarding = {
      stage: "interviews",
      day: 1,
      days: 14,
      known: 2,
      needs: 0,
    };
    moved.core.redirectsTo = "https://elsewhere.example";
    onboarding.core.onboarding = {
      stage: "interviews",
      day: 4,
      days: 14,
      known: 48,
      needs: 1,
    };
    older.core.onboarding = "absent";

    const live = await gridLive(env, await accessJwt(staff.email), uncached);

    expect({
      onboarding: live[onboarding.clientId]?.onboarding,
      older: live[older.clientId]?.onboarding,
      moved: live[moved.clientId]?.onboarding,
      redirected: cloudflare.redirected(),
    }).toStrictEqual({
      onboarding: {
        stage: "interviews",
        day: 4,
        days: 14,
        known: 48,
        needs: 1,
      },
      older: "unreachable",
      // Unknown: what answers at the redirect's target isn't its core.
      moved: null,
      redirected: [],
    });
  });

  it("still answers when the cache can't keep what it read, or read it back", async () => {
    const release = await importedRelease("feat(core): no cache");
    const acme = await liveClient(release);
    const broken = await caches.open("broken-in-this-test");
    vi.spyOn(broken, "match").mockRejectedValue(new Error("cache down"));
    vi.spyOn(broken, "put").mockRejectedValue(new Error("cache down"));
    vi.spyOn(caches, "open").mockResolvedValue(broken);

    const live = await gridLive(
      env,
      await accessJwt(staff.email),
      defaultLiveOptions
    );

    expect(live[acme.clientId]).toMatchObject({
      drift: "in_sync",
      reach: "reachable",
    });
  });

  it("shows a client whose core doesn't answer as unreachable, one changed outside the admin as drifted, and shared secrets as unknown, never behind, when its connect's version can't be read", async () => {
    const release = await importedRelease("feat(core): trouble");
    const down = await liveClient(release);
    const changed = await liveClient(release);
    const unread = await liveClient(release);
    down.core.unhealthy = 100;
    // Someone deployed another version of each Worker by hand: core names
    // them.
    changed.core.answeringVersion = crypto.randomUUID();
    changed.core.connectAnswering = crypto.randomUUID();
    // Its core names no version for its connect.
    unread.core.connectAnswering = null;

    const live = await gridLive(env, await accessJwt(staff.email), uncached);

    expect({
      down: live[down.clientId],
      changed: live[changed.clientId],
      unread: live[unread.clientId],
    }).toMatchObject({
      down: { reach: "unreachable", drift: "unknown" },
      changed: { drift: "drifted" },
      unread: { drift: "unknown", sharedSecretsCurrent: null },
    });
  });
});
