/**
 * The admin as the browser journeys run it (vite.e2e.config.ts, built
 * and previewed): its own entry (src/server.ts) unchanged, with what the
 * admin's tests stand in for around it, and the deployer beside it in
 * this Worker, which the admin reaches through its `DEPLOYER` binding to
 * this Worker's own `Deployer` entrypoint, as in the admin's tests
 * (test/workers.ts). Never deployed: production runs the two Workers' own
 * entries, and a deploy refuses this build (scripts/cf-deploy.ts).
 *
 * - Cloudflare's API answers from the fake the tests use
 *   (test/cloudflare-api.ts), in place of `fetch` in this isolate, where
 *   the runs' steps run too, and clients' cores from its dispatch
 *   namespace, through the admin's `DISPATCHER` and at their hostnames
 *   as the router routes them. Requests to this machine go out as usual;
 *   anything else is refused.
 * - Access: a stand-in for Cloudflare Access in front of the admin, as in
 *   the admin's tests (apps/deployer/test/access.ts): it serves the test
 *   team's keys at their URL, and puts a JWT it signs for
 *   `staff@grasp.test` on every request to this machine, as Access puts
 *   one on each staff request. The admin and the deployer verify it as in
 *   production (src/access.ts): a build holds no dev bypass.
 * - `POST /__e2e/seed` seeds what a journey starts from,
 *   `POST /__e2e/seed-placed` the placed-client journey's,
 *   `POST /__e2e/seed-organizations` an organization's journeys' and
 *   `POST /__e2e/seed-create` the create journey's (test/e2e-seed.ts).
 *   `POST /__e2e/tick` runs the cron's rollout pass once.
 *   `POST /__e2e/core` holds a seeded core's snapshot answer for a while,
 *   or lets it answer at once again, and answers how many snapshots it
 *   answered so far.
 */
import { clientsNamespace, platformAccountId } from "@grasp-os/shared/names";
import { loopbackHosts } from "@grasp-os/shared/router";
import { env as adminEnv } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWK } from "jose";
import { z } from "zod";

import { rolloutPass } from "../../deployer/src/rollout/scheduler.ts";
import { accessTeam } from "../../deployer/test/access-config.ts";
import { base } from "../../deployer/test/cloudflare-api-kit.ts";
import type { CoreState } from "../../deployer/test/cloudflare-api-kit.ts";
import { fakeCloudflareApi } from "../../deployer/test/cloudflare-api.ts";
import server from "../src/server.ts";
import { seed, seedCreate, seedOrganizations, seedPlaced } from "./e2e-seed.ts";

export { AdminLive, AdminRuns, Deployer } from "../../deployer/src/index.ts";

/** The tokens the fake lets in, which the seed puts in Secrets Store. */
const tokens = {
  deployer: "e2e-deployer-token",
};

/** The fake, one for the isolate. */
const cloudflare = fakeCloudflareApi(tokens.deployer);

/** Who every journey's request comes from. */
const staffEmail = "staff@grasp.test";

const accessAlgorithm = "RS256";
const accessKeyId = "access-e2e-key";

/** The test team's keys, made on first use: a Worker makes no random values at startup. */
let accessKeys: { privateKey: CryptoKey; publicJwk: JWK } | undefined;

const teamKeys = async (): Promise<{
  privateKey: CryptoKey;
  publicJwk: JWK;
}> => {
  if (accessKeys === undefined) {
    const made = await generateKeyPair(accessAlgorithm, { extractable: true });
    const publicJwk = await exportJWK(made.publicKey);
    // Two first requests at once each made a pair: the first one kept is
    // the team's, for both.
    accessKeys ??= { privateKey: made.privateKey, publicJwk };
  }
  return accessKeys;
};

/** A JWT as Access issues it to staff on the admin's pages' application. */
const accessJwt = async (): Promise<string> => {
  const { privateKey } = await teamKeys();
  const now = Math.floor(Date.now() / 1000);
  return await new SignJWT({
    email: staffEmail,
    sub: `sub-${staffEmail}`,
    iss: accessTeam.issuer,
    aud: [accessTeam.audience],
  })
    .setProtectedHeader({ alg: accessAlgorithm, kid: accessKeyId })
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(privateKey);
};

