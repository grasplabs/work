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
import { githubKeysAnswer, githubProof, mockGitHub } from "./github.ts";
import {
  buildRelease,
  manifestSha256Of,
  nextReleaseId,
  publishRelease,
  putBlobs,
} from "./releases.ts";
import type { TestRelease } from "./releases.ts";

mockGitHub();

const db = adminDatabase(env.DB);

const DAY = 24 * 60 * 60 * 1000;

/** What the import logs of a release it refused. */
const refusedLog = z.object({
  event: z.literal("release.import_failed"),
  releaseId: z.string(),
  code: z.string().optional(),
});

/**
 * Runs the import as a deployer of `stage` does, at `now`: what it
 * imported, and the code it refused each release with.
 */
const runImport = async (stage = "production", now = new Date()) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {
    // Refused imports are logged; the tests read the codes instead.
  });
  try {
    const result = await importReleases(env.RELEASES, db, stage, { now });
    const codes = new Map(
      errors.mock.calls.flatMap(([logged]) => {
        const refused = refusedLog.safeParse(logged);
        return refused.success
          ? [[refused.data.releaseId, refused.data.code ?? null]]
          : [];
      })
    );
    return { ...result, codes };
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
    const release = await buildRelease({ notes: "feat(core): staged" });
    const { ci } = await bothProofs(release);
    await publishWith(release, { ci });

    const production = await runImport("production");

    expect(production.codes.get(release.id)).toBe("proof_missing");
    await expect(isImported(release.id)).resolves.toBeFalsy();

    const staging = await runImport("staging", new Date(Date.now() + DAY));

    expect(staging.imported).toContain(release.id);
  });

  it("refuses a proof signed with a key GitHub never published", async () => {
    const release = await buildRelease({ notes: "feat(core): self-signed" });
    await publishWith(release, await bothProofs(release, { stranger: true }));

    const result = await runImport();

    expect(result.codes.get(release.id)).toBe("proof_invalid");
    await expect(isImported(release.id)).resolves.toBeFalsy();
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

  it("imports nothing while GitHub's keys can't be fetched, and imports once they can", async () => {
    const release = await publishRelease({ notes: "feat(core): keys down" });
    githubKeysAnswer.reachable = false;

    const down = await runImport();

    expect(down.failed).toContain(release.id);
    await expect(isImported(release.id)).resolves.toBeFalsy();

    githubKeysAnswer.reachable = true;
    // Its next attempt, past the wait after a failed one.
    const up = await runImport("production", new Date(Date.now() + DAY));

    expect(up.imported).toContain(release.id);
  });
});
