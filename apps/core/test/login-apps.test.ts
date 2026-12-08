import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { sampleLoginControlUrl } from "./sample-login-fake.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

// An app of the release that signs in with a login (`auth.login`), through
// core: connect's sample login app (its test/fixtures), against its fake
// API (test/sample-login-fake.ts). The catalog lists it, with the names
// of its fields; an admin connects it, for the company, with the fields
// typed, which core passes to connect's `connectWithKey` and keeps
// nowhere. The fields are credentials; the ways it can fail, which these
// start from: a value in core's logs, its database, the audit log, an
// answer or an error's text; a field the login doesn't declare passed on,
// or one it does missing; fields and a key together, or neither; fields
// sent to an app that takes none, or a key to a login app; a member
// connecting it, or connecting it as their own; a connector the catalog
// leaves out (one of the release that is no app of its own) reached
// anyway, through the catalog, its tools or connecting; and one an admin hid connected all the same. Connect's own
// logs are outside what these can read: connect runs as a Worker of its
// own, whose console isn't this one. Its session-login tests hold them to
// the same (SL8).

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const slow = { timeout: 90_000 };

const app = "sample-login";

/** What the app's login takes, and nothing else does. */
const password = "correct horse battery staple";

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The Worker that stands in for the internet behind connect. */
const internet = (): Fetcher => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return providers;
};

/** Each login the app was sent so far, oldest first, as its body came. */
const logins = async (): Promise<unknown[]> => {
  const answer = await internet().fetch(sampleLoginControlUrl);
  const body: unknown = await answer.json();
  return z.array(z.unknown()).parse(body);
};

/**
 * The app, its password from now on `password`: the logins it is sent
 * from now on, oldest first, as their bodies came.
 */
const vendor = async (): Promise<() => Promise<unknown[]>> => {
  await internet().fetch(sampleLoginControlUrl, {
    method: "POST",
    body: JSON.stringify({ password }),
  });
  const before = await logins();
  return async () => {
    const now = await logins();
    return now.slice(before.length);
  };
};

/** Everything in core's own database, as text. */
const coreDatabaseText = async (): Promise<string> => {
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '%_fts%'"
  ).all<{ name: string }>();
  const rows = await Promise.all(
    tables.results.map(
      async ({ name }) => await env.DB.prepare(`SELECT * FROM "${name}"`).all()
    )
  );
  return JSON.stringify(rows.map(({ results }) => results));
};

/** What `promise` failed with, as text: its code, its message and all else it carries. */
const failureOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return `${String(error)} ${JSON.stringify(error)}`;
  }
};

