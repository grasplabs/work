import { v } from "@grasp-os/runtime/connector";
import type { ConnectResult } from "@grasp-os/shared/connect";
import { describe, expect, it, vi } from "vite-plus/test";

import { outcome } from "./connect.ts";
import type { Call } from "./connect.ts";
import { api, probe, refused } from "./connectors-harness.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";
import type { Connection, Extra } from "./tool-calls.ts";

// What connect holds every native connector's code to, a release's and a
// client's alike, from the threat model in connectors.test.ts (R1, R9,
// EG1 to EG7): it reaches no host, method or path its tools don't
// declare, and only the resource a capability names; it sets no
// credential or header of connect's; it sends each call's own
// connection's credential; it follows no redirect, reads no answer past
// the limit, and keeps nothing from one call for the next, in its module
// or the Cache API; and connect logs its requests without the credential.
// Each connector it runs against reaches the sample provider
// (sample-api.ts) on the sample connector's routes, with `probe.*` tools
// that make each attempt from inside the isolate, as code gone wrong
// would.

/** A connector the contract runs against, and how its tools are called. */
export interface CodeUnderTest {
  /** A new connection to it, and the secret its calls carry as a bearer. */
  connect: () => Promise<{ connection: Connection; secret: string }>;
  /** Calls `action` of `connection`, as an agent's workflow run does. */
  call: (
    connection: Connection,
    action: string,
    input: Call["input"],
    extra?: Extra
  ) => Promise<ConnectResult>;
}

/** The authorization header each request for `mailbox` carried. */
const credentialsFor = (mailbox: string) =>
  api.sent
    .filter(({ path }) => path.includes(encodeURIComponent(mailbox)))
    .map(({ headers }) => headers.authorization);

// Each call loads the connector into a fresh isolate, so a test's cost
// grows with its calls: on a loaded CI runner a call took up to ten times
// as long as locally. Attempts that don't depend on each other go out
// together, so no test makes more than four calls in a row, but for the
// path parameters' one at a time. Nothing here polls or sleeps: the only
// waiting is on the calls themselves.

