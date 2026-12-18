import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { connectorCredentialFor } from "../src/tokens.ts";
import { vaultFor } from "../src/vault.ts";
import { auditEvents, classesNow, outcome, someone } from "./connect.ts";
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
// FS4  The answer hands a secret on, as given or as its header carries it,
//      or connect writes one to a log, an audit event or a row as it is.
// FS5  Someone other than an admin connects it, or as an account of their
//      own, which no field proves.
// FS6  What is stored is no longer what the sign-in asks for (a release
//      changed it), or names another host than was given: sent anyway, a
//      header would go without its value, or hold more than its own.

const template = "{company}.sample-hire.test";
const host = "acme.sample-hire.test";
const given = { branch: "7", key: "a-hire-key", secret: "pass:wörd" };
/** `key:secret` in base64, as UTF-8. */
const joined = "YS1oaXJlLWtleTpwYXNzOnfDtnJk";
const signedIn = {
  accept: "application/vnd.sample-hire+json",
  "user-agent": "Grasp (joingrasp.com)",
  "x-hire-branch": "7",
  "x-hire-key": `Hire ${joined}`,
};

const machines = [{ id: 1, title: "Crane" }, { id: 2 }];

/** What the vendor answers instead, while a test sets it. */
let instead: (() => Response) | undefined;

/** How each request that left says a redirect is taken, which this fake never follows. */
const redirects: string[] = [];

const internet = fakeInternet((request, url) => {
  redirects.push(request.redirect);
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
    return json({
      entries: url.searchParams.get("sheet") === "3" ? [] : [{ id: 11 }],
    });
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
    classes: classesNow.classes,
    person,
    provider: "sample-hire",
    scope,
    fields,
    hosts: { [template]: at },
  });
  return { id: connectionId, person };
};

/** Stores `change` of what connection `id` has sealed, as another release may have left it. */
const storedAs = async (
  id: string,
  change: (stored: Record<string, unknown>) => Record<string, unknown>
): Promise<void> => {
  const vault = await vaultFor(env);
  const row = await env.DB.prepare(
    "SELECT sealed FROM connection_tokens WHERE connection_id = ?"
  )
    .bind(id)
    .first<{ sealed: string }>();
  if (vault === undefined || row === null) {
    throw new Error("The connection holds nothing");
  }
  const stored = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await vault.open(row.sealed, `token:${id}`)));
  await env.DB.prepare(
    "UPDATE connection_tokens SET sealed = ? WHERE connection_id = ?"
  )
    .bind(await vault.seal(JSON.stringify(change(stored)), `token:${id}`), id)
    .run();
};

