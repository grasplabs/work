import { readFileSync } from "node:fs";
import path from "node:path";

import type { WorkerConfig } from "@cloudflare/vite-plugin";
import stylex from "@stylexjs/unplugin/vite";
import { bindings } from "cf/config";
import { defineConfig } from "vite-plus";

import { cfWorker } from "../../scripts/deploy/cf-worker.ts";
import { accessTeam } from "../deployer/test/access-config.ts";
import { labSettings } from "./test/lab-settings.ts";
import { adminPlugins, damskoStyles, localEnv } from "./vite.config.ts";

/** How many client databases the fake Cloudflare API holds at once. */
const clientDatabases = 24;

/** Where the journeys' Workers keep their state. */
const state = process.env.ADMIN_E2E_STATE ?? ".wrangler/e2e";

/**
 * The deployer's Worker as its wrangler.jsonc gives it: its bindings and
 * objects, which the journeys' Worker carries beside the admin's.
 */
const deployer = cfWorker(
  readFileSync(
    path.join(import.meta.dirname, "../deployer/wrangler.jsonc"),
    "utf-8"
  ),
  "production"
);

/** The deployer's bindings in Worker `worker`, which holds its objects too. */
const deployerEnv = (worker: string): WorkerConfig["env"] => {
  const env = Object.fromEntries(
    Object.entries(deployer.env ?? {}).flatMap(([name, binding]) =>
      typeof binding === "object" && binding !== null
        ? [
            [
              name,
              binding.type === "durable-object"
                ? { ...binding, worker }
                : binding,
            ],
          ]
        : []
    )
  );
  // SAFETY: the plugin parses the config `config` returns with cf's own
  // schema, as it parses cloudflare.config.ts, so it takes cf's config as
  // written, which `cfWorker` builds; its type names the config parsed.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return env as WorkerConfig["env"];
};

/** The journeys' Worker's name: the test build's own, never the admin's. */
const e2eWorker = "grasp-admin-e2e";

/**
 * `env` with each binding to Worker `name` (its own objects and
 * entrypoints) bound to the journeys' Worker instead.
 */
const ownBindings = (
  env: WorkerConfig["env"],
  name: string
): WorkerConfig["env"] =>
  Object.fromEntries(
    Object.entries(env ?? {}).map(([key, binding]) => [
      key,
      typeof binding === "object" &&
      binding !== null &&
      "worker" in binding &&
      binding.worker === name
        ? { ...binding, worker: e2eWorker }
        : binding,
    ])
  );

/** The deployer's objects, declared as exports. */
// SAFETY: as for `deployerEnv`: cf's config as written, which the plugin parses.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const deployerExports = deployer.exports as WorkerConfig["exports"];

/**
 * The admin the browser journeys run (e2e/admin/), built (`vp build
 * --mode e2e`) and previewed, so no journey waits on a dev server
 * compiling on its first request: the admin's build, with
 * test/e2e-worker.ts as its Worker's entry, which puts the admin's tests'
 * fakes around src/server.ts, Access's among them, with the deployer
 * beside it in the same Worker, as in the admin's tests
 * (vite.test.config.ts), reached through the admin's `DEPLOYER` binding
 * to its own `Deployer` entrypoint. A test build: its name, entry,
 * bindings and mode are none a deploy takes (scripts/deploy/cf-deploy.ts), and
 * it answers on no route. Its state is kept
 * where the journeys' Playwright config says (`ADMIN_E2E_STATE`), apart
 * from `vp dev`'s.
 */
export default defineConfig(({ command }) => ({
  plugins: [
    stylex(damskoStyles(command)),
    ...adminPlugins({
      persistState: { path: state },
      config: (loaded) => ({
        ...loaded,
        worker: {
          ...loaded.worker,
          // A Worker of its own, answering on no route: never the admin's
          // name or hostname, so it could never even aim at the real one.
          name: e2eWorker,
          triggers: (loaded.worker.triggers ?? []).filter(
            (trigger) => trigger.type !== "fetch"
          ),
          domains: [],
          entrypoint: "./test/e2e-worker.ts",
          exports: {
            ...loaded.worker.exports,
            ...deployerExports,
            InterviewLab: { type: "durable-object", storage: "sqlite" },
          },
          env: {
            // The admin's bindings, those to its own objects at this name.
            ...ownBindings(loaded.worker.env, loaded.worker.name),
            // The deployer's bindings, its objects in this Worker.
            ...deployerEnv(e2eWorker),
            // The deployer, at this Worker's own `Deployer` entrypoint.
            DEPLOYER: bindings.worker({
              worker: e2eWorker,
              exportName: "Deployer",
            }),
            // The Access team and applications the admin and the deployer
            // trust: the test team, whose keys and JWTs the Worker's
            // stand-in for Access serves (test/e2e-worker.ts).
            CF_ACCESS_ISS: bindings.text(accessTeam.issuer),
            CF_ACCESS_AUD: bindings.text(accessTeam.audience),
            CF_ACCESS_MCP_AUD: bindings.text(accessTeam.mcpAudience),
            // Where provisioned clients are served (the deployer's
            // apps/deployer/src/deploy/context.ts).
            CLIENT_DOMAIN: bindings.text("grasp.test"),
            // What the dev server runs with beyond wrangler.jsonc: no
            // jurisdiction for the deployer's objects, which workerd lacks.
            // The e2e config sets its own vars, so it takes them here.
            ...localEnv,
            INTERVIEW_LAB: bindings.worker({
              worker: e2eWorker,
              exportName: "LabAdmin",
            }),
            RESEARCH_AUDIO: bindings.r2({ name: "research-audio-e2e" }),
            // Miniflare stores outgoing invitations in its local mailbox.
            RESEARCH_MAIL: bindings.sendEmail({}),
            LAB: bindings.durableObject({
              worker: e2eWorker,
              exportName: "InterviewLab",
            }),
            ...Object.fromEntries(
              Object.entries(labSettings).map(([name, value]) => [
                name,
                bindings.text(value),
              ])
            ),
            // Where the fake Cloudflare API runs client D1 queries
            // (apps/deployer/test/cloudflare-api-workers.ts), as in
            // vite.test.config.ts.
            ...Object.fromEntries(
              Array.from({ length: clientDatabases }, (_, slot) => [
                `CLIENT_D1_${slot}`,
                bindings.d1({ name: `client-d1-${slot}` }),
              ])
            ),
          },
        },
      }),
    }),
  ],
}));
