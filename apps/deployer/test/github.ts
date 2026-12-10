/**
 * A stand-in for GitHub Actions' OIDC provider: it serves its signing
 * keys at their real address, so the deployer's import fetches and checks
 * them exactly as deployed (src/releases/proof.ts), and signs the tokens
 * GitHub would give CI's publish and an approved promotion, each for a
 * manifest's hash. A test can also sign what GitHub never would: other
 * claims, a key GitHub never published, or make the keys unreachable.
 */
import { proofAudience } from "@grasp-os/shared/release";
import type { ReleaseProofKind } from "@grasp-os/shared/release";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWTPayload } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vite-plus/test";

import { GITHUB_KEYS_URL } from "../src/releases/proof.ts";

const algorithm = "RS256";
const keyId = "github-test-key";

const githubKeys = await generateKeyPair(algorithm, { extractable: true });
/** A key GitHub never published: what an attacker could sign with. */
const strangerKeys = await generateKeyPair(algorithm);
const publicJwk = await exportJWK(githubKeys.publicKey);
/** The key GitHub rolls to, by its own id: published only once a test says so. */
const rolledKeyId = "github-rolled-key";
const rolledKeys = await generateKeyPair(algorithm, { extractable: true });
const rolledJwk = await exportJWK(rolledKeys.publicKey);

/** This repository, as GitHub names it in a token. */
const repository = "grasplabs/work";
const onMain = (file: string): string =>
  `${repository}/.github/workflows/${file}@refs/heads/main`;

/** The claims GitHub gives the job that asks for each proof. */
const claimsOf = (kind: ReleaseProofKind, commit: string): JWTPayload => {
  const workflow = onMain(kind === "ci" ? "ci.yml" : "promote-release.yml");
  return {
    sub: `repo:grasplabs@235712009/work@1386316902:environment:${kind === "ci" ? "staging" : "production"}`,
    repository,
    repository_id: "1386316902",
    repository_owner: "grasplabs",
    repository_owner_id: "235712009",
    ref: "refs/heads/main",
    ref_type: "branch",
    // The promotion runs at main's head, whatever release it promotes.
    sha: kind === "ci" ? commit : "f".repeat(40),
    workflow_ref: workflow,
    job_workflow_ref: workflow,
    event_name: kind === "ci" ? "push" : "workflow_dispatch",
    environment: kind === "ci" ? "staging" : "production",
    run_id: "4242",
    run_attempt: "1",
    runner_environment: "github-hosted",
  };
};

interface Signing {
  /** Claims to add or override (`aud` and `iss` included). */
  claims?: JWTPayload;
  /** When GitHub issued it, in seconds; now by default. Lives five minutes. */
  issuedAt?: number;
  /** Signs with a key GitHub never published, under its key's id. */
  stranger?: boolean;
  /** Signs with the key GitHub rolls to, under that key's id. */
  rolled?: boolean;
  /** Names no key in its header, as GitHub's tokens always do. */
  keyless?: boolean;
}

/** The private key a token is signed with, as `signing` says. */
const signingKey = ({ stranger, rolled }: Signing): CryptoKey => {
  if (rolled === true) {
    return rolledKeys.privateKey;
  }
  return stranger === true ? strangerKeys.privateKey : githubKeys.privateKey;
};

/**
 * The token GitHub gives the job behind a proof of kind `kind` for the
 * manifest whose SHA-256 is `manifestSha256` and whose commit is
 * `commit`, changed as `signing` says.
 */
export const githubProof = async (
  kind: ReleaseProofKind,
  { manifestSha256, commit }: { manifestSha256: string; commit: string },
  {
    claims = {},
    issuedAt = Math.floor(Date.now() / 1000),
    stranger = false,
    rolled = false,
    keyless = false,
  }: Signing = {}
): Promise<string> =>
  await new SignJWT({
    ...claimsOf(kind, commit),
    iss: "https://token.actions.githubusercontent.com",
    aud: proofAudience(manifestSha256),
    ...claims,
  })
    .setProtectedHeader({
      alg: algorithm,
      ...(keyless ? {} : { kid: rolled ? rolledKeyId : keyId }),
      typ: "JWT",
    })
    .setIssuedAt(issuedAt)
    .setNotBefore(issuedAt - 60)
    .setExpirationTime(issuedAt + 300)
    .sign(signingKey({ stranger, rolled }));

/** GitHub's key set as it answers once it has rolled to its next key: both. */
export const rolledKeySet = (): Response =>
  Response.json({
    keys: [
      { ...publicJwk, kid: keyId, alg: algorithm, use: "sig" },
      { ...rolledJwk, kid: rolledKeyId, alg: algorithm, use: "sig" },
    ],
  });

/**
 * How GitHub's key set answers: `answer`, when a test sets one, else the
 * keys; and how each fetch of it asked to be redirected.
 */
export const githubKeysAnswer: {
  answer: (() => Response) | undefined;
  redirects: RequestRedirect[];
} = { answer: undefined, redirects: [] };

const standIn = (): void => {
  githubKeysAnswer.answer = undefined;
  githubKeysAnswer.redirects = [];
  const earlier = vi.isMockFunction(globalThis.fetch)
    ? vi.mocked(globalThis.fetch).getMockImplementation()
    : undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const { url } = request;
    if (url === GITHUB_KEYS_URL) {
      githubKeysAnswer.redirects.push(request.redirect);
      return (
        githubKeysAnswer.answer?.() ??
        Response.json({
          keys: [{ ...publicJwk, kid: keyId, alg: algorithm, use: "sig" }],
        })
      );
    }
    if (earlier === undefined) {
      throw new Error(`Unexpected outbound request to ${url}`);
    }
    return await earlier(input, init);
  });
};

/**
 * Serves GitHub's keys at their address, for each test in the file and
 * for its `beforeAll` setup, which may import releases too. Any other
 * request goes to the stand-in for `fetch` set up before this one, if
 * there is one; without one it's refused. Set up last, after the file's
 * other stand-ins for `fetch`.
 */
export const mockGitHub = (): void => {
  beforeAll(standIn);
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(standIn);
  afterEach(() => {
    vi.restoreAllMocks();
  });
};
