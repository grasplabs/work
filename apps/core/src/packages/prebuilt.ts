import {
  kitModuleName,
  kitPeers,
  packageBuilderVersion,
} from "@grasp-os/compiler";
import type { PrebuildPlan } from "@grasp-os/compiler";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha256Hex, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import {
  packageErrors,
  packageFilesSchema,
  packagePrebuildAnswerSchema,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageFile,
  PackageFiles,
} from "@grasp-os/shared/packages";
import { pagePackagePath } from "@grasp-os/shared/page-limits";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { cacheKeyOf, readCache, writeCache } from "../build-cache.ts";
import {
  dependencyRequests,
  packageFiles,
  packageKeys,
} from "../db/core/schema.ts";
import { permanentFileResponse } from "../permanent-files.ts";
import { inForce, latestApproval } from "./approvals.ts";
import { builtBy, fromApprovedGraph } from "./build.ts";
import type { PackageBuildEnv } from "./build.ts";

// The npm packages an App's pages import, built once per organisation for
// each exact package version and kept as files every App and every open
// of the organisation shares (app-load-design.md 4.8): served public and
// for a year at `/_pkg/<key>/<name>.js`, as the kit's files are at
// `/_kit/`. A page build is handed which file each entry is
// (`appPackageFiles`); a package's files are built only when its key has
// none yet. What could go wrong, and what stops it:
//
// - A build that stands on no approval: the files are made and handed
//   out only through `fromApprovedGraph`, as a server build's packages
//   are: the App's current approval, scanned clean within six hours,
//   every build, audited. A key is never built from a lock that isn't
//   that approval's.
// - Other bytes at a file's address: a file is kept under the SHA-256 of
//   its bytes, which its row (`package_files`) names, and served only when
//   the bytes read back hash to it: the row, which only core writes, is
//   what the kit's archive has core's MAC for. The frame's import map
//   names the same SHA-256 as the file's integrity.
// - A file of one package version standing in for another's: its key is a
//   hash of the package's name, version and integrity, of every package
//   it depends on (so of what its files link to), of the kit's React it
//   links and of the builder: anything else is another key.
// - A package revoked as malware, or an App's packages withdrawn: a key's
//   files are served only while a graph in force stands behind it
//   (`package_keys`), checked at every request, so they stop being served
//   as the graph stops being in force, as a build that bundles it stops
//   loading (approvals.ts `bundlesRevoked`). A browser that kept a file
//   keeps it, for a year: it is public code, and no frame core serves
//   imports it once its build's graph is revoked (page-frame.ts).
// - Another App's or organisation's code: these are an organisation's
//   own, in its own bucket, and hold npm's public code only. A frame of
//   an App could import another approved package of its organisation by
//   its address: it runs with the App's own powers, which it could have
//   bundled anyway (app-load-design.md, decision D6).

/** What building a page's package files reads of core's env. */
export type PrebuiltEnv = PackageBuildEnv & Pick<Env, "ASSETS">;

/** React's own packages, which a page's files link to the kit's React and never hold. */
const reactPackages = new Set(["react", "react-dom"]);

/**
 * The key each package version of `lock` is built under for a page, by
 * `name@version`: a hash of the builder's version, the kit's React it
 * links to, the package, and every package it depends on, directly or
 * not, each with its integrity and the exact versions it depends on.
 * What a file links is another package's file under that package's key,
 * which is one of these, so its bytes are fixed by its own key: the same
 * package version over the same dependencies is the same key in every
 * graph, and so built once.
 */
