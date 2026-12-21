import { companyToolClasses } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { callAs, clientOrigin, outcome, someone } from "./connect.ts";
import { sampleRegisterOrigin } from "./fixtures/sample-mcp-scopes-connector.ts";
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

// A built-in whose catalog entry names the scopes its server's sign-in
// asks for (`defineConnector`'s `mcp.scopes`): connect asks for exactly
// those of them the server offers (connector-providers.ts `askedScopes`),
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
//   scopes at all: a consent asking for none would let the authorization
//   server grant what it chose. No sign-in is started.
// - An entry's author: lists a scope the server doesn't offer. It isn't
//   asked for; the rest are. Odd tokens, duplicates and an empty list are
//   refused by the manifest's schema (runtime's define.test.ts).
// - A stored row: holds every scope the server offered when it was made,
//   as written by a release whose entry listed none, or listed others.
//   The list narrows whatever the row holds, so isolates of two releases
//   serving one database each ask for their own entry's list.
// - A person or a caller: sends a scope, or tool classes, with the start
//   of a sign-in, to widen what is asked. The request is a strict object
//   with no scope, and classes narrow only a suite's consent.
// - A renewal: connect asks for no scope when it renews (RFC 6749 §6: the
//   grant stays as consented), so a renewal can't widen the grant either.
// - The consent screen: shows what the authorization request asks for,
//   which is the listed, offered scopes and nothing else.
// An entry that lists no scopes asks for what its server offers, as
// before.

mcpInternet();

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

/** The scopes the Sample register's row keeps of its server's sign-in. */
const rowScopes = async () =>
  await env.DB.prepare(
    "SELECT scopes FROM connectors WHERE id = 'sample-register'"
  ).first("scopes");

describe("a built-in whose entry names the scopes its sign-in asks for", () => {
  it("asks for exactly the listed scopes when its server offers them all, and for the offered ones when it offers some", async () => {
    const server = registerServer({
      supported: ["read", "write", "projects:read"],
      challenge: "read write projects:read",
    });
    const all = await asked();
    // A server whose row is made where it offers only some of them.
    await env.DB.prepare("DELETE FROM connectors").run();
    offering(server, { supported: ["read", "write"], challenge: "read write" });
    const some = await asked();

    expect({ all, some, row: await rowScopes() }).toStrictEqual({
      all: ["read projects:read"],
      some: ["read"],
      row: "read write",
    });
  });

  it("never asks for a scope its server's challenge names that the entry doesn't list", async () => {
    registerServer({
      supported: ["read", "write"],
      challenge: "read secrets:read write admin",
    });

    expect({ asked: await asked(), row: await rowScopes() }).toStrictEqual({
      asked: ["read"],
      row: "read secrets:read write admin",
    });
  });

  it("never asks for a scope its server's metadata comes to offer, before or after its row is made", async () => {
    const server = registerServer();
    const before = await asked();
    offering(server, {
      supported: ["read", "write", "secrets:read", "projects:read", "admin"],
    });
    // Its row is made again where the server names no scope in its
    // challenge, only in its metadata.
    await env.DB.prepare("DELETE FROM connectors").run();
    const after = await asked();

    expect({ before, after, row: await rowScopes() }).toStrictEqual({
      before: ["read"],
      after: ["read projects:read"],
      row: "read write secrets:read projects:read admin",
    });
  });

  it("asks for its own list whatever scopes a row written by another release keeps", async () => {
    registerServer();
    // The row is made, as this release makes it.
    await asked();
    // As a release whose entry listed none, or other scopes, wrote it.
    await env.DB.prepare(
      "UPDATE connectors SET scopes = 'admin secrets:read projects:read write read' WHERE id = 'sample-register'"
    ).run();
    const wider = await asked();
    await env.DB.prepare(
      "UPDATE connectors SET scopes = 'secrets:read' WHERE id = 'sample-register'"
    ).run();
    const person = someone();
    const none = await outcome(startLinear("sample-register", person));

    expect({ wider, none, flows: await flowsOf(person.userId) }).toStrictEqual({
      wider: ["read projects:read"],
      none: "connection.sign_in_unsupported",
      flows: 0,
    });
  });

  it("starts no sign-in where its server offers none of the listed scopes, or names no scope at all", async () => {
    const server = registerServer({
      supported: ["write", "admin"],
      challenge: "write admin",
    });
    const anna = someone();
    const unlisted = await outcome(startLinear("sample-register", anna));
    await env.DB.prepare("DELETE FROM connectors").run();
    offering(server, {});
    const ben = someone();
    const unnamed = await outcome(startLinear("sample-register", ben));

    expect({
      unlisted,
      unnamed,
      flows: [await flowsOf(anna.userId), await flowsOf(ben.userId)],
      row: await rowScopes(),
      authorizations: sent.filter(
        ({ url }) => new URL(url).pathname === "/authorize"
      ),
    }).toStrictEqual({
      unlisted: "connection.sign_in_unsupported",
      unnamed: "connection.sign_in_unsupported",
      flows: [0, 0],
      row: null,
      authorizations: [],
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
});
