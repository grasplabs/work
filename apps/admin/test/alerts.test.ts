import { manifestKey, MAX_MANIFEST_BYTES } from "@grasp-os/shared/release";
import { env } from "cloudflare:workers";
import { DrizzleQueryError, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { alert, deliverAlerts } from "../../deployer/src/alerts/alert.ts";
import { sendTestAlert } from "../../deployer/src/alerts/channels.ts";
import type { DiscordEmbed } from "../../deployer/src/alerts/discord.ts";
import { adminDatabase } from "../../deployer/src/db/act.ts";
import {
  alertChannels,
  alerts,
  auditEvents,
  clientDeploys,
  leases,
  releases,
} from "../../deployer/src/db/schema.ts";
import { reasonOf } from "../../deployer/src/releases/import-refusals.ts";
import { importReleases } from "../../deployer/src/releases/import.ts";
import { recordEnd } from "../../deployer/src/rollout/deploy.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { mockGitHub } from "../../deployer/test/github.ts";
import { client } from "../../deployer/test/hosting.ts";
import {
  buildRelease,
  nextReleaseId,
  putBlobs,
  putManifest,
} from "../../deployer/test/releases.ts";
import {
  setStoreSecret,
  useStoreSecrets,
} from "../../deployer/test/secrets-store.ts";
import {
  sendTestAlertFn,
  switchAlertChannelFn,
} from "../src/admin/deployer-acts.ts";
import { fetchAlertChannelsFn } from "../src/admin/deployer-reads.ts";
import { callServerFn } from "./pages.ts";
import { maintenancePage } from "./platform-page.ts";

const db = adminDatabase(env.DB);
const staff = { email: "ops@grasp.test" };
/** The alerts' Discord webhook; never a real one. */
const webhook =
  "https://discord.com/api/webhooks/1234567890/alerts-test-token-5b7c";

/** A post to Discord's webhook, as the fake keeps it. */
interface DiscordPost {
  content?: string;
  embeds?: DiscordEmbed[];
  allowed_mentions: unknown;
}

/** `text` as Discord shows it: each escape its character. */
const shown = (text: string) =>
  text.replaceAll(/\\(?<character>.)/gu, "$<character>");

/** Each card's title in `posts`, a post's cards together. */
const titlesOf = (posts: readonly DiscordPost[]) =>
  posts.map(({ embeds }) => embeds?.map(({ title }) => title));

/**
 * What Discord was sent, how each request would follow a redirect, and
 * how it answers: 204 unless a test says otherwise.
 */
const discord: {
  posts: DiscordPost[];
  redirects: RequestRedirect[];
  answer: () => Response;
} = {
  posts: [],
  redirects: [],
  answer: () => new Response(null, { status: 204 }),
};

/**
 * The alert mail's binding as a deploy binds it, keeping each message it
 * was given; `whileSending` runs while a message is on its way.
 */
const mailbox = (whileSending?: () => Promise<void>) => {
  const sent: EmailMessageBuilder[] = [];
  const binding: SendEmail = {
    send: async (message: EmailMessage | EmailMessageBuilder) => {
      // Taken a moment later, as Email Sending takes a message.
      await (whileSending?.() ?? Promise.resolve());
      if ("subject" in message) {
        sent.push(message);
      }
      return { messageId: `message-${sent.length}` };
    },
  };
  return {
    sent,
    env: {
      ...env,
      ALERTS_MAIL: binding,
      ALERTS_MAIL_FROM: "alerts@mail.grasp.test",
      ALERTS_MAIL_TO: "alerts@grasp.test",
    },
  };
};

/** Switches channel `channel` on or off, as staff do on the Maintenance page. */
const switchChannel = async (channel: "mail" | "discord", on: boolean) => {
  await callServerFn(switchAlertChannelFn, { channel, on }, staff);
};

/** The Discord webhook in Secrets Store, as Deploy platform puts it there. */
const withWebhook = async () => {
  await setStoreSecret(
    env.DISCORD_ALERTS_WEBHOOK,
    "DISCORD_ALERTS_WEBHOOK",
    webhook
  );
};

/** A release record of id `id`, as an import leaves one. */
const releaseRecord = async (id: string) => {
  await db
    .insert(releases)
    .values({
      id,
      commitSha: "0".repeat(40),
      notes: "",
      manifestSha256: "0".repeat(64),
      builtAt: new Date(),
      importedAt: new Date(),
    })
    .onConflictDoNothing();
};

/** Client `clientId`'s deploy of `releaseId` as a run of its own, ended with `error` (null: it worked). */
const deployEnded = async (
  clientId: string,
  releaseId: string,
  error: string | null
) => {
  await releaseRecord(releaseId);
  const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
  await db.delete(clientDeploys).where(eq(clientDeploys.clientId, clientId));
  await db.insert(clientDeploys).values({
    clientId,
    releaseId,
    runId,
    status: "deploying",
    startedAt: new Date(),
  });
  await recordEnd(db, { clientId, runId, releaseId }, error);
};

/** The characters of `embed` Discord counts toward its limits. */
const weight = (embed: DiscordEmbed) =>
  embed.title.length +
  embed.description.length +
  embed.fields.reduce(
    (total, { name, value }) => total + name.length + value.length,
    0
  );

/** How many lines of `text` tell a change ann@grasp.test made. */
const annLines = (text: string) =>
  text.split("\n").filter((line) => line.startsWith("ann@")).length;

/** Change `n` to Stable: Stable moved to 26.11.(n + 1) by ann@grasp.test. */
const change = (n: number) => ({
  kind: "stable_change" as const,
  changeId: `change-${String(n)}`,
  change: {
    action: "channel.promote" as const,
    fromReleaseId: "26.11.1",
    releaseId: `26.11.${String(n + 1)}`,
  },
  by: "ann@grasp.test",
});

/** Runs an import at `now`, with the failures it logs kept out of the test output. */
const runImport = async (now: Date) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {
    // Failed imports are logged; the tests read the alerts instead.
  });
  try {
    return await importReleases(env.RELEASES, db, "production", { now });
  } finally {
    errors.mockRestore();
  }
};

