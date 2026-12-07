import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { connectionTokens } from "../src/db/schema.ts";
import { connectApp, fakeApps } from "./app-provider.ts";
import {
  companyAccountOf,
  companyItems,
  connectCompanyApp,
  fakeCompanyApp,
} from "./company-app.ts";
import { auditEvents, outcome, someone } from "./connect.ts";
import { sampleCompanyLoginHost } from "./fixtures/sample-company-connector.ts";
import {
  sampleHostFilled,
  sampleHostHeader,
} from "./fixtures/sample-host-connector.ts";
import {
  sampleKeyApiHost,
  sampleKeyFilesHost,
  sampleKeyHeader,
} from "./fixtures/sample-key/connector.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool, retryable } from "./tool-calls.ts";

// Where a connection's credential goes, and what of a vendor's answer
// reaches connector code (GRA-2349); and hosts set per connection
// (GRA-2350). Connector code is a client's agent's, or generated from a
// spec, so it is the attacker here, with what fills a host template.
// Each case is a way it could fail, or be made to:
//
// CH1  A connector lists a host of its choosing beside the vendor's, and
//      calls it: the credential must not go with the request.
// CH2  A vendor's `Set-Cookie` (a session worth as much as the key), or
//      its echo of the key in a header, reaches connector code, which
//      sends it on to a host that doesn't take the key.
// CH3  A member points a shared connection's `{host}`, or their own
//      connection's, at a host of theirs, which receives the key at the
//      account lookup or on the next call.
// CH4  A host that isn't one: an address, a port, userinfo, a path, a
//      trailing dot, a host for a template the connector doesn't have.
// CH5  A connection pointed at another host without signing in again,
//      keeping the key it had; the same account at two hosts mistaken
//      for one connection.
// CH6  Connector code naming a filled host itself, or another, past the
//      template egress fills.
// CH7  A token response names the host: one outside the template, an
//      address, a port or a path, gets nothing; nor does the host a
//      refresh's answer names.
// CH8  A host the credential doesn't go to (a third party's) rate limits
//      a call: a pause would stall everyone's work on the connection.

fakeProviders();
const apps = fakeApps();
const items = [{ id: "item-1", title: "First" }];

/** The hosts an app of each client runs on, each with the key it takes. */
const erpKey = "erp-key-1";
/** A host as long as DNS allows: 253 characters. */
const longErpHost = `${["a", "b", "c"].map((label) => label.repeat(63)).join(".")}.${"d".repeat(56)}.test`;
const erpHosts = new Set([sampleHostFilled, "erp-2.acme.test", longErpHost]);

/** A host that answers every request with a 429, while a test sets it. */
let rateLimiting: string | undefined;

const internet = fakeInternet((request, url) => {
  if (url.hostname === rateLimiting) {
    return new Response(null, {
      status: 429,
      headers: { "retry-after": "30" },
    });
  }
  if (url.hostname === sampleKeyApiHost) {
    const key = request.headers.get(sampleKeyHeader) ?? "";
    if (!apps.holds(key)) {
      return json({ message: "Unauthorized" }, 401);
    }
    const headers = new Headers({ "x-request-id": "r-1" });
    headers.append("set-cookie", "session=s3cret; Secure; HttpOnly");
    headers.append("set-cookie", "other=more");
    headers.append("set-cookie2", "legacy=1");
    headers.append("x-echo", `${sampleKeyHeader}: ${key}`);
    headers.append("x-key", key);
    return Response.json({ items }, { headers });
  }
  if (erpHosts.has(url.hostname)) {
    if (request.headers.get(sampleHostHeader) !== erpKey) {
      return json({ message: "Unauthorized" }, 401);
    }
    return url.pathname === "/v1/whoami"
      ? json({ account: { id: "api", name: "API user" } })
      : json({ items });
  }
  // The connector's file storage, and every other host: takes anything.
  return json({ items });
});
const audit = auditEvents();
const company = fakeCompanyApp();

const listOn = async (
  connection: { id: string; person: ConnectionPerson },
  action: string
) =>
  await callTool(
    connection,
    action,
    { board: "board-1" },
    { resource: "board-1" }
  );

/** A shared connection to the ERP at `host`, as `person` gives it. */
const connectErp = async (
  person: ConnectionPerson,
  hosts: Record<string, string>,
  scope: "personal" | "shared" = "shared"
) =>
  await exports.default.connectWithKey({
    person,
    provider: "sample-host",
    scope,
    key: erpKey,
    hosts,
  });

