import { companyToolClasses } from "@grasp-os/shared/company-tool-classes";
import { connectionCallbackPath } from "@grasp-os/shared/connections";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { finishConnection, startConnection } from "../src/credentials/oauth.ts";
import {
  auditEvents,
  callAs,
  classesNow,
  clientOrigin,
  outcome,
  someone,
} from "./connect.ts";
import { sampleRegisterClientOrigin } from "./fixtures/sample-mcp-scopes-client-connector.ts";
import { sampleRegisterOrigin } from "./fixtures/sample-mcp-scopes-connector.ts";
import { sampleRegisterGraspOrigin } from "./fixtures/sample-mcp-scopes-grasp-connector.ts";
import { linearMcpFake } from "./linear-mcp-fake.ts";
import type { LinearMcpFake } from "./linear-mcp-fake.ts";
import {
  chatAgent,
  connectLinear,
  dns,
  linearItself,
  mcpInternet,
  sent,
  servers,
  startLinear,
} from "./mcp-connectors-harness.ts";
import { appClients } from "./provider-config.ts";
import { racingRead } from "./racing-db.ts";

// A built-in whose catalog entry names the scopes its server's sign-in
// asks for (`defineConnector`'s `mcp.scopes`): connect asks for exactly
// those of them the server offers (mcp/server-providers.ts `askedScopes`),
// worked out from the running release's entry on each read, never kept.
// Threat model: who could try to get a token granted a scope the entry
// doesn't list, and what none of them may achieve.
// - The vendor's server, through its metadata: offers more scopes than
//   when the entry was written, or offers more later, after the row was
//   made. Only listed scopes are asked for, however many it offers.
// - The vendor's server, through its challenge: names a dangerous scope
//   in its `WWW-Authenticate` `scope`, which a client is told to ask for
//   first. Only listed scopes are asked for, the challenge's or not.
// - The vendor's server, by offering none of the listed scopes, or no
//   scopes at all, or only the listed ones in another case: a consent
//   asking for none would let the authorization server grant what it
//   chose. No sign-in is started, and nothing is registered or written
//   before the refusal: no client at the vendor, no row, no move that
//   would drop a connection, no client an admin entered kept or shown as
//   set up. Once the server offers one, the next connection signs in.
// - The vendor's authorization server, through its token answer: lists a
//   scope the entry doesn't, in any case. The sign-in is refused and the
//   token revoked. An answer that lists none was granted what was asked
//   (RFC 6749 §5.1).
// - An entry's author: lists a scope the server doesn't offer. It isn't
//   asked for; the rest are. Odd tokens, duplicates and an empty list are
//   refused by the manifest's schema (runtime's define.test.ts).
// - A stored row: holds every scope the server offered when it was made,
//   as written by a release whose entry listed none, or listed others.
//   The list narrows whatever the row holds, so isolates of two releases
//   serving one database each ask for their own entry's list. Where a
//   row's offer holds none of the listed scopes, a sign-in reads the
//   server's offer again for itself alone, only from the sign-in the row
//   learned (issuer, endpoints, resource), and writes nothing: no row, no
//   move, no connection dropped.
// - A person or a caller: sends a scope, or tool classes, with the start
//   of a sign-in, to widen what is asked. The request is a strict object
//   with no scope, and classes narrow only a suite's consent.
// - A renewal: connect asks for no scope when it renews (RFC 6749 §6: the
//   grant stays as consented), so a renewal can't widen the grant either,
//   and a connection an older release made goes on.
// - The consent screen: shows what the authorization request asks for,
//   which is the listed, offered scopes and nothing else.
// An entry that lists no scopes asks for what its server offers, as
// before.

mcpInternet();
const audit = auditEvents();

/** The protected-resource metadata's path, at the Sample register's and Linear's. */
const metadataPath = "/.well-known/oauth-protected-resource/mcp";

interface Offer {
  /** `scopes_supported` in its protected-resource metadata; none if undefined. */
  supported?: string[];
  /** The `scope` its challenge names; none if undefined. */
  challenge?: string;
}

/**
 * `server` offering the scopes `offer` names from now on: in its
 * protected-resource metadata, and in the challenge its endpoint answers
 * a request without a token with.
 */
const offering = (server: LinearMcpFake, { supported, challenge }: Offer) => {
  if (vi.isMockFunction(server.handle)) {
    server.handle.mockRestore();
  }
  const { handle } = server;
  vi.spyOn(server, "handle").mockImplementation(async (request) => {
    const answer = await handle(request);
    if (new URL(request.url).pathname === metadataPath) {
      const { scopes_supported: _, ...metadata }: Record<string, unknown> =
        await answer.json();
      return Response.json(
        supported === undefined
          ? metadata
          : { ...metadata, scopes_supported: supported }
      );
    }
    const said = answer.headers.get("www-authenticate");
    if (said === null) {
      return answer;
    }
    const headers = new Headers(answer.headers);
    headers.set(
      "www-authenticate",
      said.replace(
        / scope="[^"]*"/u,
        challenge === undefined ? "" : ` scope="${challenge}"`
      )
    );
    return new Response(answer.body, { status: answer.status, headers });
  });
};

