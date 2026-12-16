import type { AdminSnapshot } from "@grasp-os/shared/admin-snapshot";
import type { ProviderTrouble } from "@grasp-os/shared/ai-providers";
import type { AiStatusReport } from "@grasp-os/shared/ai-status-report";
import { env } from "cloudflare:workers";
import { eq, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { getClientSetup } from "../../deployer/src/clients/setup.ts";
import { adminDatabase } from "../../deployer/src/db/act.ts";
import { clientDeploys, clients } from "../../deployer/src/db/schema.ts";
import { rotateClientSecrets } from "../../deployer/src/deploy/rotation.ts";
import { importReleases } from "../../deployer/src/releases/import.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { moveTo } from "../../deployer/test/edge.ts";
import { mockGitHub } from "../../deployer/test/github.ts";
import { onChannel } from "../../deployer/test/hosting.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { publishRelease } from "../../deployer/test/releases.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import {
  aiStatusOf,
  emptyAdminSnapshot,
} from "../../deployer/test/snapshots.ts";
import { needsOf } from "../src/admin/setup-status.tsx";
import { mockCloudflare } from "./cloudflare.ts";
import { setupPage } from "./setup-page.ts";

const token = "test-deployer-token-admin-setup-5c1e90";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();
mockGitHub();

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };

/**
 * An active client running a new release, as a deploy made it live, whose
 * core answers the admin with `snapshot`.
 */
const liveClient = async (snapshot: AdminSnapshot) => {
  const release = await placedRelease("feat(core): the setup");
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const name = `Acme ${clientId}`;
  const { core } = await livePlacedClient(cloudflare, release, {
    id: clientId,
    name,
    signIn: null,
  });
  core.admin = snapshot;
  return { clientId, name, core, release };
};

/** A link into the company's own Grasp, to its audit trail. */
const toItsAuditTrail = /href="https:\/\/[^"/]+\/settings\/audit"/u;

/** The part of a page whose heading's id is `id`: from the region it names to its end. */
const sectionOf = (html: string, id: string): string => {
  const at = html.indexOf(`aria-labelledby="${id}"`);
  return at === -1 ? "" : html.slice(at, html.indexOf("</section>", at));
};

/** `html` without its tags, so words split by markup read as one line. */
const textOf = (html: string): string =>
  html.replaceAll(/<[^>]+>/gu, "").replaceAll("&#x27;", "'");

const sectionFor = async (clientId: string): Promise<string> =>
  sectionOf((await setupPage(clientId)) ?? "", "ai");