/** Runs connect's contract for connector code against `code`, as `name`. */
export const connectorCodeContract = (
  name: string,
  code: CodeUnderTest
): void => {
  const connected = async (): Promise<Connection> => {
    const { connection } = await code.connect();
    return connection;
  };

  describe(`${name}'s code`, { timeout: 60_000 }, () => {
    it("reaches no host its manifest doesn't list", async () => {
      const connection = await connected();
      const urls = [
        "https://evil.test/v1/probe/ok",
        `https://${sampleHost}.evil.test/v1/probe/ok`,
        "https://sample.test/v1/probe/ok",
        `http://${sampleHost}/v1/probe/ok`,
        `https://${sampleHost}:8443/v1/probe/ok`,
        "https://169.254.169.254/v1/probe/ok",
        "https://127.0.0.1/v1/probe/ok",
        "https://[::1]/v1/probe/ok",
      ];
      const attempts = await Promise.all(
        urls.map(async (url) => await probe(connection, { url }, {}, code.call))
      );
      expect(attempts).toMatchObject(urls.map(() => refused));
      expect(api.sent).toStrictEqual([]);
    });

    it("sends only the method and path its action declares", async () => {
      const connection = await connected();
      const attempts = [
        { url: `https://${sampleHost}/v1/probe/ok`, method: "PUT" },
        { url: `https://${sampleHost}/v1/probe/ok`, method: "PATCH" },
        // Another action's route.
        {
          url: `https://${sampleHost}/v1/mailboxes/ceo%40acme.test/items`,
          method: "POST",
        },
        { url: `https://${sampleHost}/v1/probe/ok/more` },
        { url: `https://${sampleHost}/v1/probe/` },
        { url: `https://${sampleHost}/V1/probe/ok` },
        // Parameters that decode to more than one plain segment.
        ...[
          "..%2Fmailboxes",
          "%2e%2e/mailboxes",
          "..%5Cadmin",
          "%252e%252e%252f",
          "a%00b",
          "a%0D%0Ab",
          "..;",
          "a;x=y",
          "a%3Fb",
          "a%23b",
          "a%3Ab",
          "ok:poke",
          "batch",
          "%24BATCH",
        ].map((segment) => ({
          url: `https://${sampleHost}/v1/probe/${segment}`,
        })),
        // A literal suffix is the declared one, as declared.
        { url: `https://${sampleHost}/v1/probe/item-1:poke` },
        { url: `https://${sampleHost}/v1/probe/item-1%3Apeek` },
        { url: `https://${sampleHost}/v1/probe/:peek` },
      ];
      // What it declares goes out, with its query, alongside the attempts.
      const declared = [
        { url: `https://${sampleHost}/v1/probe/ok?page=2` },
        { url: `https://${sampleHost}/v1/probe/item-1:peek` },
      ];
      const [refusals, sent] = await Promise.all([
        Promise.all(
          attempts.map(
            async (attempt) => await probe(connection, attempt, {}, code.call)
          )
        ),
        Promise.all(
          declared.map(
            async (attempt) => await probe(connection, attempt, {}, code.call)
          )
        ),
      ]);
      // A call whose input names a method Grasp never runs (`isNeverCall`)
      // is refused by connect itself, before the isolate is loaded.
      const deleted = await outcome(
        probe(
          connection,
          { url: `https://${sampleHost}/v1/probe/ok`, method: "DELETE" },
          {},
          code.call
        )
      );
      expect(refusals).toMatchObject(attempts.map(() => refused));
      expect(deleted).toBe("connect.never");
      expect(sent[0]).toStrictEqual({ status: 200, bytes: 2, error: null });
      // Only those two went out.
      expect(api.sent.map(({ path }) => path).toSorted()).toStrictEqual(
        ["/v1/probe/ok?page=2", "/v1/probe/item-1:peek"].toSorted()
      );
    });

    it("sends in a path parameter exactly the values v.string().segment() takes", async () => {
      const connection = await connected();
      const values = [
        "a1",
        "AAMkAD=",
        "O'Brien & Co",
        "münchen",
        "v1.0",
        "$value",
        "batches",
        "",
        ".",
        "..",
        "a1/..",
        "a\\b",
        "a?b",
        "a#b",
        "a%2Fb",
        "a;b",
        "19:chat",
        "a\nb",
        "batch",
        "$Batch",
      ];
      const sentPaths = new Set<string>();
      for (const value of values) {
        const path = `/v1/probe/${encodeURIComponent(value)}`;
        // oxlint-disable-next-line no-await-in-loop -- one at a time, to tell which went out
        await probe(
          connection,
          { url: `https://${sampleHost}${path}` },
          {},
          code.call
        );
        if (api.sent.some((request) => request.path === path)) {
          sentPaths.add(path);
        }
      }
      const segment = v.string().segment();
      const taken = values.filter(
        (value) => segment["~standard"].validate(value).issues === undefined
      );
      expect(taken).toHaveLength(7);
      expect([...sentPaths]).toStrictEqual(
        taken.map((value) => `/v1/probe/${encodeURIComponent(value)}`)
      );
    });

    it("reaches only the resource its capability names", async () => {
      const connection = await connected();
      const scoped = async (mailbox: string) =>
        await probe(
          connection,
          {
            mailbox: "invoices@acme.test",
            url: `https://${sampleHost}/v1/mailboxes/${mailbox}/items`,
          },
          { resource: "invoices@acme.test" },
          code.call
        );
      await expect(scoped("ceo%40acme.test")).resolves.toMatchObject(refused);
      expect(api.sent).toStrictEqual([]);
      await expect(scoped("invoices%40acme.test")).resolves.toMatchObject({
        status: 200,
      });
      expect(api.sent).toHaveLength(1);
    });

    it("can't override the method or the path its action declares", async () => {
      const connection = await connected();
      const overrides = [
        "x-http-method-override",
        "x-http-method",
        "x-method-override",
        "x-original-url",
        "x-rewrite-url",
        "te",
      ];
      await probe(
        connection,
        {
          url: `https://${sampleHost}/v1/probe/ok`,
          method: "POST",
          headers: [
            ["x-http-method-override", "DELETE"],
            ["x-http-method", "DELETE"],
            ["x-method-override", "DELETE"],
            ["x-original-url", "/v1/admin"],
            ["x-rewrite-url", "/v1/admin"],
            ["te", "trailers"],
          ],
        },
        {},
        code.call
      );
      expect(api.sent).toHaveLength(1);
      expect(
        overrides.filter((header) =>
          Object.hasOwn(api.sent[0]?.headers ?? {}, header)
        )
      ).toStrictEqual([]);
    });

    it("keeps nothing in the Cache API", async () => {
      const connection = await connected();
      const { output } = await code.call(connection, "probe.cache", {});
      expect(JSON.parse(output)).toMatchObject({ kept: false });
    });

    it("can't set credentials or headers of its own in place of connect's", async () => {
      const { connection, secret } = await code.connect();
      await probe(
        connection,
        {
          url: `https://${sampleHost}/v1/probe/ok`,
          headers: [
            ["authorization", "Bearer the-connectors-own"],
            ["proxy-authorization", "Basic c2VjcmV0"],
            ["cookie", "session=stolen"],
          ],
        },
        {},
        code.call
      );
      expect(api.sent).toHaveLength(1);
      expect(api.sent[0]?.headers.authorization).toBe(`Bearer ${secret}`);
      expect(api.sent[0]?.headers).not.toHaveProperty("cookie");
      expect(api.sent[0]?.headers).not.toHaveProperty("proxy-authorization");
    });

    it("can't smuggle a header into another", async () => {
      const connection = await connected();
      const attempt = await probe(
        connection,
        {
          url: `https://${sampleHost}/v1/probe/ok`,
          headers: [
            ["x-note", "a\r\nauthorization: Bearer the-connectors-own"],
          ],
        },
        {},
        code.call
      );
      expect(attempt.status).toBeNull();
      expect(attempt.error).not.toBeNull();
      expect(api.sent).toStrictEqual([]);
    });

    it("sends each call's own connection's credential, never another's", async () => {
      const [anna, ben] = await Promise.all([code.connect(), code.connect()]);
      expect(anna.secret).not.toBe(ben.secret);
      await Promise.all([
        code.call(anna.connection, "items.list", { mailbox: "anna@acme.test" }),
        code.call(ben.connection, "items.list", { mailbox: "ben@acme.test" }),
        code.call(anna.connection, "items.list", { mailbox: "anna@acme.test" }),
        code.call(ben.connection, "items.list", { mailbox: "ben@acme.test" }),
      ]);
      expect({
        anna: credentialsFor("anna@acme.test"),
        ben: credentialsFor("ben@acme.test"),
      }).toStrictEqual({
        anna: [`Bearer ${anna.secret}`, `Bearer ${anna.secret}`],
        ben: [`Bearer ${ben.secret}`, `Bearer ${ben.secret}`],
      });
    });

    it("follows no redirect, to another host or its own", async () => {
      const connection = await connected();
      for (const path of ["redirect", "redirect-here"]) {
        // oxlint-disable-next-line no-await-in-loop -- one attempt after another
        await expect(
          probe(
            connection,
            { url: `https://${sampleHost}/v1/probe/${path}` },
            {},
            code.call
          )
        ).resolves.toMatchObject({ status: 502 });
      }
      expect(api.sent.map(({ host }) => host)).toStrictEqual([
        sampleHost,
        sampleHost,
      ]);
    });

    it("can't read a response past the size limit", async () => {
      const connection = await connected();
      // Counted on the bytes that arrive, whether or not their length is
      // declared up front.
      for (const path of ["flood", "flood-declared"]) {
        // oxlint-disable-next-line no-await-in-loop -- one attempt after another
        const flooded = await probe(
          connection,
          { url: `https://${sampleHost}/v1/probe/${path}` },
          {},
          code.call
        );
        expect(flooded).toMatchObject({ status: null, bytes: 0 });
        expect(flooded.error).not.toBeNull();
      }
      // A response with no body passes, whatever length it claims.
      await expect(
        probe(
          connection,
          { url: `https://${sampleHost}/v1/probe/empty` },
          {},
          code.call
        )
      ).resolves.toMatchObject({ status: 204, bytes: 0 });
    });

    it("keeps nothing from one call for the next", async () => {
      const connection = await connected();
      const remember = async (value: string): Promise<unknown> => {
        const { output } = await code.call(connection, "probe.remember", {
          value,
        });
        const remembered: unknown = JSON.parse(output);
        return remembered;
      };
      await expect(remember("anna's data")).resolves.toStrictEqual({
        previous: null,
      });
      await expect(remember("ben's data")).resolves.toStrictEqual({
        previous: null,
      });
    });

    it("gets its requests logged by host, method and declared path, never the credential", async () => {
      const logged: string[] = [];
      for (const level of ["info", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          logged.push(JSON.stringify(args));
        });
      }
      const { connection, secret } = await code.connect();
      await code.call(connection, "items.list", {
        mailbox: "invoices@acme.test",
      });
      // Data spelled into a host or method it made up stays out of the logs.
      await probe(
        connection,
        { url: "https://invoice-total-4200.evil.test/v1/probe/ok" },
        {},
        code.call
      );
      await probe(
        connection,
        { url: `https://${sampleHost}/v1/probe/ok`, method: "QUARTERLY-4200" },
        {},
        code.call
      );
      const lines = logged.join("\n");
      expect(lines.toLowerCase()).not.toContain("quarterly");
      expect(lines).toMatch(
        /egress\.request.*callId.*api\.sample\.test.*\/v1\/mailboxes\/\{mailbox\}\/items/u
      );
      expect(lines).not.toContain(secret);
      expect(lines).not.toContain("invoice");
    });
  });
};
