import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { clientAdmins, defaultAdminReadOptions } from "../src/clients/admin.ts";
import type { ClientAdmin } from "../src/clients/admin.ts";
import { commandFn } from "../src/clients/command-functions.ts";
import {
  fetchClientAdmin,
  fetchClientAdmins,
  fetchClientSummaries,
} from "../src/clients/functions.ts";
import { clientSummaries } from "../src/clients/summary.ts";
import { act, adminDatabase } from "../src/db/act.ts";
import { clients } from "../src/db/schema.ts";
import { mockAccess } from "./access.ts";
import type { CoreState } from "./cloudflare-api-kit.ts";
import { mockCloudflareApi } from "./cloudflare-api-mock.ts";
import { callServerFn } from "./pages.ts";
import { livePlacedClient, placedRelease } from "./placed.ts";
import { useStoreSecrets } from "./secrets-store.ts";
import { emptyAdminSnapshot, emptyAdminSummary } from "./snapshots.ts";

const token = "test-deployer-token-admins-5c1e70";
const cloudflare = mockCloudflareApi(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test", sub: "sub-ops" };

/** A release a placed client runs, imported. */
const importedRelease = async (notes: string): Promise<string> =>
  await placedRelease(notes);

/**
 * A client recorded as provisioning leaves it, its core on the
 * fake. Clients are read in the order of their ids, so `order` places it
 * among the test's others.
 */
const recordClient = async (
  status: "provisioning",
  order = ""
): Promise<{ clientId: string; core: CoreState }> => {
  const clientId = `client-${order}${crypto.randomUUID().slice(0, 8)}`;
  const core = cloudflare.coreOf(clientId);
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
  return { clientId, core };
};

/** A live placed client running `releaseId`, as its operation made it. */
const liveClient = async (releaseId: string, order = "") => {
  const clientId = `client-${order}${crypto.randomUUID().slice(0, 8)}`;
  const { core } = await livePlacedClient(cloudflare, releaseId, {
    id: clientId,
    signIn: null,
  });
  return { clientId, core };
};

/** Client `clientId`'s entry in `read`. */
const entryOf = (
  read: ClientAdmin[],
  clientId: string
): ClientAdmin | undefined => read.find(({ client }) => client.id === clientId);

/** Everything the admin's D1 holds of `clientIds`' reads, column by column as stored. */
const storedReads = async (
  clientIds: readonly string[]
): Promise<Record<string, unknown>[]> => {
  const { results } = await env.DB.prepare(
    `SELECT * FROM client_admin_reads WHERE client_id IN (${clientIds.map(() => "?").join(", ")})`
  )
    .bind(...clientIds)
    .all();
  return results;
};

describe("every client's admin snapshot", () => {
  useStoreSecrets({ deployer: token });
  // Only each test's own clients have a core: an earlier test's accounts
  // are gone from the fake.
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("gives every client, one whose core doesn't answer as unreachable, and after it answered once, since when", async () => {
    const release = await importedRelease("feat(core): the admin's read");
    const acme = await liveClient(release);
    const down = await liveClient(release);
    acme.core.admin = {
      ...emptyAdminSnapshot("Acme"),
      told: true,
      mapped: ["Sales"],
    };
    down.core.unhealthy = 1000;

    const first = await clientAdmins(env, staff);
    down.core.unhealthy = 0;
    const second = await clientAdmins(env, staff);
    down.core.unhealthy = 1000;
    const third = await clientAdmins(env, staff);
    const answeredAt = entryOf(second, down.clientId);

    expect({
      first: {
        acme: entryOf(first, acme.clientId),
        down: entryOf(first, down.clientId),
      },
      second: answeredAt?.state,
      third: entryOf(third, down.clientId),
    }).toMatchObject({
      first: {
        acme: {
          client: { id: acme.clientId, name: `Acme ${acme.clientId}` },
          state: "answered",
          snapshot: {
            company: { name: "Acme" },
            told: true,
            mapped: ["Sales"],
          },
        },
        down: {
          client: { id: down.clientId, status: "active" },
          state: "unreachable",
          lastAnsweredAt: null,
          error: "core_error",
        },
      },
      second: "answered",
      third: {
        state: "unreachable",
        lastAnsweredAt:
          answeredAt?.state === "answered" ? answeredAt.at : "never",
        error: "core_error",
      },
    });
  });

  it("answers the rest when one core takes too long, that one as timed out", async () => {
    const release = await importedRelease("feat(core): a slow core");
    const quick = await liveClient(release);
    const slow = await liveClient(release);
    const held = Promise.withResolvers<boolean>();
    slow.core.adminHeld = async () => {
      await held.promise;
    };

    const read = await clientAdmins(env, staff, {
      ...defaultAdminReadOptions,
      timeoutMs: 200,
    });
    held.resolve(true);

    expect({
      quick: entryOf(read, quick.clientId)?.state,
      slow: entryOf(read, slow.clientId),
    }).toMatchObject({
      quick: "answered",
      slow: { state: "unreachable", lastAnsweredAt: null, error: "timeout" },
    });
  });

  it("asks only a few cores at once, and gives a client read after others that took too long its own time, not what's left of theirs", async () => {
    const release = await importedRelease("feat(core): a queue of slow cores");
    const held = Promise.withResolvers<boolean>();
    const hang = async () => {
      await held.promise;
    };
    // Read first, filling every turn until their time is up.
    const slow = [
      await liveClient(release, "0"),
      await liveClient(release, "1"),
    ];
    for (const { core } of slow) {
      core.adminHeld = hang;
    }
    // Read once a turn frees, it answers a little after: in time only if
    // its time starts when its read does.
    const late = await liveClient(release, "z");
    late.core.adminHeld = async () => {
      await scheduler.wait(50);
    };

    const read = await clientAdmins(env, staff, {
      concurrency: slow.length,
      timeoutMs: 250,
    });
    held.resolve(true);

    expect({
      atOnce: cloudflare.peakAdminReads(),
      slow: slow.map(({ clientId }) => entryOf(read, clientId)),
      late: entryOf(read, late.clientId)?.state,
    }).toMatchObject({
      atOnce: slow.length,
      slow: [
        { state: "unreachable", error: "timeout" },
        { state: "unreachable", error: "timeout" },
      ],
      late: "answered",
    });
  });

  it("tells a core that refuses the read, as one does once its company ended Grasp's staff access, from one whose answer isn't a snapshot, and never follows one that redirects", async () => {
    const release = await importedRelease("feat(core): refusing cores");
    const ended = await liveClient(release);
    ended.core.admin = "ended";
    const garbled = await liveClient(release);
    garbled.core.admin = "garbled";
    const moved = await liveClient(release);
    moved.core.admin = emptyAdminSnapshot("Moved");
    moved.core.redirectsTo = "https://elsewhere.example";

    const read = await clientAdmins(env, staff);

    expect({
      ended: entryOf(read, ended.clientId),
      garbled: entryOf(read, garbled.clientId),
      moved: entryOf(read, moved.clientId),
      // The signed request and its router secret went nowhere else.
      redirected: cloudflare.redirected(),
    }).toMatchObject({
      ended: { state: "unreachable", error: "refused" },
      garbled: { state: "unreachable", error: "invalid_answer" },
      moved: { state: "unreachable", error: "core_error" },
      redirected: [],
    });
  });

  it("marks a client not deployed yet, and one whose core is from before the snapshot, without leaving either out", async () => {
    const release = await importedRelease("feat(core): older cores");
    const older = await liveClient(release);
    older.core.admin = "absent";
    const waiting = await recordClient("provisioning");

    const read = await clientAdmins(env, staff);

    expect({
      older: entryOf(read, older.clientId),
      waiting: entryOf(read, waiting.clientId),
    }).toMatchObject({
      older: { state: "unreachable", error: "not_served" },
      waiting: {
        client: { status: "provisioning" },
        state: "unreachable",
        lastAnsweredAt: null,
        error: "not_deployed",
      },
    });
  });

  it("asks each core signed with the key its admin call secret gives for the snapshot, naming the staff member Access let in", async () => {
    const release = await importedRelease("feat(core): signed for");
    const acme = await liveClient(release);

    const read = await callServerFn(fetchClientAdmins, undefined, {
      email: "ada@grasp.test",
    });

    expect({
      // The fake core answers only a request signed as core checks it.
      state: entryOf(read, acme.clientId)?.state,
      readers: acme.core.adminReaders,
    }).toStrictEqual({ state: "answered", readers: ["ada@grasp.test"] });
  });

  it("asks each core through the router, carrying no router secret of its own, signed at the generation it runs: the one before a rotation until a deploy makes it live", async () => {
    const release = await importedRelease("feat(core): through the router");
    const acme = await liveClient(release);
    // Rotated, and no deploy has taken the new generation to its core yet.
    await db
      .update(clients)
      .set({ generation: 2, rotatedAt: new Date() })
      .where(eq(clients.id, acme.clientId));

    const read = await callServerFn(fetchClientAdmins, undefined, {
      email: "ada@grasp.test",
    });

    expect({
      state: entryOf(read, acme.clientId)?.state,
      routed: cloudflare
        .routerCalls()
        .filter(
          ({ url }) => new URL(url).host === `${acme.clientId}.grasp.test`
        )
        .map(({ routerSecret }) => routerSecret),
    }).toStrictEqual({ state: "answered", routed: [null] });
  });

  it("reads one client alone for its page", async () => {
    const release = await importedRelease("feat(core): one page");
    const acme = await liveClient(release);
    const globex = await liveClient(release);

    const one = await callServerFn(fetchClientAdmin, {
      clientId: acme.clientId,
    });
    const unknown = await callServerFn(fetchClientAdmin, {
      clientId: "no-such-client",
    });

    expect({
      one: one === null ? null : [one.client.id, one.state],
      unknown,
      asked: {
        acme: acme.core.adminReaders.length,
        globex: globex.core.adminReaders.length,
      },
    }).toStrictEqual({
      one: [acme.clientId, "answered"],
      unknown: null,
      asked: { acme: 1, globex: 0 },
    });
  });

  it("refuses the read for anyone Access doesn't vouch for, or sent from another site's page, asking no core and keeping nothing", async () => {
    const release = await importedRelease("feat(core): refused");
    const acme = await liveClient(release);

    await expect(
      callServerFn(fetchClientAdmins, undefined, { email: null })
    ).rejects.toThrow("The server function answered 403");
    await expect(
      callServerFn(fetchClientAdmins, undefined, {
        from: "https://elsewhere.test",
      })
    ).rejects.toThrow("The server function answered 403");
    expect({
      readers: acme.core.adminReaders,
      kept: await storedReads([acme.clientId]),
    }).toStrictEqual({ readers: [], kept: [] });
  });

  it("reads a client added after an earlier read, without a restart", async () => {
    const release = await importedRelease("feat(core): a new client");
    const acme = await liveClient(release);
    const before = await callServerFn(fetchClientAdmins, undefined, {
      email: staff.email,
    });
    const added = await liveClient(release);

    const after = await callServerFn(fetchClientAdmins, undefined, {
      email: staff.email,
    });

    expect({
      before: entryOf(before, added.clientId),
      after: [acme.clientId, added.clientId].map(
        (clientId) => entryOf(after, clientId)?.state
      ),
    }).toStrictEqual({
      before: undefined,
      after: ["answered", "answered"],
    });
  });

  it("keeps what the read asked last says of a client, whichever of two reads at once lands last", async () => {
    const release = await importedRelease("feat(core): two reads at once");
    const acme = await liveClient(release);
    const arrived = Promise.withResolvers<boolean>();
    const dropped = Promise.withResolvers<boolean>();
    acme.core.adminHeld = async () => {
      arrived.resolve(true);
      await dropped.promise;
      throw new Error("The connection dropped");
    };

    // The first read's request is under way when the second is asked;
    // its failure lands after the second's answer.
    const first = clientAdmins(env, staff);
    await arrived.promise;
    acme.core.adminHeld = undefined;
    await scheduler.wait(10);
    const second = await clientAdmins(env, staff);
    dropped.resolve(true);
    const late = await first;
    const answered = entryOf(second, acme.clientId);
    const [kept] = await storedReads([acme.clientId]);

    expect({
      late: entryOf(late, acme.clientId),
      kept,
    }).toMatchObject({
      late: { state: "unreachable", error: "no_answer" },
      kept: {
        last_answered_at:
          answered?.state === "answered" ? Date.parse(answered.at) : "never",
        error: null,
      },
    });
  });

  it("keeps only when each core answered and why it didn't, nothing of what it answered", async () => {
    const release = await importedRelease("feat(core): nothing kept");
    const acme = await liveClient(release);
    const down = await liveClient(release);
    acme.core.admin = {
      ...emptyAdminSnapshot("Acme Secret Name"),
      company: {
        name: "Acme Secret Name",
        timeZone: "Europe/Berlin",
        signInDomains: ["acme.test"],
        signIn: ["microsoft"],
        admins: ["ada@acme.test"],
      },
    };
    down.core.unhealthy = 1000;

    const read = await clientAdmins(env, staff);
    const answered = entryOf(read, acme.clientId);
    const stored = await storedReads([acme.clientId, down.clientId]);

    expect(
      Object.fromEntries(
        // When it was asked is the read's own clock: only its type is told.
        stored.map((row) => [
          row.client_id,
          { ...row, asked_at: typeof row.asked_at },
        ])
      )
    ).toStrictEqual({
      [down.clientId]: {
        client_id: down.clientId,
        last_answered_at: null,
        error: "core_error",
        asked_at: "number",
      },
      [acme.clientId]: {
        client_id: acme.clientId,
        last_answered_at:
          answered?.state === "answered" ? Date.parse(answered.at) : null,
        error: null,
        asked_at: "number",
      },
    });
  });
});

describe("every client's summary", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(eq(clients.status, "active"));
  });

  it("gives every client's counts as its core answers them, signed for the summary alone, one not answering as unreachable, one provisioning as not deployed, and records no reader", async () => {
    const release = await importedRelease("feat(core): the summary");
    const acme = await liveClient(release);
    acme.core.summary = emptyAdminSummary([{ kind: "lead", count: 2 }]);
    const down = await liveClient(release);
    down.core.unhealthy = 1000;
    const waiting = await recordClient("provisioning");

    const read = await callServerFn(fetchClientSummaries, undefined, {
      email: "ada@grasp.test",
    });
    const entry = (clientId: string) =>
      read.find(({ client }) => client.id === clientId);

    expect({
      acme: entry(acme.clientId),
      down: entry(down.clientId)?.state,
      waiting: entry(waiting.clientId)?.state,
      readers: [acme, down].flatMap(({ core }) => core.adminReaders),
      kept: await storedReads([acme.clientId]),
    }).toMatchObject({
      acme: {
        state: "answered",
        summary: { needs: [{ kind: "lead", count: 2 }] },
        billing: { state: "not_connected" },
      },
      down: "unreachable",
      waiting: "not_deployed",
      readers: [],
      kept: [],
    });
  });

  it("reads a core from before the summary in full, as before, as the staff member asking, and that one alone", async () => {
    const release = await importedRelease("feat(core): an older core");
    const older = await liveClient(release);
    older.core.summary = "absent";
    older.core.admin = { ...emptyAdminSnapshot("Older"), paused: true };
    // Its snapshot can't be read either: a core that didn't answer.
    const down = await liveClient(release);
    down.core.summary = "absent";
    down.core.admin = "garbled";
    const acme = await liveClient(release);

    const read = await callServerFn(fetchClientSummaries, undefined, {
      email: "ada@grasp.test",
    });
    const entry = (clientId: string) =>
      read.find(({ client }) => client.id === clientId);

    expect({
      older: entry(older.clientId),
      down: entry(down.clientId)?.state,
      acme: entry(acme.clientId)?.state,
      readers: [older.core.adminReaders, acme.core.adminReaders],
    }).toMatchObject({
      older: {
        state: "older",
        admin: { state: "answered", snapshot: { paused: true } },
      },
      down: "unreachable",
      acme: "answered",
      readers: [["ada@grasp.test"], []],
    });
  });

  it("keeps a client's summary a minute, so the frame's next loads don't ask its core again", async () => {
    const release = await importedRelease("feat(core): a kept summary");
    const acme = await liveClient(release);
    acme.core.summary = emptyAdminSummary([{ kind: "lead", count: 1 }]);
    const ask = async () => {
      const read = await callServerFn(fetchClientSummaries, undefined, {
        email: "ada@grasp.test",
      });
      return read.find(({ client }) => client.id === acme.clientId);
    };

    const first = await ask();
    acme.core.summary = emptyAdminSummary([{ kind: "lead", count: 3 }]);
    const second = await ask();

    expect([first, second]).toMatchObject([
      { summary: { needs: [{ kind: "lead", count: 1 }] } },
      { summary: { needs: [{ kind: "lead", count: 1 }] } },
    ]);
  });

  it("asks a client's core again after staff gave it a command, though its summary was kept", async () => {
    const release = await importedRelease("feat(core): a command counted");
    const acme = await liveClient(release);
    acme.core.admin = emptyAdminSnapshot("Acme");
    acme.core.summary = emptyAdminSummary([{ kind: "paused", count: 1 }]);
    const ask = async () => {
      const read = await callServerFn(fetchClientSummaries, undefined, {
        email: "ada@grasp.test",
      });
      return read.find(({ client }) => client.id === acme.clientId);
    };

    const before = await ask();
    // Staff resume the interviews: the company's core counts nothing paused now.
    acme.core.summary = emptyAdminSummary();
    await callServerFn(
      commandFn,
      {
        clientId: acme.clientId,
        id: crypto.randomUUID(),
        command: { type: "onboarding.resume", payload: {} },
      },
      { email: "ada@grasp.test" }
    );
    const after = await ask();

    expect([before, after]).toMatchObject([
      { summary: { needs: [{ kind: "paused", count: 1 }] } },
      { summary: { needs: [] } },
    ]);
  });

  it("never keeps an answer to a read asked before a command forgot it: the next read answers what the command changed", async () => {
    const release = await importedRelease(
      "feat(core): a read across a command"
    );
    const acme = await liveClient(release);
    acme.core.admin = emptyAdminSnapshot("Acme");
    acme.core.summary = emptyAdminSummary([{ kind: "paused", count: 1 }]);
    const ask = async () => {
      const read = await callServerFn(fetchClientSummaries, undefined, {
        email: "ada@grasp.test",
      });
      return read.find(({ client }) => client.id === acme.clientId);
    };
    // A read whose core answers what it held before the command, slowly.
    const arrived = Promise.withResolvers<null>();
    const released = Promise.withResolvers<null>();
    acme.core.summaryHeld = async () => {
      arrived.resolve(null);
      await released.promise;
    };
    // Read here, in the test's own request, as the frame's read would be.
    const slow = clientSummaries(env, staff);
    await arrived.promise;
    acme.core.summaryHeld = undefined;

    // The command resumes the interviews, and forgets the kept summary.
    acme.core.summary = emptyAdminSummary();
    await callServerFn(
      commandFn,
      {
        clientId: acme.clientId,
        id: crypto.randomUUID(),
        command: { type: "onboarding.resume", payload: {} },
      },
      { email: "ada@grasp.test" }
    );
    // The slow read answers after it, with what was before, and keeps it.
    released.resolve(null);
    const read = await slow;
    const before = read.find(({ client }) => client.id === acme.clientId);
    const after = await ask();

    expect([before, after]).toMatchObject([
      { summary: { needs: [{ kind: "paused", count: 1 }] } },
      { summary: { needs: [] } },
    ]);
  });

  it("refuses the read for anyone Access doesn't vouch for", async () => {
    await expect(
      callServerFn(fetchClientSummaries, undefined, { email: null })
    ).rejects.toThrow("The server function answered 403");
  });
});
