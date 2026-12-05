/**
 * Temporary: asks GitHub for an OIDC token as upload-release.ts does, and
 * checks it with the deployer's own checkProof against GitHub's live keys.
 * Prints claim names and a few non-secret values, never the token.
 */
import { createHash } from "node:crypto";

import { proofAudience } from "@grasp-os/shared/release";
import { decodeJwt } from "jose";
import { z } from "zod";

import {
  checkProof,
  githubKeysOnce,
} from "../apps/deployer/src/releases/proof.ts";

const sha = createHash("sha256").update("oidc probe").digest("hex");
const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? "");
url.searchParams.set("audience", proofAudience(sha));
const response = await fetch(url, {
  headers: {
    Authorization: `bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? ""}`,
  },
  redirect: "error",
  signal: AbortSignal.timeout(15_000),
});
console.info(`token service answered ${String(response.status)}`);
const { value: token } = z
  .object({ value: z.string() })
  .parse(await response.json());
console.info(`::add-mask::${token}`);
const claims = decodeJwt(token);
console.info(`claim names: ${Object.keys(claims).toSorted().join(", ")}`);
for (const name of [
  "iss",
  "aud",
  "repository_id",
  "ref",
  "workflow_ref",
  "job_workflow_ref",
  "event_name",
  "runner_environment",
  "environment",
]) {
  console.info(
    `${name}: ${name in claims ? JSON.stringify(claims[name]) : "(absent)"}`
  );
}
console.info(
  `job_workflow_ref equals workflow_ref: ${String(claims.job_workflow_ref === claims.workflow_ref)}`
);
const keys = await githubKeysOnce()();
const check = async (manifestSha256: string): Promise<string> => {
  try {
    await checkProof(
      token,
      "ci",
      { manifestSha256, commit: process.env.GITHUB_SHA ?? "" },
      keys
    );
    return "passed";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
console.info(`checkProof, this digest: ${await check(sha)}`);
console.info(`checkProof, another digest: ${await check("0".repeat(64))}`);