/** The Sample register's server at its own origin, as Linear's answers. */
const registerServer = (offer?: Offer): LinearMcpFake => {
  const server = linearMcpFake(sampleRegisterOrigin);
  if (offer !== undefined) {
    offering(server, offer);
  }
  servers.set(server.origin, async (request) => await server.handle(request));
  dns.set(new URL(server.origin).hostname, ["34.120.10.6"]);
  return server;
};

/** The `scope` parameters of the authorization request at `url`. */
const askedAt = (url: string): string[] =>
  new URL(url).searchParams.getAll("scope");

/** What starting someone's sign-in to `connector` asks for, or why it can't start. */
const asked = async (connector = "sample-register") => {
  let url: string | undefined;
  const started = await outcome(
    startLinear(connector, someone()).then((at) => {
      url = at;
    })
  );
  return url === undefined ? started : askedAt(url);
};

/** How many sign-ins `person` has under way. */
const flowsOf = async (userId: string) =>
  await env.DB.prepare(
    "SELECT count(*) AS count FROM oauth_flows WHERE user_id = ?"
  )
    .bind(userId)
    .first("count");

/** The scopes connector `id`'s row keeps of its server's sign-in; null for no row. */
const rowScopes = async (id = "sample-register") =>
  await env.DB.prepare("SELECT scopes FROM connectors WHERE id = ?")
    .bind(id)
    .first("scopes");

/**
 * `server`'s token endpoint answering a code's redemption with `scope` in
 * place of the one it grants, or with none where it is undefined.
 */
const grantingInAnswer = (server: LinearMcpFake, scope?: unknown) => {
  const { handle: own } = server;
  const spy = vi.spyOn(server, "handle");
  // On top of what `offering` made it answer, if anything.
  const handle = spy.getMockImplementation() ?? own;
  spy.mockImplementation(async (request) => {
    const form = await request.clone().text();
    const answer = await handle(request);
    if (
      new URL(request.url).pathname !== "/token" ||
      new URLSearchParams(form).get("grant_type") !== "authorization_code" ||
      !answer.ok
    ) {
      return answer;
    }
    const { scope: _, ...tokens }: Record<string, unknown> =
      await answer.json();
    return Response.json(scope === undefined ? tokens : { ...tokens, scope });
  });
};

/** Signs `person` in to `connector` at `server`: the connection, or why it was refused. */
const signIn = async (
  server: LinearMcpFake,
  person = someone(),
  connector = "sample-register"
): Promise<{ connectionId?: string; refused?: string }> => {
  const { code, state, iss } = server.consent(
    await startLinear(connector, person)
  );
  let connectionId: string | undefined;
  const refused = await outcome(
    exports.default
      .finishConnection({ ...classesNow, person, state, code, iss })
      .then(({ connectionId: made }) => {
        connectionId = made;
      })
  );
  return refused === "ok" ? { connectionId } : { refused };
};

/** What connect keeps of `person`'s connections and their tokens. */
const keptFor = async (userId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT c.status, (SELECT count(*) FROM connection_tokens t WHERE t.connection_id = c.id) AS tokens FROM connections c WHERE c.owner_user_id = ?"
  )
    .bind(userId)
    .all();
  return results;
};

/**
 * Everything connect keeps of connection `id` and its connector `server`:
 * what a refused sign-in must leave as it is.
 */
const storedOf = async (id: string, server: string) => {
  const rows = async (query: string) => {
    const { results } = await env.DB.prepare(query).bind(id).all();
    return results;
  };
  return {
    connection: await rows("SELECT * FROM connections WHERE id = ?1"),
    tokens: await rows(
      "SELECT * FROM connection_tokens WHERE connection_id = ?1"
    ),
    choices: await rows(
      "SELECT * FROM connection_tool_choices WHERE connection_id = ?1 ORDER BY tool"
    ),
    held: await rows(
      "SELECT * FROM pending_actions WHERE connection_id = ?1 ORDER BY id"
    ),
    connector: await env.DB.prepare("SELECT * FROM connectors WHERE id = ?")
      .bind(server)
      .first(),
  };
};

