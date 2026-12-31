import { env, exports } from "cloudflare:workers";
import { inArray } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { clients } from "../../deployer/src/db/schema.ts";
import { accessTeam } from "../../deployer/test/access-config.ts";
import { accessJwt, mockAccess } from "../../deployer/test/access.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { emptyAdminSnapshot } from "../../deployer/test/snapshots.ts";
import { setChannelFn } from "../src/admin/deployer-acts.ts";
import { fetchClientGrid } from "../src/admin/deployer-reads.ts";
import worker from "../src/server.ts";
import { cloudflare, db, token } from "./admin-frame.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { liveClient } from "./live-client.ts";
import { callServerFn } from "./pages.ts";

mockAccess();

const origin = "https://ops.grasp.test";
const staffEmail = "staff@grasp.test";

/** A request to the admin carrying `jwt` as Access would, and `init`. */
const asStaff = (path: string, jwt: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set("cf-access-jwt-assertion", jwt);
  return new Request(`${origin}${path}`, { ...init, headers });
};

/** The status the admin answers `request` with, on an env with `changes`. */
const statusOf = async (request: Request, changes: Partial<Env> = {}) => {
  const response = await worker.fetch(request, { ...env, ...changes });
  return response.status;
};

describe("the Access JWT", () => {
  it("lets a staff member with a valid JWT in, to the page and to the server functions it reads with", async () => {
    const response = await exports.default.fetch(
      asStaff("/", await accessJwt(staffEmail))
    );
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toContain(
      "<title>Grasp admin</title>"
    );
    await expect(callServerFn(fetchClientGrid)).resolves.toBeInstanceOf(Array);
  });

  describe("without one", () => {
    // A live organization, its core on the fake: a request Access doesn't
    // vouch for must not reach it. Registered after the file's mockAccess,
    // so here the fake answers every outbound fetch: these requests carry
    // no JWT, so Access's keys are never asked for.
    mockCloudflare(token, cloudflare);
    useStoreSecrets({ deployer: token });
    // Each test's organization offboarded after it: its core is gone from
    // the fake once the test ends, and an active client left behind would
    // be read by the file's other tests.
    const made: string[] = [];
    afterEach(async () => {
      const ids = made.splice(0);
      if (ids.length > 0) {
        await db
          .update(clients)
          .set({ status: "offboarded" })
          .where(inArray(clients.id, ids));
      }
    });

    it("refuses every path, server functions, unknown pages and an organization's pages included, asking no core", async () => {
      const acme = await liveClient(cloudflare);
      made.push(acme.clientId);
      acme.core.admin = emptyAdminSnapshot("Acme");
      const paths = [
        "/",
        "/_serverFn/anything",
        "/clients/unknown",
        "/platform",
        "/new-organization",
        `/organizations/${acme.clientId}`,
        `/organizations/${acme.clientId}/details?tab=contract`,
      ];

      const answers = await Promise.all(
        paths.map(async (path) => {
          const response = await exports.default.fetch(`${origin}${path}`);
          return { status: response.status, body: await response.text() };
        })
      );

      expect({ answers, readers: acme.core.adminReaders }).toStrictEqual({
        answers: paths.map(() => ({ status: 403, body: "Forbidden" })),
        readers: [],
      });
    });
  });

  it("refuses a JWT Access didn't issue for the admin", async () => {
    const forged = await Promise.all([
      accessJwt(staffEmail, { stranger: true }),
      accessJwt(staffEmail, { claims: { aud: ["another-access-app"] } }),
      accessJwt(staffEmail, {
        claims: { iss: "https://attacker.cloudflareaccess.com" },
      }),
      accessJwt(staffEmail, { expiresIn: -60 }),
    ]);
    const statuses = await Promise.all(
      forged.map(async (jwt) => await statusOf(asStaff("/", jwt)))
    );
    expect(statuses).toStrictEqual([403, 403, 403, 403]);
  });

  it("refuses a JWT whose claims were changed after signing", async () => {
    const jwt = await accessJwt(staffEmail);
    const [header, , signature] = jwt.split(".");
    const payload = btoa(
      JSON.stringify({
        email: "admin@grasp.test",
        iss: accessTeam.issuer,
        aud: [accessTeam.audience],
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).replaceAll("=", "");
    const unsigned = `${btoa(JSON.stringify({ alg: "none" })).replaceAll("=", "")}.${payload}.`;
    const statuses = await Promise.all([
      statusOf(asStaff("/", `${header}.${payload}.${signature}`)),
      statusOf(asStaff("/", unsigned)),
    ]);
    expect(statuses).toStrictEqual([403, 403]);
  });

  it("refuses a JWT that names no person, such as a service token's", async () => {
    const jwt = await accessJwt(staffEmail, {
      claims: { email: undefined, common_name: "ci.access" },
    });
    await expect(statusOf(asStaff("/", jwt))).resolves.toBe(403);
  });

  it("refuses everything while Access isn't configured", async () => {
    const jwt = await accessJwt(staffEmail);
    const statuses = await Promise.all([
      statusOf(asStaff("/", jwt), { CF_ACCESS_AUD: undefined }),
      statusOf(asStaff("/", jwt), { CF_ACCESS_ISS: "" }),
    ]);
    expect(statuses).toStrictEqual([403, 403]);
  });
});

// An outside MCP client (Claude, ChatGPT, a bot) signs in to the MCP's
// application, on /mcp alone, and holds an opaque access token, which
// Access turns into that application's JWT on each request: a host
// outside Grasp, its logs or a staff member's bot can then ask what the
// MCP answers, and nothing more.
const mcpCall = (jwt: string) =>
  asStaff("/mcp", jwt, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

describe("the MCP's own Access application", () => {
  it("lets its token in at /mcp alone: never a page, a server function that reads or acts, or a live socket", async () => {
    const mcp = await accessJwt(staffEmail, { application: "mcp" });
    const statuses = {
      mcp: await statusOf(mcpCall(mcp)),
      page: await statusOf(asStaff("/", mcp)),
      live: await statusOf(
        asStaff("/live", mcp, { headers: { upgrade: "websocket", origin } })
      ),
    };
    const calls = await Promise.all([
      callServerFn(fetchClientGrid, undefined, { application: "mcp" })
        .then(() => "answered")
        .catch(String),
      callServerFn(
        setChannelFn,
        {
          clientId: "client-none",
          channel: "edge",
          fromChannel: "stable",
          fromPinnedReleaseId: null,
        },
        { application: "mcp" }
      )
        .then(() => "answered")
        .catch(String),
    ]);
    expect({ statuses, calls }).toStrictEqual({
      statuses: { mcp: 200, page: 403, live: 403 },
      calls: [
        "Error: The server function answered 403",
        "Error: The server function answered 403",
      ],
    });
  });

  it("takes no token of the pages' application at /mcp", async () => {
    const pages = await accessJwt(staffEmail);
    await expect(statusOf(mcpCall(pages))).resolves.toBe(403);
  });

  it("refuses every MCP call while the stage names the pages' application as the MCP's, so neither token reaches the other's paths", async () => {
    const same = { CF_ACCESS_MCP_AUD: accessTeam.audience };
    const pages = await accessJwt(staffEmail);
    const statuses = await Promise.all([
      statusOf(mcpCall(pages), same),
      statusOf(asStaff("/", pages), same),
    ]);
    expect(statuses).toStrictEqual([403, 200]);
  });

  it("refuses every MCP call while the stage names no MCP application, the pages still served", async () => {
    const unset = { CF_ACCESS_MCP_AUD: undefined };
    const [mcpJwt, staffJwt] = await Promise.all([
      accessJwt(staffEmail, { application: "mcp" }),
      accessJwt(staffEmail),
    ]);
    const statuses = await Promise.all([
      statusOf(mcpCall(mcpJwt), unset),
      statusOf(mcpCall(staffJwt), unset),
      statusOf(asStaff("/", staffJwt), unset),
    ]);
    expect(statuses).toStrictEqual([403, 403, 200]);
  });
});

describe("the local dev bypass", () => {
  const dev = { DEV_ACCESS_EMAIL: "dev@grasp.test" };

  it("lets requests to this machine in without a JWT", async () => {
    const statuses = await Promise.all(
      [
        "http://localhost:3000/",
        "http://127.0.0.1:3000/",
        "http://[::1]:3000/",
      ].map(async (url) => await statusOf(new Request(url), dev))
    );
    expect(statuses).toStrictEqual([200, 200, 200]);
  });

  it("refuses everything anywhere else, even with a valid JWT", async () => {
    const jwt = await accessJwt(staffEmail);
    const statuses = await Promise.all([
      statusOf(new Request(`${origin}/`), dev),
      statusOf(asStaff("/", jwt), dev),
      statusOf(new Request("http://localhost.attacker.test/"), dev),
    ]);
    expect(statuses).toStrictEqual([403, 403, 403]);
  });
});

describe("cross-site requests", () => {
  // Start's own check (src/start.ts), on a read (a GET) and a change (a
  // POST), past the Access check: what a page on another site could send
  // with a staff member's Access cookie, and a call nobody vouches for.
  it("refuses a read and a change called from another site, from nowhere it can tell, or by no one Access vouches for", async () => {
    const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
    const change = {
      clientId,
      channel: "edge" as const,
      fromChannel: "stable" as const,
      fromPinnedReleaseId: null,
    };
    const callers = [
      { from: "https://attacker.test" },
      { from: "https://attacker.test", fetchSite: "cross-site" },
      { fetchSite: "same-site" },
      { from: null },
      { email: null },
    ];
    const refusals = await Promise.all(
      callers.flatMap((caller) => [
        callServerFn(fetchClientGrid, undefined, caller)
          .then(() => "answered")
          .catch(String),
        callServerFn(setChannelFn, change, caller)
          .then(() => "answered")
          .catch(String),
      ])
    );
    expect(refusals).toStrictEqual(
      callers.flatMap(() => [
        "Error: The server function answered 403",
        "Error: The server function answered 403",
      ])
    );
  });

  it("lets the admin's own page call a read and a change, as the browser says it is or by its origin", async () => {
    const answers = await Promise.all([
      callServerFn(fetchClientGrid, undefined, { fetchSite: "same-origin" }),
      callServerFn(fetchClientGrid),
      callServerFn(
        setChannelFn,
        {
          clientId: "client-none",
          channel: "edge",
          fromChannel: "stable",
          fromPinnedReleaseId: null,
        },
        { fetchSite: "same-origin", from: null }
      ),
    ]);
    expect(answers.map((answer) => typeof answer)).toStrictEqual([
      "object",
      "object",
      "object",
    ]);
  });

  it("refuses a state change elsewhere from another origin, or none", async () => {
    const jwt = await accessJwt(staffEmail);
    const mcpJwt = await accessJwt(staffEmail, { application: "mcp" });
    const statuses = await Promise.all([
      statusOf(
        asStaff("/mcp", mcpJwt, {
          method: "POST",
          headers: {
            origin: "https://attacker.test",
            "content-type": "text/plain",
          },
        })
      ),
      statusOf(asStaff("/ask", jwt, { method: "POST" })),
      statusOf(
        asStaff("/ask", jwt, {
          method: "DELETE",
          headers: { origin: "http://ops.grasp.test" },
        })
      ),
    ]);
    expect(statuses).toStrictEqual([403, 403, 403]);
  });

  it("lets the admin's own pages change state", async () => {
    const jwt = await accessJwt(staffEmail);
    const response = await worker.fetch(
      asStaff("/ask", jwt, { method: "POST", headers: { origin } }),
      env
    );
    expect(response.status).toBe(200);
  });

  it("lets a link from another site open a page", async () => {
    const jwt = await accessJwt(staffEmail);
    const response = await worker.fetch(
      asStaff("/ask", jwt, {
        headers: { origin: "https://elsewhere.test" },
      }),
      env
    );
    expect(response.status).toBe(200);
  });
});

/** A signing key Access could publish, under key id `kid`. */
const signingKey = async (kid: string) => {
  const keys = await generateKeyPair("RS256", { extractable: true });
  return {
    kid,
    privateKey: keys.privateKey,
    jwk: {
      ...(await exportJWK(keys.publicKey)),
      kid,
      alg: "RS256",
      use: "sig",
    },
  };
};
type SigningKey = Awaited<ReturnType<typeof signingKey>>;

/** A JWT as `issuer`'s Access team would sign it with `key`. */
const signedBy = async (issuer: string, key: SigningKey): Promise<string> =>
  await new SignJWT({
    email: staffEmail,
    sub: `sub-${staffEmail}`,
    iss: issuer,
    aud: [accessTeam.audience],
  })
    .setProtectedHeader({ alg: "RS256", kid: key.kid })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(key.privateKey);

/**
 * A team of its own, so its keys are in no cache yet, serving `published`
 * at its keys URL as they stand when asked; each fetch counted.
 */
const freshTeam = (published: { current: SigningKey[]; failing?: boolean }) => {
  const issuer = `https://team-${crypto.randomUUID().slice(0, 8)}.cloudflareaccess.com`;
  const fetches = { count: 0 };
  const earlier = vi.mocked(globalThis.fetch).getMockImplementation();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { url, redirect } = new Request(input, init);
    // Never followed elsewhere: only the team's own address names its keys.
    if (url === `${issuer}/cdn-cgi/access/certs` && redirect === "manual") {
      fetches.count += 1;
      if (published.failing === true) {
        return new Response("unavailable", { status: 503 });
      }
      return Response.json({ keys: published.current.map(({ jwk }) => jwk) });
    }
    if (earlier === undefined) {
      throw new Error(`Unexpected outbound request to ${url}`);
    }
    return await earlier(input, init);
  });
  return { issuer, fetches };
};

describe("the Access signing keys", () => {
  it("verifies with keys no request fetched yet, every request at once doing so in its own right", async () => {
    const key = await signingKey("first");
    const { issuer } = freshTeam({ current: [key] });
    const jwt = await signedBy(issuer, key);

    const statuses = await Promise.all(
      Array.from(
        { length: 5 },
        async () => await statusOf(asStaff("/", jwt), { CF_ACCESS_ISS: issuer })
      )
    );

    expect(statuses).toStrictEqual([200, 200, 200, 200, 200]);
  });

  it("fetches the keys again once when a JWT names a key it hasn't kept, as after Access rotates them, and keeps them", async () => {
    const before = await signingKey("before");
    const after = await signingKey("after");
    const published = { current: [before] };
    const { issuer, fetches } = freshTeam(published);
    const on = { CF_ACCESS_ISS: issuer };

    const first = await statusOf(
      asStaff("/", await signedBy(issuer, before)),
      on
    );
    const fetchedFirst = fetches.count;
    const kept = await statusOf(
      asStaff("/", await signedBy(issuer, before)),
      on
    );
    const fetchedKept = fetches.count;
    // Access rotates: a JWT under the new key.
    published.current = [after];
    const rotated = await statusOf(
      asStaff("/", await signedBy(issuer, after)),
      on
    );
    const fetchedRotated = fetches.count;
    const again = await statusOf(
      asStaff("/", await signedBy(issuer, after)),
      on
    );

    expect({
      statuses: [first, kept, rotated, again],
      fetches: [fetchedFirst, fetchedKept, fetchedRotated, fetches.count],
    }).toStrictEqual({
      statuses: [200, 200, 200, 200],
      fetches: [1, 1, 2, 2],
    });
  });

  it("refuses JWTs under a key Access doesn't publish, fetching the keys again at most once in its cooldown", async () => {
    const published = await signingKey("published");
    const unknown = await signingKey("unknown");
    const { issuer, fetches } = freshTeam({ current: [published] });
    const on = { CF_ACCESS_ISS: issuer };
    await statusOf(asStaff("/", await signedBy(issuer, published)), on);

    const forged = await signedBy(issuer, unknown);

    const refused = await statusOf(asStaff("/", forged), on);
    const fetchedFirst = fetches.count;
    // Another forged JWT within the cooldown: refused, fetching nothing.
    const refusedAgain = await statusOf(asStaff("/", forged), on);

    expect({
      refused: [refused, refusedAgain],
      fetches: [fetchedFirst, fetches.count],
    }).toStrictEqual({
      refused: [403, 403],
      fetches: [2, 2],
    });
  });

  it("fetches the keys once for forged JWTs sent at once, the first starting the cooldown before its fetch", async () => {
    const published = await signingKey("published");
    const unknown = await signingKey("unknown");
    const { issuer, fetches } = freshTeam({ current: [published] });
    const on = { CF_ACCESS_ISS: issuer };
    await statusOf(asStaff("/", await signedBy(issuer, published)), on);
    const forged = await signedBy(issuer, unknown);

    const statuses = await Promise.all(
      Array.from(
        { length: 5 },
        async () => await statusOf(asStaff("/", forged), on)
      )
    );

    expect({ statuses, fetches: fetches.count }).toStrictEqual({
      statuses: [403, 403, 403, 403, 403],
      fetches: 2,
    });
  });

  it("starts the cooldown with a refetch that fails, so the next forged JWT fetches nothing", async () => {
    const published = await signingKey("published");
    const unknown = await signingKey("unknown");
    const team: { current: SigningKey[]; failing?: boolean } = {
      current: [published],
    };
    const { issuer, fetches } = freshTeam(team);
    const on = { CF_ACCESS_ISS: issuer };
    await statusOf(asStaff("/", await signedBy(issuer, published)), on);
    const forged = await signedBy(issuer, unknown);
    team.failing = true;

    const first = await statusOf(asStaff("/", forged), on);
    const fetchedFirst = fetches.count;
    const second = await statusOf(asStaff("/", forged), on);

    expect({
      statuses: [first, second],
      fetches: [fetchedFirst, fetches.count],
    }).toStrictEqual({ statuses: [403, 403], fetches: [2, 2] });
  });
});
