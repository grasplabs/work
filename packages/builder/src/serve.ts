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

/**
 * This builder's version: the hash of its code, of the shared code it
 * reads requests with, and of the versions of what it builds with, so it
 * changes when what it makes may.
 */
export const ownVersion = (): string => {
  const hash = createHash("sha256");
  const files = [
    ...readdirSync(import.meta.dirname)
      .toSorted()
      .map((name) => path.join(import.meta.dirname, name)),
    path.join(import.meta.dirname, "../../shared/src/packages.ts"),
  ];
  for (const file of files) {
    hash.update(`${path.basename(file)}\0`).update(readFileSync(file));
  }
  const required = createRequire(import.meta.url);
  for (const name of ["rolldown", "modern-tar"]) {
    const { version } = z
      .object({ version: z.string() })
      .parse(required(`${name}/package.json`));
    hash.update(`${name}@${version}\0`);
  }
  return hash.digest("hex");
};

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
}): Server =>
  createBuilderHttpServer(
    versioned(
      builderServer({
        workDir: readyWorkDir(workDir),
        packagesUrl,
        limits: builderLimits,
      }),
      ownVersion()
    ),
    builderLimits.requestBytes
  );

if (import.meta.main) {
  const workDir =
    process.env.WORK_DIR ?? mkdtempSync(path.join(tmpdir(), "grasp-builder-"));
  serveBuilder({
    workDir,
    packagesUrl: process.env.PACKAGES_URL ?? npmRegistry,
  }).listen(Number(process.env.PORT ?? "8080"), "127.0.0.1");
}