describe("a connector's credential", () => {
  it("goes only to the hosts its sign-in names: another of its hosts gets the request without it (CH1)", async () => {
    const person = someone();
    const account = apps.account("sample-key", person.email);
    const key = apps.keyFor(account);
    const id = await connectApp(apps, person, account);
    const result = await listOn({ id, person }, "boards.files.list");
    expect(JSON.parse(result.output)).toStrictEqual({ items, next: null });
    expect(internet.sent).toHaveLength(1);
    expect(internet.sent[0]).toMatchObject({
      host: sampleKeyFilesHost,
      path: "/v1/boards/board-1/files",
    });
    expect(JSON.stringify(internet.sent)).not.toContain(key);
    expect(internet.sent[0]?.headers).not.toHaveProperty(sampleKeyHeader);
  });

  it("reaches connector code with no cookie of the vendor's, and every copy of it in an answer's headers replaced (CH2)", async () => {
    const person = someone();
    const account = apps.account("sample-key", person.email);
    const key = apps.keyFor(account);
    const id = await connectApp(apps, person, account);
    const result = await listOn({ id, person }, "boards.items.headers");
    const { headers } = z
      .object({ headers: z.string() })
      .parse(JSON.parse(result.output));
    const answered = Object.fromEntries(
      z.array(z.tuple([z.string(), z.string()])).parse(JSON.parse(headers))
    );
    expect(answered).toStrictEqual({
      "content-type": "application/json",
      "x-echo": `${sampleKeyHeader}: [credential]`,
      "x-key": "[credential]",
      "x-request-id": "r-1",
    });
    expect(headers).not.toContain(key);
  });

  it("pauses its connection only for a rate limit from a host it goes to (CH8)", async () => {
    // The pause's time left is read against a clock that stands still.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      rateLimiting = undefined;
      vi.useRealTimers();
    });
    const person = someone();
    const id = await connectApp(
      apps,
      person,
      apps.account("sample-key", person.email)
    );
    const list = async (action: string) =>
      await retryable(listOn({ id, person }, action));
    rateLimiting = sampleKeyFilesHost;
    const filesLimited = await list("boards.files.list");
    rateLimiting = undefined;
    const afterFiles = await list("boards.items.list");
    rateLimiting = sampleKeyApiHost;
    const apiLimited = await list("boards.items.list");
    rateLimiting = undefined;
    const afterApi = await list("boards.items.list");
    const limited = {
      code: "connect.server_unavailable",
      retryAfterSeconds: 30,
    };
    expect({ filesLimited, afterFiles, apiLimited, afterApi }).toStrictEqual({
      // The caller waits out the files host's limit; nobody else does.
      filesLimited: limited,
      afterFiles: { code: "ok" },
      apiLimited: limited,
      // The API's limit is the account's: every caller waits with it,
      // refused without reaching the vendor.
      afterApi: { code: "connect.rate_limited", retryAfterSeconds: 30 },
    });
    expect(internet.sent.map(({ host }) => host)).toStrictEqual([
      sampleKeyFilesHost,
      sampleKeyApiHost,
      sampleKeyApiHost,
    ]);
  });
});

