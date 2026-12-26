import { connectionErrors } from "@grasp-os/shared/connections-api";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { sampleHostControlUrl, sampleHostDomain } from "./sample-host-fake.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// An app of the release that signs in with an API key at a server of the
// company's own: connect's sample host app (its test/fixtures), whose one
// host is a whole host (`{host}`), against its fake (test/sample-host-fake.ts).
// The catalog lists it with its template, for admins alone; an admin
// connects it through core with the key and the server's address, which
// connect checks against the template and seals with the key. The ways it
// can fail, which these start from: the key sent to a server other than the
// one given; a host that isn't a server's name (an IP address, a port, a
// path, a scheme) taken, or refused in words that don't say what to enter;
// the deployment's own address, or its Apps', taken for a server; a member
// naming a server the company's key goes to; and a host passed for what
// takes none (a connector's key).

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const slow = { timeout: 90_000 };

const app = "sample-host";

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** Each request the app was sent so far, oldest first. */
const received = async (): Promise<
  { host: string; path: string; key: string | null }[]
> => {
  const providers = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(providers)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  const answer = await providers.fetch(sampleHostControlUrl);
  return z
    .array(
      z.object({
        host: z.string(),
        path: z.string(),
        key: z.string().nullable(),
      })
    )
    .parse(await answer.json());
};

/** The requests the app is sent from now on, oldest first. */
const sentFrom = async () => {
  const { length } = await received();
  return async () => {
    const now = await received();
    return now.slice(length);
  };
};

/** A server of the company's own, of its own for each test. */
const server = (): string => `erp-${unique()}.${sampleHostDomain}`;

/** What `promise` failed with: its code and its words. */
const refusalOf = async (
  promise: Promise<unknown>
): Promise<{ code: string; words: string } | "ok"> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return {
      code: connectionErrors.codeOf(error) ?? String(error),
      words: error instanceof Error ? error.message : String(error),
    };
  }
};

/** The details of every refused connection to an address, oldest first. */
const refusedHosts = async (): Promise<Record<string, unknown>[]> => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, detail }) =>
        action === "connection.connect" &&
        detail?.provider === app &&
        detail.reason === "connection.host_invalid"
    )
    .map(({ detail }) => detail ?? {});
};

