import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import type { EventListener } from "@grasp-os/shared/connector-events";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { connections } from "../src/db/schema.ts";
import { inactiveWaitMs, pollIntervalMs } from "../src/events/event-polling.ts";
import { failedLimit } from "../src/events/event-sources.ts";
import {
  auditEvents,
  classesNow,
  connectAccount,
  outcome,
  ownAccount,
  someone,
} from "./connect.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import { fakeInternet } from "./internet.ts";
import { grantOf } from "./microsoft-365-harness.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A declared poll the vendor refuses for the connection's access: a
// sync's page, or a declared event's poll (its prime first). It marks the
// connection for connecting again by the rule a refused call of its read
// action is weighed by (credentials/tokens.ts `markIfGrantLacks`), with the
// classes core says are on. `sample-suite-deals` is the sample CRM's connector
// run on Microsoft's connections (test/global-setup.ts), whose rights are
// asked for by class: its reads are Read company's. The ways it can go
// wrong first: marking a connection whose grant holds the rights, which
// connecting again can't help; marking for a class that is off, which
// would ask again on every poll; marking a provider not asked by class
// for a read; marking twice, or recording twice, for two refused sources;
// a refusal that marked counted as the source's failure, which can park
// it a day past connecting again and tell of it as failing; the
// connection's other sources read and failed once it is marked or
// stopped; a connection connected again marked by a late refusal; and a
// marked connection's sources read on.

const providers = fakeProviders();

/**
 * How the app answers a read: refusing the connection's access, failing
 * for its own reasons, or with what it holds.
 */
let answering: "refused" | "broken" | "data" = "refused";
/** What happens as the app takes the next read, before it answers: once. */
let duringRead: (() => Promise<void>) | undefined;

const internet = fakeInternet(async (_request, url) => {
  if (url.hostname !== sampleDealsHost) {
    return new Response("Taken");
  }
  // Each key is another account's: each test connects its own.
  if (url.pathname === "/api/v2/users/me") {
    return Response.json({ data: { id: `account-${crypto.randomUUID()}` } });
  }
  const during = duringRead;
  duringRead = undefined;
  await during?.();
  if (answering === "refused") {
    return Response.json(
      { success: false, error: "Forbidden" },
      { status: 403 }
    );
  }
  if (answering === "broken") {
    return Response.json({ success: false }, { status: 500 });
  }
  return url.pathname.endsWith("/changes")
    ? Response.json({ token: "next" })
    : Response.json({ data: [], additional_data: { next_cursor: null } });
});
const audit = auditEvents();

const suiteDeals = "sample-suite-deals";

/** What Microsoft's sign-in asks of everyone. */
const signIn = ["openid", "profile", "email", "offline_access", "User.Read"];
/** Read own's rights, and none of Read company's. */
const readOwn = [
  "Mail.Read",
  "MailboxSettings.Read",
  "Calendars.Read",
  "Files.Read",
  "Notes.Read",
  "Tasks.Read",
];
/** Read company's rights. */
const readCompany = [
  "Files.Read.All",
  "Sites.Read.All",
  "Calendars.Read.Shared",
  "Tasks.Read",
];

/**
 * The classes on by default and Read company, the class of the sample
 * CRM's reads, which a company turns on: what these syncs run with, but
 * where a class is off.
 */
const withReadCompany: CompanyToolClass[] = [
  ...classesNow.classes,
  "read-company",
];

/**
 * Someone's Microsoft connection whose grant holds `scopes`, run by the
 * sample CRM's connector.
 */
const connected = async (scopes: readonly string[]) => {
  const person = someone();
  const id = connectionIdSchema.parse(
    await connectAccount(
      providers,
      person,
      { ...ownAccount(person), granted: grantOf([...signIn, ...scopes]) },
      { classes: ["read-own"] }
    )
  );
  await drizzle(env.DB)
    .update(connections)
    .set({ server: suiteDeals })
    .where(eq(connections.id, id));
  return { id, person };
};

type Connected = Awaited<ReturnType<typeof connected>>;

