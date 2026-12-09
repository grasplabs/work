/**
 * A release's proof of where it came from, which the import
 * (src/releases/import.ts) asks of every release before it reads a blob:
 * GitHub's word, as a GitHub Actions OIDC token, that this repository's
 * workflow on main asked for a token for exactly this manifest. No key of
 * Grasp's signs anything; GitHub signs every token, and its keys are
 * public.
 *
 * CI's publish (publish-release in .github/workflows/ci.yml, through
 * scripts/release/upload-release.ts) asks GitHub for a token whose
 * audience is the SHA-256 of the manifest it is about to write
 * (`proofAudience`) and stores it beside the manifest's blobs
 * (`proofKey`), before the manifest. Promote release
 * (.github/workflows/promote-release.yml) carries that proof to
 * production's bucket and adds its own, from the run a second person
 * approved in the `production` environment. Staging imports a release
 * with CI's proof; production, and any deployer whose stage isn't
 * staging, only with both.
 *
 * Each token is checked against GitHub's keys, fetched from GitHub when a
 * run first needs them and kept for that run alone: keys that can't be
 * fetched or used, or that lack the one a token names (GitHub rolled them
 * since), fail the attempt, which is tried again later, so the import
 * fails closed. Only a token that is itself wrong is refused
 * (`proof_invalid`), for good. Then its claims: GitHub's issuer, this repository by its
 * id (a repository that takes the name later has another), main, the one
 * workflow file and job event and environment each proof comes from, and,
 * for CI's, the manifest's commit. Verified at the token's own issue time,
 * not now: a token lives minutes and vouches for a manifest's hash, not
 * for a session, so a release whose import waits past that still
 * imports, while GitHub still publishes the key that signed it. Once a
 * release is imported its manifest's hash is recorded, and every deploy
 * holds the manifest and its blobs to it (src/deploy/release.ts): the
 * proof isn't read again.
 *
 * What a proof doesn't stop: a release that one of these runs itself built
 * or published wrongly (a bad dependency in the job vouches for what it
 * made), and an older release of Grasp's own put back under the id it was
 * published as, which a deployer that imported it skips and Edge never
 * moves back to (src/rollout/channels.ts `toEdge`).
 *
 * Verified against GitHub's documentation and its discovery document
 * (5 December 2026): docs.github.com/en/actions/reference/security/oidc,
 * token.actions.githubusercontent.com/.well-known/openid-configuration.
 */
import { readAtMost } from "@grasp-os/shared/http";
import type { ReleaseProofKind } from "@grasp-os/shared/release";
import { proofAudience } from "@grasp-os/shared/release";
import {
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  errors,
  jwtVerify,
} from "jose";
import type { JSONWebKeySet } from "jose";
import { z } from "zod";

import { ImportRefusedError } from "./import-refusals.ts";

/** GitHub Actions' OIDC issuer. */
const ISSUER = "https://token.actions.githubusercontent.com";

/** Where GitHub publishes the keys it signs its tokens with (`jwks_uri`). */
export const GITHUB_KEYS_URL = `${ISSUER}/.well-known/jwks`;

/** How long fetching GitHub's keys may take. */
const KEYS_TIMEOUT_MS = 5000;

/** This repository, by its id, which no other repository will ever have. */
const REPOSITORY_ID = "1386316902";

/** This repository's workflow file `file`, on main: how GitHub names it. */
const onMain = (file: string): string =>
  `grasplabs/work/.github/workflows/${file}@refs/heads/main`;

/**
 * Where each proof comes from: the workflow file of the job that asks for
 * it (the job's own, `job_workflow_ref`, and the run's, `workflow_ref`:
 * the same for a job not in a reusable workflow), what started the run,
 * and the GitHub environment the job runs in, whose rules GitHub applies
 * before the job starts: `production` needs a second person's approval.
 */
const sources: Readonly<
  Record<
    ReleaseProofKind,
    { workflow: string; event: string; environment: string }
  >
> = {
  ci: {
    workflow: onMain("ci.yml"),
    event: "push",
    environment: "staging",
  },
  promotion: {
    workflow: onMain("promote-release.yml"),
    event: "workflow_dispatch",
    environment: "production",
  },
};

/**
 * The proofs a deployer of `stage` imports a release with: staging's, CI's
 * alone; any other stage's, production's included, both.
 */
export const proofsNeeded = (stage: string): readonly ReleaseProofKind[] =>
  stage === "staging" ? ["ci"] : ["ci", "promotion"];

/** The most of GitHub's key set read: it is about 4.5 KB. */
const MAX_KEYS_BYTES = 64 * 1024;

const keySetSchema = z.object({
  keys: z.array(z.object({ kty: z.string() }).loose()),
});

/** A response's body, as the bytes it is. */
const bodyOf = (response: Response): ReadableStream<Uint8Array> | null =>
  response.body;

/**
 * GitHub's key set, fetched now: within `KEYS_TIMEOUT_MS` in all, at
 * most `MAX_KEYS_BYTES` of it, never through a redirect.
 */
