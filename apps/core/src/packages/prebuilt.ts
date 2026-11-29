import {
  closureOfFiles,
  kitModuleName,
  kitPeers,
  packageBuilderVersion,
} from "@grasp-os/compiler";
import type { PrebuildPlan } from "@grasp-os/compiler";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { sha256HexOfBytes, toHex } from "@grasp-os/shared/encoding";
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
import { derivedHmacKey } from "../derived-keys.ts";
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
export type PrebuiltEnv = PackageBuildEnv &
  Pick<Env, "ASSETS"> & { FILES: Pick<R2Bucket, "get" | "put"> };

const encoder = new TextEncoder();

/** React's own packages, which a page's files link to the kit's React and never hold. */
const reactPackages = new Set(["react", "react-dom"]);

/** What the organisation's key for package build keys is for (`packageKeysOf`). */
const packageKeyPurpose = "grasp-os package build key";

/**
 * The key each package version of `lock` is built under for a page, by
 * `name@version`: core's MAC, under a key of the organisation's own, over
 * the builder's version, the kit's React it links to, the package, and
 * every package it depends on, directly or not, each with its integrity
 * and the exact versions it depends on. What a file links is another
 * package's file under that package's key, which is one of these, so its
 * bytes are fixed by its own key: the same package version over the same
 * dependencies is the same key in every graph of the organisation, and
 * so built once. Another organisation's key for it is another, which
 * nobody outside can work out: whether an organisation has a package
 * version can't be read from its public addresses.
 */