const outbound = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.href.startsWith(`${base}/`)) {
    return await cloudflare.fetch(input, init);
  }
  if (url.href === `${accessTeam.issuer}/cdn-cgi/access/certs`) {
    const { publicJwk } = await teamKeys();
    return Response.json({
      keys: [
        { ...publicJwk, kid: accessKeyId, alg: accessAlgorithm, use: "sig" },
      ],
    });
  }
  if (loopbackHosts.has(url.hostname)) {
    return await outbound(input, init);
  }
  // DNS-over-HTTPS, as a create page looks up how a company signs in:
  // every domain the journeys use is on Google Workspace.
  if (url.hostname === "cloudflare-dns.com") {
    return Response.json({
      Status: 0,
      Answer: [{ type: 15, data: "1 aspmx.l.google.com." }],
    });
  }
  // A client's hostname answers as the router routes it to the core
  // the fake's namespace holds for it (a drift check reads core's
  // version there); the fake refuses any other host, as this did.
  return await cloudflare.fetch(input, init);
};

// Clients' cores answer from the fake's namespace in Grasp's account, as
// the deployer reaches them through its own binding of the namespace. The
// binding's `get` is replaced, not the binding: a workflow's steps get
// their own env, which shares the binding but not this module's object,
// so a binding swapped in here is one they never see, and they would ask
// the real (empty) namespace. The unit tests' mock does the same
// (apps/deployer/test/cloudflare-api-mock.ts).
const namespace = cloudflare.dispatcher(
  platformAccountId,
  clientsNamespace("production")
);
Reflect.set(adminEnv.DISPATCHER, "get", namespace.get);
// And the router, as the admin's service binding reaches it, likewise.
Reflect.set(adminEnv.ROUTER, "fetch", cloudflare.router);

/** The organizations seed's cores, by client. */
const cores = new Map<string, CoreState>();

/** What steering a seeded core takes: which, and how long it holds each answer, if that changes. */
const steerSchema = z.object({
  clientId: z.string(),
  holdMs: z.number().int().nonnegative().optional(),
});

/**
 * A seeded core, held for `holdMs` before each snapshot it answers (0
 * answers at once), and how many it answered so far.
 */
const steerCore = async (request: Request): Promise<Response> => {
  const { clientId, holdMs } = steerSchema.parse(await request.json());
  const core = cores.get(clientId);
  if (core === undefined) {
    return new Response("No such core", { status: 404 });
  }
  if (holdMs !== undefined) {
    core.adminHeld =
      holdMs === 0
        ? undefined
        : async () => {
            await scheduler.wait(holdMs);
          };
  }
  return Response.json({ reads: core.adminReaders.length });
};

export default {
  ...server,
  fetch: async (request: Request, env: Env) => {
    const url = new URL(request.url);
    // The journeys' own routes answer requests to this machine alone.
    if (
      url.pathname.startsWith("/__e2e/") &&
      !loopbackHosts.has(url.hostname)
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    if (url.pathname === "/__e2e/seed" && request.method === "POST") {
      // The seed offboards every client before it, so their accounts go
      // too: the fake starts again, as each test's does, and never runs
      // out of the databases it keeps clients' data in.
      cloudflare.reset();
      return Response.json(await seed(cloudflare, tokens));
    }
    // The deployer's cron's rollout pass, once: what a journey waits on,
    // as a deploy starts at the next tick (its apps/deployer/src/rollout/scheduler.ts).
    if (url.pathname === "/__e2e/tick" && request.method === "POST") {
      await rolloutPass(env);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/__e2e/seed-create" && request.method === "POST") {
      return Response.json(await seedCreate(cloudflare, tokens));
    }
    if (url.pathname === "/__e2e/seed-placed" && request.method === "POST") {
      return Response.json(await seedPlaced(cloudflare, tokens));
    }
    if (
      url.pathname === "/__e2e/seed-organizations" &&
      request.method === "POST"
    ) {
      const seeded = await seedOrganizations(cloudflare, tokens);
      cores.set(seeded.answered.clientId, seeded.answered.core);
      return Response.json({ answered: seeded.answered.clientId });
    }
    if (url.pathname === "/__e2e/core" && request.method === "POST") {
      return await steerCore(request);
    }
    // Access, in front of the admin: a staff member's JWT on each request
    // to this machine, in place of any the request carried. Any other
    // request goes in as it came, and the admin refuses it.
    if (!loopbackHosts.has(url.hostname)) {
      return await server.fetch(request, env);
    }
    const signedIn = new Request(request);
    signedIn.headers.set("cf-access-jwt-assertion", await accessJwt());
    return await server.fetch(signedIn, env);
  },
} satisfies ExportedHandler<Env>;