/** Delivers as the cron's runs do, with the refusals it logs kept out of the test output. */
const deliver = async (on: Env = env, now = new Date()) => {
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {
    // Refusals are logged; the tests read what each channel got.
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {
    // Giving up is logged too.
  });
  try {
    await deliverAlerts(on, now);
  } finally {
    warnings.mockRestore();
    errors.mockRestore();
  }
};

describe("staff alerts", () => {
  // A stand-in for Discord's webhook, set up before Access's stand-in,
  // which passes every other request on to it.
  beforeEach(async () => {
    discord.posts = [];
    discord.answer = () => new Response(null, { status: 204 });
    discord.redirects = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== webhook) {
        throw new Error(`Unexpected outbound request to ${request.url}`);
      }
      discord.redirects.push(request.redirect);
      discord.posts.push(await request.json());
      return discord.answer();
    });
    await db.delete(alerts);
    await db.delete(alertChannels);
  });
  mockAccess();
  mockGitHub();
  useStoreSecrets({ deployer: "test-deployer-token-alerts-3c9e" });

  it("tells each channel that's on of a release that didn't import, once however often it fails, and once of its import", async () => {
    const mail = mailbox();
    await withWebhook();
    await switchChannel("mail", true);
    await switchChannel("discord", true);
    const release = await buildRelease({
      notes: "feat(core): alerts on a missing blob",
      migrations: {
        "0000_only.sql": `-- ${crypto.randomUUID()}
CREATE TABLE t (id TEXT);`,
      },
    });
    const [key, bytes] =
      [...release.blobs].find(([blobKey]) =>
        blobKey.startsWith("blobs/migrations/")
      ) ?? [];
    if (key === undefined || bytes === undefined) {
      throw new Error("expected a migration");
    }
    await putBlobs(release);
    await env.RELEASES.delete(key);
    await putManifest(release);
    const start = Date.now();
    const minutes = (count: number) => new Date(start + count * 60_000);

    // Three failed attempts, each run delivering after it.
    for (const at of [0, 1, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- runs in order
      await runImport(minutes(at));
      // oxlint-disable-next-line no-await-in-loop -- runs in order
      await deliver(mail.env);
    }
    const whileFailing = {
      mail: mail.sent.map(({ subject }) => subject),
      discord: discord.posts.length,
    };
    await env.RELEASES.put(key, bytes);
    await runImport(minutes(10));
    await deliver(mail.env);
    await deliver(mail.env);

    expect({
      whileFailing,
      mail: mail.sent.map(({ subject, to }) => ({ subject, to })),
      discord: titlesOf(discord.posts),
    }).toStrictEqual({
      whileFailing: {
        mail: [`Release didn't import: ${release.id}`],
        discord: 1,
      },
      mail: [
        {
          subject: `Release didn't import: ${release.id}`,
          to: "alerts@grasp.test",
        },
        { subject: `Release imported: ${release.id}`, to: "alerts@grasp.test" },
      ],
      discord: [
        [`Release didn't import: ${release.id}`],
        [`Release imported: ${release.id}`],
      ],
    });
    // Told and recovered: nothing of it is kept.
    await expect(db.select().from(alerts)).resolves.toStrictEqual([]);
  });

  it("tells of a failed deploy once, with the organization, code and its Setup, pinging nobody, and of the next deploy that works", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    const clientId = await client();

    // The admin on its own hostname, which the links name.
    const hosted = { ...env, ADMIN_HOST: "admin.grasp.test" };

    await deployEnded(clientId, "26.11.7", "d1_migration_failed");
    await deliver(hosted);
    await deployEnded(clientId, "26.11.7", "d1_migration_failed");
    await deliver(hosted);
    await deployEnded(clientId, "26.11.8", null);
    await deliver(hosted);
    // Another deploy that works says nothing more.
    await deployEnded(clientId, "26.11.9", null);
    await deliver(hosted);

    const setup = `https://admin.grasp.test/organizations/${clientId}/setup`;
    // Its name (its id here) shown as typed: Discord's markdown escaped.
    const shownName = clientId.replaceAll("-", "\\-");
    expect(
      discord.posts.map(({ embeds, allowed_mentions }) => ({
        allowed_mentions,
        cards: embeds?.map(({ title, url, color, fields, description }) => ({
          title,
          url,
          color,
          fields: fields.map(({ name }) => name),
          link: description.endsWith(`[Open in the admin dashboard](${setup})`),
        })),
      }))
    ).toStrictEqual([
      {
        allowed_mentions: { parse: [] },
        cards: [
          {
            title: `Deploy failed: ${shownName}`,
            url: setup,
            color: 0xed_42_45,
            fields: ["Organization ID", "Code", "Stage"],
            link: true,
          },
        ],
      },
      {
        allowed_mentions: { parse: [] },
        cards: [
          {
            title: `Deploy recovered: ${shownName}`,
            url: setup,
            color: 0x57_f2_87,
            fields: ["Organization ID", "Stage"],
            link: true,
          },
        ],
      },
    ]);
    const [failure] = discord.posts[0]?.embeds ?? [];
    expect(failure?.fields.map(({ value }) => value)).toStrictEqual([
      `\`${clientId}\``,
      "`d1_migration_failed`",
      "production",
    ]);
  });

  it("tells that setting an organization up needs a person once an episode, again in a new one, and once that it's set up, to the channel told", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    const clientId = await client();
    const needs = (since: number) => ({
      kind: "setup_needs_person" as const,
      clientId,
      reason: "stuck" as const,
      code: "probe_unanswered",
      since,
    });

    await alert(db, needs(1));
    await deliver();
    await alert(db, needs(1));
    await deliver();
    await alert(db, needs(2));
    await deliver();
    await alert(db, { kind: "set_up", clientId });
    await deliver();

    expect(
      titlesOf(discord.posts).map((titles) => titles?.map(shown))
    ).toStrictEqual([
      [`Setup needs a person: ${clientId}`],
      [`Setup needs a person: ${clientId}`],
      [`Set up: ${clientId}`],
    ]);
  });

  it("tells of a rollout's halt and of a 429 block once each, however often a pass sees them, and of a halt after a resume again", async () => {
    const mail = mailbox();
    await switchChannel("mail", true);
    const at = new Date(Date.UTC(2026, 10, 28, 9, 0));
    const halt = {
      kind: "rollout_halted",
      rolloutId: "r-alerted",
      channel: "stable",
      releaseId: "26.11.7",
      done: 4,
      failed: 3,
      since: Date.UTC(2026, 10, 28, 8, 0),
    } as const;
    const block = {
      kind: "rollout_blocked",
      until: Date.UTC(2026, 10, 28, 9, 5),
    } as const;

    await alert(db, halt, at);
    await alert(db, block, at);
    await deliver(mail.env, at);
    await alert(db, halt, at);
    await alert(db, block, at);
    await deliver(mail.env, at);
    // Resumed at 8:30, and halted again.
    await alert(
      db,
      { ...halt, failed: 1, since: Date.UTC(2026, 10, 28, 8, 30) },
      at
    );
    await deliver(mail.env, at);

    expect(
      mail.sent.map(({ subject, text }) => ({ subject, text }))
    ).toStrictEqual([
      {
        subject: "Rollout halted: Stable 26.11.7",
        text: "The Stable rollout of 26.11.7 halted at 09:00 UTC: 3 organizations failed on it since 28 Nov 08:00 UTC, and 4 are done.\n\nNothing new starts on Stable until someone resumes the rollout or promotes another release on the Platform page.\n\nStage: production",
      },
      {
        subject: "Rollouts paused: Cloudflare's rate limit",
        text: "Cloudflare refused the deployer token at 09:00 UTC for making too many requests, so no organization starts deploying until 28 Nov 09:05 UTC.\n\nDeploys under way wait it out and go on by themselves. Nobody needs to do anything.\n\nStage: production",
      },
      {
        subject: "Rollout halted: Stable 26.11.7",
        text: "The Stable rollout of 26.11.7 halted at 09:00 UTC: 1 organization failed on it since 28 Nov 08:30 UTC, and 4 are done.\n\nNothing new starts on Stable until someone resumes the rollout or promotes another release on the Platform page.\n\nStage: production",
      },
    ]);
  });

  it("never tells a channel switched on after the change, nor one switched off since: only that it was switched off", async () => {
    const mail = mailbox();
    await withWebhook();
    await switchChannel("discord", true);
    await alert(db, {
      kind: "deploy_failed",
      clientId: "nobody-told",
      releaseId: "26.11.1",
      code: "probe_failed",
    });
    await switchChannel("mail", true);
    await switchChannel("discord", false);
    await deliver(mail.env);
    await switchChannel("discord", true);
    await deliver(mail.env);

    expect({ mail: mail.sent, discord: titlesOf(discord.posts) }).toStrictEqual(
      {
        mail: [],
        // Switched off, Discord is told so, and nothing else.
        discord: [["Alerts switched off: Discord"]],
      }
    );
  });

  it("keeps a change for a channel that's on but can't send yet, and sends it once it can", async () => {
    await switchChannel("discord", true);
    await alert(db, {
      kind: "import_failed",
      releaseId: "26.11.4",
      message: "Something failed",
      retryAt: Date.now() + 50_000,
    });

    // Its webhook isn't there (or can't be read) yet.
    await deliver();
    const before = discord.posts.length;
    await withWebhook();
    await deliver(env, new Date(Date.now() + 61_000));

    expect({ before, after: titlesOf(discord.posts) }).toStrictEqual({
      before: 0,
      after: [["Release didn't import: 26.11.4"]],
    });
  });

  it("drops a recovery with its failure when no channel took the failure", async () => {
    // Discord on, but its webhook isn't there yet: the failure waits.
    await switchChannel("discord", true);
    const clientId = "nobody-told-recovered";
    await alert(db, {
      kind: "deploy_failed",
      clientId,
      releaseId: "26.11.5",
      code: "probe_failed",
    });
    await deliver();
    await alert(db, { kind: "deployed", clientId, releaseId: "26.11.6" });
    const rows = await db.select().from(alerts);
    await withWebhook();
    await deliver();

    expect({ rows, discord: discord.posts }).toStrictEqual({
      rows: [],
      discord: [],
    });
  });

  it("sends a recovery to exactly the channels that took the failure, not one still waiting on it", async () => {
    const mail = mailbox();
    await withWebhook();
    await switchChannel("mail", true);
    await switchChannel("discord", true);
    discord.answer = () => new Response("busy", { status: 500 });
    await alert(db, {
      kind: "import_failed",
      releaseId: "26.11.6",
      message: "Something failed",
      retryAt: Date.now() + 50_000,
    });
    // Mail takes the failure; Discord refuses it.
    await deliver(mail.env);
    const discordTries = discord.posts.length;
    await alert(db, { kind: "imported", releaseId: "26.11.6" });
    discord.answer = () => new Response(null, { status: 204 });
    await deliver(mail.env);
    await deliver(mail.env);

    expect({
      mail: mail.sent.map(({ subject }) => subject),
      discordTries,
      discordAfter: discord.posts.length,
      rows: await db.select().from(alerts),
    }).toStrictEqual({
      mail: ["Release didn't import: 26.11.6", "Release imported: 26.11.6"],
      discordTries: 1,
      discordAfter: 1,
      rows: [],
    });
  });

  it("sends the recovery to the channels that took a failure an urgent one replaced, before the urgent one went out", async () => {
    const mail = mailbox();
    await switchChannel("mail", true);
    const clientId = await client();
    await deployEnded(clientId, "26.11.7", "smoke_check_failed");
    await deliver(mail.env);
    // Its restore failed too; the next deploy works before anything is
    // told of that.
    await alert(db, {
      kind: "restore_failed",
      clientId,
      releaseId: "26.11.7",
      code: "probe_unanswered",
    });
    await deployEnded(clientId, "26.11.8", null);
    await deliver(mail.env);

    expect({
      mail: mail.sent.map(({ subject }) => subject),
      rows: await db.select().from(alerts),
    }).toStrictEqual({
      mail: [`Deploy failed: ${clientId}`, `Deploy recovered: ${clientId}`],
      rows: [],
    });
  });

  it("tells an organization's urgent failure after another told, once each, and the same one again never", async () => {
    const mail = mailbox();
    await switchChannel("mail", true);
    const clientId = await client();
    const refused = {
      kind: "restore_refused",
      clientId,
      releaseId: "26.11.7",
      code: "probe_release_mismatch",
    } as const;
    await alert(db, refused);
    await deliver(mail.env);
    // The same again, as each pass or retry may report it.
    await alert(db, refused);
    await deliver(mail.env);
    // A fix released to it fails too, and so does its restore.
    await alert(db, {
      kind: "restore_failed",
      clientId,
      releaseId: "26.11.8",
      code: "probe_unanswered",
    });
    await deliver(mail.env);

    expect(mail.sent.map(({ subject }) => subject)).toStrictEqual([
      `Urgent: deploy failed, restore refused: ${clientId}`,
      `Urgent: deploy and restore failed: ${clientId}`,
    ]);
  });

  it("tells of an organization whose restore was refused as still running the release before, not urgent, and of any other restore that failed as urgent: it may serve nothing", async () => {
    const mail = mailbox();
    await switchChannel("mail", true);
    const at = new Date(Date.UTC(2026, 11, 2, 1, 12));
    const refused = await client();
    const broken = await client();
    await alert(
      db,
      {
        kind: "restore_failed",
        clientId: refused,
        releaseId: "26.12.61",
        code: "startup_cpu_exceeded",
        runs: "26.12.60",
      },
      at
    );
    await alert(
      db,
      {
        kind: "restore_failed",
        clientId: broken,
        releaseId: "26.12.61",
        code: "probe_identity_mismatch",
      },
      at
    );
    await deliver(mail.env, at);

    expect(
      mail.sent.map(({ subject, text }) => [
        subject,
        ...(text ?? "").split("\n\n").slice(0, 2),
      ])
    ).toStrictEqual([
      [
        `Deploy failed, previous release kept: ${refused}`,
        `The deploy of 26.12.61 to ${refused} failed at 01:12 UTC. Cloudflare refused the new version because it took too long to start. This usually passes on a retry. Putting the previous release back was refused too, so ${refused} still runs 26.12.60.`,
        "Someone needs to retry it on its Setup page once what stopped it is fixed.",
      ],
      [
        `Urgent: deploy and restore failed: ${broken}`,
        `The deploy of 26.12.61 to ${broken} failed at 01:12 UTC. A health check was answered by another organization, or by a version that doesn't identify itself. Putting the previous release back failed too.`,
        "It may serve nothing. Someone needs to look at its Setup page now.",
      ],
    ]);
  });

  it("keeps no row once a failure recovers while both channels are off", async () => {
    await alert(db, {
      kind: "deploy_failed",
      clientId: "both-off",
      releaseId: "26.11.7",
      code: "probe_failed",
    });
    const failingRows = await db.select().from(alerts);
    const whileFailing = failingRows.length;
    await alert(db, {
      kind: "deployed",
      clientId: "both-off",
      releaseId: "26.11.8",
    });

    expect({
      whileFailing,
      after: await db.select().from(alerts),
    }).toStrictEqual({ whileFailing: 1, after: [] });
  });

  it("sends the recovery to a channel whose failure was on its way when the recovery came", async () => {
    let recovered = false;
    const mail = mailbox(async () => {
      if (!recovered) {
        recovered = true;
        // The deploy that works lands while the failure's mail is sent.
        await alert(db, {
          kind: "deployed",
          clientId: "in-flight",
          releaseId: "26.11.10",
        });
      }
    });
    await switchChannel("mail", true);
    await alert(db, {
      kind: "deploy_failed",
      clientId: "in-flight",
      releaseId: "26.11.9",
      code: "probe_failed",
    });

    await deliver(mail.env);
    await deliver(mail.env);

    expect({
      mail: mail.sent.map(({ subject }) => subject),
      rows: await db.select().from(alerts),
    }).toStrictEqual({
      mail: ["Deploy failed: in-flight", "Deploy recovered: in-flight"],
      rows: [],
    });
  });

  it("takes a redirect from Discord's webhook as a refusal, never following it", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    discord.answer = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.test/hook" },
      });
    await alert(db, {
      kind: "import_failed",
      releaseId: "26.11.11",
      message: "Something failed",
      retryAt: Date.now() + 50_000,
    });

    await deliver();
    discord.answer = () => new Response(null, { status: 204 });
    const later = new Date(Date.now() + 61_000);
    await deliver(env, later);
    await deliver(env, later);

    expect({
      redirects: discord.redirects,
      tries: discord.posts.length,
    }).toStrictEqual({ redirects: ["manual", "manual"], tries: 2 });
  });

  it("tells of a release refused for its manifest's size in plain words and its code, never the error's class", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    const id = nextReleaseId();
    await env.RELEASES.put(manifestKey(id), "x".repeat(MAX_MANIFEST_BYTES + 1));

    await runImport(new Date());
    await deliver();

    const cards = discord.posts.map(({ embeds }) =>
      embeds?.map(({ title, description, fields }) => ({
        title,
        // When it failed and is tried next, by the clock of the run.
        first: shown(description.split("\n\n")[0] ?? "").replaceAll(
          /<t:\d+:t>/gu,
          "<t:…:t>"
        ),
        fields: fields.map(({ name, value }) => `${name}: ${value}`),
      }))
    );
    expect(cards).toStrictEqual([
      [
        {
          title: `Release won't import: ${id}`,
          first: `${id} didn't import at <t:…:t>, and won't be tried again. Its manifest is larger than the 1.9 MB a manifest may be.`,
          fields: ["Code: `manifest_too_large`", "Stage: production"],
        },
      ],
    ]);
  });

  it("carries an error's message redacted, on one line, and at most 300 characters", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    const token = `ghp_${"a".repeat(36)}`;
    const at = new Date(Date.UTC(2026, 10, 28, 9, 0));
    await alert(
      db,
      {
        kind: "import_failed",
        releaseId: "26.11.12",
        message: `R2 answered with ${token} for\nAuthorization: Bearer ${"b".repeat(40)}\n${"y".repeat(400)}`,
        retryAt: at.getTime() + 50_000,
      },
      at
    );
    const [row] = await db.select().from(alerts);

    await deliver(env, at);

    const [card] = discord.posts[0]?.embeds ?? [];
    const safe = `R2 answered with [redacted] for Authorization: [redacted] ${"y".repeat(400)}`;
    expect({
      first: shown(card?.description.split("\n\n")[0] ?? ""),
      fields: card?.fields.map(({ name }) => name),
      stored: [row?.event.includes("ghp_"), row?.event.includes("bbbb")],
    }).toStrictEqual({
      first: `26.11.12 didn't import at <t:1795856400:t>. It failed with this error: ${safe.slice(0, 299)}…`,
      fields: ["Stage"],
      stored: [false, false],
    });
  });

  it("tells of releases that failed in the same run in one message, a line each", async () => {
    const mail = mailbox();
    await withWebhook();
    await switchChannel("mail", true);
    await switchChannel("discord", true);
    const at = new Date(Date.UTC(2026, 10, 28, 7, 33));
    await alert(
      db,
      {
        kind: "import_failed",
        releaseId: "26.11.952",
        code: "blob_mismatch",
        message: "releases/26.11.952/blobs/abc is missing",
        retryAt: at.getTime() + 50_000,
      },
      at
    );
    await alert(
      db,
      {
        kind: "import_failed",
        releaseId: "26.11.953",
        code: "storage_read_failed",
        message: "releases/26.11.953/manifest.json: get failed",
        retryAt: at.getTime() + 50_000,
      },
      at
    );

    await deliver(mail.env, at);

    const [card] = discord.posts[0]?.embeds ?? [];
    expect({
      posts: discord.posts.length,
      cards: discord.posts[0]?.embeds?.length,
      title: card?.title,
      description: shown(card?.description ?? "").split("\n\n"),
      fields: card?.fields.map(({ name, value }) => `${name}: ${value}`),
      mail: mail.sent.map(({ subject }) => subject),
    }).toStrictEqual({
      posts: 1,
      cards: 1,
      title: "Releases didn't import: 26.11.952, 26.11.953",
      description: [
        "26.11.952 didn't import at <t:1795851180:t>. One of its files is missing, or isn't the size or checksum its manifest says: the upload may be incomplete.\n26.11.953 didn't import at <t:1795851180:t>. The release storage (R2) failed a read 4 times in a row.",
        "It is tried again automatically, from about <t:1795851240:t> and then less often. Until it imports, no release channel gets it: if the reason won't pass by itself, someone needs to fix it.",
      ],
      // Their codes differ: each line says why.
      fields: ["Stage: production"],
      mail: ["Releases didn't import: 26.11.952, 26.11.953"],
    });
    // Mail writes the same times in UTC, saying so.
    expect(mail.sent[0]?.text?.split("\n\n").slice(0, 2)).toStrictEqual([
      "26.11.952 didn't import at 07:33 UTC. One of its files is missing, or isn't the size or checksum its manifest says: the upload may be incomplete.\n26.11.953 didn't import at 07:33 UTC. The release storage (R2) failed a read 4 times in a row.",
      "It is tried again automatically, from about 07:34 UTC and then less often. Until it imports, no release channel gets it: if the reason won't pass by itself, someone needs to fix it.",
    ]);
  });

  it("tells all of many releases that failed in one run, in as many posts as Discord takes", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    const at = new Date(Date.UTC(2026, 10, 28, 7, 33));
    const ids = Array.from(
      { length: 20 },
      (_, index) => `26.11.${900 + index}`
    );
    for (const releaseId of ids) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await alert(
        db,
        {
          kind: "import_failed",
          releaseId,
          message: `${releaseId} ${"m".repeat(300)}`,
          retryAt: at.getTime() + 50_000,
        },
        at
      );
    }

    await deliver();

    const rows = await db.select().from(alerts);
    const lines = discord.posts
      .flatMap(({ embeds }) => embeds ?? [])
      .flatMap(
        ({ description }) => description.split("\n\n")[0]?.split("\n") ?? []
      );
    expect({
      several: discord.posts.length > 1,
      told: lines.map((line) => shown(line).split(" ", 1)[0]),
      // Every one told: none left to send.
      left: rows.filter(({ pending }) => pending !== "[]"),
    }).toStrictEqual({ several: true, told: ids, left: [] });
  });

  it("tells a buffer the Worker couldn't allocate by its own words, not as a failed read of the release storage", async () => {
    const release = await buildRelease({
      notes: "feat(core): a blob too big to hold",
    });
    await putBlobs(release);
    await putManifest(release);
    // The release storage answers; the Worker can't hold a blob's bytes.
    const store: Parameters<typeof importReleases>[0] = {
      list: async (options) => await env.RELEASES.list(options),
      head: async (key) => await env.RELEASES.head(key),
      get: async (key: string) => {
        const object = await env.RELEASES.get(key);
        if (object === null || key.endsWith("manifest.json")) {
          return object;
        }
        await object.body.cancel();
        return Object.assign(object, {
          arrayBuffer: () => {
            throw new RangeError("Array buffer allocation failed");
          },
        });
      },
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {
      // Logged; the test reads the alert.
    });
    try {
      await importReleases(store, db, "production");
    } finally {
      errors.mockRestore();
    }

    const [row] = await db.select().from(alerts);
    expect(row === undefined ? null : JSON.parse(row.event)).toMatchObject({
      kind: "import_failed",
      releaseId: release.id,
      message: "Array buffer allocation failed",
    });
    expect(row?.event.includes("storage_read_failed")).toBeFalsy();
  });

  it("tells a buffer the Worker couldn't allocate while hashing a static file by its own words, never blaming the file", async () => {
    const release = await buildRelease({
      notes: "feat(web): a page too big to encode",
      assets: { "/index.html": `<html>${crypto.randomUUID()}</html>` },
    });
    await putBlobs(release);
    await putManifest(release);
    // Hashing a served file encodes it as base64, which can't allocate.
    const encode = vi.spyOn(globalThis, "btoa").mockImplementation(() => {
      throw new RangeError("Array buffer allocation failed");
    });
    try {
      await runImport(new Date());
    } finally {
      encode.mockRestore();
    }

    const [row] = await db
      .select()
      .from(alerts)
      .where(eq(alerts.key, `import:${release.id}`));
    const event: unknown = row === undefined ? null : JSON.parse(row.event);
    expect(event).toMatchObject({
      kind: "import_failed",
      releaseId: release.id,
      message: "Array buffer allocation failed",
    });
    expect(row?.event.includes("blob_mismatch")).toBeFalsy();
  });

  it("tells a failed query by the database's words, never by its SQL", () => {
    const query = new DrizzleQueryError(
      "insert into releases (id, manifest) values (?, ?)",
      ["26.11.41", "{}"],
      new Error(
        "D1_ERROR: UNIQUE constraint failed: releases.id: SQLITE_CONSTRAINT"
      )
    );

    expect([
      reasonOf(query),
      reasonOf(new DrizzleQueryError("select secret from t", [])),
      reasonOf(new Error("outer", { cause: new Error("inner") })),
      reasonOf("thrown text"),
    ]).toStrictEqual([
      "D1_ERROR: UNIQUE constraint failed: releases.id: SQLITE_CONSTRAINT",
      "A query to the deployer's database failed.",
      "inner",
      "thrown text",
    ]);
  });

  it("tells of releases that recovered in the same run in one message, how long each failed", async () => {
    await withWebhook();
    await switchChannel("discord", true);
    const failed = async (releaseId: string, at: Date) => {
      await alert(
        db,
        {
          kind: "import_failed",
          releaseId,
          code: "manifest_too_large",
          message: "too large",
          retryAt: at.getTime() + 50_000,
        },
        at
      );
    };
    await failed("26.11.952", new Date(Date.UTC(2026, 10, 28, 7, 33)));
    await failed("26.11.953", new Date(Date.UTC(2026, 10, 28, 8, 28)));
    await deliver();
    const recoveredAt = new Date(Date.UTC(2026, 10, 28, 9, 23));
    await alert(db, { kind: "imported", releaseId: "26.11.952" }, recoveredAt);
    await alert(db, { kind: "imported", releaseId: "26.11.953" }, recoveredAt);

    await deliver(env, recoveredAt);

    const [, recovered] = discord.posts;
    const [card] = recovered?.embeds ?? [];
    expect({
      posts: discord.posts.length,
      cards: recovered?.embeds?.length,
      title: card?.title,
      description: shown(card?.description ?? "").split("\n\n"),
      fields: card?.fields.map(({ name, value }) => `${name}: ${value}`),
      rows: await db.select().from(alerts),
    }).toStrictEqual({
      posts: 2,
      cards: 1,
      title: "Releases imported: 26.11.952, 26.11.953",
      description: [
        "26.11.952 imported at <t:1795857780:t>, after failing for 1 hour 50 minutes.\n26.11.953 imported at <t:1795857780:t>, after failing for 55 minutes.",
        "Nobody needs to do anything.",
      ],
      fields: ["Stage: production"],
      rows: [],
    });
  });

  it("tries a channel that refuses for a day, backing off, while the other channel is told once", async () => {
    const mail = mailbox();
    await withWebhook();
    await switchChannel("mail", true);
    await switchChannel("discord", true);
    discord.answer = () => new Response("busy", { status: 500 });
    const at = new Date(Date.UTC(2026, 10, 30, 9, 0));
    const hours = (n: number) => new Date(at.getTime() + n * 3_600_000);
    const pending = async () =>
      await db.select({ pending: alerts.pending }).from(alerts);
    await alert(
      db,
      {
        kind: "deploy_failed",
        clientId: "told-later",
        releaseId: "26.11.2",
        code: "probe_failed",
      },
      at
    );

    for (let minute = 0; minute <= 10; minute += 1) {
      // oxlint-disable-next-line no-await-in-loop -- runs in order
      await deliver(mail.env, hours(minute / 60));
    }
    const triedInTenMinutes = discord.posts.length;
    await deliver(mail.env, hours(23));
    const beforeADay = await pending();
    const [first, last] = [discord.posts[0], discord.posts.at(-1)].map(
      (post) => /<t:\d+:\w>/u.exec(post?.embeds?.[0]?.description ?? "")?.[0]
    );
    await deliver(mail.env, hours(25));

    expect({
      mail: mail.sent.length,
      triedInTenMinutes,
      times: [first, last],
      beforeADay,
      afterADay: await pending(),
      tried: discord.posts.length,
    }).toStrictEqual({
      mail: 1,
      // At 0, 1, 3 and 7 minutes.
      triedInTenMinutes: 4,
      // When it failed: with its day once that's 23 hours ago.
      times: ["<t:1796029200:t>", "<t:1796029200:f>"],
      beforeADay: [{ pending: '["discord"]' }],
      // Given up on; it still fails, so the same failure isn't told again.
      afterADay: [{ pending: "[]" }],
      tried: 6,
    });
  });

  it("sends a change once when runs overlap, and leaves it to the next run while another delivers", async () => {
    const mail = mailbox();
    await switchChannel("mail", true);
    await alert(db, {
      kind: "import_failed",
      releaseId: "26.11.3",
      message: "Something failed",
      retryAt: Date.now() + 50_000,
    });

    // Another run is delivering: this one leaves everything to it.
    await db.insert(leases).values({
      id: "alerts",
      holder: "another-run",
      expiresAt: new Date(Date.now() + 60_000),
    });
    await deliver(mail.env);
    const whileHeld = mail.sent.length;
    await db.delete(leases).where(eq(leases.id, "alerts"));
    await Promise.all([deliver(mail.env), deliver(mail.env)]);

    expect({ whileHeld, after: mail.sent.length }).toStrictEqual({
      whileHeld: 0,
      after: 1,
    });
  });

  it("switches channels and sends test alerts, audited, saying plainly when a channel isn't set up", async () => {
    const tester = { email: "tester@grasp.test" };
    const states = async () => {
      const read = await callServerFn(fetchAlertChannelsFn, undefined, tester);
      return read.map(({ channel, on, ready }) => ({ channel, on, ready }));
    };
    const before = await states();
    // Off already: switching it off changes nothing, and audits nothing.
    await callServerFn(
      switchAlertChannelFn,
      { channel: "mail", on: false },
      tester
    );
    const unset = await callServerFn(
      sendTestAlertFn,
      { channel: "discord" },
      tester
    );
    await withWebhook();
    await callServerFn(
      switchAlertChannelFn,
      { channel: "discord", on: true },
      tester
    );
    // Switching it on again changes nothing, and audits nothing.
    await callServerFn(
      switchAlertChannelFn,
      { channel: "discord", on: true },
      tester
    );
    const sent = await callServerFn(
      sendTestAlertFn,
      { channel: "discord" },
      tester
    );
    const events = await db
      .select({
        action: auditEvents.action,
        actor: auditEvents.actor,
        target: auditEvents.target,
        detail: auditEvents.detail,
      })
      .from(auditEvents)
      .where(eq(auditEvents.actor, tester.email))
      .orderBy(sql`rowid`);

    expect({
      before,
      unset,
      sent,
      after: await states(),
      posts: titlesOf(discord.posts),
      events,
    }).toStrictEqual({
      before: [
        { channel: "mail", on: false, ready: false },
        { channel: "discord", on: false, ready: false },
      ],
      unset: "not_ready",
      sent: "sent",
      after: [
        { channel: "mail", on: false, ready: false },
        { channel: "discord", on: true, ready: true },
      ],
      posts: [
        [
          "Test: Deploy failed: Sample organization",
          "Test: Deploy recovered: Sample organization",
        ],
      ],
      events: [
        {
          action: "alerts.test",
          actor: tester.email,
          target: "discord",
          detail: JSON.stringify({ outcome: "not_ready" }),
        },
        {
          action: "alerts.on",
          actor: tester.email,
          target: "discord",
          detail: null,
        },
        {
          action: "alerts.test",
          actor: tester.email,
          target: "discord",
          detail: JSON.stringify({ outcome: "sent" }),
        },
      ],
    });
  });

  it("sends a test as a real alert looks, marked as a test, and records no alert or failure", async () => {
    const tester = { email: "sample-tester@grasp.test" };
    const mail = mailbox();
    await withWebhook();
    const hosted = { ...mail.env, ADMIN_HOST: "admin.grasp.test" };
    const outcomes = [
      await sendTestAlert(hosted, tester, "discord"),
      await sendTestAlert(hosted, tester, "mail"),
    ];
    // A real failure, delivered, for the cards to match.
    await switchChannel("discord", true);
    const clientId = await client();
    await alert(db, {
      kind: "deploy_failed",
      clientId,
      releaseId: "26.11.7",
      code: "d1_migration_failed",
    });
    await deliver(hosted);
    const [test, real] = discord.posts;
    const [failure, recovery] = test?.embeds ?? [];
    const [sent] = mail.sent;
    const audited = await db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(eq(auditEvents.actor, tester.email));

    expect({
      outcomes,
      cards: test?.embeds?.map(({ title, color, url, description }) => ({
        title,
        color,
        url,
        first: description.split("\n")[0],
      })),
      fields: failure?.fields.map(({ name, inline }) => ({ name, inline })),
      recoveryFields: recovery?.fields.map(({ name }) => name),
      mentions: test?.allowed_mentions,
      mail: { subject: sent?.subject, first: sent?.text?.split("\n")[0] },
      audited,
    }).toStrictEqual({
      outcomes: ["sent", "sent"],
      cards: [
        {
          title: "Test: Deploy failed: Sample organization",
          color: 0x99_aa_b5,
          url: "https://admin.grasp.test/platform/maintenance#alerts",
          first:
            "**A test, sent by hand from the admin dashboard: no organization is affected and nothing failed.**",
        },
        {
          title: "Test: Deploy recovered: Sample organization",
          color: 0x99_aa_b5,
          url: "https://admin.grasp.test/platform/maintenance?sample=recovery#alerts",
          first:
            "**A test, sent by hand from the admin dashboard: no organization is affected and nothing failed.**",
        },
      ],
      fields: real?.embeds?.[0]?.fields.map(({ name, inline }) => ({
        name,
        inline,
      })),
      recoveryFields: ["Organization ID", "Stage"],
      mentions: { parse: [] },
      mail: {
        subject: "Test: Deploy failed: Sample organization",
        first:
          "A test, sent by hand from the admin dashboard: no organization is affected and nothing failed.",
      },
      audited: [{ action: "alerts.test" }, { action: "alerts.test" }],
    });
    // Only the real failure is an alert.
    await expect(
      db.select({ key: alerts.key }).from(alerts)
    ).resolves.toStrictEqual([{ key: `deploy:${clientId}` }]);
  });

  it("says on the Maintenance page which channel is on, and that one on but not set up sends nothing", async () => {
    await switchChannel("discord", true);
    const html = await maintenancePage();
    const text = html.replaceAll(/<[^>]*>/gu, " ").replaceAll(/\s+/gu, " ");
    const part = text.slice(
      text.indexOf("Alerts"),
      text.indexOf("Shared secrets")
    );

    expect(part).toContain(
      "Mail Not set up. Onboard the sending domain in Cloudflare’s Email Sending"
    );
    expect(part).toContain(
      "Discord On, but not set up: nothing is sent. Add DISCORD_ALERTS_WEBHOOK to the stage’s 1Password Environment, then run Deploy platform."
    );
    expect(part).toContain("Send a test to Mail");
    expect(part).toContain("Send a test to Discord");
  });

  it("tells a channel switched off so first, saying who did it, however the switch stands, and only then nothing more", async () => {
    const mail = mailbox();
    await switchChannel("mail", true);
    await switchChannel("mail", false);
    await deliver(mail.env);
    await alert(db, {
      kind: "deploy_failed",
      clientId: "after-off",
      releaseId: "26.11.1",
      code: "probe_failed",
    });
    await deliver(mail.env);
    const [row] = await db.select().from(alerts);

    expect({
      mail: mail.sent.map(({ subject }) => subject),
      text: (mail.sent[0]?.text ?? "").split("\n\n").slice(1, 2),
      // Told on every channel it was for: the notice is gone.
      notice: row?.key.startsWith("off:") ?? false,
    }).toStrictEqual({
      mail: ["Alerts switched off: Mail"],
      text: [
        "Nobody needs to do anything if this was planned. If nobody at Grasp meant to, switch it on again on the Maintenance page and check who can sign in to the admin.",
      ],
      notice: false,
    });
  });

  it("keeps a change to Stable for every channel set up, switched on or not, tries it for a day backing off while Discord refuses, sends several waiting as one message, and drops it once told everywhere", async () => {
    const mail = mailbox();
    await withWebhook();
    // Both off: a change to Stable still goes to both.
    const at = new Date(Date.UTC(2026, 10, 30, 9, 0));
    await db.insert(alerts).values(
      [1, 2, 3].map((n) => ({
        key: `stable:change-${String(n)}`,
        failing: true,
        event: JSON.stringify(change(n)),
        changedAt: at,
        pending: JSON.stringify(["mail", "discord"]),
        attempts: 0,
        told: "[]",
      }))
    );
    discord.answer = () => new Response("down", { status: 503 });
    const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
    for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await deliverAlerts(mail.env, minutes(n));
    }
    const triedWhileDown = discord.posts.length;
    const stillKept = await db.select({ key: alerts.key }).from(alerts);
    discord.answer = () => new Response(null, { status: 204 });
    await deliverAlerts(mail.env, minutes(90));
    const after = await db.select({ key: alerts.key }).from(alerts);

    expect({
      mail: mail.sent.map(({ subject, text }) => ({
        subject,
        lines: (text ?? "")
          .split("\n")
          .filter((line) => line.startsWith("ann@")).length,
      })),
      // At 0, 1, 3 and 7 minutes: backing off, never every minute.
      triedWhileDown,
      stillKept: stillKept.length,
      told: titlesOf(discord.posts.slice(-1)),
      after,
    }).toStrictEqual({
      mail: [
        {
          subject: "Stable changed: 26.11.2, 26.11.3, 26.11.4",
          lines: 3,
        },
      ],
      triedWhileDown: 4,
      stillKept: 3,
      told: [["Stable changed: 26.11.2, 26.11.3, 26.11.4"]],
      after: [],
    });
  });

  it("gives a change to Stable up a day after it was recorded, while a channel still refuses it", async () => {
    await withWebhook();
    const at = new Date(Date.UTC(2026, 10, 30, 9, 0));
    await db.insert(alerts).values({
      key: "stable:given-up",
      failing: true,
      event: JSON.stringify({
        kind: "stable_change",
        changeId: "given-up",
        change: {
          action: "channel.promote",
          fromReleaseId: null,
          releaseId: "26.11.9",
        },
        by: "ann@grasp.test",
      }),
      changedAt: at,
      pending: JSON.stringify(["discord"]),
      attempts: 30,
      told: "[]",
    });
    discord.answer = () => new Response("down", { status: 503 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {
      // Giving up is logged.
    });
    await deliverAlerts(env, new Date(at.getTime() + 23 * 3_600_000));
    const beforeADay = await db
      .select({ pending: alerts.pending })
      .from(alerts);
    await deliverAlerts(env, new Date(at.getTime() + 25 * 3_600_000));
    const afterADay = await db.select({ pending: alerts.pending }).from(alerts);
    errors.mockRestore();

    expect({ beforeADay, afterADay }).toStrictEqual({
      beforeADay: [{ pending: '["discord"]' }],
      afterADay: [],
    });
  });

  it("tells fifty changes to Stable waiting together in messages Discord takes, ten to a message and one instruction each, and in one mail listing ten and counting the rest, dropping none", async () => {
    const mail = mailbox();
    await withWebhook();
    const at = new Date(Date.UTC(2026, 10, 30, 9, 0));
    const rows = Array.from({ length: 50 }, (_, index) => ({
      key: `stable:many-${String(index)}`,
      failing: true,
      event: JSON.stringify({
        kind: "stable_change",
        changeId: `many-${String(index)}`,
        change: {
          action: "client.pin",
          clientId: `organization-with-a-long-name-${String(index).padStart(3, "0")}`,
          fromReleaseId: null,
          releaseId: "26.11.40",
        },
        by: "ann@grasp.test",
      }),
      changedAt: at,
      pending: JSON.stringify(["mail", "discord"]),
      attempts: 0,
      told: "[]",
    }));
    // Ten rows a statement: D1 takes so many values at once.
    for (let at10 = 0; at10 < rows.length; at10 += 10) {
      // oxlint-disable-next-line no-await-in-loop -- one statement at a time
      await db.insert(alerts).values(rows.slice(at10, at10 + 10));
    }

    await deliverAlerts(mail.env, at);
    const embeds = discord.posts.flatMap(({ embeds: each }) => each ?? []);
    const left = await db.select({ key: alerts.key }).from(alerts);
    const [sent] = mail.sent;

    expect({
      // Discord's own limits (apps/deployer/src/alerts/discord.ts, `limits`).
      withinEmbeds: embeds.every(
        (embed) =>
          embed.title.length <= 256 &&
          embed.description.length <= 4096 &&
          weight(embed) <= 6000
      ),
      withinPosts: discord.posts.every(
        ({ embeds: each = [] }) =>
          each.length <= 10 &&
          each.reduce((total, embed) => total + weight(embed), 0) <= 6000
      ),
      perMessage: discord.posts.map(({ embeds: each = [] }) =>
        each.reduce(
          (total, embed) => total + annLines(shown(embed.description)),
          0
        )
      ),
      instructionOnce: embeds.every(
        (embed) =>
          shown(embed.description).split("Nobody needs to do anything")
            .length === 2
      ),
      mails: mail.sent.length,
      mailLines: annLines(sent?.text ?? ""),
      mailMore: (sent?.text ?? "").includes(
        "And 40 more: every one is in Recent changes on the Platform page, and in the audit log."
      ),
      left,
    }).toStrictEqual({
      withinEmbeds: true,
      withinPosts: true,
      perMessage: [10, 10, 10, 10, 10],
      instructionOnce: true,
      mails: 1,
      mailLines: 10,
      mailMore: true,
      left: [],
    });
  });

  it("tells a redeploy outside its window, for new shared secrets, as that, not as taking a release it runs already", async () => {
    const mail = mailbox();
    const at = new Date(Date.UTC(2026, 10, 30, 9, 0));
    await db.insert(alerts).values({
      key: "stable:redeploy",
      failing: true,
      event: JSON.stringify({
        kind: "stable_change",
        changeId: "redeploy",
        change: {
          action: "client.outside_window",
          clientId: "acme-redeploy",
          releaseId: "26.11.40",
          redeploy: true,
        },
        by: "ann@grasp.test",
      }),
      changedAt: at,
      pending: JSON.stringify(["mail"]),
      attempts: 0,
      told: "[]",
    });

    await deliverAlerts(mail.env, at);

    expect((mail.sent[0]?.text ?? "").split("\n")[0]).toBe(
      "ann@grasp.test let acme-redeploy, on Stable, deploy 26.11.40 again outside its maintenance window at 09:00 UTC, for its new shared secrets: it deploys now, while its people may be at work."
    );
  });
});