/** `person`'s connection at `connectionId`, with a read allowed and a write held. */
const withHeldWrite = async (
  person: ReturnType<typeof someone>,
  connectionId: string
): Promise<void> => {
  await callAs(chatAgent(person), {
    connectionId,
    action: "list_issues",
    input: {},
  });
  await callAs(chatAgent(person), {
    connectionId,
    action: "save_issue",
    input: { title: `Held ${crypto.randomUUID()}`, team: "Engineering" },
  });
};

/** How the catalog shows connector `id`: its sign-in's host, and its company client. */
const shownInCatalog = async (id: string) => {
  const { entries } = await exports.default.catalog();
  const entry = entries.find((each) => each.id === id);
  return {
    signInHost: entry?.signInHost,
    companyClient: entry?.companyClient,
  };
};

/** The actions of the events connect recorded of connector `id`. */
const connectorEvents = async (id: string) => {
  const events = await audit.events();
  return events
    .filter(({ target }) => target?.type === "connector" && target.id === id)
    .map(({ action }) => action);
};

/** `person`'s start of a connection of their own to Sample register. */
const personalStart = (person: ReturnType<typeof someone>) =>
  ({
    person,
    provider: "sample-register",
    scope: "personal",
    origin: clientOrigin,
    returnTo: "/connectors",
  }) as const;

/**
 * Connect's environment where `race` runs just after a connect act finds
 * Sample register's row holding its server, before the act reads it again.
 */
const racingTheRow = (race: () => Promise<unknown>): Env => ({
  ...env,
  DB: racingRead(/^select .* from "connectors"/iu, race, { skip: 1 }),
});

/** As `racingTheRow`, another release's isolate writing an offer of none of the list. */
const rewritingTheRow = () =>
  racingTheRow(
    async () =>
      await env.DB.prepare(
        "UPDATE connectors SET scopes = 'write admin' WHERE id = 'sample-register'"
      ).run()
  );

