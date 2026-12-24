/**
 * The builder served as a process outside its container: on-prem, by the
 * sandbox supervisor on a socket of its own (scripts/workerd-sandbox.ts),
 * and in local dev and the end-to-end tests on a port (run as a program:
 * `PORT`, `PACKAGES_URL` npm's registry by default, `WORK_DIR` a fresh
 * folder by default). It answers which builder it is itself
 * (`withVersion`), as the gateway does on Cloudflare
 * (apps/gateway/src/builder.ts): `GET /version`, and each build's and
 * types' answer naming it (`versionHeader`). Core keeps what a builder
 * made under its version, so one code path serves every topology.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseAst } from "rolldown/parseAst";
import { z } from "zod";

import { createBuilderHttpServer } from "./main.ts";
import { shimFolderName } from "./plugin.ts";
import { versionHeader } from "./protocol.ts";
import { builderServer, killOnExit } from "./server.ts";
import { builderLimits } from "./settings.ts";
import { prepareWorkDir } from "./work-dir.ts";

const required = createRequire(import.meta.url);

/** The modules a module's syntax names: what it imports or exports from, static or dynamic, as Rolldown parses it (comments and strings aside). */
const importsOf = (file: string): string[] => {
  const named: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }
    const source: unknown = Reflect.get(node, "source");
    if (
      typeof source === "object" &&
      source !== null &&
      typeof Reflect.get(source, "value") === "string" &&
      [
        "ImportDeclaration",
        "ExportAllDeclaration",
        "ExportNamedDeclaration",
        "ImportExpression",
      ].includes(String(Reflect.get(node, "type")))
    ) {
      named.push(String(Reflect.get(source, "value")));
    }
    for (const value of Object.values(node)) {
      walk(value);
    }
  };
  walk(parseAst(readFileSync(file, "utf-8"), { lang: "ts" }, file));
  return named;
};

/**
 * Every source file of the program in `own` (its folder, and the folder
 * beside it of its modules standing in for Node.js's, plugin.ts: `.ts`
 * and `.js` files alone, never a note or an editor's file beside them),
 * and each module of the shared package or beside them it reaches, their
 * own imports followed: what it makes depends on these alone, beside the
 * versions of what it builds with and runs on. Each by a name that
 * doesn't say where it is installed (`builder/…`, `shared/…`), its
 * folders split by `/` on every system: on-prem runs this folder as it
 * is in the release's source, never bundled, and the shared package is
 * found as Node resolves it.
 */
export const sourcesOf = (
  own: string
): (readonly [name: string, file: string])[] => {
  const shared = path.dirname(required.resolve("@grasp-os/shared/packages"));
  const files = [own, path.join(own, shimFolderName)].flatMap((dir) =>
    (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
      .filter((entry) => entry.isFile() && /\.[cm]?[jt]s$/u.test(entry.name))
      .map((entry) => path.join(dir, entry.name))
  );
  const seen = new Set(files);
  for (const file of files) {
    for (const spec of importsOf(file)) {
      let reached: string | undefined;
      if (spec.startsWith("@grasp-os/shared/")) {
        reached = required.resolve(spec);
      } else if (spec.startsWith(".")) {
        reached = path.resolve(path.dirname(file), spec);
      }
      if (reached !== undefined && !seen.has(reached)) {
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
      return [
        `${where}/${path.relative(root, file).split(path.sep).join("/")}`,
        file,
      ] as const;
    })
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
};

/** This program's own sources (`sourcesOf` its folder). */
export const builderSources = () => sourcesOf(import.meta.dirname);

/**
 * Package `name`'s package.json as this program finds it installed: in
 * the folders Node looks in for it, as one whose exports name no
 * package.json (Lightning CSS) can't be resolved by that.
 */
const installedManifest = (name: string): string => {
  const found = (required.resolve.paths(name) ?? [])
    .map((folder) => path.join(folder, name, "package.json"))
    .find((file) => existsSync(file));
  if (found === undefined) {
    throw new Error(`${name} isn't installed.`);
  }
  return readFileSync(found, "utf-8");
};

/**
 * The hash of `sources` (each by its name and text, its line ends as
 * `\n` whatever the checkout made them), of `packages`' installed
 * versions and of Node's.
 */
const versionOf = (
  sources: readonly (readonly [name: string, file: string])[],
  packages: readonly string[]
): string => {
  const hash = createHash("sha256");
  for (const [name, file] of sources) {
    const text = readFileSync(file, "utf-8").replaceAll("\r\n", "\n");
    hash.update(`${name}\0${text.length}\0`).update(text);
  }
  hash.update(`node@${process.version}\0`);
  for (const name of packages) {
    const { version } = z
      .object({ version: z.string() })
      .parse(JSON.parse(installedManifest(name)));
    hash.update(`${name}@${version}\0`);
  }
  return hash.digest("hex");
};

/** What this builder's package.json depends on, by name. */
const ownDependencies = (): Record<string, string> =>
  z
    .object({ dependencies: z.record(z.string(), z.string()) })
    .parse(
      JSON.parse(
        readFileSync(path.join(import.meta.dirname, "../package.json"), "utf-8")
      )
    ).dependencies;

/**
 * This builder's version: the hash of its sources (`builderSources`) and of
 * the versions of what it builds with, so it changes when what it makes
 * may, and is the same every time it starts.
 */
export const builderVersion = (): string =>
  versionOf(
    builderSources(),
    // All but this repository's own, whose sources are read as such.
    Object.entries(ownDependencies()).flatMap(([name, version]) =>
      version.startsWith("workspace:") ? [] : [name]
    )
  );

/**
 * `handle`, answering `GET /version` with `version` itself, and naming it
 * on each build's and types' answer.
 */
export const withVersion =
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
  /** Kills the build's process under way at once (server.ts `kill`). */
  kill: () => void;
}

/**
 * The builder, versioned, as an HTTP server (not yet listening): each
 * build in `workDir`, its packages fetched from `packagesUrl`.
 */
export const serveBuilder = ({
  workDir,
  packagesUrl,
  setting = "WORK_DIR",
}: {
  workDir: string;
  packagesUrl: string;
  /** The setting `workDir` comes from, which a folder it can't write in is told by. */
  setting?: string;
}): ServedBuilder => {
  const builder = builderServer({
    workDir: prepareWorkDir(workDir, setting),
    packagesUrl,
    limits: builderLimits,
  });
  return {
    server: createBuilderHttpServer(
      withVersion(builder, builderVersion()),
      builderLimits.requestBytes
    ),
    stop: builder.stop,
    kill: builder.kill,
  };
};

if (import.meta.main) {
  const workDir =
    process.env.WORK_DIR ?? mkdtempSync(path.join(tmpdir(), "grasp-builder-"));
  const served = serveBuilder({
    workDir,
    packagesUrl: process.env.PACKAGES_URL ?? npmRegistry,
  });
  killOnExit(served.kill);
  // The port it took said once it listens, `PORT=0` any that is free.
  served.server.listen(Number(process.env.PORT ?? "8080"), "127.0.0.1", () => {
    const address = served.server.address();
    process.stdout.write(
      `${JSON.stringify({
        event: "builder.listening",
        port:
          typeof address === "object" && address !== null ? address.port : 0,
      })}\n`
    );
  });
}