export const packageKeysOf = async (
  lock: GraspLock,
  builder: string
): Promise<Record<string, string>> => {
  const keyed = await Promise.all(
    Object.keys(lock.packages).map(async (key) => {
      const reached = new Set<string>();
      const queue = [key];
      for (const at of queue) {
        const locked = lock.packages[at];
        if (locked !== undefined && !reached.has(at)) {
          reached.add(at);
          queue.push(
            ...Object.entries(locked.dependencies)
              .filter(([name]) => !reactPackages.has(name))
              .map(([name, version]) => `${name}@${version}`)
          );
        }
      }
      const closure = [...reached].toSorted().map((each) => {
        const locked = lock.packages[each];
        return [each, locked?.integrity ?? null, locked?.dependencies ?? {}];
      });
      return [
        key,
        await sha256Hex(
          canonicalJson({
            builder,
            kit: kitPeers.map((peer) => kitModuleName(peer)),
            package: key,
            closure,
          })
        ),
      ] as const;
    })
  );
  return Object.fromEntries(keyed);
};

/** The package build key an address (`<key>/<name>`) is under. */
const keyOf = (address: string): string => address.split("/")[0] ?? "";

/** Where a file is kept in the organisation's bucket: under its key, its name and its bytes' hash. */
const fileObject = (key: string, name: string, sha256: string): string =>
  `pkg-files/${key}/${name}/${sha256}.js`;

/**
 * Most a page loads of one file, gzipped (app-load-design.md 4.8): a file
 * larger is refused as it is built, whether it loads at a page's start or
 * on demand.
 */
export const prebuiltFileMaxGzip = 2 * 1024 * 1024;

/** `bytes`' size gzipped. */
const gzipped = async (bytes: Uint8Array): Promise<number> => {
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  const gzip = await new Response(stream).arrayBuffer();
  return gzip.byteLength;
};

/** D1 binds at most 100 values a statement: keys are asked for in batches below it. */
const keysPerQuery = 50;

type FileRow = typeof packageFiles.$inferSelect;

/** The files kept under `keys`, by address (`<key>/<name>`). */
const keptFiles = async (
  env: Pick<Env, "DB">,
  keys: readonly string[]
): Promise<Map<string, FileRow>> => {
  const db = drizzle(env.DB);
  const batches: string[][] = [];
  for (let at = 0; at < keys.length; at += keysPerQuery) {
    batches.push(keys.slice(at, at + keysPerQuery));
  }
  const rows = await Promise.all(
    batches.map(
      async (batch) =>
        await db
          .select()
          .from(packageFiles)
          .where(inArray(packageFiles.key, batch))
          .all()
    )
  );
  return new Map(rows.flat().map((row) => [`${row.key}/${row.name}`, row]));
};

const encoder = new TextEncoder();

/**
 * What a page build is handed of the files `entries` are: each of them
 * and every file they reach, from their rows. A file a row names that
 * has no row of its own is a build kept in part, which nothing hands out.
 */
const describedFiles = (
  graphHash: string,
  entries: Record<string, string>,
  refused: Record<string, string[]>,
  rows: ReadonlyMap<string, FileRow>
): PackageFiles => {
  const files: Record<string, PackageFile> = {};
  const queue = Object.values(entries);
  for (const address of queue) {
    const row = rows.get(address);
    if (row === undefined) {
      throw new Error(`A package's file ${address} is missing.`);
    }
    if (!Object.hasOwn(files, address)) {
      files[address] = {
        package: row.package,
        sha256: row.sha256,
        gzip: row.gzip,
        imports: row.imports,
        lazy: row.lazy,
        kit: row.kit,
        default: row.hasDefault,
      };
      queue.push(...row.imports, ...row.lazy);
    }
  }
  return packageFilesSchema.parse({ graphHash, entries, files, refused });
};

/**
 * Builds what `subject`'s approved `lock` (graph `graphHash`) has no
 * file of yet, keeps each file in the bucket and then its row, records
 * that the graph stands behind every key of it, and answers what a page
 * build is handed (`PackageFiles`): the file each entry is, and every
 * file those reach, as the rows say.
 */
