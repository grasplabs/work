import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { connectorCredentialFor } from "../src/tokens.ts";
import { outcome, someone } from "./connect.ts";
import { egressProps } from "./connectors-harness.ts";
import { fakeInternet, json } from "./internet.ts";
import { callTool, outputOf, toolError } from "./tool-calls.ts";

// A sign-in with several fields sent in headers (`auth.fields`), at the
// company's own name under the vendor's domain, by a connector generated
// from a spec that says neither (fixtures/sample-hire). The ways it could
// fail, or be made to:
//
// FS1  A field reaches a host that isn't the company's at the vendor: one
//      typed past its one label, or one connector code names.
// FS2  A field ends its header and starts another, or connector code sets
//      one of the sign-in's headers itself.
// FS3  A key the vendor doesn't take is kept: it refuses it, or answers as
//      to anyone, with none of what only someone signed in gets.
// FS4  The answer hands a secret on, as given or as its header carries it.
// FS5  Someone other than an admin connects it, or as an account of their
//      own, which no field proves.

const template = "{company}.sample-hire.test";
const host = "acme.sample-hire.test";
const given = { branch: "7", key: "a-hire-key", secret: "pass:wörd" };
/** `key:secret` in base64, as UTF-8. */
const joined = "YS1oaXJlLWtleTpwYXNzOnfDtnJk";
const signedIn = {
  "user-agent": "Grasp (joingrasp.com)",
  "x-hire-branch": "7",
  "x-hire-key": `Hire ${joined}`,
};

const machines = [{ id: 1, title: "Crane" }, { id: 2 }];

/** What the vendor answers instead, while a test sets it. */
let instead: (() => Response) | undefined;

const internet = fakeInternet((request, url) => {
  if (instead !== undefined) {
    return instead();
  }
  if (
    url.hostname !== host ||
    request.headers.get("x-hire-key") !== signedIn["x-hire-key"]
  ) {
    return json({ message: "Unauthorized" }, 401);
  }
  if (url.pathname === "/v2/depots") {
    return json({ entries: [{ id: 11 }] });
  }
  if (url.pathname === "/v2/machines/1") {
    return json(machines[0]);
  }
  return json({
    entries: url.searchParams.get("sheet") === "3" ? [] : machines,
  });
});

const answering = async <Answer>(
  answer: () => Response,
  run: () => Promise<Answer>
): Promise<Answer> => {
  instead = answer;
  try {
    return await run();
  } finally {
    instead = undefined;
  }
};

const connect = async ({
  person = someone("admin"),
  at = host,
  scope = "shared",
  fields = given,
}: {
  person?: ConnectionPerson;
  at?: string;
  scope?: "personal" | "shared";
  fields?: Record<string, string>;
} = {}) => {
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider: "sample-hire",
    scope,
    fields,
    hosts: { [template]: at },
  });
  return { id: connectionId, person };
};

/** What left connect, and the sign-in's headers on it. */
const sent = () =>
  internet.sent.map(({ method, host: to, path, headers }) => ({
    request: `${method} https://${to}${path}`,
    headers: Object.fromEntries(
      Object.keys(signedIn).map((name) => [name, headers[name]])
    ),
  }));