/** A trigger of the connection's person on pipeline `pipeline`'s deals, a sync. */
const dealsSync = (
  { id, person }: Connected,
  pipeline = "1"
): EventListener => ({
  type: `${suiteDeals}/pipeline.deals`,
  connection: id,
  resource: pipeline,
  owner: person.userId,
  action: "pipelines.deals.list",
});

/** A trigger of the connection's person on a deal won, a plain event. */
const dealWon = ({ id, person }: Connected): EventListener => ({
  type: `${suiteDeals}/deal.won`,
  connection: id,
  resource: null,
  owner: person.userId,
  action: "deals.list",
});

/** Core's clock telling connect who listens, with the classes on. */
const sync = async (
  listeners: EventListener[],
  classesOn: CompanyToolClass[] = withReadCompany
): Promise<void> => {
  await exports.default.syncEventSources({ listeners, classesOn });
};

/** The connection's status. */
const statusOf = async ({ id }: Connected) => {
  const row = await drizzle(env.DB)
    .select({ status: connections.status })
    .from(connections)
    .where(eq(connections.id, id))
    .get();
  return row?.status;
};

/** The connection's sources' failures in a row, in the order listened for. */
const failuresOf = async ({ id }: Connected): Promise<unknown[]> => {
  const { results } = await env.DB.prepare(
    "SELECT failures FROM event_sources WHERE connection_id = ? ORDER BY rowid"
  )
    .bind(id)
    .all<{ failures: number }>();
  return results.map(({ failures }) => failures);
};

/** The marks recorded for connecting again. */
const marks = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action === "connection.needs_reauth")
    .map(({ detail }) => detail);
};

/** How many requests reached the app, past the account's lookup. */
const appReads = (): number =>
  internet.sent.filter(
    ({ host, path }) =>
      host === sampleDealsHost && !path.startsWith("/api/v2/users/me")
  ).length;

/** A minute (or `ms`) passes. */
const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

/** Connecting `connection`'s account again, with Read company's rights too. */
const connectAgain = async ({ person }: Connected): Promise<void> => {
  await connectAccount(
    providers,
    person,
    {
      ...ownAccount(person),
      granted: grantOf([...signIn, ...readOwn, ...readCompany]),
    },
    { classes: ["read-own", "read-company"] }
  );
};

/**
 * `connection` marked for connecting again by something other than this
 * sync's reads (a refused tool call, another sync): as a mark leaves it,
 * its tokens gone.
 */
const markedElsewhere = async ({ id }: Connected): Promise<void> => {
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
    ).bind(id),
    env.DB.prepare(
      "DELETE FROM connection_tokens WHERE connection_id = ?"
    ).bind(id),
  ]);
};

/** What the audit log told of the connection's sources failing. */
const told = async (): Promise<string[]> => {
  const events = await audit.events();
  return events
    .map(({ action }) => action)
    .filter(
      (action) =>
        action === "connection.events.failed" ||
        action === "connection.events.refused"
    );
};