export const packageKeysOf = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  lock: GraspLock,
  builder: string
): Promise<Record<string, string>> => {
  const secret = await derivedHmacKey(env, packageKeyPurpose, ["sign"]);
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
      const mac = await crypto.subtle.sign(
        "HMAC",
        secret,
        encoder.encode(
          canonicalJson({
            builder,
            kit: kitPeers.map((peer) => kitModuleName(peer)),
            package: key,
            closure,
          })
        )
      );
      return [key, toHex(new Uint8Array(mac))] as const;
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

/** The files bucket, as a build reads it. */
interface BucketEnv {
  FILES: Pick<R2Bucket, "get">;
}

/** Whether the bucket still holds `row`'s file, its bytes left unread. */
const inBucket = async (
  env: BucketEnv,
  { key, name, sha256 }: FileRow
): Promise<boolean> => {
  const kept = await env.FILES.get(fileObject(key, name, sha256));
  await kept?.body.cancel();
  return kept !== null;
};

/**
 * Of `rows`, those whose files the bucket still holds and every file each
 * imports, at once or on demand, too: what a build may take as built.
 * One lost from the bucket, and every file that imports it, is built
 * again, the same bytes, which puts the lost one back.
 */
const wholeFiles = async (
  env: BucketEnv,
  rows: ReadonlyMap<string, FileRow>
): Promise<Map<string, FileRow>> => {
  const checked = await Promise.all(
    [...rows].map(
      async ([address, row]) =>
        [address, row, await inBucket(env, row)] as const
    )
  );
  const present = new Map(
    checked.flatMap(([address, row, there]) =>
      there ? [[address, row] as const] : []
    )
  );
  const files = Object.fromEntries(present);
  return new Map(
    [...present].filter(([address]) =>
      closureOfFiles([address], files).every((each) => present.has(each))
    )
  );
};

/** Most rows of `package_files` one statement inserts: D1 binds at most 100 values, 11 a row. */
const fileRowsPerStatement = 9;

/** Most rows of `package_keys` one statement inserts, 2 values a row. */
const keyRowsPerStatement = 50;

/** `items` in runs of at most `size`. */
const inRuns = <T>(items: readonly T[], size: number): T[][] => {
  const runs: T[][] = [];
  for (let at = 0; at < items.length; at += size) {
    runs.push(items.slice(at, at + size));
  }
  return runs;
};

/**
 * Most files of packages one graph's pages may load: each is a file a page
 * may ask for, so a graph that needs more is refused.
 */
export const prebuiltMaxFiles = 100;

/**
 * What a page build is handed of the files `entries` are: each of them
 * and every file they reach, from their rows, whichever build made them.
 * Held here, where they are all known, to `prebuiltMaxFiles` and each to
 * `prebuiltFileMaxGzip`. A file a row names that has no row of its own is
 * a build kept in part, which nothing hands out.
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
  const found = Object.values(files);
  const large = found.find(({ gzip }) => gzip > prebuiltFileMaxGzip);
  if (found.length > prebuiltMaxFiles || large !== undefined) {
    throw packageErrors.create("package.refused", {
      refusals: [
        large === undefined
          ? `The packages make ${found.length} files for a page, more than the ${prebuiltMaxFiles} a page loads: import fewer of them, or fewer of their entries.`
          : `${large.package} makes a file of ${Math.ceil(large.gzip / 1024)} KiB gzipped, more than the ${prebuiltFileMaxGzip / 1024 / 1024} MiB a page loads of one file.`,
      ],
    });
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
    env,
    lock,
    await packageBuilderVersion(env.ASSETS)
  );
  const before = await wholeFiles(
    env,
    await keptFiles(env, Object.values(keys))
  );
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
      // The bucket checks the bytes against their hash as it takes them.
      await env.FILES.put(fileObject(key, name, sha256), bytes, {
        sha256,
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
  // Two builds of one file write the same bytes (a build is a function of
  // its key); the first row stays.
  const db = drizzle(env.DB);
  const [first, ...rest] = [
    ...inRuns(made, fileRowsPerStatement).map((run) =>
      db.insert(packageFiles).values(run).onConflictDoNothing()
    ),
    ...inRuns(
      Object.values(keys).map((key) => ({ key, graphHash })),
      keyRowsPerStatement
    ).map((run) => db.insert(packageKeys).values(run).onConflictDoNothing()),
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
 * Whether every file `text` (`PackageFiles`) names is still kept, its row
 * and its bytes: one lost is built again (`wholeFiles`).
 */
const allKept = async (
  env: Pick<Env, "DB"> & BucketEnv,
  text: string,
  graphHash: string
): Promise<boolean> => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const parsed = packageFilesSchema.safeParse(value);
  if (!parsed.success) {
    // Only core writes it: built again, and staff's to see.
    log.error("packages.description_unreadable", { graphHash });
    return false;
  }
  const addresses = Object.keys(parsed.data.files);
  const rows = await keptFiles(env, [
    ...new Set(addresses.map((address) => keyOf(address))),
  ]);
  const whole = await wholeFiles(env, rows);
  return addresses.every((address) => whole.has(address));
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
      if (kept !== undefined && (await allKept(env, kept, graphHash))) {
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

/** The files this isolate found to hold the bytes their name's hash names, by where they are kept. */
const verified = new Set<string>();

/** Most files `verified` holds before it starts again. */
const verifiedMax = 10_000;

/**
 * A page's file of a package, as a frame imports it (`/_pkg/<key>/<name>.js`),
 * or null when the path isn't under theirs: only while a graph in force
 * stands behind its key (checked at every request), and only the bytes
 * whose SHA-256 its row names, which the bucket checked as it took them
 * and this isolate checks once per file. Public and kept for a year, as
 * the kit's files are (`permanentFileResponse`); every other path under
 * theirs is a 404 no cache keeps. A request never deletes: a file a
 * sealed version names stays named, and only a build puts one back
 * (`wholeFiles`). What a request costs anyone: one D1 read, one bucket
 * read, and a hash of the file once per isolate.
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
  if (kept === null) {
    log.error("packages.file_lost", { key, name });
    return permanentFileResponse();
  }
  if (verified.has(object)) {
    return permanentFileResponse(kept.body);
  }
  const bytes = await kept.arrayBuffer();
  if ((await sha256HexOfBytes(new Uint8Array(bytes))) !== sha256) {
    log.error("packages.file_corrupt", { key, name });
    return permanentFileResponse();
  }
  if (verified.size >= verifiedMax) {
    verified.clear();
  }
  verified.add(object);
  return permanentFileResponse(bytes);
};
