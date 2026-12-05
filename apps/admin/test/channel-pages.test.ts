import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { env } from "cloudflare:workers";
import { and, eq, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  auditEvents,
  channels,
  clientDeploys,
  clients,
  rollouts,
} from "../../deployer/src/db/schema.ts";
import { RELEASE_LIST_LIMIT } from "../../deployer/src/releases/queries.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { promote, releaseToEdge } from "../../deployer/test/edge.ts";
import { db, staff } from "../../deployer/test/hosting.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import {
  promoteReleaseFn,
  resumeRolloutFn,
} from "../src/admin/deployer-acts.ts";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn } from "./pages.ts";
import { platformPage } from "./platform-page.ts";

// The release channels on the Platform page (src/admin/channel-parts.tsx),
// rendered by the admin's entry, and the changes its buttons send.

const token = "test-deployer-token-channel-pages-7a2d41";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();

const tags = /<[^>]*>/gu;
const spaces = /\s+/gu;
const options =
  /<option\b[^>]*\bvalue="[^"]+"[^>]*>(?<words>[^<]*)<\/option>/gu;

/** `html` as words, its tags gone. */
const textOf = (html: string): string =>
  html.replaceAll(tags, " ").replaceAll("&#x27;", "'").replaceAll(spaces, " ");

/** How many times `text` appears in `html`. */
const count = (html: string, text: string): number =>
  html.split(text).length - 1;

/**
 * What `channel`'s Promote offers on the page, each option as it reads;
 * null when the channel offers no move at all.
 */
const offered = (html: string, channel: Channel): string[] | null => {
  const select = new RegExp(
    `<select\\b[^>]*\\bid="promote-${channel}"[^>]*>([\\s\\S]*?)</select>`,
    "u"
  ).exec(html);
  if (select === null) {
    return null;
  }
  return [...(select[1] ?? "").matchAll(options)].map((option) =>
    (option.groups?.words ?? "").trim()
  );
};

/** A live client on `releaseId`, following `channel`. */
const live = async (channel: Channel, releaseId: string): Promise<string> => {
  const { clientId } = await livePlacedClient(cloudflare, releaseId, {
    channel,
  });
  return clientId;
};

/**
 * A full release list's worth of releases newer than any placed one, on no
 * channel: the releases the list shows instead of the older ones.
 */
const crowdTheList = async (): Promise<void> => {
  const at = Date.now() + 60_000;
  await env.DB.prepare(
    "INSERT INTO releases (id, commit_sha, notes, manifest_sha256, built_at, imported_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2) SELECT 'dev-crowd-' || i, 'crowd', '', 'crowd', ?1 + i, ?1 + i FROM n"
  )
    .bind(at, RELEASE_LIST_LIMIT)
    .run();
};

/** Takes `releaseId` to Stable as staff would: Edge, then Beta, then Stable. */
const toStable = async (releaseId: string): Promise<void> => {
  await releaseToEdge(env, [releaseId]);
  await promote(env, staff, { channel: "beta", releaseId });
  await promote(env, staff, { channel: "stable", releaseId });
};

/**
 * Sets aside what earlier tests left: their clients offboarded, and no
 * release on any channel.
 */
const setAsideEarlierTests = async (): Promise<void> => {
  await db
    .update(clients)
    .set({ status: "offboarded" })
    .where(ne(clients.status, "offboarded"));
  await db.delete(channels);
};