const prebuildGraph = async (
  env: PrebuiltEnv,
  subject: DependencySubject,
  graphHash: string,
  lock: GraspLock
): Promise<PackageFiles> => {
  const keys = await packageKeysOf(
    lock,
    await packageBuilderVersion(env.ASSETS)
  );
  const before = await keptFiles(env, Object.values(keys));
  const plan: PrebuildPlan = { keys, built: [...before.keys()] };
  const { answer, written } = await builtBy(
    env,
    subject,
    ["prebuild", "prebuildRead"],
    lock,
    plan
  );
  const built = packagePrebuildAnswerSchema.safeParse(answer);
  if (!built.success) {
    throw new Error("The package builder answered in another shape.");
  }
  if (!built.data.ok) {
    throw packageErrors.create("package.refused", {
      refusals: built.data.refusals,
    });
  }
  // The builder handled the packages' bytes, so what it answers is held
  // to this graph: each file it made under its own package's key, and
  // nothing it names under a key of another graph's.
  const ours = new Set(Object.values(keys));
  const outside = [
    ...Object.values(built.data.entries),
    ...Object.values(built.data.files).flatMap(({ imports, lazy }) => [
      ...imports,
      ...lazy,
    ]),
  ].some((address) => !ours.has(keyOf(address)));
  const misfiled = Object.entries(built.data.files).some(
    ([address, file]) =>
      !Object.hasOwn(keys, file.package) ||
      keys[file.package] !== keyOf(address)
  );
  if (outside || misfiled) {
    throw new Error("The package builder answered files of another graph.");
  }
  const now = new Date();
  const made = await Promise.all(
    Object.entries(built.data.files).map(async ([address, file]) => {
      const [key = "", name = ""] = address.split("/");
      const bytes = encoder.encode(written.get(address) ?? file.code);
      const [sha256, gzip] = await Promise.all([
        sha256HexOfBytes(bytes),
        gzipped(bytes),
      ]);
      if (gzip > prebuiltFileMaxGzip) {
        throw packageErrors.create("package.refused", {
          refusals: [
            `${file.package} makes a file of ${Math.ceil(gzip / 1024)} KiB gzipped, more than the ${prebuiltFileMaxGzip / 1024 / 1024} MiB a page loads of one file.`,
          ],
        });
      }
      await env.FILES.put(fileObject(key, name, sha256), bytes, {
        httpMetadata: { contentType: "text/javascript; charset=utf-8" },
      });
      return {
        key,
        name,
        package: file.package,
        sha256,
        bytes: bytes.byteLength,
        gzip,
        imports: file.imports,
        lazy: file.lazy,
        kit: file.kit,
        hasDefault: file.default,
        builtAt: now,
      } satisfies FileRow;
    })
  );
  // The rows once the files are in the bucket, all at once: a row is
  // never there without its file, nor a file's imports without theirs.
  // Two builds of one file write the same bytes; the first row stays.
  const db = drizzle(env.DB);
  const [first, ...rest] = [
    ...made.map((row) =>
      db.insert(packageFiles).values(row).onConflictDoNothing()
    ),
    ...Object.values(keys).map((key) =>
      db.insert(packageKeys).values({ key, graphHash }).onConflictDoNothing()
    ),
  ];
  if (first !== undefined) {
    await db.batch([first, ...rest]);
  }
  const rows =
    made.length === 0 ? before : await keptFiles(env, Object.values(keys));
  return describedFiles(
    graphHash,
    built.data.entries,
    built.data.refused,
    rows
  );
};

/**
 * Whether every file `text` (`PackageFiles`) names is still kept: one
 * refused as it was served (`prebuiltFileResponse`) is built again.
 */
const allKept = async (
  env: Pick<Env, "DB">,
  text: string
): Promise<boolean> => {
  const parsed = packageFilesSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    return false;
  }
  const addresses = Object.keys(parsed.data.files);
  const rows = await keptFiles(env, [
    ...new Set(addresses.map((address) => keyOf(address))),
  ]);
  return addresses.every((address) => rows.has(address));
};

/**
 * What an App's page build is handed of its approved packages (the
 * compiler's `packageFilesFile`): the files of each package version its
 * entries reach, built when they aren't yet, as JSON; none while it has
 * no approval. Every build checks the approval and its last clean scan's
 * age again and is audited (`fromApprovedGraph`); what it is handed is
 * cached by graph, while every file it names is kept.
 */