describe("a declared poll the vendor refuses for the connection's access", () => {
  it("marks a connection whose grant lacks the sync's rights for connecting again, once, and reads it no more", async () => {
    answering = "refused";
    const connection = await connected(readOwn);
    const listeners = [dealsSync(connection)];
    await sync(listeners);
    const read = appReads();
    later(24 * 60 * 60_000);
    await sync(listeners);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
      read,
      readAfter: appReads(),
    }).toStrictEqual({
      status: "needs_reauth",
      marks: [{ provider: "microsoft", reason: "scopes_missing" }],
      // Waiting for its connection, not failing.
      failures: [0],
      read: 1,
      readAfter: 1,
    });
  });

  it("leaves a connection whose grant holds the sync's rights active, counting the refusal", async () => {
    answering = "refused";
    const connection = await connected([...readOwn, ...readCompany]);
    await sync([dealsSync(connection)]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({ status: "active", marks: [], failures: [1] });
  });

  it("never marks a connection for a class that is off, which connecting again wouldn't give", async () => {
    answering = "refused";
    const connection = await connected(readOwn);
    // As a company has them until an admin changes them: Read company off.
    await sync([dealsSync(connection)], classesNow.classes);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({ status: "active", marks: [], failures: [1] });
  });

  it("marks a connection once for two of its sources refused in one sync", async () => {
    answering = "refused";
    const connection = await connected(readOwn);
    await sync([dealsSync(connection, "1"), dealsSync(connection, "2")]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      // The other waits for its connection, unread: neither failed.
      failures: await failuresOf(connection),
      read: appReads(),
      told: await told(),
    }).toStrictEqual({
      status: "needs_reauth",
      marks: [{ provider: "microsoft", reason: "scopes_missing" }],
      failures: [0, 0],
      read: 1,
      told: [],
    });
  });

  it("marks a connection whose grant lacks a declared event's rights as its first poll is refused", async () => {
    answering = "refused";
    const connection = await connected(readOwn);
    await sync([dealWon(connection)]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({
      status: "needs_reauth",
      marks: [{ provider: "microsoft", reason: "scopes_missing" }],
      failures: [0],
    });
  });

  it("marks a connection whose grant lacks a declared event's rights as a read after its first poll is refused", async () => {
    answering = "data";
    const connection = await connected(readOwn);
    await sync([dealWon(connection)]);
    later();
    answering = "refused";
    await sync([dealWon(connection)]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({
      status: "needs_reauth",
      marks: [{ provider: "microsoft", reason: "scopes_missing" }],
      failures: [0],
    });
  });

  it("keeps a source whose refusal marked its connection waiting as the connection does, never told as failing, and reads it once connected again", async () => {
    // A declared event's: signing in again leaves its failures as they
    // were (`signedInSources` gives only a sync's a fresh start).
    answering = "data";
    const connection = await connected(readOwn);
    const listeners = [dealWon(connection)];
    await sync(listeners);
    later();
    answering = "broken";
    for (let failed = 1; failed < failedLimit; failed += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one sync after another
      await sync(listeners);
      later(24 * 60 * 60_000);
    }
    answering = "refused";
    await sync(listeners);
    const marked = {
      status: await statusOf(connection),
      failures: await failuresOf(connection),
    };
    await connectAgain(connection);
    answering = "data";
    const before = appReads();
    later(inactiveWaitMs);
    await sync(listeners);

    expect({
      marked,
      told: await told(),
      status: await statusOf(connection),
      readAgain: appReads() - before,
    }).toStrictEqual({
      marked: { status: "needs_reauth", failures: [failedLimit - 1] },
      told: [],
      status: "active",
      readAgain: 1,
    });
  });

  it("waits, never failing, for a connection marked elsewhere while the sync reads its other source", async () => {
    answering = "data";
    const connection = await connected(readOwn);
    duringRead = async () => {
      await markedElsewhere(connection);
    };
    await sync([dealsSync(connection, "1"), dealsSync(connection, "2")]);

    expect({
      failures: await failuresOf(connection),
      read: appReads(),
      told: await told(),
    }).toStrictEqual({ failures: [0, 0], read: 1, told: [] });
  });

  it("leaves a connection connected again before a late refusal of a read sent with its old grant", async () => {
    answering = "refused";
    const connection = await connected(readOwn);
    duringRead = async () => {
      // An earlier refusal marked it, and the person connected it again.
      await markedElsewhere(connection);
      await connectAgain(connection);
    };
    await sync([dealsSync(connection)]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({ status: "active", marks: [], failures: [1] });
  });

  it("never marks a connection that signs in with an API key, for a refused read", async () => {
    answering = "refused";
    const person = someone("admin");
    const { connectionId } = await exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-deals",
      scope: "shared",
      key: "a-deals-key",
    });
    const connection = { id: connectionIdSchema.parse(connectionId), person };
    await sync([
      { ...dealsSync(connection), type: "sample-deals/pipeline.deals" },
      { ...dealWon(connection), type: "sample-deals/deal.won" },
    ]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({ status: "active", marks: [], failures: [1, 1] });
  });

  it("takes who listens with the classes on, and refuses who listens alone", async () => {
    answering = "data";
    const connection = await connected(readOwn);
    const listeners = [dealsSync(connection)];
    const refusal = await outcome(exports.default.syncEventSources(listeners));
    await sync(listeners);

    expect({
      refusal,
      failures: await failuresOf(connection),
      status: await statusOf(connection),
    }).toStrictEqual({
      refusal: "connect.invalid",
      failures: [0],
      status: "active",
    });
  });
});