describe("a built-in whose entry names the scopes its sign-in asks for", () => {
  it.each([
    {
      offer: {
        supported: ["read", "write", "projects:read"],
        challenge: "read write projects:read",
      },
      asks: ["read projects:read"],
      row: "read write projects:read",
    },
    {
      offer: { supported: ["read", "write"], challenge: "read write" },
      asks: ["read"],
      row: "read write",
    },
    {
      offer: {
        supported: ["read", "write"],
        challenge: "read secrets:read write admin",
      },
      asks: ["read"],
      row: "read secrets:read write admin",
    },
    {
      offer: {
        supported: ["read", "write", "secrets:read", "projects:read", "admin"],
      },
      asks: ["read projects:read"],
      row: "read write secrets:read projects:read admin",
    },
  ])(
    "asks for exactly the listed scopes its server offers, never another it names in its challenge or metadata: $row",
    async ({ offer, asks, row }) => {
      registerServer(offer);

      expect({ asked: await asked(), row: await rowScopes() }).toStrictEqual({
        asked: asks,
        row,
      });
    }
  );

  it("refuses a first connection where its server offers none of the listed scopes, names none, or names them in another case, registering and writing nothing, and signs in once the server offers one", async () => {
    const server = registerServer({
      supported: ["write", "admin"],
      challenge: "write admin",
    });
    const anna = someone();
    const unlisted = await outcome(startLinear("sample-register", anna));
    offering(server, {});
    const unnamed = await outcome(startLinear("sample-register", anna));
    offering(server, { supported: ["READ"], challenge: "READ Projects:Read" });
    const otherCase = await outcome(startLinear("sample-register", anna));
    const refusedRow = await rowScopes();
    const refusedRequests = sent.map(({ url }) => new URL(url).pathname);
    offering(server, { supported: ["read", "write"], challenge: "read write" });
    const ben = someone();
    const connected = await signIn(server, ben);

    expect({
      refused: [unlisted, unnamed, otherCase],
      flows: await flowsOf(anna.userId),
      refusedRow,
      registered: refusedRequests.filter((path) =>
        ["/register", "/authorize", "/token"].includes(path)
      ),
      connected: connected.refused ?? "ok",
      registrations: server.registrations.length,
      row: await rowScopes(),
      ben: await keptFor(ben.userId),
    }).toStrictEqual({
      refused: [
        "connection.sign_in_unsupported",
        "connection.sign_in_unsupported",
        "connection.sign_in_unsupported",
      ],
      flows: 0,
      refusedRow: null,
      registered: [],
      connected: "ok",
      registrations: 1,
      row: "read write",
      ben: [{ status: "active", tokens: 1 }],
    });
  });

  it("offers none where its server's challenge names an empty scope, whatever its metadata lists", async () => {
    registerServer({ supported: ["read", "write"], challenge: "" });
    const anna = someone();

    expect({
      refused: await outcome(startLinear("sample-register", anna)),
      flows: await flowsOf(anna.userId),
      row: await rowScopes(),
    }).toStrictEqual({
      refused: "connection.sign_in_unsupported",
      flows: 0,
      row: null,
    });
  });

  it("never asks for a scope its server comes to offer after its row is made", async () => {
    const server = registerServer();
    const before = await asked();
    offering(server, {
      supported: ["read", "write", "secrets:read", "projects:read"],
      challenge: "read write secrets:read projects:read",
    });

    expect({
      before,
      after: await asked(),
      row: await rowScopes(),
    }).toStrictEqual({ before: ["read"], after: ["read"], row: "read write" });
  });

  it("asks for its own list whatever scopes a row written by another release keeps", async () => {
    registerServer();
    await asked();
    // As a release whose entry listed none, or other scopes, wrote it.
    await env.DB.prepare(
      "UPDATE connectors SET scopes = 'admin secrets:read projects:read write read' WHERE id = 'sample-register'"
    ).run();

    await expect(asked()).resolves.toStrictEqual(["read projects:read"]);
  });

  it.each([
    { recorded: null, by: "a release without a list, its server naming none" },
    {
      recorded: "write admin",
      by: "its server offering none of the list then",
    },
  ])(
    "asks its server again, for one sign-in alone, where its row's recorded offer holds none of the listed scopes ($by), and changes nothing",
    async ({ recorded }) => {
      const server = registerServer();
      const anna = someone();
      const { connectionId = "" } = await signIn(server, anna);
      await withHeldWrite(anna, connectionId);
      await env.DB.prepare(
        "UPDATE connectors SET scopes = ? WHERE id = 'sample-register'"
      )
        .bind(recorded)
        .run();
      const before = await storedOf(connectionId, "sample-register");
      const shownBefore = await shownInCatalog("sample-register");
      const eventsBefore = await connectorEvents("sample-register");
      const ben = someone();
      const started = new URL(await startLinear("sample-register", ben));
      const benConnected = await exports.default.finishConnection({
        ...classesNow,
        person: ben,
        ...server.consent(started.href),
      });
      const after = await storedOf(connectionId, "sample-register");
      const annaCalls = await outcome(
        callAs(chatAgent(anna), {
          connectionId,
          action: "list_issues",
          input: {},
        })
      );

      expect({
        heldBefore: before.held.length,
        asked: askedAt(started.href),
        ben: await keptFor(ben.userId),
        benGranted: await env.DB.prepare(
          "SELECT granted_scopes FROM connection_tokens WHERE connection_id = ?"
        )
          .bind(benConnected.connectionId)
          .first("granted_scopes"),
        unchanged: after,
        annaCalls,
        row: await rowScopes(),
        shown: await shownInCatalog("sample-register"),
        events: await connectorEvents("sample-register"),
      }).toStrictEqual({
        heldBefore: 1,
        asked: ["read"],
        ben: [{ status: "active", tokens: 1 }],
        benGranted: "read",
        unchanged: before,
        annaCalls: "ok",
        row: recorded,
        shown: shownBefore,
        events: eventsBefore,
      });
    }
  );

  it.each([
    { why: "its server still offers none of them", stale: undefined },
    {
      why: "its server's issuer is no longer the row's",
      stale: {
        column: "issuer",
        value: "https://auth.sample-register-old.test",
      },
    },
    {
      why: "its server's authorization endpoint is no longer the row's",
      stale: {
        column: "authorization_endpoint",
        value: `${sampleRegisterOrigin}/old/authorize`,
      },
    },
    {
      why: "its server's token endpoint is no longer the row's",
      stale: {
        column: "token_endpoint",
        value: `${sampleRegisterOrigin}/old/token`,
      },
    },
    {
      why: "its server's resource is no longer the row's",
      stale: { column: "resource", value: `${sampleRegisterOrigin}/old/mcp` },
    },
  ])(
    "refuses a sign-in, changing nothing, where its row's recorded offer holds none of the listed scopes and $why",
    async ({ stale }) => {
      const server = registerServer();
      const anna = someone();
      const { connectionId = "" } = await signIn(server, anna);
      await withHeldWrite(anna, connectionId);
      await env.DB.prepare(
        "UPDATE connectors SET scopes = NULL WHERE id = 'sample-register'"
      ).run();
      if (stale === undefined) {
        offering(server, {
          supported: ["write", "admin"],
          challenge: "write admin",
        });
      } else {
        // As learned from a sign-in the server no longer names.
        await env.DB.prepare(
          `UPDATE connectors SET ${stale.column} = ? WHERE id = 'sample-register'`
        )
          .bind(stale.value)
          .run();
      }
      const before = await storedOf(connectionId, "sample-register");
      const shownBefore = await shownInCatalog("sample-register");
      const eventsBefore = await connectorEvents("sample-register");
      const ben = someone();

      expect({
        refused: await outcome(startLinear("sample-register", ben)),
        flows: await flowsOf(ben.userId),
        unchanged: await storedOf(connectionId, "sample-register"),
        shown: await shownInCatalog("sample-register"),
        events: await connectorEvents("sample-register"),
      }).toStrictEqual({
        refused: "connection.sign_in_unsupported",
        flows: 0,
        unchanged: before,
        shown: shownBefore,
        events: eventsBefore,
      });
    }
  );

  it("lets two people connect at once where its row's recorded offer holds none of the listed scopes, each flow standing", async () => {
    registerServer();
    await asked();
    await env.DB.prepare(
      "UPDATE connectors SET scopes = NULL WHERE id = 'sample-register'"
    ).run();
    const [anna, ben] = [someone(), someone()];
    let bens: string | undefined;
    // Ben's whole start runs as Anna's reads the row after finding it
    // holding the server, before her flow is written.
    const racing = racingTheRow(async () => {
      const started = await exports.default.startConnection(personalStart(ben));
      bens = started.url;
    });
    const { url: annas } = await startConnection(racing, personalStart(anna));

    expect({
      asked: [askedAt(annas), askedAt(bens ?? "https://x.test/")],
      flows: [await flowsOf(anna.userId), await flowsOf(ben.userId)],
      row: await rowScopes(),
    }).toStrictEqual({
      asked: [["read"], ["read"]],
      flows: [1, 1],
      row: null,
    });
  });

  it("asks its server again where another release's isolate rewrites its row with an offer of none of the listed scopes as someone connects, leaving the row as rewritten, and refuses where its server then offers none", async () => {
    const server = registerServer();
    await asked();
    const anna = someone();
    // Just after this connect act found the row holding the server, as
    // a release whose entry listed none writes it where its server
    // offered none of this release's list.
    const start = personalStart(anna);
    const { url } = await startConnection(rewritingTheRow(), start);
    offering(server, {
      supported: ["write", "admin"],
      challenge: "write admin",
    });
    await env.DB.prepare(
      "UPDATE connectors SET scopes = 'read write' WHERE id = 'sample-register'"
    ).run();
    const refused = await outcome(startConnection(rewritingTheRow(), start));

    expect({
      asked: askedAt(url),
      refused,
      flows: await flowsOf(anna.userId),
      row: await rowScopes(),
    }).toStrictEqual({
      asked: ["read"],
      refused: "connection.sign_in_unsupported",
      flows: 1,
      row: "write admin",
    });
  });

  it("renews and disconnects a connection where its row's recorded offer holds none of the listed scopes, asking its server nothing", async () => {
    const server = registerServer();
    const anna = someone();
    const { connectionId = "" } = await signIn(server, anna);
    await env.DB.prepare(
      "UPDATE connectors SET scopes = NULL WHERE id = 'sample-register'"
    ).run();
    await env.DB.prepare(
      "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
    )
      .bind(connectionId)
      .run();
    const before = sent.length;
    const read = await outcome(
      callAs(chatAgent(anna), {
        connectionId,
        action: "list_issues",
        input: {},
      })
    );
    const disconnected = await exports.default.disconnect({
      person: anna,
      connectionId,
    });
    const after = sent.slice(before);
    const paths = after.map(({ url }) => new URL(url).pathname);

    expect({
      read,
      // Renewal and revocation share the fake's one endpoint.
      renewed: after.filter(
        ({ body }) =>
          new URLSearchParams(body).get("grant_type") === "refresh_token"
      ).length,
      disconnected,
      discovered: paths.filter((path) => path.startsWith("/.well-known/")),
      revoked: [...server.tokens.values()].every(({ revoked }) => revoked),
      row: await rowScopes(),
    }).toStrictEqual({
      read: "ok",
      renewed: 1,
      disconnected: { revoked: true },
      discovered: [],
      revoked: true,
      row: null,
    });
  });

  it("leaves a connection to be connected again as it was when its new answer lists a scope outside the list, and revokes the new token", async () => {
    const server = registerServer();
    const anna = someone();
    const { connectionId = "" } = await signIn(server, anna);
    await env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
    )
      .bind(connectionId)
      .run();
    const before = await storedOf(connectionId, "sample-register");
    grantingInAnswer(server, "read admin");
    const again = await signIn(server, anna);

    expect({
      again,
      unchanged: await storedOf(connectionId, "sample-register"),
      revoked: [...server.tokens.values()].map(({ revoked }) => revoked),
    }).toStrictEqual({
      again: { refused: "connection.scopes_refused" },
      unchanged: before,
      revoked: [false, true],
    });
  });

  it("takes no scope from whoever starts the sign-in", async () => {
    registerServer({
      supported: ["read", "write", "secrets:read"],
      challenge: "read write secrets:read",
    });
    const person = someone("admin");
    const start = {
      person,
      provider: "sample-register",
      scope: "shared",
      origin: clientOrigin,
      returnTo: "/connectors",
    } as const;
    // Not a literal at the call, so its type takes the scope it adds.
    const widened = { ...start, scopes: ["secrets:read"] };
    const withScope = await outcome(exports.default.startConnection(widened));
    const withClasses = await exports.default.startConnection({
      ...start,
      classes: [...companyToolClasses],
    });

    expect({ withScope, withClasses: askedAt(withClasses.url) }).toStrictEqual({
      withScope: "connection.invalid",
      withClasses: ["read"],
    });
  });

  it.each([
    { answered: "read secrets:read", outcome: "connection.scopes_refused" },
    { answered: "READ", outcome: "connection.scopes_refused" },
    { answered: "read", outcome: "ok" },
    { answered: undefined, outcome: "ok" },
    // Present, but not a list RFC 6749 §3.3 allows.
    { answered: "", outcome: "connection.scopes_refused" },
    { answered: "read ", outcome: "connection.scopes_refused" },
    { answered: " read", outcome: "connection.scopes_refused" },
    { answered: "read  projects:read", outcome: "connection.scopes_refused" },
    { answered: ["read"], outcome: "connection.scopes_refused" },
    { answered: null, outcome: "connection.scopes_refused" },
  ])(
    "keeps a token whose answer lists only listed scopes, or none, and refuses and revokes one listing another or none readable: $answered",
    async ({ answered, outcome: expected }) => {
      const server = registerServer();
      grantingInAnswer(server, answered);
      const person = someone();
      const { refused } = await signIn(server, person);
      const kept = await keptFor(person.userId);

      expect({
        outcome: refused ?? "ok",
        kept,
        revoked: [...server.tokens.values()].map((token) => token.revoked),
      }).toStrictEqual({
        outcome: expected,
        kept: expected === "ok" ? [{ status: "active", tokens: 1 }] : [],
        revoked: [expected !== "ok"],
      });
    }
  );

  it("is granted the listed scope, and renews its token without asking for any", async () => {
    const server = registerServer();
    const anna = someone();
    const connectionId = await connectLinear(
      "sample-register",
      anna,
      "personal",
      server
    );
    const granted = await env.DB.prepare(
      "SELECT granted_scopes FROM connection_tokens WHERE connection_id = ?"
    )
      .bind(connectionId)
      .first("granted_scopes");
    await env.DB.prepare(
      "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
    )
      .bind(connectionId)
      .run();
    const before = sent.length;

    const read = await outcome(
      callAs(chatAgent(anna), {
        connectionId,
        action: "list_issues",
        input: {},
      })
    );
    const renewals = sent
      .slice(before)
      .filter(({ url }) => url === `${sampleRegisterOrigin}/token`)
      .map(({ body }) => new URLSearchParams(body))
      .map((form) => ({
        grant: form.get("grant_type"),
        scope: form.get("scope"),
        resource: form.get("resource"),
      }));

    expect({
      granted,
      read,
      renewals,
      issued: [
        ...new Set([...server.tokens.values()].map(({ scope }) => scope)),
      ],
    }).toStrictEqual({
      granted: "read",
      read: "ok",
      renewals: [
        {
          grant: "refresh_token",
          scope: null,
          resource: `${sampleRegisterOrigin}/mcp`,
        },
      ],
      issued: ["read"],
    });
  });
});