describe("an app that signs in with a login", () => {
  afterEach(() => {
    // The console's own methods back, for every test after.
    vi.restoreAllMocks();
  });

  it(
    "is in the catalog by the names of its fields, its tools listed, and an admin connects it for the company with the fields typed, which reach its login and appear in no answer, error, log, database row or audit event of core's",
    slow,
    async () => {
      const sentSince = await vendor();
      const spies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "info"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
        vi.spyOn(console, "debug"),
      ];
      const admin = await signedInApi(idp, "admin");
      const userName = `erp-${unique()}`;
      const { entries } = await admin.api.connections.catalog();
      const tools = await admin.api.connections.catalogTools("native", app);
      // Refused by the app: nothing of what was typed is said back.
      const refused = await failureOf(
        admin.api.connections.connectWithKey({
          source: "native",
          provider: app,
          scope: "shared",
          fields: { userName, password: `${password}!` },
          returnTo: "/connectors/native:sample-login",
        })
      );
      const connected = await admin.api.connections.connectWithKey({
        source: "native",
        provider: app,
        scope: "shared",
        fields: { userName, password },
        returnTo: "/connectors/native:sample-login",
      });
      const connectionId =
        new URL(connected.url).searchParams.get("connection") ?? "";
      const listed = await admin.api.connections.list();
      const events = await allEvents();
      expect({
        entry: entries.find(({ id }) => id === app),
        tools: tools.some(({ name }) => name === "orders.list"),
        refused: refused.includes("connection.provider_refused"),
        sent: await sentSince(),
        back: new URL(connected.url).pathname,
        connection: listed
          .filter(({ id }) => id === connectionId)
          .map(({ source, provider, scope, accountName, status }) => ({
            source,
            provider,
            scope,
            accountName,
            status,
          })),
        audited: events.some(
          ({ action, target }) =>
            action === "connection.connect" && target?.id === connectionId
        ),
      }).toStrictEqual({
        entry: {
          source: "native",
          id: app,
          name: "Sample login app",
          categories: [],
          group: "Other",
          toolCount: 7,
          logo: null,
          description: null,
          auth: "key",
          login: { fields: ["userName", "password"], account: "userName" },
          sharedOnly: true,
          offered: true,
        },
        tools: true,
        refused: true,
        sent: [
          { userName, password: `${password}!`, remember: false },
          { userName, password, remember: false },
        ],
        back: "/connectors/native:sample-login",
        connection: [
          {
            source: "native",
            provider: app,
            scope: "shared",
            accountName: userName,
            status: "active",
          },
        ],
        audited: true,
      });
      // Nowhere in core: not an answer, not an error, not its database,
      // not the audit log, not its logs.
      const everywhere = JSON.stringify([
        entries,
        refused,
        connected,
        listed,
        await coreDatabaseText(),
        events,
        spies.map((spy) => spy.mock.calls),
      ]);
      expect(everywhere).not.toContain(password);
    }
  );

  it(
    "takes the fields alone or a key alone, each field its login declares and no other, and fields only for an app that signs in with a login, refused before any reaches the app",
    slow,
    async () => {
      const sentSince = await vendor();
      const admin = await signedInApi(idp, "admin");
      const userName = `erp-${unique()}`;
      const asked = async (request: Record<string, unknown>): Promise<string> =>
        await outcome(
          // SAFETY: requests the page's types don't allow, as a client could send them.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          admin.api.connections.connectWithKey({
            source: "native",
            scope: "shared",
            returnTo: "/connectors",
            ...request,
          } as never)
        );
      const ends = await Promise.all([
        // Both, and neither.
        asked({
          provider: app,
          key: "key-0001",
          fields: { userName, password },
        }),
        asked({ provider: app }),
        // A field its login doesn't declare, and one missing.
        asked({ provider: app, fields: { userName, password, tenant: "x" } }),
        asked({ provider: app, fields: { userName } }),
        // Not text.
        asked({ provider: app, fields: { userName, password: 7 } }),
        // A key for the login app; fields for a suite and for a connector.
        asked({ provider: app, key: "key-0001" }),
        asked({ provider: "microsoft", fields: { userName, password } }),
        asked({
          source: "connector",
          provider: "linear",
          fields: { userName, password },
        }),
        // A host for an app that has no template.
        asked({
          provider: app,
          fields: { userName, password },
          hosts: { "{host}": "api.sample-login.test" },
        }),
      ]);
      expect({ ends, sent: await sentSince() }).toStrictEqual({
        ends: ends.map(() => "connection.invalid"),
        sent: [],
      });
    }
  );

  it(
    "is connected by an admin alone, and only for the company",
    slow,
    async () => {
      const sentSince = await vendor();
      const member = await signedInApi(idp, "user");
      const admin = await signedInApi(idp, "admin");
      const fields = { userName: `erp-${unique()}`, password };
      const ends = await Promise.all([
        outcome(
          member.api.connections.connectWithKey({
            source: "native",
            provider: app,
            scope: "shared",
            fields,
          })
        ),
        outcome(
          member.api.connections.connectWithKey({
            source: "native",
            provider: app,
            scope: "personal",
            fields,
          })
        ),
        outcome(
          admin.api.connections.connectWithKey({
            source: "native",
            provider: app,
            scope: "personal",
            fields,
          })
        ),
      ]);
      expect({ ends, sent: await sentSince() }).toStrictEqual({
        ends: ["role.forbidden", "connection.invalid", "connection.invalid"],
        sent: [],
      });
    }
  );

  it(
    "waits for an admin to sign in again once its access ran out, and is signed in to again in place with the fields typed",
    slow,
    async () => {
      await vendor();
      const admin = await signedInApi(idp, "admin");
      const member = await signedInApi(idp, "user");
      const fields = { userName: `erp-${unique()}`, password };
      const connected = await admin.api.connections.connectWithKey({
        source: "native",
        provider: app,
        scope: "shared",
        fields,
        returnTo: "/connectors/native:sample-login",
      });
      const connectionId =
        new URL(connected.url).searchParams.get("connection") ?? "";
      // As connect leaves it once the app refuses the login it keeps
      // (`markDead` in its tokens.ts): its session and fields gone, in the
      // write that marks it.
      const db = connectDb();
      await db.batch([
        db
          .prepare(
            "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
          )
          .bind(connectionId),
        db
          .prepare("DELETE FROM connection_tokens WHERE connection_id = ?")
          .bind(connectionId),
      ]);
      const waitingFor = async (who: typeof admin): Promise<unknown[]> => {
        const { items } = await who.api.waiting.list();
        return items.flatMap((item) =>
          item.kind === "signInAgain" && item.connection.id === connectionId
            ? [item.integration]
            : []
        );
      };
      const waits = {
        admin: await waitingFor(admin),
        member: await waitingFor(member),
      };
      const again = await admin.api.connections.connectWithKey({
        source: "native",
        provider: app,
        scope: "shared",
        fields,
        returnTo: "/connectors/native:sample-login?again=1",
      });
      const listed = await admin.api.connections.list();
      expect({
        waits,
        again: new URL(again.url).searchParams.get("connection"),
        status: listed.find(({ id }) => id === connectionId)?.status,
      }).toStrictEqual({
        waits: {
          admin: [{ source: "native", id: app, name: "Sample login app" }],
          member: [],
        },
        again: connectionId,
        status: "active",
      });
    }
  );

  it(
    "is connected at a server of the company's own with that server's address, where its login goes",
    slow,
    async () => {
      const sentSince = await vendor();
      const admin = await signedInApi(idp, "admin");
      const userName = `erp-${unique()}`;
      const { entries } = await admin.api.connections.catalog();
      const connected = await admin.api.connections.connectWithKey({
        source: "native",
        provider: "sample-login-host",
        scope: "shared",
        fields: { userName, password },
        // The fake answers the sample login app's own host, wherever it is.
        hosts: { "{host}": "api.sample-login.test" },
      });
      const connectionId =
        new URL(connected.url).searchParams.get("connection") ?? "";
      const listed = await admin.api.connections.list();
      const entry = entries.find(({ id }) => id === "sample-login-host");
      expect({
        entry: { hosts: entry?.hosts, sharedOnly: entry?.sharedOnly },
        sent: await sentSince(),
        status: listed.find(({ id }) => id === connectionId)?.status,
      }).toStrictEqual({
        entry: {
          hosts: [{ template: "{host}", under: null }],
          sharedOnly: true,
        },
        sent: [{ userName, password }],
        status: "active",
      });
    }
  );

  it("can't be connected while an admin hides it", slow, async () => {
    const admin = await signedInApi(idp, "admin");
    await admin.api.connections.setOffered("native", app, false);
    try {
      const hidden = await outcome(
        admin.api.connections.connectWithKey({
          source: "native",
          provider: app,
          scope: "shared",
          fields: { userName: `erp-${unique()}`, password },
        })
      );
      const { entries } = await admin.api.connections.catalog();
      expect({
        hidden,
        offered: entries.find(({ id }) => id === app)?.offered,
      }).toStrictEqual({ hidden: "connection.not_offered", offered: false });
    } finally {
      await admin.api.connections.setOffered("native", app, true);
    }
  });
});