const audit = auditEvents();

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
      await list({ sheet: "" }),
      await list({ sheet: "last" }),
      await list({ sheet: "02" }),
      await list({ sheet: "9007199254740991" }),
    ];
    const one = await outputOf(
      callTool(connection, "machines.get", { id: "1" })
    );
    expect({ pages, one, sent: sent() }).toStrictEqual({
      pages: [
        { items: machines, next: "2" },
        { items: machines, next: "3" },
        { items: [], next: null },
        // No page named is the first; none follows what isn't a page.
        { items: machines, next: "2" },
        { items: machines, next: null },
        { items: machines, next: null },
        { items: machines, next: null },
      ],
      one: { answer: machines[0] },
      sent: [
        "depots",
        "machines?rented_after=2026.12.01",
        "machines?sheet=2",
        "machines?sheet=3",
        "machines?sheet=",
        "machines?sheet=last",
        "machines?sheet=02",
        "machines?sheet=9007199254740991",
        "machines/1",
      ].map((path) => ({
        request: `GET https://${host}/v2/${path}`,
        headers: signedIn,
      })),
    });
  });

  it.each([
    ["machines.list", "text", "2", "3"],
    ["depots.list", "a number", 2, 3],
  ])(
    "reads %s to its end, each page asked for with the next the one before answered, as %s",
    async (tool, _as, ...counted) => {
      const connection = await connect();
      const answers = z.object({
        next: z.union([z.string(), z.number(), z.null()]),
      });
      const nexts: unknown[] = [];
      let input = {};
      for (const _page of [1, 2, 3]) {
        // oxlint-disable-next-line no-await-in-loop -- each page needs the one before
        const answered = await outputOf(callTool(connection, tool, input));
        const { next } = answers.parse(answered);
        nexts.push(next);
        input = { sheet: next };
      }
      expect(nexts).toStrictEqual([...counted, null]);
    }
  );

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
      "acme.sample-hire.test.",
      "acme",
      "localhost",
      "acme.localhost",
      "127.0.0.1",
      "10.0.0.8",
      "0x7f.1",
      "[::1]",
      "169.254.169.254",
      "metadata.google.internal",
      "hire.internal",
      "büro.sample-hire.test",
      "acme.sample-hire.test\r\n",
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
    const headers = {
      accept: "text/plain",
      "x-hire-branch": "8",
      "user-agent": "Other",
    };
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

  it("keeps nothing the vendor doesn't take, and takes none of its fields elsewhere (FS1, FS3)", async () => {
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
    redirects.length = 0;
    const redirected = await answering(
      () => Response.redirect("https://evil.test/v2/depots", 302),
      async () => await outcome(connect({ person }))
    );
    const listed = await exports.default.listConnections(person);
    expect({
      refused,
      unsaid,
      redirected,
      sentOn: internet.sent.slice(asked).map(({ host: to }) => to),
      redirects,
      kept: listed.filter(({ connectedBy }) => connectedBy === person.userId),
    }).toStrictEqual({
      refused: "connection.provider_refused",
      unsaid: "connection.provider_refused",
      // A redirect says nothing of what was typed.
      redirected: "connection.provider_unavailable",
      sentOn: [host],
      redirects: ["manual"],
      kept: [],
    });
  });

  it.each<[string, () => Response, string]>([
    // Nothing there: the address, typed with the fields, may be wrong.
    [
      "no answer",
      () => {
        throw new TypeError("Network connection lost.");
      },
      "provider_refused",
    ],
    ["a 404", () => json({}, 404), "provider_refused"],
    ["a 403", () => json({}, 403), "provider_refused"],
    // The host answered, and said nothing of what was typed.
    ["a 405", () => json({}, 405), "provider_unavailable"],
    ["a 408", () => json({}, 408), "provider_unavailable"],
    ["a 429", () => json({}, 429), "provider_unavailable"],
    ["a 503", () => json({}, 503), "provider_unavailable"],
  ])(
    "says what was typed, its address included, is wrong only when it may be: %s",
    async (_, answer, code) => {
      await expect(
        answering(answer, async () => await outcome(connect()))
      ).resolves.toBe(`connection.${code}`);
    }
  );

  it("follows no redirect of a tool's call either (FS1)", async () => {
    const connection = await connect();
    internet.sent.length = 0;
    redirects.length = 0;
    const end = await answering(
      () => Response.redirect("https://evil.test/v2/machines", 302),
      async () => await outcome(callTool(connection, "machines.list", {}))
    );
    expect({
      ok: end === "ok",
      sent: internet.sent.map(({ host: to }) => to),
      redirects,
    }).toStrictEqual({ ok: false, sent: [host], redirects: ["manual"] });
  });

  it("refuses, before anything is sent, a value its header wouldn't carry as it was typed (FS2)", async () => {
    const values = [
      "7\r\nx-hire-admin: 1",
      "7\n",
      "7\t",
      "7\u0000",
      "7\u007F",
      "Zürich",
      "\u200B7",
      "7\u00A0",
      " 7",
      "7 ",
      " ",
    ];
    const ends = await Promise.all(
      values.map(
        async (branch) =>
          await outcome(connect({ fields: { ...given, branch } }))
      )
    );
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: values.map(() => "connection.field_invalid"),
      sent: [],
    });
  });

  it("sends nothing for a connection whose stored fields aren't the ones it asks for, or whose host isn't one it may have (FS6)", async () => {
    const changes: Record<
      string,
      (stored: Record<string, unknown>) => Record<string, unknown>
    > = {
      "a field missing": (stored) => ({
        ...stored,
        fields: { branch: "7", key: "a-hire-key" },
      }),
      "a field it doesn't have": (stored) => ({
        ...stored,
        fields: { ...given, region: "north" },
      }),
      "a value its header can't carry": (stored) => ({
        ...stored,
        fields: { ...given, branch: "7\r\nx-hire-admin: 1" },
      }),
      "one key": ({ hosts }) => ({ apiKey: JSON.stringify(given), hosts }),
      "a login": ({ hosts }) => ({ login: given, session: "s", hosts }),
    };
    const ends: Record<string, string> = {};
    for (const [name, change] of Object.entries(changes)) {
      // oxlint-disable no-await-in-loop -- one connection, changed one way at a time
      const connection = await connect();
      await storedAs(connection.id, change);
      internet.sent.length = 0;
      ends[name] = await outcome(callTool(connection, "machines.list", {}));
      // oxlint-enable no-await-in-loop
    }
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: Object.fromEntries(
        Object.keys(changes).map((name) => [
          name,
          "connect.connection_inactive",
        ])
      ),
      sent: [],
    });

    const sentTo = [];
    for (const elsewhere of [
      "evil.test",
      "a.b.sample-hire.test",
      "127.0.0.1",
      "acme.sample-hire.test.",
    ]) {
      // oxlint-disable no-await-in-loop -- as above
      const connection = await connect();
      await storedAs(connection.id, (stored) => ({
        ...stored,
        hosts: { [template]: elsewhere },
      }));
      internet.sent.length = 0;
      await outcome(callTool(connection, "machines.list", {}));
      sentTo.push(...internet.sent);
      // oxlint-enable no-await-in-loop
    }
    expect(sentTo).toStrictEqual([]);
  });

  it("writes no secret to a log, an audit event or a row, whether the vendor takes it or not (FS4)", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    const fields = { branch: "70", key: "a-quiet-key", secret: 'q"uiet\\pass' };
    const taken = await answering(
      () => json({ entries: [{ id: 1 }] }),
      async () => {
        const connection = await connect({ fields });
        return await outcome(callTool(connection, "machines.list", {}));
      }
    );
    const refused = await answering(
      () => json({ message: "Unauthorized" }, 401),
      async () =>
        await outcome(connect({ fields: { ...fields, branch: "71" } }))
    );
    const rows = await Promise.all(
      ["connections", "connection_tokens", "audit_outbox"].map(
        async (table) => {
          const { results } = await env.DB.prepare(
            `SELECT * FROM ${table}`
          ).all();
          return results;
        }
      )
    );
    const written = [
      ...logged,
      JSON.stringify(await audit.events()),
      JSON.stringify(rows),
    ];
    const forms = [
      fields.key,
      fields.secret,
      btoa(`${fields.key}:${fields.secret}`),
    ].flatMap((form) => {
      const escaped = JSON.stringify(form).slice(1, -1);
      return [form, escaped, JSON.stringify(escaped).slice(1, -1)];
    });
    expect({
      taken,
      refused,
      logged: logged.length > 0,
      leaked: forms.filter((form) =>
        written.some((text) => text.includes(form))
      ),
    }).toStrictEqual({
      taken: "ok",
      refused: "connection.provider_refused",
      logged: true,
      leaked: [],
    });
  });

  it("takes each of its fields and no other, from an admin, for the company (FS5)", async () => {
    const { secret: _secret, ...without } = given;
    const ends = [
      await outcome(connect({ fields: without })),
      await outcome(connect({ fields: { ...given, other: "1" } })),
      await outcome(
        exports.default.connectWithKey({
          classes: classesNow.classes,
          person: someone("admin"),
          provider: "sample-hire",
          scope: "shared",
          key: "a-hire-key",
          hosts: { [template]: host },
        })
      ),
      await outcome(connect({ person: someone(), scope: "personal" })),
      // Whose it may be comes first, whatever was typed.
      await outcome(
        connect({
          person: someone(),
          scope: "personal",
          fields: { ...given, branch: " 7" },
        })
      ),
      await outcome(connect({ person: someone() })),
    ];
    expect({ ends, sent: internet.sent }).toStrictEqual({
      ends: [
        "connection.invalid",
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
        // Other tests' connections are the organization's too.
        .filter(({ accountName }) => ["7", "8"].includes(String(accountName)))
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
