import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { adminDatabase } from "../../deployer/src/db/act.ts";
import { channels, releases } from "../../deployer/src/db/schema.ts";
import { importReleases } from "../../deployer/src/releases/import.ts";
import { RELEASE_LIST_LIMIT } from "../../deployer/src/releases/queries.ts";
import { mockAccess } from "../../deployer/test/access.ts";
import { promote, releaseToEdge } from "../../deployer/test/edge.ts";
import { mockGitHub } from "../../deployer/test/github.ts";
import { staff } from "../../deployer/test/hosting.ts";
import { livePlacedClient, placedRelease } from "../../deployer/test/placed.ts";
import { publishRelease } from "../../deployer/test/releases.ts";
import type { TestRelease } from "../../deployer/test/releases.ts";
import { useStoreSecrets } from "../../deployer/test/secrets-store.ts";
import { fetchRelease, fetchReleases } from "../src/admin/deployer-reads.ts";
import { Route as ReleaseRoute } from "../src/routes/platform/releases/$releaseId.tsx";
import { Route as ReleasesRoute } from "../src/routes/platform/releases/index.tsx";
import { mockCloudflare } from "./cloudflare.ts";
import { callServerFn, renderedPage } from "./pages.ts";

const token = "test-deployer-token-release-pages-91c3e0";
const cloudflare = mockCloudflare(token);
// After the fake API: Access's keys are served, the rest goes to the fake.
mockAccess();
mockGitHub();

const db = adminDatabase(env.DB);
const caller = { email: staff.email };
const tags = /<[^>]*>/gu;
const spaces = /\s+/gu;

/** `html` as words, its tags gone. */
const textOf = (html: string): string =>
  html.replaceAll(tags, " ").replaceAll("&#x27;", "'").replaceAll(spaces, " ");

/** The list's row for release `id`, as words: from its link to the next row. */
const rowOf = (html: string, id: string): string => {
  const start = html.indexOf(`href="/platform/releases/${id}"`);
  const end = html.indexOf("<li", start);
  return textOf(html.slice(start, end === -1 ? undefined : end));
};

/** The list of releases, as staff's browser shows it from what it reads. */
const releasesPage = async (): Promise<string> =>
  await renderedPage(
    ReleasesRoute,
    "/platform/releases/",
    "/platform/releases",
    await callServerFn(fetchReleases, undefined, caller)
  );

/** Release `id`'s page, or null for one the admin doesn't have. */
const releasePage = async (id: string): Promise<string | null> => {
  const release = await callServerFn(fetchRelease, { id }, caller);
  return release === null
    ? null
    : await renderedPage(
        ReleaseRoute,
        "/platform/releases/$releaseId",
        `/platform/releases/${id}`,
        release
      );
};