describe("an organization's Setup", () => {
  useStoreSecrets({ deployer: token });
  // The newest release is each test's own: an earlier test's clients are
  // gone from the fake, and are offboarded so nothing counts them.
  beforeEach(async () => {
    await db
      .update(clients)
      .set({ status: "offboarded" })
      .where(ne(clients.status, "offboarded"));
  });

  it("shows a company's own platform as the admin runs it, tab by tab", async () => {
    const acme = await liveClient(emptyAdminSnapshot("Acme"));

    const status = { html: (await setupPage(acme.clientId)) ?? "" };
    const history = { html: (await setupPage(acme.clientId, "history")) ?? "" };
    const releases = {
      html: (await setupPage(acme.clientId, "releases")) ?? "",
    };
    const settings = {
      html: (await setupPage(acme.clientId, "settings")) ?? "",
    };
    const header = textOf(sectionOf(status.html, "stands"));
    const workers = textOf(sectionOf(status.html, "workers"));
    const kept = textOf(sectionOf(status.html, "kept"));

    expect({
      header: [
        `${acme.clientId}.`,
        "Healthy",
        acme.release,
        "Stable",
        "Open Grasp",
        "Audit log",
      ].map((text) => header.includes(text)),
      // Audit log is the audit trail in its own Grasp.
      activity: toItsAuditTrail.test(sectionOf(status.html, "stands")),
      // Nothing of it is left to the old client pages.
      toOldPages: status.html.includes('href="/clients/'),
      // Nothing needs a look on a company that runs the newest release.
      needs: status.html.includes("Needs attention"),
      // Its account's numbers are said only once read, and only when
      // something is off: nothing of them before.
      numbers: status.html.includes("Live status checks"),
      // What runs in its account, and under it what its deploys keep there.
      workers: workers.includes("Check live versions"),
      kept: [
        "grasp-os-core",
        "grasp-os-connect",
        "grasp-os-files",
        "grasp-os-audit-archive",
      ].map((text) => kept.includes(text)),
      // No AI Gateway runs for it any more: its AI is its own provider's.
      gateway: `${workers}${kept}`.includes("AI Gateway"),
      history: {
        kept: history.html.includes('aria-labelledby="history"'),
        settingUp: history.html.includes("Setting it up"),
      },
      releases: {
        follows: releases.html.includes("Follows channel"),
        runs: textOf(sectionOf(releases.html, "recent")).includes(acme.release),
        runsThis: releases.html.includes("Running"),
        shouldRun: releases.html.includes("No release on this channel yet"),
        lastDeploy: releases.html.includes("None yet"),
        // Only the newest are listed, and the whole list is a link away.
        allReleases: sectionOf(releases.html, "recent").includes(
          'href="/platform/releases"'
        ),
      },
      settings: textOf(sectionOf(settings.html, "secrets")).includes(
        "Generation1Last rotatedNeverLiveYes"
      ),
      // Its mail as the gateway keeps it, and what staff do to it.
      mail: [
        "Sent today0 of 1,000",
        "StatusSending",
        "Daily limit",
        "Set limit",
        "Stop mail",
      ].map((text) => textOf(sectionOf(settings.html, "mail")).includes(text)),
    }).toStrictEqual({
      header: [true, true, true, true, true, true],
      activity: true,
      toOldPages: false,
      needs: false,
      numbers: false,
      workers: true,
      kept: [true, true, true, true],
      gateway: false,
      history: { kept: true, settingUp: false },
      releases: {
        follows: true,
        runs: true,
        runsThis: true,
        shouldRun: true,
        lastDeploy: true,
        allReleases: true,
      },
      settings: true,
      mail: [true, true, true, true, true],
    });
  });

  it("says what needs a look, most pressing first, and what staff did by hand", async () => {
    const acme = await liveClient(emptyAdminSnapshot("Acme"));
    const beta = await publishRelease({ notes: "fix(core): on beta" });
    await importReleases(env.RELEASES, db, "production");
    const rolloutId = await onChannel(beta.id, "beta");
    await rotateClientSecrets(db, staff, acme.clientId, new Date());
    await moveTo(env, staff, {
      clientId: acme.clientId,
      channel: "beta",
    });
    // Deploy of Beta's release failed, as Beta's rollout records it.
    const now = new Date();
    await db.insert(clientDeploys).values({
      clientId: acme.clientId,
      releaseId: beta.id,
      runId: `deploy-${crypto.randomUUID().slice(0, 8)}`,
      status: "failed",
      error: "cloudflare_400_10000",
      startedAt: now,
      endedAt: now,
      rolloutId,
    });
    const status = { html: (await setupPage(acme.clientId)) ?? "" };
    const history = { html: (await setupPage(acme.clientId, "history")) ?? "" };
    const settings = {
      html: (await setupPage(acme.clientId, "settings")) ?? "",
    };
    const needs = textOf(sectionOf(status.html, "needs"));
    const lines = [
      `Deploy of ${beta.id} failed`,
      "Rotated secrets are waiting for the next deploy to take effect.",
    ];
    const done = textOf(sectionOf(history.html, "history"));

    expect({
      standing: textOf(sectionOf(status.html, "stands")).includes(
        "Needs attention"
      ),
      needs: lines.map((line) => needs.includes(line)),
      inOrder: lines
        .map((line) => needs.indexOf(line))
        .every((at, index, all) => index === 0 || at > (all[index - 1] ?? 0)),
      channel: textOf(sectionOf(status.html, "stands")).includes("Beta"),
      done: ["Moved it to Beta.", "Rotated its secrets.", staff.email].map(
        (text) => done.includes(text)
      ),
      // Said in words, never as the log names it.
      created: done.includes("client.create"),
      secretsLive: textOf(sectionOf(settings.html, "secrets")).includes(
        "Generation2"
      ),
      waiting: textOf(sectionOf(settings.html, "secrets")).includes(
        "LiveWith the next deploy"
      ),
    }).toStrictEqual({
      standing: true,
      needs: [true, true],
      inOrder: true,
      channel: true,
      done: [true, true, true],
      created: false,
      secretsLive: true,
      waiting: true,
    });
  });

  it("lists a deploy that failed on the release it should run as needing someone, and not a platform fault, which is tried again by itself", async () => {
    const acme = await liveClient(emptyAdminSnapshot("Acme"));
    /** The clock its Setup is read at: noon, 30 November 2026, UTC. */
    const readAt = new Date(Date.UTC(2026, 10, 30, 12, 0));
    /** What its Setup lists as needing someone, of its deploy alone. */
    const needKinds = async () => {
      const setup = await getClientSetup(env, acme.clientId, readAt);
      return setup === null
        ? []
        : needsOf(setup)
            .map(({ kind }) => kind)
            .filter((kind) => kind === "deploy");
    };

    // A newer release reaches its channel, and the pass deploys it.
    const beta = await publishRelease({ notes: "fix(core): rolled out" });
    await importReleases(env.RELEASES, db, "production");
    const rolloutId = await onChannel(beta.id, "beta");
    await moveTo(env, staff, {
      clientId: acme.clientId,
      channel: "beta",
    });
    await db.insert(clientDeploys).values({
      clientId: acme.clientId,
      releaseId: beta.id,
      runId: `deploy-${crypto.randomUUID().slice(0, 8)}`,
      status: "deploying",
      startedAt: readAt,
      rolloutId,
    });
    // Failed on the release it should run: it waits for staff to retry.
    await db
      .update(clientDeploys)
      .set({ status: "failed", error: "cloudflare_400_10000", endedAt: readAt })
      .where(eq(clientDeploys.clientId, acme.clientId));
    const failedNeeds = await needKinds();
    // A platform fault instead: the pass tries it again by itself.
    await db
      .update(clientDeploys)
      .set({ error: "cloudflare_429_971" })
      .where(eq(clientDeploys.clientId, acme.clientId));
    const retryingNeeds = await needKinds();

    expect({ failedNeeds, retryingNeeds }).toStrictEqual({
      failedNeeds: ["deploy"],
      retryingNeeds: [],
    });
  });

  it("says its AI in one line from what its core reports: working, what its failing calls show since the first such failure, or not connected", async () => {
    const now = Date.now();
    const status = (
      lastOkAt: number | null,
      failure: {
        since: number;
        last: number;
        kind: string;
        shows: ProviderTrouble;
      } | null
    ): AiStatusReport =>
      aiStatusOf([
        {
          provider: "openai",
          kind: "organization",
          lastOkAt,
          lastFailedAt: failure?.last ?? null,
          lastFailure: failure?.kind ?? null,
          failingClass: failure?.shows ?? null,
          failingSince: failure?.since ?? null,
        },
        // Grasp's own key's calls say nothing of the company's AI.
        {
          provider: "anthropic",
          kind: "platform",
          lastOkAt: now,
          lastFailedAt: null,
          lastFailure: null,
          failingClass: null,
          failingSince: null,
        },
      ]);
    // Since its first such failure after the call that last worked, not
    // since its latest.
    const failingSince = now - 2 * 60 * 1000;
    // Its time only: within two minutes of midnight UTC it was yesterday,
    // and the line names the day too.
    const since = `${new Date(failingSince).toISOString().slice(11, 16)} UTC`;
    const failingAs = async (kind: string, shows: ProviderTrouble) => {
      const client = await liveClient(emptyAdminSnapshot("Acme"));
      client.core.ai = status(now - 60 * 60 * 1000, {
        since: failingSince,
        last: now - 1000,
        kind,
        shows,
      });
      return client;
    };
    const working = await liveClient(emptyAdminSnapshot("Acme"));
    working.core.ai = status(now - 5 * 60 * 1000 - 10 * 1000, null);
    const shown = [
      working,
      await failingAs("auth", "refused"),
      await failingAs("provider_down", "not_answering"),
      await failingAs("quota", "limiting"),
      await liveClient(emptyAdminSnapshot("Acme")),
    ];

    const sections: string[] = [];
    for (const { clientId } of shown) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      sections.push(await sectionFor(clientId));
    }
    const lines = sections.map(textOf);
    const expected = [
      "Organization providerOpenAI connected · working · last used 5 min ago",
      "Organization providerOpenAI connected · refusing the key since ",
      "Organization providerOpenAI connected · not answering since ",
      "Organization providerOpenAI connected · limiting requests since ",
      "Organization providernot connected yet",
    ];

    expect({
      lines: lines.map((line, at) => line?.includes(expected[at] ?? "")),
      since: lines.slice(1, 4).map((line) => line?.includes(since)),
      // Read only: nothing to press.
      buttons: sections.some((html) => html.includes("<button")),
    }).toStrictEqual({
      lines: [true, true, true, true, true],
      since: [true, true, true],
      buttons: false,
    });
  });

  it("reads the AI of a core on an earlier release, whose report says nothing of failing calls, as working", async () => {
    const now = Date.now();
    const client = await liveClient(emptyAdminSnapshot("Acme"));
    // As that release answers: no `failingClass` or `failingSince`.
    client.core.ai = {
      providers: [
        {
          provider: "openai",
          kind: "organization",
          lastOkAt: now - 5 * 60 * 1000 - 10 * 1000,
          lastFailedAt: null,
          lastFailure: null,
        },
      ],
    };

    const html = (await setupPage(client.clientId)) ?? "";

    expect(textOf(sectionOf(html, "ai"))).toContain(
      "Organization providerOpenAI connected · working · last used 5 min ago"
    );
  });

  it("reads the AI of a core that answers with a redirect elsewhere as unknown, never following it", async () => {
    const client = await liveClient(emptyAdminSnapshot("Acme"));
    client.core.aiRedirect = true;

    const html = (await setupPage(client.clientId)) ?? "";

    expect(textOf(sectionOf(html, "ai"))).toContain(
      "Organization providercouldn’t be read just now."
    );
  });

  // A tab it doesn't have opens on how it stands: src/admin/setup.test.tsx.
  it("reads the channel it is on now, and no Setup for a client the admin doesn't know", async () => {
    const acme = await liveClient(emptyAdminSnapshot("Acme"));
    await db
      .update(clients)
      .set({ channel: "edge" })
      .where(eq(clients.id, acme.clientId));

    const shown = (await setupPage(acme.clientId)) ?? "";
    const unknown = await setupPage("client-unknown");

    expect({
      channel: textOf(sectionOf(shown, "stands")).includes("Edge"),
      unknown,
    }).toStrictEqual({ channel: true, unknown: null });
  });
});
