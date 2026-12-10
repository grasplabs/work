/**
 * The package builder's smoke test: a small App's real npm packages (a
 * CommonJS one and an ES module one) built twice, with the builder's own
 * code (packages/builder) fetching from the npm registry, and by the
 * builder in its container, either
 *
 * - `--url <url>`: a container run from the image on this machine (CI's
 *   builder-image job, before anything deploys), reached directly, against
 *   the code here; or
 * - `--stage <stage> --expect <file>`: the deployed one, after the
 *   gateway's deploy (deploy-platform), through the gateway's `Builder` as
 *   a core reaches it (a service binding with props naming an
 *   organization, made for this run by Wrangler's remote bindings, so
 *   nothing gets an address of its own). Needs CLOUDFLARE_API_TOKEN and
 *   CLOUDFLARE_ACCOUNT_ID, as its job sets them. Against what the code
 *   answered in Deploy platform's build, which holds no token
 *   (`--answer <file>` writes it): the code, Rolldown with it, never runs
 *   beside the account's token.
 *
 * Fails unless both answer 200 with the same bytes, a manifest line that
 * builds both entries and the files it lists after it: the container
 * starts, fetches through its route out, and builds as the code it was
 * built from does. The deployed one must also answer its version (`GET
 * /version`), a hash its deploy set.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { platformWorkerName, stageNamed } from "@grasp-os/shared/names";
import {
  packageBuilderContract,
  packageManifestSchema,
} from "@grasp-os/shared/packages";
import { getPlatformProxy } from "wrangler";

/** The value after argument `name`, if given. */
const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const url = argument("--url");
const answerFile = argument("--answer");
const expectFile = argument("--expect");
const stage = stageNamed(argument("--stage"));
if (
  url === undefined &&
  answerFile === undefined &&
  (stage === undefined || expectFile === undefined)
) {
  throw new Error(
    "Name a container (--url), where to write the code's answer (--answer), or a stage and the code's answer (--stage, --expect)"
  );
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
// Against a deployed stage, vary `requested` per run so the gateway's
// build cache never hides a broken container start or package store on a
// gateway-only deploy; the builder ignores `requested`, so its output
// bytes stay identical.
const body = JSON.stringify({
  contract: packageBuilderContract,
  lock: {
    lockfileVersion: 2,
    registry: npmRegistryOrigin,
    requested:
      stage === undefined ? direct : { ...direct, ms: `smoke-${Date.now()}` },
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
          service: platformWorkerName("gateway", stage ?? "staging"),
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
    // The version it answers with no container: its deploy's, a hash.
    const asked = await env.BUILDER.fetch("http://builder/version", {});
    const version: unknown = field(await asked.json(), "version");
    if (
      asked.status !== 200 ||
      typeof version !== "string" ||
      !/^[0-9a-f]{64}$/u.test(version)
    ) {
      throw new Error(
        `The builder's version answered ${asked.status}: ${String(version)}`
      );
    }
    const answer = await env.BUILDER.fetch("http://builder/build", {
      method: "POST",
      body,
    });
    // Read whole before the proxy goes.
    return new Response(await answer.arrayBuffer(), { status: answer.status });
  } finally {
    await dispose();
  }
};

/**
 * How the builder's code answers the build here, loaded only for that: a
 * run against the deployed builder runs none of it.
 */
const codeAnswer = async (): Promise<Response> => {
  const [{ builderServer }, { builderLimits }] = await Promise.all([
    import("../packages/builder/src/server.ts"),
    import("../packages/builder/src/settings.ts"),
  ]);
  return await builderServer({
    packagesUrl: npmRegistryOrigin,
    workDir: work,
    limits: builderLimits,
  })(new Request("http://builder/build", { method: "POST", body }));
};

/**
 * Why `bytes` aren't a build of both entries: its manifest line, then the
 * files it lists, as many bytes as it says; undefined where they are.
 */
const notBuilt = (bytes: Uint8Array): string | undefined => {
  const end = bytes.indexOf(10);
  let manifest: unknown;
  try {
    manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
  } catch {
    return "its first line isn't JSON";
  }
  const parsed = packageManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    return "its first line isn't a manifest";
  }
  const { files, entries, refused } = parsed.data;
  const size = files.reduce((sum, file) => sum + file.size, 0);
  if (end === -1 || bytes.byteLength - end - 1 !== size) {
    return `its files aren't the ${size} bytes its manifest lists`;
  }
  return Object.keys(entries).length === 2 && Object.keys(refused).length === 0
    ? undefined
    : `it built ${Object.keys(entries).join(", ")} and refused ${JSON.stringify(refused)}`;
};

const decoded = (bytes: Uint8Array): string =>
  new TextDecoder().decode(bytes.subarray(0, 500));

try {
  const local =
    expectFile === undefined
      ? await codeAnswer()
      : new Response(readFileSync(expectFile));
  const here = new Uint8Array(await local.arrayBuffer());
  if (answerFile === undefined) {
    const container = await containerAnswer();
    const there = new Uint8Array(await container.arrayBuffer());
    const why = container.status === 200 ? notBuilt(there) : undefined;
    if (
      local.status !== 200 ||
      container.status !== 200 ||
      Buffer.compare(here, there) !== 0 ||
      why !== undefined
    ) {
      console.error(
        `The container answered ${container.status} (${there.byteLength} bytes${why === undefined ? "" : `, ${why}`}), its code ${local.status} (${here.byteLength} bytes): ${decoded(there)}`
      );
      process.exitCode = 1;
    } else {
      console.log(
        `The container answered as its code does: ${there.byteLength} bytes`
      );
    }
  } else if (local.status === 200 && notBuilt(here) === undefined) {
    writeFileSync(answerFile, here);
  } else {
    console.error(
      `The builder's code answered ${local.status}${local.status === 200 ? `, ${notBuilt(here) ?? ""}` : ""}: ${decoded(here)}`
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
