/**
 * A release's proof of where it came from (src/releases/proof.ts), through
 * the import a deployer runs (src/releases/import.ts), against a stand-in
 * for GitHub's OIDC provider at its real address (test/github.ts).
 *
 * The threat: someone who can write the releases bucket (a leaked R2 key,
 * a token with R2 rights) and nothing else. Each way they could try to get
 * a release onto Edge:
 * - publish a release of their own, with no proof, or a proof they signed;
 * - lift a real proof onto their manifest, or put a real release again
 *   under a newer id, so Edge takes it;
 * - use a token GitHub really signed, but for another repository, branch,
 *   workflow, event, environment or commit (a pull request's run, a
 *   reusable workflow's job, a hand-run workflow);
 * - in production, publish what staging's CI vouched for without the
 *   promotion a second person approves.
 * And what must still work: a release imported long after its tokens
 * expired, and one whose import waits until GitHub's keys can be fetched
 * again, never imported meanwhile.
 */
import {
  manifestKey,
  proofKey,
  releaseProofKinds,
} from "@grasp-os/shared/release";
import type { ReleaseProofKind } from "@grasp-os/shared/release";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { adminDatabase } from "../src/db/act.ts";
import { channels, releases } from "../src/db/schema.ts";
import { importReleases } from "../src/releases/import.ts";
import {
  githubKeysAnswer,
  githubProof,
  mockGitHub,
  rolledKeySet,
} from "./github.ts";
import {
  buildRelease,
  manifestSha256Of,
  nextReleaseId,
  publishRelease,
  putBlobs,
  putManifest,
} from "./releases.ts";
import type { TestRelease } from "./releases.ts";

mockGitHub();

const db = adminDatabase(env.DB);

const DAY = 24 * 60 * 60 * 1000;

/** What the import logs of a release it refused. */
const refusedLog = z.object({
  event: z.enum(["release.import_failed", "release.import_refused"]),
  releaseId: z.string(),
  code: z.string().optional(),
  errorMessage: z.string(),
});

/**
 * Runs the import as a deployer of `stage` does, at `now`: what it
 * imported, and the code and message it refused each release with.
 */
const runImport = async (stage = "production", now = new Date()) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {
    // Refused imports are logged; the tests read the codes instead.
  });
  try {
    const result = await importReleases(env.RELEASES, db, stage, { now });
    const refusals = errors.mock.calls.flatMap(([logged]) => {
      const refused = refusedLog.safeParse(logged);
      return refused.success ? [refused.data] : [];
    });
    return {
      ...result,
      codes: new Map(refusals.map((r) => [r.releaseId, r.code ?? null])),
      messages: new Map(refusals.map((r) => [r.releaseId, r.errorMessage])),
    };
  } finally {
    errors.mockRestore();
  }
};

const isImported = async (id: string): Promise<boolean> => {
  const rows = await db.select().from(releases).where(eq(releases.id, id));
  return rows.length > 0;
};

const edgeRelease = async (): Promise<string | undefined> => {
  const [edge] = await db
    .select()
    .from(channels)
    .where(eq(channels.id, "edge"));
  return edge?.releaseId;
};

/** What a proof for `release`'s manifest vouches for. */
const vouchedFor = async (release: TestRelease) => ({
  manifestSha256: await manifestSha256Of(release),
  commit: release.manifest.commit,
});

/**
 * Publishes a built release as its own writer does: its blobs, the proofs
 * `proofs` gives (none by default), then its manifest.
 */
const publishWith = async (
  release: TestRelease,
  proofs: Partial<Record<ReleaseProofKind, string>> = {}
): Promise<void> => {
  await putBlobs(release);
  const manifestSha256 = await manifestSha256Of(release);
  for (const kind of releaseProofKinds) {
    const token = proofs[kind];
    if (token !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one or two proofs
      await env.RELEASES.put(proofKey(manifestSha256, kind), token);
    }
  }
  await env.RELEASES.put(manifestKey(release.id), release.manifestText);
};