export const appPackageFiles = async (
  env: PrebuiltEnv,
  app: string
): Promise<string | undefined> => {
  const subject: DependencySubject = { type: "app", id: app };
  const graphHash = await latestApproval(env, subject);
  if (graphHash === undefined) {
    return undefined;
  }
  const { made } = await fromApprovedGraph(
    env,
    { type: "system" },
    subject,
    graphHash,
    "browser",
    async (lock) => {
      const key = await cacheKeyOf("package-files", [graphHash]);
      const kept = await readCache(env, key);
      if (kept !== undefined && (await allKept(env, kept))) {
        return kept;
      }
      const text = JSON.stringify(
        await prebuildGraph(env, subject, graphHash, lock)
      );
      await writeCache(env, key, text);
      return text;
    }
  );
  return made;
};

/** Where core serves a page's file of a package: `/_pkg/<key>/<name>.js`. */
const fileAddress = new RegExp(
  `^${pagePackagePath}/(?<key>[0-9a-f]{64})/(?<name>[A-Za-z0-9._~-]{1,200})\\.js$`,
  "u"
);

/**
 * The SHA-256 of the file `name` of package build `key`, while a graph
 * in force stands behind the key; undefined otherwise.
 */
const servedSha256 = async (
  env: Pick<Env, "DB">,
  key: string,
  name: string
): Promise<string | undefined> => {
  const row = await drizzle(env.DB)
    .select({ sha256: packageFiles.sha256 })
    .from(packageFiles)
    .where(
      and(
        eq(packageFiles.key, key),
        eq(packageFiles.name, name),
        sql`EXISTS (SELECT 1 FROM ${packageKeys}
          JOIN ${dependencyRequests}
            ON ${dependencyRequests.graphHash} = ${packageKeys.graphHash}
          WHERE ${packageKeys.key} = ${key}
            AND ${inArray(dependencyRequests.status, [...inForce])})`
      )
    )
    .get();
  return row?.sha256;
};

/**
 * A page's file of a package, as a frame imports it (`/_pkg/<key>/<name>.js`),
 * or null when the path isn't under theirs: only while a graph in force
 * stands behind its key, and only the bytes whose SHA-256 its row names
 * (other bytes are logged and deleted, with the row, so the next build
 * of a page that loads it builds it again). Public and kept for a year, as
 * the kit's files are (`permanentFileResponse`); every other path under
 * theirs is a 404 no cache keeps.
 */
export const prebuiltFileResponse = async (
  env: Pick<Env, "DB" | "FILES">,
  url: URL
): Promise<Response | null> => {
  if (!url.pathname.startsWith(`${pagePackagePath}/`)) {
    return null;
  }
  const { key, name } = fileAddress.exec(url.pathname)?.groups ?? {};
  const sha256 =
    key === undefined || name === undefined
      ? undefined
      : await servedSha256(env, key, name);
  if (key === undefined || name === undefined || sha256 === undefined) {
    return permanentFileResponse();
  }
  const object = fileObject(key, name, sha256);
  const kept = await env.FILES.get(object);
  const bytes = kept === null ? undefined : await kept.arrayBuffer();
  if (
    bytes !== undefined &&
    (await sha256HexOfBytes(new Uint8Array(bytes))) === sha256
  ) {
    return permanentFileResponse(bytes);
  }
  // Lost, or not the bytes core kept: gone, row and all, so the next
  // build of a page that loads it builds it again (`allKept`).
  log.error("packages.file_corrupt", {
    key,
    name,
    kept: bytes === undefined ? "missing" : "other bytes",
  });
  await Promise.all([
    env.FILES.delete(object),
    drizzle(env.DB)
      .delete(packageFiles)
      .where(and(eq(packageFiles.key, key), eq(packageFiles.name, name))),
  ]);
  return permanentFileResponse();
};
