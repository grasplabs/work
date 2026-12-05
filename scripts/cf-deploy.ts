/**
 * Deploys the admin's or the deployer's Worker in the current directory as
 * its build wrote it (`.cloudflare/output`, built for the stage by
 * `vp build --mode <stage>` in a job without secrets), with what only the
 * deploy can look up filled in from the environment (`deployedWorker`,
 * ./cf-worker.ts): SECRETS_STORE_ID and STORED_SECRETS, and for the
 * deployer ROUTER_HOSTS_ID, QUEUES and the alert mail's ALERTS_MAIL_FROM
 * and ALERTS_MAIL_TO. The rest of the arguments go to
 * `cf deploy --prebuilt`, such as `--mode <stage>` (which must be the
 * build's), `--message` or `--dry-run`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

import { deployedWorker } from "./cf-worker.ts";

/** The one Worker's config in the build's output (Build Output Specification v1). */
const configPath = ".cloudflare/output/v1/workers/default/worker.config.json";

const built: unknown = JSON.parse(readFileSync(configPath, "utf-8"));
if (typeof built !== "object" || built === null || Array.isArray(built)) {
  throw new TypeError(`${configPath} holds no Worker config`);
}
const { env } = process;
writeFileSync(
  configPath,
  JSON.stringify(
    deployedWorker(Object.fromEntries(Object.entries(built)), {
      SECRETS_STORE_ID: env.SECRETS_STORE_ID,
      ROUTER_HOSTS_ID: env.ROUTER_HOSTS_ID,
      STORED_SECRETS: env.STORED_SECRETS,
      QUEUES: env.QUEUES,
      ALERTS_MAIL_FROM: env.ALERTS_MAIL_FROM,
      ALERTS_MAIL_TO: env.ALERTS_MAIL_TO,
    })
  )
);
execFileSync("cf", ["deploy", "--prebuilt", ...process.argv.slice(2)], {
  stdio: "inherit",
});
