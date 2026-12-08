/**
 * The builder served as a process outside its container: on-prem, by the
 * sandbox supervisor on a socket of its own (scripts/workerd-sandbox.ts),
 * and in local dev and the end-to-end tests on a port (run as a program:
 * `PORT`, `PACKAGES_URL` npm's registry by default, `WORK_DIR` a fresh
 * folder by default). It answers which builder it is itself
 * (`versioned`), as the gateway does on Cloudflare
 * (apps/gateway/src/builder.ts): `GET /version`, and each build's and
 * types' answer naming it (`versionHeader`). Core keeps what a builder
 * made under its version, so one code path serves every topology.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { createBuilderHttpServer } from "./main.ts";
import { builderServer } from "./server.ts";
import { builderLimits } from "./settings.ts";
import { readyWorkDir } from "./work-dir.ts";

/** The header each build's and types' answer names its builder's version in. */
export const versionHeader = "x-builder-version";

const required = createRequire(import.meta.url);

/** A module's own imports of the shared package, and of files beside it. */
const importsPattern =
  /from "(?<imported>@grasp-os\/shared\/[\w-]+|\.\.?\/[\w./-]+)"/gu;

/**
 * Every file of this program (its own folder: files only), and each
 * module of the shared package it reaches, their own imports followed:
 * what it makes depends on these alone, beside the versions of what it
 * builds with. Each by a name that doesn't say where it is installed:
 * on-prem runs this folder as it is in the release's source, never
 * bundled, and the shared package is found as Node resolves it.
 */
export const ownSources = (): (readonly [name: string, file: string])[] => {
  const own = import.meta.dirname;
  const shared = path.dirname(required.resolve("@grasp-os/shared/packages"));
  const files = readdirSync(own, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(own, entry.name));
  const seen = new Set(files);
  for (const file of files) {
    for (const { groups } of readFileSync(file, "utf-8").matchAll(
      importsPattern
    )) {
      const spec = groups?.imported ?? "";
      const reached = spec.startsWith("@")
        ? required.resolve(spec)
        : path.resolve(path.dirname(file), spec);
      if (!seen.has(reached)) {
        seen.add(reached);
        files.push(reached);
      }
    }
  }
  return files
    .map((file) => {
      const [where, root] = file.startsWith(`${own}${path.sep}`)
        ? ["builder", own]
        : ["shared", shared];
      return [`${where}/${path.relative(root, file)}`, file] as const;
    })
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
};

/** The hash of `sources` (each by its name and bytes) and of `packages`' installed versions. */
const versionOf = (
  sources: readonly (readonly [name: string, file: string])[],
  packages: readonly string[]
): string => {
  const hash = createHash("sha256");
  for (const [name, file] of sources) {
    const bytes = readFileSync(file);
    hash.update(`${name}\0${bytes.byteLength}\0`).update(bytes);
  }
  for (const name of packages) {
    const { version } = z
      .object({ version: z.string() })
      .parse(required(`${name}/package.json`));
    hash.update(`${name}@${version}\0`);
  }
  return hash.digest("hex");
};

/**
 * This builder's version: the hash of its sources (`ownSources`) and of
 * the versions of what it builds with, so it changes when what it makes
 * may, and is the same every time it starts.
 */
export const ownVersion = (): string =>
  versionOf(ownSources(), ["rolldown", "modern-tar"]);

/**
 * `handle`, answering `GET /version` with `version` itself, and naming it
 * on each build's and types' answer.
 */
export const versioned =
  (handle: (request: Request) => Promise<Response>, version: string) =>
  async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/version") {
      return Response.json({ version });
    }
    const answer = await handle(request);
    if (pathname !== "/build" && pathname !== "/types") {
      return answer;
    }
    const named = new Response(answer.body, answer);
    named.headers.set(versionHeader, version);
    return named;
  };

/** npm's registry, where the builder fetches packages unless told otherwise. */
export const npmRegistry = "https://registry.npmjs.org";

/** A builder served: its HTTP server, and how it stops its builds. */
export interface ServedBuilder {
  server: Server;
  /** Stops the build under way and every one waiting (server.ts `stop`). */
  stop: () => Promise<void>;
}

/**
 * The builder, versioned, as an HTTP server (not yet listening): each
 * build in `workDir`, its packages fetched from `packagesUrl`.
 */
export const serveBuilder = ({
  workDir,
  packagesUrl,
}: {
  workDir: string;
  packagesUrl: string;
}): ServedBuilder => {
  const builder = builderServer({
    workDir: readyWorkDir(workDir),
    packagesUrl,
    limits: builderLimits,
  });
  return {
    server: createBuilderHttpServer(
      versioned(builder, ownVersion()),
      builderLimits.requestBytes
    ),
    stop: builder.stop,
  };
};

if (import.meta.main) {
  const workDir =
    process.env.WORK_DIR ?? mkdtempSync(path.join(tmpdir(), "grasp-builder-"));
  serveBuilder({
    workDir,
    packagesUrl: process.env.PACKAGES_URL ?? npmRegistry,
  }).server.listen(Number(process.env.PORT ?? "8080"), "127.0.0.1");
}