describe("an app at a server of the company's own", () => {
  it(
    "is in the catalog with its host template for admins alone, and an admin connects it with its key and the server's address, where the key goes and nowhere else",
    slow,
    async () => {
      const sent = await sentFrom();
      const admin = await signedInApi(idp, "admin");
      const key = `key-${unique()}`;
      const host = server();
      const { entries } = await admin.api.connections.catalog();
      const connected = await admin.api.connections.connectWithKey({
        source: "native",
        provider: app,
        scope: "shared",
        key,
        // As a person may type it: in capitals.
        hosts: { "{host}": host.toUpperCase() },
        returnTo: `/connectors/native:${app}`,
      });
      const connectionId =
        new URL(connected.url).searchParams.get("connection") ?? "";
      const listed = await admin.api.connections.list();
      const events = await allEvents();
      const entry = entries.find(({ id }) => id === app);
      const audited =
        events.find(
          ({ action, target }) =>
            action === "connection.connect" && target?.id === connectionId
        )?.detail ?? {};
      expect({
        entry: {
          auth: entry?.auth,
          hosts: entry?.hosts,
          sharedOnly: entry?.sharedOnly,
        },
        connection: listed
          .filter(({ id }) => id === connectionId)
          .map(({ source, provider, scope, accountName, status }) => ({
            source,
            provider,
            scope,
            accountName,
            status,
          })),
        sent: await sent(),
        audited: {
          provider: audited.provider,
          scope: audited.scope,
          host: audited["hosts.host"],
        },
      }).toStrictEqual({
        entry: {
          auth: "key",
          hosts: [{ template: "{host}", under: null }],
          sharedOnly: true,
        },
        connection: [
          {
            source: "native",
            provider: app,
            scope: "shared",
            accountName: "Acme ERP",
            status: "active",
          },
        ],
        // The account's lookup, with the key, at the server given alone.
        sent: [{ host, path: "/v1/whoami", key }],
        audited: { provider: app, scope: "shared", host },
      });
    }
  );

  it(
    "is the same account at another server as another connection, each connected with its own address",
    slow,
    async () => {
      const sent = await sentFrom();
      const admin = await signedInApi(idp, "admin");
      const key = `key-${unique()}`;
      const hosts = [server(), server()];
      const ids = [];
      for (const host of hosts) {
        // oxlint-disable-next-line no-await-in-loop -- one connection after another
        const { url } = await admin.api.connections.connectWithKey({
          source: "native",
          provider: app,
          scope: "shared",
          key,
          hosts: { "{host}": host },
        });
        ids.push(new URL(url).searchParams.get("connection"));
      }
      const reached = await sent();
      expect({
        distinct: new Set(ids).size,
        reached: reached.map(({ host }) => host),
      }).toStrictEqual({ distinct: 2, reached: hosts });
    }
  );

  it(
    "refuses an address that isn't a server's name, in words that say what to enter, before anything is sent",
    slow,
    async () => {
      const sent = await sentFrom();
      const admin = await signedInApi(idp, "admin");
      const host = server();
      const ownHost = new URL(clientOrigin).hostname;
      const given = [
        "10.0.0.8",
        `${host}:8443`,
        `https://${host}`,
        `https://${host}/v1`,
        `http://${host}`,
        "erp.localhost",
        // The deployment's own address, a name under it, and one under
        // the domain its Apps are served from: only core knows them.
        ownHost,
        `erp.${ownHost}`,
        // `testAppsOrigin`'s domain.
        "erp.graspusercontent.test",
      ];
      const keys = given.map(() => `key-${unique()}`);
      const before = await refusedHosts();
      const ends = [];
      for (const [index, address] of given.entries()) {
        ends.push(
          // oxlint-disable-next-line no-await-in-loop -- one attempt after another
          await refusalOf(
            admin.api.connections.connectWithKey({
              source: "native",
              provider: app,
              scope: "shared",
              key: keys[index] ?? "",
              hosts: { "{host}": address },
            })
          )
        );
      }
      const after = await refusedHosts();
      const recorded = after.slice(before.length);
      const words = connectionErrors.create("connection.host_invalid").message;
      expect({
        ends,
        sent: await sent(),
        recorded: recorded.length,
        // Neither what was typed for the server nor the key.
        told: recorded.filter((detail) =>
          [...given, ...keys].some((each) =>
            JSON.stringify(detail).includes(each)
          )
        ),
      }).toStrictEqual({
        ends: given.map(() => ({ code: "connection.host_invalid", words })),
        sent: [],
        // One each, by core for its own addresses, by connect for the rest.
        recorded: given.length,
        told: [],
      });
      expect(words).toContain("Enter only the server's name");
    }
  );

  it(
    "takes no address from a member: not for the company, nor for their own",
    slow,
    async () => {
      const sent = await sentFrom();
      const member = await signedInApi(idp, "user");
      const ownHost = new URL(clientOrigin).hostname;
      const ends = await Promise.all(
        (
          [
            ["shared", server()],
            ["personal", server()],
            // The deployment's own address, for the company: refused by
            // role, as any other address is.
            ["shared", ownHost],
          ] as const
        ).map(
          async ([scope, host]) =>
            await outcome(
              member.api.connections.connectWithKey({
                source: "native",
                provider: app,
                scope,
                key: `key-${unique()}`,
                hosts: { "{host}": host },
              })
            )
        )
      );
      expect({ ends, sent: await sent() }).toStrictEqual({
        ends: ["role.forbidden", "connection.invalid", "role.forbidden"],
        sent: [],
      });
    }
  );

  it(
    "takes an address only for each of the app's templates, and none for a connector's key",
    slow,
    async () => {
      const sent = await sentFrom();
      const admin = await signedInApi(idp, "admin");
      const asked = async (request: Record<string, unknown>): Promise<string> =>
        await outcome(
          // SAFETY: requests the page's types don't allow, as a client could send them.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          admin.api.connections.connectWithKey({
            scope: "shared",
            key: `key-${unique()}`,
            ...request,
          } as never)
        );
      const ends = await Promise.all([
        // None, and one for a template it doesn't have.
        asked({ source: "native", provider: app }),
        asked({
          source: "native",
          provider: app,
          hosts: { "{other}": server() },
        }),
        // A connector takes a key alone.
        asked({
          source: "connector",
          provider: "linear",
          hosts: { "{host}": server() },
        }),
        // An app the catalog lists, as another source.
        asked({ source: "connector", provider: app }),
      ]);
      expect({ ends, sent: await sent() }).toStrictEqual({
        ends: ends.map(() => "connection.invalid"),
        sent: [],
      });
    }
  );
});