const fetchKeys = async (): Promise<JSONWebKeySet> => {
  const response = await fetch(GITHUB_KEYS_URL, {
    // Never followed: a redirect answers 3xx, which isn't the keys.
    // Workers have no "error" mode.
    redirect: "manual",
    signal: AbortSignal.timeout(KEYS_TIMEOUT_MS),
  });
  const body = bodyOf(response);
  if (!response.ok || body === null) {
    await body?.cancel();
    throw new Error(`it answered ${String(response.status)}`);
  }
  const bytes = await readAtMost(body, MAX_KEYS_BYTES, KEYS_TIMEOUT_MS);
  if (bytes === undefined) {
    throw new Error(`its answer is over ${String(MAX_KEYS_BYTES)} bytes`);
  }
  const keys = keySetSchema.safeParse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  );
  if (!keys.success) {
    throw new Error("its answer isn't a key set");
  }
  return keys.data;
};

/**
 * GitHub's signing keys, fetched at the first call and kept for the run
 * that made this: never kept across runs, as GitHub rotates them. Any
 * failure to fetch or read them is the one plain error, which fails the
 * release's attempt, to be tried again later.
 */
export const githubKeysOnce = (): (() => Promise<JSONWebKeySet>) => {
  let keys: Promise<JSONWebKeySet> | undefined;
  return async () => {
    keys ??= (async () => {
      try {
        return await fetchKeys();
      } catch (error) {
        // No `cause`: an alert tells a failure by its innermost cause
        // (`reasonOf`), and this says whose keys failed.
        // oxlint-disable-next-line preserve-caught-error -- see above
        throw new Error(
          `GitHub's signing keys couldn't be fetched (${error instanceof Error ? error.message : String(error)})`
        );
      }
    })();
    return await keys;
  };
};

const invalid = (kind: ReleaseProofKind, why: string): ImportRefusedError =>
  new ImportRefusedError("proof_invalid", `The ${kind} proof ${why}`);

/**
 * What verifying a token throws when the token itself is wrong: a
 * signature that doesn't hold under the key it names, a claim that
 * doesn't, an algorithm other than GitHub's, or no token at all. Anything
 * else, such as no key in the set by the id it names (GitHub rolled its
 * keys since the set was fetched) or a key set that can't be used, says
 * only that it can't be checked now.
 */
const tokenFaults = [
  errors.JWSSignatureVerificationFailed,
  errors.JWTClaimValidationFailed,
  errors.JWTExpired,
  errors.JOSEAlgNotAllowed,
  errors.JWSInvalid,
  errors.JWTInvalid,
];

/**
 * Throws unless `token` is GitHub's proof of kind `kind` for the manifest
 * whose SHA-256 is `manifestSha256` and whose commit is `commit`, signed
 * with one of `keys`.
 */
export const checkProof = async (
  token: string,
  kind: ReleaseProofKind,
  { manifestSha256, commit }: { manifestSha256: string; commit: string },
  keys: JSONWebKeySet
): Promise<void> => {
  let issuedAt: number | undefined;
  let keyId: unknown;
  try {
    ({ iat: issuedAt } = decodeJwt(token));
    ({ kid: keyId } = decodeProtectedHeader(token));
  } catch {
    throw invalid(kind, "isn't a token");
  }
  // GitHub names the key of every token it signs: one that names none is
  // never GitHub's, and is never tried again for a key set that has it.
  if (typeof keyId !== "string" || keyId === "") {
    throw invalid(kind, "names no signing key");
  }
  if (typeof issuedAt !== "number") {
    throw invalid(kind, "has no issue time");
  }
  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(token, createLocalJWKSet(keys), {
      issuer: ISSUER,
      audience: proofAudience(manifestSha256),
      // GitHub signs with RS256 alone (its discovery document).
      algorithms: ["RS256"],
      // Its signature and audience are what vouch; when it was asked for
      // doesn't, so it's read at that time (see the header).
      currentDate: new Date(issuedAt * 1000),
    }));
  } catch (error) {
    if (
      error instanceof errors.JOSEError &&
      tokenFaults.some((fault) => error instanceof fault)
    ) {
      throw invalid(kind, `doesn't verify: ${error.message}`);
    }
    if (error instanceof RangeError) {
      throw error;
    }
    // No code: tried again at the release's next attempt, with keys
    // fetched again. No `cause`: an alert tells a failure by its innermost
    // cause (`reasonOf`), and this says whose keys.
    // oxlint-disable-next-line preserve-caught-error -- see above
    throw new Error(
      `The ${kind} proof couldn't be checked against GitHub's signing keys (${error instanceof Error ? error.message : String(error)})`
    );
  }
  const source = sources[kind];
  const expected: Record<string, string> = {
    repository_id: REPOSITORY_ID,
    ref: "refs/heads/main",
    workflow_ref: source.workflow,
    job_workflow_ref: source.workflow,
    event_name: source.event,
    environment: source.environment,
    // Only GitHub's own runners: no machine of anyone's runs the job.
    runner_environment: "github-hosted",
    // CI's run is the merge's own: its commit is the release's.
    ...(kind === "ci" ? { sha: commit } : {}),
  };
  for (const [claim, value] of Object.entries(expected)) {
    if (claims[claim] !== value) {
      throw invalid(
        kind,
        `names ${claim} ${JSON.stringify(claims[claim] ?? null)}; expected ${JSON.stringify(value)}`
      );
    }
  }
};