/** A client registered at a vendor's server, for `redirect`. */
const registration = (
  client: { id: string; secret: string },
  redirect: string
) => ({
  clientId: client.id,
  clientSecret: client.secret,
  clientName: "Grasp",
  redirectUris: [redirect],
  grantTypes: ["authorization_code", "refresh_token"],
  responseTypes: ["code"],
  tokenEndpointAuthMethod: "client_secret_basic" as const,
  applicationType: "web",
});

/** A vendor's server at `origin`, offering `offer`. */
const vendorServer = (origin: string, offer: Offer): LinearMcpFake => {
  const server = linearMcpFake(origin);
  offering(server, offer);
  servers.set(server.origin, async (request) => await server.handle(request));
  dns.set(new URL(server.origin).hostname, ["34.120.10.7"]);
  return server;
};

describe("a built-in that names its sign-in's scopes and takes the company's client", () => {
  it("keeps no client an admin entered where its server offers none of the listed scopes, signs in with one once it does, and refuses another entered later without changing anything", async () => {
    const id = "sample-register-client";
    const server = vendorServer(sampleRegisterClientOrigin, {
      supported: ["write"],
      challenge: "write",
    });
    const redirect = `${clientOrigin}${connectionCallbackPath}`;
    const first = { id: "acme-register", secret: "acme-register-secret" };
    const second = { id: "acme-register-2", secret: "acme-register-secret-2" };
    server.registrations.push(
      registration(first, redirect),
      registration(second, redirect)
    );
    const admin = someone("admin");
    const startWith = async (client: typeof first) =>
      await exports.default.startConnection({
        person: admin,
        provider: id,
        scope: "shared",
        origin: clientOrigin,
        returnTo: "/connectors",
        client,
      });
    const refusedFirst = await outcome(startWith(first));
    const shownAfterRefusal = await shownInCatalog(id);
    const eventsAfterRefusal = await connectorEvents(id);
    const rowAfterRefusal = await rowScopes(id);
    offering(server, { supported: ["read", "write"], challenge: "read write" });
    const { url } = await startWith(first);
    const { code, state, iss } = server.consent(url);
    const { connectionId } = await exports.default.finishConnection({
      ...classesNow,
      person: admin,
      state,
      code,
      iss,
    });
    await withHeldWrite(admin, connectionId);
    const before = await storedOf(connectionId, id);
    offering(server, { supported: ["write"], challenge: "write" });
    const refusedSecond = await outcome(startWith(second));

    expect({
      heldBefore: before.held.length,
      refusedFirst,
      shownAfterRefusal,
      eventsAfterRefusal,
      rowAfterRefusal,
      asked: askedAt(url),
      refusedSecond,
      unchanged: await storedOf(connectionId, id),
      shown: await shownInCatalog(id),
    }).toStrictEqual({
      heldBefore: 1,
      refusedFirst: "connection.sign_in_unsupported",
      shownAfterRefusal: { signInHost: undefined, companyClient: "needed" },
      eventsAfterRefusal: [],
      rowAfterRefusal: null,
      asked: ["read"],
      refusedSecond: "connection.sign_in_unsupported",
      unchanged: before,
      shown: {
        signInHost: new URL(sampleRegisterClientOrigin).host,
        companyClient: "entered",
      },
    });
  });

  it("asks its server again where its row's recorded offer holds none of the listed scopes, keeping the client entered and every connection", async () => {
    const id = "sample-register-client";
    const server = vendorServer(sampleRegisterClientOrigin, {
      supported: ["read", "write"],
      challenge: "read write",
    });
    const client = { id: "acme-register", secret: "acme-register-secret" };
    server.registrations.push(
      registration(client, `${clientOrigin}${connectionCallbackPath}`)
    );
    const admin = someone("admin");
    const { url: first } = await exports.default.startConnection({
      person: admin,
      provider: id,
      // Its own: an earlier case keeps the company's connection there.
      scope: "personal",
      origin: clientOrigin,
      returnTo: "/connectors",
      client,
    });
    const { connectionId } = await exports.default.finishConnection({
      ...classesNow,
      person: admin,
      ...server.consent(first),
    });
    await withHeldWrite(admin, connectionId);
    await env.DB.prepare("UPDATE connectors SET scopes = 'write' WHERE id = ?")
      .bind(id)
      .run();
    const before = await storedOf(connectionId, id);
    const shownBefore = await shownInCatalog(id);
    const member = someone();
    const { url } = await exports.default.startConnection({
      person: member,
      provider: id,
      scope: "personal",
      origin: clientOrigin,
      returnTo: "/connectors",
    });

    expect({
      asked: askedAt(url),
      client: new URL(url).searchParams.get("client_id"),
      unchanged: await storedOf(connectionId, id),
      shownBefore,
      shown: await shownInCatalog(id),
    }).toStrictEqual({
      asked: ["read"],
      client: client.id,
      unchanged: before,
      shownBefore: {
        signInHost: new URL(sampleRegisterClientOrigin).host,
        companyClient: "entered",
      },
      shown: shownBefore,
    });
  });
});