/** Both of a release's proofs, as GitHub gives them, changed as `change` says. */
const bothProofs = async (
  release: TestRelease,
  change: {
    kind?: ReleaseProofKind;
    claims?: JWTPayload;
    stranger?: boolean;
    rolled?: boolean;
    keyless?: boolean;
  } = {}
): Promise<Record<ReleaseProofKind, string>> => {
  const vouched = await vouchedFor(release);
  const sign = async (kind: ReleaseProofKind) =>
    await githubProof(
      kind,
      vouched,
      change.kind === kind || change.kind === undefined
        ? {
            ...(change.claims === undefined ? {} : { claims: change.claims }),
            ...(change.stranger === undefined
              ? {}
              : { stranger: change.stranger }),
            ...(change.rolled === undefined ? {} : { rolled: change.rolled }),
            ...(change.keyless === undefined
              ? {}
              : { keyless: change.keyless }),
          }
        : {}
    );
  return { ci: await sign("ci"), promotion: await sign("promotion") };
};

describe("a release's proof of where it came from", () => {
  it("doesn't import a release someone wrote to the bucket with only its key", async () => {
    const forged = await buildRelease({ notes: "feat(core): forged" });
    await publishWith(forged);

    const result = await runImport();

    expect(result.imported).not.toContain(forged.id);
    expect(result.codes.get(forged.id)).toBe("proof_missing");
    await expect(isImported(forged.id)).resolves.toBeFalsy();
    await expect(edgeRelease()).resolves.not.toBe(forged.id);
  });

  it("imports a release CI published and a second person promoted, and takes Edge to it", async () => {
    const release = await publishRelease({ notes: "feat(core): proven" });

    const result = await runImport();

    expect(result.imported).toContain(release.id);
    await expect(edgeRelease()).resolves.toBe(release.id);
  });

  it("takes CI's proof alone in staging, and needs the promotion's too in production", async () => {
    // One for each stage: a deployer of each keeps its own database.
    const unpromoted = await buildRelease({ notes: "feat(core): unpromoted" });
    const { ci: unpromotedCi } = await bothProofs(unpromoted);
    await publishWith(unpromoted, { ci: unpromotedCi });

    const production = await runImport("production");

    expect(production.codes.get(unpromoted.id)).toBe("proof_missing");
    await expect(isImported(unpromoted.id)).resolves.toBeFalsy();

    const staged = await buildRelease({ notes: "feat(core): staged" });
    const { ci: stagedCi } = await bothProofs(staged);
    await publishWith(staged, { ci: stagedCi });

    const staging = await runImport("staging");

    expect(staging.imported).toContain(staged.id);
  });

  it("refuses a proof whose signature doesn't hold under the GitHub key it names", async () => {
    const release = await buildRelease({ notes: "feat(core): self-signed" });
    await publishWith(release, await bothProofs(release, { stranger: true }));

    const result = await runImport();

    expect(result.codes.get(release.id)).toBe("proof_invalid");
    await expect(isImported(release.id)).resolves.toBeFalsy();
  });

  it("refuses a proof that names no signing key", async () => {
    const release = await buildRelease({ notes: "feat(core): keyless" });
    await publishWith(release, await bothProofs(release, { keyless: true }));

    const result = await runImport();

    expect({
      code: result.codes.get(release.id),
      message: result.messages.get(release.id),
    }).toStrictEqual({
      code: "proof_invalid",
      message: "The ci proof names no signing key",
    });
  });

  it("tries the newest release without its proofs again, and imports it once they're put back beside its manifest", async () => {
    const release = await buildRelease({ notes: "feat(core): proofs lost" });
    await publishWith(release);

    const lost = await runImport();
    // Put back as Promote release does: its proofs, its manifest as it was.
    const proofs = await bothProofs(release);
    const manifestSha256 = await manifestSha256Of(release);
    await Promise.all(
      releaseProofKinds.map(async (kind) => {
        await env.RELEASES.put(proofKey(manifestSha256, kind), proofs[kind]);
      })
    );
    const back = await runImport("production", new Date(Date.now() + DAY));

    expect({
      failed: lost.failed.includes(release.id),
      code: lost.codes.get(release.id),
      imported: back.imported.includes(release.id),
    }).toStrictEqual({ failed: true, code: "proof_missing", imported: true });
  });

  it("refuses a release without its proofs for good once a newer release imported", async () => {
    const release = await buildRelease({ notes: "feat(core): never proved" });
    await publishWith(release);

    const newest = await runImport();
    const newer = await publishRelease({ notes: "feat(core): proved, newer" });
    const older = await runImport("production", new Date(Date.now() + DAY));

    expect({
      newest: newest.failed.includes(release.id),
      imported: older.imported.includes(newer.id),
      refused: older.refused.includes(release.id),
    }).toStrictEqual({ newest: true, imported: true, refused: true });
  });

  it("tries again a proof signed with a key GitHub rolled to after the run fetched its keys, and imports it once they have it", async () => {
    const release = await buildRelease({ notes: "feat(core): rolled key" });
    await publishWith(release, await bothProofs(release, { rolled: true }));

    const stale = await runImport();

    expect({
      failed: stale.failed.includes(release.id),
      code: stale.codes.get(release.id),
    }).toStrictEqual({ failed: true, code: null });
    await expect(isImported(release.id)).resolves.toBeFalsy();

    githubKeysAnswer.answer = rolledKeySet;
    // Its next attempt, past the wait after a failed one.
    const fresh = await runImport("production", new Date(Date.now() + DAY));

    expect(fresh.imported).toContain(release.id);
  });

  it("refuses real proofs lifted onto another manifest", async () => {
    const real = await publishRelease({ notes: "feat(core): real" });
    await runImport();
    const forged = await buildRelease({ notes: "feat(core): lifted" });
    await publishWith(forged, {
      ci: await githubProof("ci", await vouchedFor(real)),
      promotion: await githubProof("promotion", await vouchedFor(real)),
    });

    const result = await runImport();

    expect(result.codes.get(forged.id)).toBe("proof_invalid");
    await expect(isImported(forged.id)).resolves.toBeFalsy();
    await expect(edgeRelease()).resolves.toBe(real.id);
  });

  it("refuses a real release put again under a newer id", async () => {
    const real = await publishRelease({ notes: "feat(core): replayed" });
    await runImport();
    const newer = nextReleaseId();
    const replayed = {
      ...real,
      id: newer,
      manifestText: real.manifestText.replace(
        `"releaseId": "${real.id}"`,
        `"releaseId": "${newer}"`
      ),
    };
    // Its proofs go along, under its new manifest's hash.
    const vouched = await vouchedFor(real);
    await publishWith(replayed, {
      ci: await githubProof("ci", vouched),
      promotion: await githubProof("promotion", vouched),
    });

    const result = await runImport();

    expect(result.codes.get(newer)).toBe("proof_invalid");
    await expect(isImported(newer)).resolves.toBeFalsy();
    await expect(edgeRelease()).resolves.toBe(real.id);
  });

  it.each<[string, ReleaseProofKind, JWTPayload]>([
    ["another repository", "ci", { repository_id: "1" }],
    ["another branch", "ci", { ref: "refs/heads/feat/x" }],
    [
      "the merge queue",
      "ci",
      { ref: "refs/heads/gh-readonly-queue/main/pr-1-abc" },
    ],
    ["a pull request", "ci", { event_name: "pull_request" }],
    ["a hand-run workflow", "ci", { event_name: "workflow_dispatch" }],
    [
      "a reusable workflow ci.yml calls",
      "ci",
      {
        job_workflow_ref:
          "grasplabs/work/.github/workflows/deploy-platform.yml@refs/heads/main",
      },
    ],
    [
      "another workflow",
      "ci",
      {
        workflow_ref:
          "grasplabs/work/.github/workflows/model-files.yml@refs/heads/main",
        job_workflow_ref:
          "grasplabs/work/.github/workflows/model-files.yml@refs/heads/main",
      },
    ],
    ["another job's environment", "ci", { environment: "stephen-eval" }],
    ["another commit", "ci", { sha: "0".repeat(40) }],
    ["another issuer", "ci", { iss: "https://example.com" }],
    ["a self-hosted runner", "ci", { runner_environment: "self-hosted" }],
    [
      "a promotion on a self-hosted runner",
      "promotion",
      { runner_environment: "self-hosted" },
    ],
    ["a promotion nobody approved", "promotion", { environment: "staging" }],
    [
      "CI's run, as the promotion",
      "promotion",
      {
        workflow_ref: "grasplabs/work/.github/workflows/ci.yml@refs/heads/main",
        job_workflow_ref:
          "grasplabs/work/.github/workflows/ci.yml@refs/heads/main",
        event_name: "push",
      },
    ],
    [
      "a promotion run from a branch",
      "promotion",
      {
        ref: "refs/heads/feat/x",
        workflow_ref:
          "grasplabs/work/.github/workflows/promote-release.yml@refs/heads/feat/x",
        job_workflow_ref:
          "grasplabs/work/.github/workflows/promote-release.yml@refs/heads/feat/x",
      },
    ],
  ])("refuses a token GitHub signed for %s", async (_, kind, claims) => {
    const release = await buildRelease({ notes: `feat(core): ${kind}` });
    await publishWith(release, await bothProofs(release, { kind, claims }));

    const result = await runImport();

    expect(result.codes.get(release.id)).toBe("proof_invalid");
    await expect(isImported(release.id)).resolves.toBeFalsy();
  });

  it("keeps Edge where it is for a real release built before Edge's, under a higher id", async () => {
    // Someone who could write the bucket while it was published pushed its
    // id up and held it back, to put older code on Edge later.
    const current = await publishRelease({ notes: "feat(core): current" });
    await runImport();
    const built = await buildRelease({ notes: "feat(core): held back" });
    const manifest = {
      ...built.manifest,
      createdAt: new Date(
        Date.parse(current.manifest.createdAt) - 60_000
      ).toISOString(),
    };
    const heldBack = {
      ...built,
      manifest,
      manifestText: `${JSON.stringify(manifest, null, 2)}\n`,
    };
    await putBlobs(heldBack);
    await putManifest(heldBack);

    const result = await runImport();

    // Its proofs hold: it imports, for staff to choose, but Edge stays.
    expect(result.imported).toContain(heldBack.id);
    await expect(edgeRelease()).resolves.toBe(current.id);
  });

  it("refuses a proof that isn't a token", async () => {
    const release = await buildRelease({ notes: "feat(core): not a token" });
    const { ci } = await bothProofs(release);
    await publishWith(release, { ci, promotion: "x".repeat(20 * 1024) });
    const other = await buildRelease({ notes: "feat(core): garbled" });
    await publishWith(other, { ...(await bothProofs(other)), ci: "{}" });

    const result = await runImport();

    expect(result.codes.get(release.id)).toBe("proof_invalid");
    expect(result.codes.get(other.id)).toBe("proof_invalid");
  });

  it("imports a release whose tokens expired before its import", async () => {
    const release = await buildRelease({ notes: "feat(core): late" });
    const vouched = await vouchedFor(release);
    const issuedAt = Math.floor((Date.now() - 3 * DAY) / 1000);
    await publishWith(release, {
      ci: await githubProof("ci", vouched, { issuedAt }),
      promotion: await githubProof("promotion", vouched, { issuedAt }),
    });

    const result = await runImport();

    expect(result.imported).toContain(release.id);
  });

  it.each<[string, () => Response]>([
    ["is down", () => new Response("Service Unavailable", { status: 503 })],
    [
      "answers a page instead",
      () => new Response("<html>Unicorn!</html>", { status: 200 }),
    ],
    ["answers a cut-off key set", () => new Response('{"keys":[{"kty"')],
    ["answers JSON that isn't a key set", () => Response.json({ keys: 1 })],
    [
      "answers more than a key set's size",
      () => Response.json({ keys: [], padding: "x".repeat(70 * 1024) }),
    ],
    [
      "redirects",
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://example.com/keys" },
        }),
    ],
  ])(
    "imports nothing while GitHub's key set %s, says so plainly, and imports once it answers",
    async (_, answer) => {
      const release = await publishRelease({ notes: "feat(core): keys" });
      githubKeysAnswer.answer = answer;

      const down = await runImport();

      expect(down.failed).toContain(release.id);
      expect(down.messages.get(release.id)).toMatch(
        /^GitHub's signing keys couldn't be fetched \(.+\)$/u
      );
      await expect(isImported(release.id)).resolves.toBeFalsy();
      expect(githubKeysAnswer.redirects).toStrictEqual(["manual"]);

      githubKeysAnswer.answer = undefined;
      // Its next attempt, past the wait after a failed one.
      const up = await runImport("production", new Date(Date.now() + DAY));

      expect(up.imported).toContain(release.id);
    }
  );
});