describe("a sign-in with fields sent in headers", () => {
  it("checks them once, then sends each call to the company's host alone, its pages counted and its filter as given, with every header", async () => {
    const connection = await connect();
    const list = async (input: Record<string, string>) =>
      await outputOf(callTool(connection, "machines.list", input));
    const pages = [
      await list({ rented_after: "2026.12.01" }),
      await list({ sheet: "2" }),
      await list({ sheet: "3" }),
    ];
    const one = await outputOf(
      callTool(connection, "machines.get", { id: "1" })
    );
    expect({ pages, one, sent: sent() }).toStrictEqual({
      pages: [
        { items: machines, next: "2" },
        { items: machines, next: "3" },
        { items: [], next: null },
      ],
      one: { answer: machines[0] },
      sent: [
        "depots",
        "machines?rented_after=2026.12.01",
        "machines?sheet=2",
        "machines?sheet=3",
        "machines/1",
      ].map((path) => ({
        request: `GET https://${host}/v2/${path}`,
        headers: signedIn,
      })),
    });
  });

  it("has no tool for what its spec can change", async () => {
    const tools = await exports.default.catalogTools({
      source: "native",
      id: "sample-hire",
    });
    expect(tools.map(({ name, readOnly }) => [name, readOnly])).toStrictEqual([
      ["machines.list", true],
      ["machines.get", true],
      ["depots.list", true],
    ]);
  });

  it("is refused at any address but one label under the vendor's domain, before a field is sent (FS1)", async () => {
    const addresses = [
      "sample-hire.test",
      "a.b.sample-hire.test",
      "acme.evil.test",
      "acme.sample-hire.test.evil.test",
      "evil.test/.sample-hire.test",
      "evil.test#.sample-hire.test",
      "user@acme.sample-hire.test",
      "https://acme.sample-hire.test",
      "acme.sample-hire.test:8443",
      "acme",
    ];
    const ends = await Promise.all(
      addresses.map(async (at) => [at, await outcome(connect({ at }))])
    );
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: addresses.map((at) => [at, "connection.host_invalid"]),
      sent: [],
    });
  });

  it("goes nowhere connector code says, nor as it says: another host is refused, and each of its headers is connect's (FS1, FS2)", async () => {
    const { id } = await connect();
    internet.sent.length = 0;
    const { credential, connectionHosts } = await connectorCredentialFor(
      env,
      id
    );
    const egress = exports.ConnectorEgress({
      props: egressProps({
        connector: "sample-hire",
        connectionId: id,
        hosts: [template],
        credentialHosts: [template],
        connectionHosts,
        routes: [{ method: "GET", host: template, path: "/v2/machines" }],
        credential,
      }),
    });
    const headers = { "x-hire-branch": "8", "user-agent": "Other" };
    const own = await egress.fetch(
      "https://company.sample-hire.test.invalid/v2/machines",
      { headers }
    );
    const others = await Promise.all(
      [host, "globex.sample-hire.test", "evil.test"].map(
        async (name) =>
          await egress.fetch(`https://${name}/v2/machines`, { headers })
      )
    );
    expect({
      own: own.status,
      others: others.map(({ status }) => status),
      sent: sent(),
    }).toStrictEqual({
      own: 200,
      others: [403, 403, 403],
      sent: [{ request: `GET https://${host}/v2/machines`, headers: signedIn }],
    });
  });

  it("keeps nothing the vendor doesn't take, or that can't go in a header (FS2, FS3)", async () => {
    const person = someone("admin");
    const refused = await outcome(
      connect({ person, fields: { ...given, secret: "wrong" } })
    );
    // Some vendors answer a wrong key with a 200 and an error in it.
    const unsaid = await answering(
      () => json({ ok: false, entries: [] }),
      async () => await outcome(connect({ person }))
    );
    const asked = internet.sent.length;
    const split = await outcome(
      connect({
        person,
        fields: { ...given, branch: "7\r\nx-hire-admin: 1" },
      })
    );
    const listed = await exports.default.listConnections(person);
    expect({
      refused,
      unsaid,
      split,
      sentSplit: internet.sent.length - asked,
      kept: listed.filter(({ connectedBy }) => connectedBy === person.userId),
    }).toStrictEqual({
      refused: "connection.provider_refused",
      unsaid: "connection.provider_refused",
      split: "connection.provider_refused",
      sentSplit: 0,
      kept: [],
    });
  });

  it("takes each of its fields and no other, from an admin, for the company (FS5)", async () => {
    const { secret: _secret, ...without } = given;
    const ends = [
      await outcome(connect({ fields: without })),
      await outcome(connect({ fields: { ...given, other: "1" } })),
      await outcome(
        exports.default.connectWithKey({
          person: someone("admin"),
          provider: "sample-hire",
          scope: "shared",
          key: "a-hire-key",
          hosts: { [template]: host },
        })
      ),
      await outcome(connect({ person: someone(), scope: "personal" })),
      await outcome(connect({ person: someone() })),
    ];
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: [
        "connection.invalid",
        "connection.invalid",
        "connection.invalid",
        "connection.invalid",
        "role.forbidden",
      ],
      sent: [],
    });
  });

  it("is one connection per account and host, its key taken anew in place", async () => {
    const person = someone("admin");
    const first = await connect({ person });
    const again = await connect({ person });
    const branch = await connect({ person, fields: { ...given, branch: "8" } });
    const listed = await exports.default.listConnections(person);
    expect({
      again: again.id === first.id,
      accounts: listed
        .map(({ id, accountName }) => [id, accountName])
        .toSorted(([, one], [, other]) =>
          String(one).localeCompare(String(other))
        ),
    }).toStrictEqual({
      again: true,
      accounts: [
        [first.id, "7"],
        [branch.id, "8"],
      ],
    });
  });

  it("hands connector code no secret an answer's headers echo, in any form it was sent in (FS4)", async () => {
    const { id } = await connect();
    const { credential, connectionHosts } = await connectorCredentialFor(
      env,
      id
    );
    const echoed = await answering(
      () =>
        Response.json(
          {},
          {
            headers: {
              "x-sent": `Hire ${joined}`,
              "x-bare": `key=${joined}`,
              "x-key": "a-hire-key",
              "x-branch": "7",
            },
          }
        ),
      async () =>
        await exports
          .ConnectorEgress({
            props: egressProps({
              connectionId: id,
              hosts: [template],
              credentialHosts: [template],
              connectionHosts,
              routes: [{ method: "GET", host: template, path: "/v2/machines" }],
              credential,
            }),
          })
          .fetch("https://company.sample-hire.test.invalid/v2/machines")
    );
    expect(
      ["x-sent", "x-bare", "x-key", "x-branch"].map((name) =>
        echoed.headers.get(name)
      )
    ).toStrictEqual(["[credential]", "key=[credential]", "[credential]", "7"]);
  });

  it("says the vendor refused the access, or to try again once its limit has passed", async () => {
    const connection = await connect({ fields: { ...given, branch: "9" } });
    const refused = await answering(
      () => json({ message: "Unauthorized" }, 401),
      async () => await toolError(callTool(connection, "machines.list", {}))
    );
    const limited = await answering(
      () =>
        new Response(null, { status: 429, headers: { "retry-after": "20" } }),
      async () =>
        await callTool(connection, "machines.list", {}).catch(
          (error: unknown) => error
        )
    );
    expect(JSON.stringify(refused)).toContain("Sample hire refused access");
    expect(limited).toMatchObject({ details: { retryAfterSeconds: 20 } });
  });
});
