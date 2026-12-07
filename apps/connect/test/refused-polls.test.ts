import type { CompanyToolClass, EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { connections } from "../src/db/schema.ts";
import { pollIntervalMs } from "../src/events.ts";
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
// action is weighed by (tokens.ts `markIfGrantLacks`), with the classes
// core says are on. `sample-suite-deals` is the sample CRM's connector run
// on Microsoft's connections (test/global-setup.ts), whose rights are
// asked for by class: its reads are Read company's. The ways it can go
// wrong first: marking a connection whose grant holds the rights, which
// connecting again can't help; marking for a class that is off, which
// would ask again on every poll; marking a provider not asked by class
// for a read; marking twice, or recording twice, for two refused sources;
// a refusal not counted as the source's failure; and a marked
// connection's sources read on.

const providers = fakeProviders();

/** Whether the app refuses the connection's access; otherwise it answers. */
let refusing = true;

const internet = fakeInternet((_request, url) => {
  if (url.hostname !== sampleDealsHost) {
    return new Response("Taken");
  }
  // Each key is another account's: each test connects its own.
  if (url.pathname === "/api/v2/users/me") {
    return Response.json({ data: { id: `account-${crypto.randomUUID()}` } });
  }
  if (refusing) {
    return Response.json(
      { success: false, error: "Forbidden" },
      { status: 403 }
    );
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

describe("a declared poll the vendor refuses for the connection's access", () => {
  it("marks a connection whose grant lacks the sync's rights for connecting again, once, and reads it no more", async () => {
    refusing = true;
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
      failures: [1],
      read: 1,
      readAfter: 1,
    });
  });

  it("leaves a connection whose grant holds the sync's rights active, counting the refusal", async () => {
    refusing = true;
    const connection = await connected([...readOwn, ...readCompany]);
    await sync([dealsSync(connection)]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({ status: "active", marks: [], failures: [1] });
  });

  it("never marks a connection for a class that is off, which connecting again wouldn't give", async () => {
    refusing = true;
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
    refusing = true;
    const connection = await connected(readOwn);
    await sync([dealsSync(connection, "1"), dealsSync(connection, "2")]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
    }).toStrictEqual({
      status: "needs_reauth",
      marks: [{ provider: "microsoft", reason: "scopes_missing" }],
    });
  });

  it("marks a connection whose grant lacks a declared event's rights as its first poll is refused", async () => {
    refusing = true;
    const connection = await connected(readOwn);
    await sync([dealWon(connection)]);

    expect({
      status: await statusOf(connection),
      marks: await marks(),
      failures: await failuresOf(connection),
    }).toStrictEqual({
      status: "needs_reauth",
      marks: [{ provider: "microsoft", reason: "scopes_missing" }],
      failures: [1],
    });
  });

  it("never marks a connection to a provider that doesn't ask for rights by class, for a refused read", async () => {
    refusing = true;
    const person = someone("admin");
    const { connectionId } = await exports.default.connectWithKey({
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
    refusing = false;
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