describe("a connector the catalog leaves out", () => {
  it(
    "is in no catalog, has no tools to list, and is neither connected nor offered nor hidden: one of the release that is no app of its own, which runs on a suite's connections",
    slow,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const id = "sample-sync";
      const { entries } = await admin.api.connections.catalog();
      const reached = {
        tools: await outcome(admin.api.connections.catalogTools("native", id)),
        fields: await outcome(
          admin.api.connections.connectWithKey({
            source: "native",
            provider: id,
            scope: "shared",
            fields: { userName: `erp-${unique()}`, password },
          })
        ),
        key: await outcome(
          admin.api.connections.connectWithKey({
            source: "native",
            provider: id,
            scope: "shared",
            key: "sample-key-0001",
          })
        ),
        hidden: await outcome(
          admin.api.connections.setOffered("native", id, false)
        ),
      };
      expect({
        listed: entries.filter((entry) => entry.id === id),
        reached,
      }).toStrictEqual({
        listed: [],
        reached: {
          tools: "connect.catalog_entry_not_found",
          fields: "connection.invalid",
          key: "connection.invalid",
          hidden: "connection.invalid",
        },
      });
    }
  );

  it(
    "is offered again by an admin once the catalog stopped listing it, so it stays hidden for no one",
    slow,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const id = "sample-sync";
      // As an admin hid it while a release listed it.
      await env.DB.prepare(
        "INSERT INTO hidden_connectors (source, connector_id, hidden_by, hidden_at) VALUES ('native', ?, 'an-admin', 0)"
      )
        .bind(id)
        .run();
      const offered = await outcome(
        admin.api.connections.setOffered("native", id, true)
      );
      const left = await env.DB.prepare(
        "SELECT connector_id FROM hidden_connectors WHERE source = 'native' AND connector_id = ?"
      )
        .bind(id)
        .all();
      expect({ offered, left: left.results }).toStrictEqual({
        offered: "ok",
        left: [],
      });
    }
  );
});