describe("a host set per connection", () => {
  it("is the host the admin gives, sealed with the key: the lookup and every call go there alone (CH6)", async () => {
    const admin = someone("admin");
    const { connectionId } = await connectErp(admin, {
      "{host}": "erp.acme.test",
    });
    const result = await listOn(
      { id: connectionId, person: admin },
      "boards.items.list"
    );
    expect(JSON.parse(result.output)).toStrictEqual({ items, next: null });
    expect(
      internet.sent.map(({ host, path, headers }) => ({
        host,
        path,
        key: headers[sampleHostHeader],
      }))
    ).toStrictEqual([
      { host: "erp.acme.test", path: "/v1/whoami", key: erpKey },
      { host: "erp.acme.test", path: "/v1/boards/board-1/items", key: erpKey },
    ]);
    const events = await audit.events();
    const connected = events.find(
      ({ action }) => action === "connection.connect"
    );
    expect(connected?.detail).toMatchObject({
      provider: "sample-host",
      scope: "shared",
      "hosts.host": "erp.acme.test",
    });
    expect(connected?.actor).toMatchObject({ userId: admin.userId });
  });

  it("connects a host as long as DNS allows, and audits it whole", async () => {
    const admin = someone("admin");
    expect(longErpHost).toHaveLength(253);
    const { connectionId } = await connectErp(admin, { "{host}": longErpHost });
    expect(connectionId).toStrictEqual(expect.any(String));
    const events = await audit.events();
    expect(
      events.find(({ action }) => action === "connection.connect")?.detail
    ).toMatchObject({ "hosts.host": longErpHost });
  });

  it("is never a member's to set: not on a shared connection, nor on their own (CH3)", async () => {
    const member = someone();
    await expect(
      outcome(connectErp(member, { "{host}": "attacker.test" }))
    ).resolves.toBe("role.forbidden");
    await expect(
      outcome(connectErp(member, { "{host}": "attacker.test" }, "personal"))
    ).resolves.toBe("connection.invalid");
    expect(internet.sent).toStrictEqual([]);
  });

  it("is refused when it isn't a DNS name for the connector's template, as a host to put right, before anything is sent (CH4)", async () => {
    const admin = someone("admin");
    const ends: Record<string, string> = {};
    // Labels of a DNS name's longest, past the 253 characters a name has.
    const tooLong = `${`${"a".repeat(63)}.`.repeat(4)}acme.test`;
    for (const host of [
      tooLong,
      "10.0.0.1",
      "erp.acme.test:8443",
      "user@erp.acme.test",
      "erp.acme.test/v1",
      "http://erp.acme.test",
      "erp.acme.test.",
      "localhost",
      "erp.acme.invalid",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      ends[host] = await outcome(connectErp(admin, { "{host}": host }));
    }
    // Not a host for each of its templates and no other: a malformed request.
    const malformed: Record<string, Record<string, string>> = {
      none: {},
      extra: { "{host}": "erp.acme.test", "{other}": "erp.acme.test" },
      other: { "{other}": "erp.acme.test" },
    };
    for (const [name, hosts] of Object.entries(malformed)) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      ends[name] = await outcome(connectErp(admin, hosts));
    }
    expect(ends).toStrictEqual({
      [tooLong]: "connection.host_invalid",
      "10.0.0.1": "connection.host_invalid",
      "erp.acme.test:8443": "connection.host_invalid",
      "user@erp.acme.test": "connection.host_invalid",
      "erp.acme.test/v1": "connection.host_invalid",
      "http://erp.acme.test": "connection.host_invalid",
      "erp.acme.test.": "connection.host_invalid",
      localhost: "connection.host_invalid",
      "erp.acme.invalid": "connection.host_invalid",
      none: "connection.invalid",
      extra: "connection.invalid",
      other: "connection.invalid",
    });
    expect(internet.sent).toStrictEqual([]);
  });

  it("is the host as a DNS name: one given in capitals connects at its lowercase, and only there (CH4)", async () => {
    const admin = someone("admin");
    const { connectionId } = await connectErp(admin, {
      "{host}": "ERP.Acme.test",
    });
    await listOn({ id: connectionId, person: admin }, "boards.items.list");
    expect(
      internet.sent.map(({ host, path }) => ({ host, path }))
    ).toStrictEqual([
      { host: sampleHostFilled, path: "/v1/whoami" },
      { host: sampleHostFilled, path: "/v1/boards/board-1/items" },
    ]);
  });

  it("is never reached by connector code naming it, or a template the connector doesn't have: egress refuses the host, and nothing is sent (CH6)", async () => {
    const admin = someone("admin");
    const { connectionId } = await connectErp(admin, {
      "{host}": sampleHostFilled,
    });
    internet.sent.length = 0;
    const reached: unknown[] = [];
    for (const action of ["boards.items.direct", "boards.items.elsewhere"]) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      const { output } = await listOn(
        { id: connectionId, person: admin },
        action
      );
      reached.push(JSON.parse(output));
    }
    expect(reached).toStrictEqual([{ status: 403 }, { status: 403 }]);
    expect(internet.sent).toStrictEqual([]);
  });

  it("takes signing in again to change: the same account at another host is another connection, each with its own host (CH5)", async () => {
    const admin = someone("admin");
    const first = await connectErp(admin, { "{host}": "erp.acme.test" });
    const second = await connectErp(admin, { "{host}": "erp-2.acme.test" });
    expect(second.connectionId).not.toBe(first.connectionId);
    internet.sent.length = 0;
    await listOn(
      { id: first.connectionId, person: admin },
      "boards.items.list"
    );
    await listOn(
      { id: second.connectionId, person: admin },
      "boards.items.list"
    );
    expect(internet.sent.map(({ host }) => host)).toStrictEqual([
      "erp.acme.test",
      "erp-2.acme.test",
    ]);
  });
});

/** The person's account at the app, its token response naming `apiDomain`. */
const connectCompany = async (
  person: ConnectionPerson,
  apiDomain: string | undefined,
  id?: string
) =>
  await connectCompanyApp(
    company,
    person,
    companyAccountOf(person, apiDomain, id)
  );

