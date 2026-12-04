/**
 * The package builder's smoke test: a small App's real npm packages (a
 * CommonJS one and an ES module one) built twice, here with the builder's
 * own code (packages/builder) fetching from the npm registry, and by the
 * builder in its container, either
 *
 * - `--url <url>`: a container run from the image on this machine (CI's
 *   builder-image job, before anything deploys), reached directly; or
 * - `--stage <stage>`: the deployed one, after the gateway's deploy
 *   (deploy-platform), through the gateway's `Builder` as a core reaches
 *   it (a service binding with props naming an organization, made for this
 *   run by Wrangler's remote bindings, so nothing gets an address of its
 *   own). Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, as the
 *   deploy job sets them.
 *
 * Fails unless both answer 200 with the same bytes: the container starts,
 * fetches through its route out, and builds as the code it was built from
 * does.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { platformWorkerName, stageNamed } from "@grasp-os/shared/names";
import { getPlatformProxy } from "wrangler";

import { builderServer } from "../packages/builder/src/server.ts";
import { builderLimits } from "../packages/builder/src/settings.ts";

const urlAt = process.argv.indexOf("--url");
const stageAt = process.argv.indexOf("--stage");
const url = urlAt === -1 ? undefined : process.argv[urlAt + 1];
const stage = stageNamed(process.argv[stageAt + 1]);
if (url === undefined && (stageAt === -1 || stage === undefined)) {
  throw new Error("Name a container (--url) or a stage (--stage)");
}

/** The App's packages: one CommonJS, one ES module, neither with dependencies. */
const versions = [
  ["ms", "2.1.3"],
  ["escape-string-regexp", "5.0.0"],
] as const;

/** `value[key]` where `value` is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** Each version as a lock has it, its integrity as the registry publishes it. */
const locked = await Promise.all(
  versions.map(async ([name, version]) => {
    const response = await fetch(`${npmRegistryOrigin}/${name}/${version}`);
    const published: unknown = await response.json();
    const integrity = field(field(published, "dist"), "integrity");
    if (typeof integrity !== "string") {
      throw new TypeError(`${name}@${version} has no integrity`);
    }
    return [
      `${name}@${version}`,
      {
        name,
        version,
        integrity,
        license: "MIT",
        publishedAt: "2026-01-01T00:00:00.000Z",
        dependencies: {},
      },
    ] as const;
  })
);
const packages = Object.fromEntries(locked);
const direct = Object.fromEntries(versions);
const body = JSON.stringify({
  lock: {
    lockfileVersion: 2,
    registry: npmRegistryOrigin,
    requested: direct,
    direct,
    entries: versions.map(([name]) => name).toSorted(),
    packages,
  },
  target: "browser",
  imports: { ms: ["default"], "escape-string-regexp": ["default"] },
});

const work = mkdtempSync(path.join(tmpdir(), "grasp-builder-smoke-"));

/** How the container answers the build. */
const containerAnswer = async (): Promise<Response> => {
  if (url !== undefined) {
    return await fetch(new URL("/build", url), {
      method: "POST",
      headers: { "x-grasp-organization": "grasp-smoke" },
      body,
    });
  }
  const config = path.join(work, "wrangler.jsonc");
  writeFileSync(
    config,
    JSON.stringify({
      name: "grasp-builder-smoke",
      compatibility_date: "2026-09-15",
      services: [
        {
          binding: "BUILDER",
          service: platformWorkerName("connect-gateway", stage ?? "staging"),
          entrypoint: "Builder",
          props: { organization: "grasp-smoke" },
          remote: true,
        },
      ],
    })
  );
  const { env, dispose } = await getPlatformProxy<{
    BUILDER: { fetch: (url: string, init: RequestInit) => Promise<Response> };
  }>({ configPath: config, remoteBindings: true });
  try {
    const answer = await env.BUILDER.fetch("http://builder/build", {
      method: "POST",
      headers: { "x-grasp-app": "smoke" },
      body,
    });
    // Read whole before the proxy goes.
    return new Response(await answer.arrayBuffer(), { status: answer.status });
  } finally {
    await dispose();
  }
};

try {
  const local = await builderServer({
    storeDir: path.join(work, "store"),
    packagesUrl: npmRegistryOrigin,
    workDir: work,
    limits: builderLimits,
  })(new Request("http://builder/build", { method: "POST", body }));
  const container = await containerAnswer();
  const [here, there] = [await local.text(), await container.text()];
  if (local.status !== 200 || container.status !== 200 || here !== there) {
    console.error(
      `The container answered ${container.status} (${there.length} bytes), its code here ${local.status} (${here.length} bytes): ${there.slice(0, 500)}`
    );
    process.exitCode = 1;
  } else {
    console.log(
      `The container answered as its code does: ${there.length} bytes`
    );
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