describe("the release pages", () => {
  useStoreSecrets({ deployer: token });
  let first: TestRelease;
  let second: TestRelease;
  let third: TestRelease;

  beforeAll(async () => {
    const tag = crypto.randomUUID();
    first = await publishRelease({ notes: `feat(core): first ${tag}` });
    second = await publishRelease({ notes: `feat(core): second ${tag}` });
    third = await publishRelease({ notes: `fix(connect): third ${tag}` });
    await importReleases(env.RELEASES, db, "production");
    await db.delete(channels);
    // The first went to Edge, then Beta; the third reached Edge after it.
    await releaseToEdge(env, [first.id]);
    await promote(env, staff, { channel: "beta", releaseId: first.id });
    await releaseToEdge(env, [third.id]);
  });

  it("list every imported release, newest first, by what it holds, with the channels each has been on", async () => {
    const html = await releasesPage();
    const positions = [third, second, first].map((release) =>
      html.indexOf(`href="/platform/releases/${release.id}"`)
    );
    const tag = second.manifest.notes.slice("feat(core): second ".length);

    expect({
      listed: positions.every((position) => position >= 0),
      newestFirst:
        JSON.stringify(positions) ===
        JSON.stringify(positions.toSorted((a, b) => a - b)),
      // Its note without its commit type.
      titled: rowOf(html, third.id).includes(`Third ${tag}`),
      channels: [first, second, third].map((release) => {
        const row = rowOf(html, release.id);
        return { edge: row.includes(" Edge "), beta: row.includes(" Beta ") };
      }),
    }).toStrictEqual({
      listed: true,
      newestFirst: true,
      titled: true,
      channels: [
        { edge: true, beta: true },
        { edge: false, beta: false },
        { edge: true, beta: false },
      ],
    });
  });

  it("show a release: what it holds, the channels it was on, who runs it, and its record", async () => {
    const release = await placedRelease("feat(core): run by one");
    const { clientId } = await livePlacedClient(cloudflare, release, {
      name: "Runnerco",
    });
    await releaseToEdge(env, [release]);

    const html = (await releasePage(release)) ?? "";
    const text = textOf(html);
    const record = await db
      .select({ commitSha: releases.commitSha })
      .from(releases)
      .where(eq(releases.id, release))
      .get();

    expect({
      holds: text.includes("feat(core): run by one"),
      channel: text.includes("Edge Grasp, by itself"),
      runs: html.includes(`href="/organizations/${clientId}/setup"`),
      runner: text.includes("Runnerco"),
      commit: text.includes(record?.commitSha ?? "no commit"),
    }).toStrictEqual({
      holds: true,
      channel: true,
      runs: true,
      runner: true,
      commit: true,
    });
  });

  it("show what changed in a release since the one before it, a merge with no release of its own among them, and say when older changes may be missing", async () => {
    const before = await publishRelease({
      notes: "feat(core): the one before",
    });
    const skipped = {
      commit: "5".repeat(40),
      subject: "feat(web): merged, with no release of its own",
    };
    const release = await publishRelease({
      notes: "fix(admin): holds two",
      earlier: [
        skipped,
        { commit: before.manifest.commit, subject: before.manifest.notes },
      ],
    });
    // Built after it, naming nothing as far back as the one before.
    const reaching = await publishRelease({ notes: "fix(core): reaches less" });
    await importReleases(env.RELEASES, db, "production");

    const holds = textOf((await releasePage(release.id)) ?? "");
    const short = textOf((await releasePage(reaching.id)) ?? "");

    expect({
      compared: holds.includes(
        `Compared with ${before.id}, the previous release:`
      ),
      // Grouped by what each title says it is.
      own: holds.includes("Fixes Holds two"),
      skipped: holds.includes("New Merged, with no release of its own"),
      beforeItself: holds.includes("The one before"),
      short: short.includes(
        `Compared with ${release.id}, the previous release, as far as it lists (older changes may be missing):`
      ),
    }).toStrictEqual({
      compared: true,
      own: true,
      skipped: true,
      beforeItself: false,
      short: true,
    });
  });

  // A release id that isn't one never reaches the Worker: the route
  // shows such a page as not there (src/admin/platform.test.tsx).
  it("read no release that isn't imported", async () => {
    await expect(releasePage("25.12.1")).resolves.toBeNull();
  });

  it("say when there are more releases than the list shows", async () => {
    const ids = Array.from(
      { length: RELEASE_LIST_LIMIT + 1 },
      (_, index) => `dev-old${index}x${crypto.randomUUID().slice(0, 8)}`
    );
    const [statement, ...statements] = ids.map((id, index) =>
      db.insert(releases).values({
        id,
        commitSha: "0".repeat(40),
        notes: first.manifest.notes,
        manifestSha256: "0".repeat(64),
        // Older than every release the other tests show.
        builtAt: new Date(Date.UTC(2000, 0, 1, 0, index)),
        importedAt: new Date(),
      })
    );
    if (statement === undefined) {
      throw new Error("expected rows to insert");
    }
    await db.batch([statement, ...statements]);

    const html = await releasesPage();

    expect(html).toContain(`Showing the newest ${RELEASE_LIST_LIMIT} releases`);
  });
});