/** Grasp's app at Sample register with Grasp's app, and the stage's relay. */
const graspApp = { id: "grasp-sample-register", secret: "register-secret" };
const relayOrigin = "https://auth.joingrasp.app";

/** Connect's environment with `app` as Grasp's app at that vendor. */
const withGraspApp = (app: { id: string; secret: string }): Env => ({
  ...env,
  APP_OAUTH_CLIENTS: JSON.stringify({
    ...appClients,
    "connector:sample-register-grasp": app,
  }),
});

/** Starts `person`'s sign-in to Sample register with Grasp's app, through the relay. */
const startGrasp = async (at: Env, person: ReturnType<typeof someone>) =>
  await startConnection(at, {
    person,
    provider: "sample-register-grasp",
    scope: "personal",
    origin: "https://acme.joingrasp.app",
    callbackOrigin: relayOrigin,
    returnTo: "/connectors",
  });

/** Sample register with Grasp's app's server, knowing `apps`, offering `offer`. */
const graspServer = (
  offer: Offer,
  ...apps: { id: string; secret: string }[]
): LinearMcpFake => {
  const server = vendorServer(sampleRegisterGraspOrigin, offer);
  for (const app of apps) {
    server.registrations.push(
      registration(app, `${relayOrigin}/callback/connections`)
    );
  }
  return server;
};