describe("a host the token response names", () => {
  const acme = "acme.sample-company.test";

  it("is the host the connection signs in with when it fits the template: the lookup and every call go there alone, with the token (CH7)", async () => {
    const person = someone();
    const id = await connectCompany(person, `https://${acme}`);
    const result = await callTool({ id, person }, "items.list", {});
    expect(JSON.parse(result.output)).toStrictEqual({
      items: companyItems,
      next: null,
    });
    const bearer = `Bearer ${company.issued[0]}`;
    expect(
      company.requests.map(({ host, path, authorization }) => ({
        host,
        path,
        authorization,
      }))
    ).toStrictEqual([
      {
        host: sampleCompanyLoginHost,
        path: "/oauth/token",
        authorization: null,
      },
      { host: acme, path: "/v1/me", authorization: bearer },
      { host: acme, path: "/v1/items", authorization: bearer },
    ]);
    expect(internet.sent).toStrictEqual([]);
  });

  it("connects nothing when it isn't one label under the template's fixed name, and no request with the token is sent (CH7)", async () => {
    const given = [
      "https://evil.test",
      `https://${acme}.evil.test`,
      `http://${acme}`,
      `https://${acme}:8443`,
      `https://${acme}/x`,
      `https://u@${acme}`,
      "10.0.0.1",
      "a.b.sample-company.test",
      `${acme}.`,
      undefined,
    ];
    const outcomes: [string, string, number][] = [];
    for (const apiDomain of given) {
      const person = someone();
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      const ended = await outcome(connectCompany(person, apiDomain));
      // oxlint-disable-next-line no-await-in-loop -- read after each attempt
      const listed = await exports.default.listConnections(person);
      const kept = listed.filter(
        ({ provider }) => provider === "sample-company"
      );
      outcomes.push([apiDomain ?? "(none)", ended, kept.length]);
    }
    expect(outcomes).toStrictEqual(
      given.map((apiDomain) => [
        apiDomain ?? "(none)",
        "connection.provider_refused",
        0,
      ])
    );
    // The token endpoint alone, once for each: no lookup went anywhere.
    expect(
      company.requests.map(({ host, path }) => ({ host, path }))
    ).toStrictEqual(
      given.map(() => ({ host: sampleCompanyLoginHost, path: "/oauth/token" }))
    );
    expect(internet.sent).toStrictEqual([]);
  });

  it("is the connection's: the same account at another company's host is another connection, each calling its own host (CH7)", async () => {
    const person = someone();
    const accountId = `company-account-${crypto.randomUUID()}`;
    const atAcme = await connectCompany(person, `https://${acme}`, accountId);
    const atGlobex = await connectCompany(
      person,
      "globex.sample-company.test",
      accountId
    );
    expect(atGlobex).not.toBe(atAcme);
    company.requests.length = 0;
    const results = [
      await callTool({ id: atAcme, person }, "items.list", {}),
      await callTool({ id: atGlobex, person }, "items.list", {}),
    ];
    expect(
      results.map(({ output }): unknown => JSON.parse(output))
    ).toStrictEqual([
      { items: companyItems, next: null },
      { items: companyItems, next: null },
    ]);
    expect(
      company.requests.map(({ host, path }) => ({ host, path }))
    ).toStrictEqual([
      { host: acme, path: "/v1/items" },
      { host: "globex.sample-company.test", path: "/v1/items" },
    ]);
    expect(internet.sent).toStrictEqual([]);
  });

  it("is the host as a DNS name: an origin in capitals connects at its lowercase (CH7)", async () => {
    const person = someone();
    const id = await connectCompany(person, "https://Acme.sample-company.test");
    await callTool({ id, person }, "items.list", {});
    expect(
      company.requests.map(({ host, path }) => ({ host, path }))
    ).toStrictEqual([
      { host: sampleCompanyLoginHost, path: "/oauth/token" },
      { host: acme, path: "/v1/me" },
      { host: acme, path: "/v1/items" },
    ]);
    expect(internet.sent).toStrictEqual([]);
  });

  it("stays the one the connection signed in with when a refresh's answer names another: the call goes there with the new token (CH7)", async () => {
    const person = someone();
    const id = await connectCompany(person, `https://${acme}`);
    company.options.refreshedApiDomain = "https://globex.sample-company.test";
    // The access token runs out: the next call refreshes it first.
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(connectionTokens.connectionId, id));
    company.requests.length = 0;
    const result = await callTool({ id, person }, "items.list", {});
    expect(JSON.parse(result.output)).toStrictEqual({
      items: companyItems,
      next: null,
    });
    // Two from the sign-in, then the refresh's.
    const renewed = `Bearer ${company.issued[2]}`;
    expect(
      company.requests.map(({ host, path, authorization }) => ({
        host,
        path,
        authorization,
      }))
    ).toStrictEqual([
      {
        host: sampleCompanyLoginHost,
        path: "/oauth/token",
        authorization: null,
      },
      { host: acme, path: "/v1/items", authorization: renewed },
    ]);
    expect(internet.sent).toStrictEqual([]);
  });
});