describe("the release channels on the Platform page", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("shows each channel's release and how many of its companies run it", async () => {
    const before = await placedRelease("feat(core): before");
    const release = await placedRelease("feat(core): on stable");
    const newest = await placedRelease("feat(core): only on edge");
    const current = await live("stable", release);
    const lagging = await live("stable", before);
    const onEdge = await live("edge", release);
    await toStable(release);
    await releaseToEdge(env, [newest]);

    const html = await platformPage();
    const text = textOf(html);

    expect({
      // Each channel's meter, its reading said in words.
      stable: html.includes('aria-valuetext="1 of 2 up to date"'),
      edge: html.includes('aria-valuetext="0 of 1 up to date"'),
      // No organization follows Beta: no count, a line that says so.
      beta: text.includes("No organization follows it."),
      // Each company of a channel, where it stands.
      states: [
        text.includes(`Acme ${current} Up to date`),
        text.includes(`Acme ${lagging} Waiting`),
        text.includes(`Acme ${onEdge} Waiting`),
      ],
      // Each channel's release opens its own page.
      opensRelease:
        html.includes(`href="/platform/releases/${release}"`) &&
        html.includes(`href="/platform/releases/${newest}"`),
    }).toStrictEqual({
      stable: true,
      edge: true,
      beta: true,
      states: [true, true, true],
      opensRelease: true,
    });
  });

  it("offers each channel only the moves it may make: Edge's releases to Beta, Beta's to Stable, and a release a channel had back", async () => {
    const never = await placedRelease("feat(core): never on a channel");
    const release = await placedRelease("feat(core): on stable");
    const newest = await placedRelease("feat(core): only on edge");
    await toStable(release);
    await releaseToEdge(env, [newest]);
    // Every choice stays offered once newer releases fill the list.
    await crowdTheList();

    const html = await platformPage();
    const edge = offered(html, "edge") ?? [];
    const beta = offered(html, "beta") ?? [];
    const stable = offered(html, "stable") ?? [];

    expect({
      // Edge set back to the release it had.
      edgeBack: edge.includes(`${release} (back)`),
      // Beta takes what reached Edge.
      betaTakesNewest: beta.includes(newest),
      // Stable never takes what Beta hasn't had.
      stableSkips: stable.includes(newest),
      // Nor does any channel take what was never on the one before it.
      neverOffered: [edge, beta, stable].some((each) =>
        each.some((words) => words.startsWith(never))
      ),
      // A channel isn't offered the release it has.
      current: beta.includes(release) || stable.includes(release),
    }).toStrictEqual({
      edgeBack: true,
      betaTakesNewest: true,
      stableSkips: false,
      neverOffered: false,
      current: false,
    });
  });

  it("shows a channel whose rollout halted, with the company that failed and why, and Resume, gone once staff resume", async () => {
    const before = await placedRelease("feat(core): before");
    const release = await placedRelease("feat(core): fails on one");
    const failing = await live("stable", before);
    await live("stable", before);
    await toStable(release);
    const now = new Date();
    const halted = await db
      .update(rollouts)
      .set({ status: "halted", haltedReason: "failed" })
      .where(
        and(eq(rollouts.channel, "stable"), eq(rollouts.status, "running"))
      )
      .returning({ id: rollouts.id });
    // As the pass records a deploy of the rollout whose upload was refused.
    await db.insert(clientDeploys).values({
      clientId: failing,
      releaseId: release,
      runId: `deploy-${crypto.randomUUID().slice(0, 8)}`,
      status: "failed",
      error: "cloudflare_400_10000",
      startedAt: now,
      endedAt: now,
      rolloutId: halted[0]?.id,
    });

    const failed = await platformPage();
    const resumed = await callServerFn(resumeRolloutFn, { channel: "stable" });
    const again = await callServerFn(resumeRolloutFn, { channel: "stable" });
    const after = await platformPage();

    expect({
      badge: textOf(failed).includes(
        "Halted: nothing new starts until someone resumes it."
      ),
      why: textOf(failed).includes(
        "Failed: Cloudflare refused a request the deploy needed"
      ),
      resume: count(failed, ">Resume<"),
      resumed,
      again,
      afterBadge: textOf(after).includes(
        "Halted: nothing new starts until someone resumes it."
      ),
      afterResume: count(after, ">Resume<"),
    }).toStrictEqual({
      badge: true,
      why: true,
      resume: 1,
      resumed: { done: true, refused: null },
      again: { done: false, refused: "not_halted" },
      afterBadge: false,
      afterResume: 0,
    });
  });
});

describe("promoting a release from the Platform page", () => {
  useStoreSecrets({ deployer: token });
  beforeEach(setAsideEarlierTests);

  it("refuses a release that skips a channel, and promotes one Beta had, recorded as the staff member who sent it", async () => {
    const release = await placedRelease("feat(core): promoted");
    await releaseToEdge(env, [release]);

    const skipping = await callServerFn(promoteReleaseFn, {
      channel: "stable",
      releaseId: release,
      fromReleaseId: null,
    });
    const toBeta = await callServerFn(promoteReleaseFn, {
      channel: "beta",
      releaseId: release,
      fromReleaseId: null,
    });
    const beta = await db
      .select({ releaseId: channels.releaseId })
      .from(channels)
      .where(eq(channels.id, "beta"))
      .get();
    const event = await db
      .select({ actor: auditEvents.actor })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, "channel.promote"),
          eq(auditEvents.target, release),
          ne(auditEvents.actor, "system")
        )
      )
      .get();

    expect({ skipping, toBeta, beta, event }).toStrictEqual({
      skipping: { done: false, refused: "promotion_not_allowed" },
      toBeta: { done: true, refused: null },
      beta: { releaseId: release },
      event: { actor: staff.email },
    });
  });
});
