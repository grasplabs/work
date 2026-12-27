import { env } from "cloudflare:workers";
import { ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { clientDeploys, clients } from "../../deployer/src/db/schema.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { pin } from "../../deployer/test/edge.ts";
import { placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import {
  emptyAdminSnapshot,
  readySnapshot,
} from "../../deployer/test/snapshots.ts";
import { fetchClientGrid } from "../src/admin/deployer-reads.ts";
import { fetchClientAdmins } from "../src/clients/org-functions.ts";
import { cloudflare, token, db, staff, recordClient } from "./admin-frame.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { liveClient } from "./live-client.ts";
import { callServerFn } from "./pages.ts";

// What the admin's frame and overview read: the grid, and every client's
// core as the staff member. What they show of it is in the component
// tests (src/admin/overview.test.tsx); an organization's page in
// admin-pages-organization.test.ts, what its sections show in
// src/admin/sections.test.tsx, and a request Access doesn't vouch for in
// access.test.ts.

mockCloudflare(token, cloudflare);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

const caller = { email: staff.email };

describe("what the admin's frame reads", () => {
  useStoreSecrets({ deployer: token });
  // Only each test's own clients are listed: an earlier test's accounts
  // are gone from the fake, and the overview counts every client.
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(ne(clients.status, "offboarded"));
  });

  it("reads every organization, each core once as the staff member: one down as unreachable, one being set up as not deployed", async () => {
    const acme = await liveClient(cloudflare);
    acme.core.admin = emptyAdminSnapshot("Acme");
    const down = await liveClient(cloudflare);
    down.core.unhealthy = 1000;
    const waiting = await recordClient("provisioning");

    const grid = await callServerFn(fetchClientGrid, undefined, caller);
    const admins = await callServerFn(fetchClientAdmins, undefined, caller);

    expect({
      grid: grid
        .map(({ id, status }) => ({ id, status }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      admins: admins
        .map((admin) => ({
          id: admin.client.id,
          state: admin.state,
          error: admin.state === "unreachable" ? admin.error : null,
        }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
      readers: acme.core.adminReaders,
    }).toStrictEqual({
      grid: [
        { id: acme.clientId, status: "active" },
        { id: down.clientId, status: "active" },
        { id: waiting.clientId, status: "provisioning" },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
      admins: [
        { id: acme.clientId, state: "answered", error: null },
        { id: down.clientId, state: "unreachable", error: "core_error" },
        { id: waiting.clientId, state: "unreachable", error: "not_deployed" },
      ].toSorted((a, b) => a.id.localeCompare(b.id)),
      readers: [staff.email],
    });
  });

  it("reads a live organization's failed deploy only while it waits for staff, never one the pass makes again by itself, and how many releases behind its pin it runs", async () => {
    // Each live client brings its own release: these two first, so the
    // one counted behind has only the three below after its own.
    const failing = await liveClient(cloudflare);
    const faulted = await liveClient(cloudflare);
    const moved = await liveClient(cloudflare);
    moved.core.admin = readySnapshot("Moved");
    // Its deploy of a newer release failed, and nobody retried it.
    const next = await placedRelease("feat(core): failed to deploy");
    // Three releases on, each pinned to the last: three behind.
    await placedRelease("feat(core): one on");
    const last = await placedRelease("feat(core): three on");
    const at = new Date(Date.UTC(2026, 10, 30, 12, 0));
    /** `clientId`'s last deploy, of `releaseId`, failed with `error`. */
    const failedWith = (
      clientId: string,
      releaseId: string,
      error: string
    ) => ({
      clientId,
      releaseId,
      runId: `run-${crypto.randomUUID()}`,
      status: "failed" as const,
      error,
      startedAt: at,
      endedAt: at,
    });
    await db
      .insert(clientDeploys)
      .values([
        failedWith(moved.clientId, next, "attempt_lost: core"),
        failedWith(failing.clientId, last, "probe_unanswered"),
        failedWith(faulted.clientId, last, "cloudflare_429_971"),
      ]);
    for (const { clientId } of [moved, failing, faulted]) {
      // oxlint-disable-next-line no-await-in-loop -- one client at a time
      await pin(env, staff, { clientId, releaseId: last });
    }
    const current = await liveClient(cloudflare);

    const grid = await callServerFn(fetchClientGrid, undefined, caller);
    const rolloutOf = (clientId: string) =>
      grid.find(({ id }) => id === clientId)?.rollout;

    const failedOf = (clientId: string) => {
      const rollout = rolloutOf(clientId);
      return rollout && { failed: rollout.failed, retried: rollout.retried };
    };

    expect({
      moved: rolloutOf(moved.clientId),
      failing: failedOf(failing.clientId),
      faulted: failedOf(faulted.clientId),
      current: rolloutOf(current.clientId),
    }).toStrictEqual({
      // Pinned on since: the pass gives it its new release by itself.
      moved: { failed: null, retried: next, behind: 3, channelStopped: null },
      // On its target, for the release: it waits for staff.
      failing: {
        failed: { releaseId: last, error: "probe_unanswered" },
        retried: null,
      },
      // A platform fault: the pass tries it again by itself.
      faulted: { failed: null, retried: last },
      current: { failed: null, retried: null, behind: 0, channelStopped: null },
    });
  });
});