describe("a built-in that names its sign-in's scopes and signs in with Grasp's app", () => {
  it("asks for the listed scope with Grasp's app, through the relay, and is granted it", async () => {
    const at = withGraspApp(graspApp);
    const server = graspServer(
      {
        supported: ["read", "write", "secrets:read"],
        challenge: "read write secrets:read",
      },
      graspApp
    );
    const person = someone();
    const { url } = await startGrasp(at, person);
    const { connectionId } = await finishConnection(at, {
      ...classesNow,
      person,
      ...server.consent(url),
    });

    expect({
      asked: askedAt(url),
      client: new URL(url).searchParams.get("client_id"),
      granted: await env.DB.prepare(
        "SELECT granted_scopes FROM connection_tokens WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first("granted_scopes"),
    }).toStrictEqual({ asked: ["read"], client: graspApp.id, granted: "read" });
  });

  it("writes no row where its server offers none of the listed scopes, and refuses Grasp's app replaced there without changing the row or its connections", async () => {
    const id = "sample-register-grasp";
    const at = withGraspApp(graspApp);
    const another = { id: "grasp-sample-register-2", secret: "register-2" };
    const server = graspServer(
      { supported: ["write"], challenge: "write" },
      graspApp,
      another
    );
    const first = someone();
    const shownBefore = await shownInCatalog(id);
    const refusedFirst = await outcome(startGrasp(at, first));
    const rowAfterRefusal = await rowScopes(id);
    const shownAfterRefusal = await shownInCatalog(id);
    offering(server, { supported: ["read", "write"], challenge: "read write" });
    const { url } = await startGrasp(at, first);
    const { connectionId } = await finishConnection(at, {
      ...classesNow,
      person: first,
      ...server.consent(url),
    });
    const before = await storedOf(connectionId, id);
    offering(server, { supported: ["write"], challenge: "write" });
    const replaced = await outcome(
      startGrasp(withGraspApp(another), someone())
    );

    expect({
      refusedFirst,
      rowAfterRefusal,
      shownAfterRefusal,
      replaced,
      unchanged: await storedOf(connectionId, id),
    }).toStrictEqual({
      refusedFirst: "connection.sign_in_unsupported",
      rowAfterRefusal: null,
      shownAfterRefusal: shownBefore,
      replaced: "connection.sign_in_unsupported",
      unchanged: before,
    });
  });

  it("asks its server again where its row's recorded offer holds none of the listed scopes, signing in with Grasp's app and changing nothing", async () => {
    const id = "sample-register-grasp";
    const at = withGraspApp(graspApp);
    const server = graspServer(
      { supported: ["read", "write"], challenge: "read write" },
      graspApp
    );
    const first = someone();
    const { url: firstUrl } = await startGrasp(at, first);
    const { connectionId } = await finishConnection(at, {
      ...classesNow,
      person: first,
      ...server.consent(firstUrl),
    });
    await env.DB.prepare("UPDATE connectors SET scopes = NULL WHERE id = ?")
      .bind(id)
      .run();
    const before = await storedOf(connectionId, id);
    const second = someone();
    const { url } = await startGrasp(at, second);
    await finishConnection(at, {
      ...classesNow,
      person: second,
      ...server.consent(url),
    });

    expect({
      asked: askedAt(url),
      second: await keptFor(second.userId),
      unchanged: await storedOf(connectionId, id),
    }).toStrictEqual({
      asked: ["read"],
      second: [{ status: "active", tokens: 1 }],
      unchanged: before,
    });
  });
});

describe("a built-in whose entry names no scopes", () => {
  it("asks for every scope its server offers, its challenge's first, as before", async () => {
    offering(linearItself, {
      supported: ["read", "write", "secrets:read"],
      challenge: "read write secrets:read",
    });

    await expect(asked("linear")).resolves.toStrictEqual([
      "read write secrets:read",
    ]);
  });

  it.each(["read write secrets:read admin", "read ", ["read"]])(
    "keeps a token whose answer lists more scopes than it asked for, or none readable, as before: %j",
    async (answered) => {
      grantingInAnswer(linearItself, answered);
      const person = someone();
      const { refused } = await signIn(linearItself, person, "linear");

      expect({
        outcome: refused ?? "ok",
        kept: await keptFor(person.userId),
      }).toStrictEqual({
        outcome: "ok",
        kept: [{ status: "active", tokens: 1 }],
      });
    }
  );
});
