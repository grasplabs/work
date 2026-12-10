import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  isLockEntry,
  kitModuleName,
  kitPeers,
  kitTyped,
  lockedKey,
  packageAssetAddress,
  packageBuilderContract,
  packageManifestBytes,
  packageManifestSchema,
  packageTypesHeadSchema,
  pagePackageBytes,
  serverPackageBytes,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageImports,
  PackageManifest,
  PackageTypesHead,
  PackageTypesLock,
} from "@grasp-os/shared/packages";
import { z } from "zod";

import { packageFileKey, packageTypesBlobKey } from "./files.ts";
import { limitedNow } from "./not-now.ts";

// Core's one way to the package builder (packages/builder), the same on
// every topology: `PACKAGE_BUILDER`, a service binding. On Cloudflare the
// deployer binds it to the gateway's `Builder`, its props naming the
// organization, which hands each request to a container of its own
// (apps/gateway); on-prem to the builder the sandbox supervisor serves
// on a socket of its own (scripts/workerd-sandbox.ts); in local dev, the
// end-to-end tests and core's tests to the same program as a Node
// process. What could go wrong, and what stops it:
//
// - A builder that answers more than core holds: an answer is one short
//   line, its manifest (a build's files and entries, or a types head),
//   read up to `packageManifestBytes`, then the files it lists back to
//   back. Core streams each file into storage as it comes, a piece at a
//   time (`askBuilder`), never holding a file, so what an App's object
//   holds of an answer is its manifest and one piece, whatever the size
//   of its packages.
// - Bytes other than the manifest says: storage checks each file against
//   the SHA-256 the manifest gives it as it is put, and refuses it
//   otherwise; a file shorter or longer than its size, or bytes after
//   the last, is an answer that isn't whole.
// - An answer that isn't whole (cut midway, not a manifest, an entry
//   asked for left out): unavailable, and its manifest never kept, as
//   it is kept last, once every file it names is (build.ts). What files
//   were put before it are what a later answer puts again, or the sweep
//   takes (files.ts).
// - A builder that never answers: core gives up on it after
//   `builderWaitMs`, the builder's own five minutes and a margin; on
//   Cloudflare the gateway then destroys its container.
// - A builder and a core deployed apart (the gateway's, each client's
//   release): each request names the contract it speaks
//   (`packageBuilderContract`), which the builder refuses unless it is its
//   own; and what core keeps is keyed by the builder's version
//   (`builderVersion`), and an answer used only where it says it was made
//   by that version (`x-builder-version`), so a deploy or a rollback of
//   the builder between the two never files one builder's answer under
//   another's key: it is the packages unchecked for now, nothing kept.
// - A builder that can't answer now (busy, its limit per organization
//   reached, a container that didn't start, a registry down), or refuses
//   a build for now (`final` other than true): never a verdict on the
//   packages. Nothing is kept, and the App that asked asks the builder
//   nothing more for a minute, or seconds past its limit (not-now.ts
//   `unlessHeld`), then again by the next need; an App keeps its last working build meanwhile. Only a
//   refusal the builder says is final is one of the packages (build.ts
//   keeps it).

/** What core reads of the package builder: its binding, and where it keeps the builder's files. */
export interface BuilderEnv {
  PACKAGE_BUILDER: Fetcher;
}

/** Where core keeps the files of the builder's answers (files.ts). */
export interface BuilderFilesEnv extends BuilderEnv {
  FILES: Pick<R2Bucket, "put">;
}

/**
 * How long core waits for one answer, read whole: the builder's own five
 * minutes (packages/builder's `buildMs`), and a minute for a container to
 * start and the answer's way back.
 */
export const builderWaitMs = 6 * 60 * 1000;

/**
 * How long one shared run of a build or of types may take before a
 * request waiting on it takes it for abandoned and starts its own
 * (shared-runs.ts): the builder's wait, from inside the run, and a minute
 * for what the run does around it (the version, the cache's read and
 * write), so a waiter never replaces a run still within its own wait.
 */
export const builderRunMs = builderWaitMs + 60 * 1000;

/** How long core waits for the builder's version, which no build is behind. */
const versionWaitMs = 30_000;

/** The most core reads of a small answer: the builder's version (`{ "version": … }`), or a refusal. */
const smallAnswerBytes = 4096;

/** The header each answer names the version of the builder that made it in. */
const versionHeader = "x-builder-version";

/**
 * The builder's version, as it answers `GET /version`: what core keys
 * what it keeps of the builder's work by (a path's part).
 */
const versionSchema = z.object({
  version: z.string().regex(/^[\w.-]{1,128}$/u),
});

/** What a build is for: an App's pages (`browser`) or its server (`worker`). */
export type PackageTarget = "browser" | "worker";

/** What a build request or a types request asks of the builder's lock. */
export type BuildRequest =
  | { lock: GraspLock; target: PackageTarget; imports: PackageImports }
  | { lock: GraspLock; types: PackageTypesLock };

/** A refusal of a whole build, as the builder answers it (422): final only where it says so. */
const refusalSchema = z.object({
  refusal: z.string().min(1).max(500),
  final: z.boolean().optional(),
});

/**
 * The builder couldn't answer now: logged (`why`, and the answer's status
 * where there was one), and `dependency.unchecked`, which says to try
 * again. A 503 or a 429 is the builder saying so; anything else a fault,
 * logged as an error. A 429 is its limit per organization, held only
 * seconds (not-now.ts `limitedNow`).
 */
const unavailable = (
  why: string,
  fields: Record<string, string | number> = {}
): Error => {
  const expected = fields.status === 503 || fields.status === 429;
  log[expected ? "warn" : "error"]("packages.builder_unavailable", {
    why,
    ...fields,
  });
  const error = dependencyErrors.create("dependency.unchecked");
  return fields.status === 429 ? limitedNow(error) : error;
};

/**
 * An answer's body as core reads it: a piece at a time, what is left of
 * the last piece read (`#left`) the only bytes held between reads.
 */
class AnswerReader {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #left: Uint8Array = new Uint8Array();

  constructor(body: ReadableStream<Uint8Array> | null) {
    this.#reader = body?.getReader();
  }

  /**
   * The next piece: what was left first, then the stream's, past any of
   * no bytes, which a stream may hand anywhere; none at its end.
   */
  async #next(): Promise<Uint8Array | undefined> {
    if (this.#left.byteLength > 0) {
      const left = this.#left;
      this.#left = new Uint8Array();
      return left;
    }
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after another
      const read = await this.#reader?.read();
      if (read === undefined || read.done) {
        return undefined;
      }
      const piece: unknown = read.value;
      if (!(piece instanceof Uint8Array)) {
        throw new TypeError("A piece of the answer isn't bytes.");
      }
      if (piece.byteLength > 0) {
        return piece;
      }
    }
  }

  /**
   * The answer's first line, its manifest, at most `limit` bytes before
   * its newline: past it, or at the stream's end before it, `undefined`.
   */
  async line(limit: number): Promise<string | undefined> {
    const pieces: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after another
      const piece = await this.#next();
      if (piece === undefined) {
        return undefined;
      }
      const end = piece.indexOf(0x0a);
      const taken = end === -1 ? piece : piece.subarray(0, end);
      bytes += taken.byteLength;
      if (bytes > limit) {
        return undefined;
      }
      pieces.push(taken);
      if (end !== -1) {
        this.#left = piece.subarray(end + 1);
        const whole = new Uint8Array(bytes);
        let at = 0;
        for (const each of pieces) {
          whole.set(each, at);
          at += each.byteLength;
        }
        return new TextDecoder("utf-8", {
          fatal: true,
          ignoreBOM: false,
        }).decode(whole);
      }
    }
  }

  /**
   * The next `size` bytes, written to `writable` a piece at a time, each
   * written before the next is read; thrown at the stream's end before
   * them.
   */
  async pipe(
    size: number,
    writable: WritableStream<Uint8Array>
  ): Promise<void> {
    const writer = writable.getWriter();
    try {
      let left = size;
      while (left > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one piece after another
        const piece = await this.#next();
        if (piece === undefined) {
          throw new TypeError("The answer ended before its files did.");
        }
        const taken = piece.byteLength > left ? piece.subarray(0, left) : piece;
        if (taken !== piece) {
          this.#left = piece.subarray(left);
        }
        left -= taken.byteLength;
        // oxlint-disable-next-line no-await-in-loop -- written before the next is read
        await writer.write(taken);
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error);
      throw error;
    }
  }

  /** All that is left, as text, at most `limit` bytes: past it, `undefined`. */
  async rest(limit: number): Promise<string | undefined> {
    const pieces: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after another
      const piece = await this.#next();
      if (piece === undefined) {
        break;
      }
      bytes += piece.byteLength;
      if (bytes > limit) {
        return undefined;
      }
      pieces.push(piece);
    }
    const whole = new Uint8Array(bytes);
    let at = 0;
    for (const each of pieces) {
      whole.set(each, at);
      at += each.byteLength;
    }
    return new TextDecoder().decode(whole);
  }

  /** Whether the stream ends here, nothing after what was read. */
  async ended(): Promise<boolean> {
    return (await this.#next()) === undefined;
  }

  /** Lets go of what is left of the answer. */
  async cancel(): Promise<void> {
    await this.#reader?.cancel();
  }
}

/**
 * `response`'s body, at most `smallAnswerBytes`, as text: a version or a
 * refusal. Past it, or should the stream fail, the builder is
 * unavailable.
 */
const smallBodyOf = async (response: Response): Promise<string> => {
  const reader = new AnswerReader(response.body);
  let text: string | undefined;
  try {
    text = await reader.rest(smallAnswerBytes);
  } catch (error) {
    throw unavailable("cut", {
      status: response.status,
      ...errorFields(error),
    });
  }
  if (text === undefined) {
    await reader.cancel();
    throw unavailable("too large", { status: response.status });
  }
  return text;
};

/** `env`'s builder's answer to `path` (`/build`, `/types`), asked with `body`. */
const asked = async (
  env: BuilderEnv,
  path: "/build" | "/types",
  body: BuildRequest
): Promise<Response> => {
  try {
    return await env.PACKAGE_BUILDER.fetch(`https://builder${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contract: packageBuilderContract, ...body }),
      signal: AbortSignal.timeout(builderWaitMs),
    });
  } catch (error) {
    throw unavailable("unreachable", { path, ...errorFields(error) });
  }
};

/**
 * The version of `env`'s builder (`GET /version`), which what core keeps
 * of its work is keyed by: on Cloudflare the gateway answers it without
 * a container. `dependency.unchecked` where it can't be read now.
 */
export const builderVersion = async (env: BuilderEnv): Promise<string> => {
  let response: Response;
  try {
    response = await env.PACKAGE_BUILDER.fetch("https://builder/version", {
      signal: AbortSignal.timeout(versionWaitMs),
    });
  } catch (error) {
    throw unavailable("unreachable", {
      path: "/version",
      ...errorFields(error),
    });
  }
  const text = await smallBodyOf(response);
  let parsed: z.ZodSafeParseResult<z.infer<typeof versionSchema>> | undefined;
  try {
    parsed = versionSchema.safeParse(JSON.parse(text));
  } catch {
    parsed = undefined;
  }
  if (!response.ok || parsed?.success !== true) {
    throw unavailable("no version", {
      path: "/version",
      status: response.status,
    });
  }
  return parsed.data.version;
};

/** A file an answer streams after its manifest: where it is kept, its SHA-256 and size. */
interface AnswerFile {
  readonly key: string;
  readonly sha256: string;
  readonly size: number;
}

/**
 * What the builder answered: its manifest's line as it came, every file
 * it lists kept; or why none of it builds, for good (`final`) or for now.
 */
export type Answered<T> =
  | { readonly line: string; readonly manifest: T }
  | { readonly refusal: string; readonly final: boolean };

/**
 * How many of an answer's files are put at once: each put finishes, its
 * bytes already handed over a piece at a time, while the next are read.
 */
const storesAtOnce = 6;

/**
 * `answered`, the files of an answer, read from `reader` one after
 * another as they come and put into `files`, each checked against its
 * SHA-256, a piece at a time; up to `storesAtOnce` puts finishing at
 * once. Every put has settled when it returns or throws, so none lands
 * after: the first failure, the answer cut or a file not its bytes,
 * stops the reading and is thrown.
 */
const storedAsRead = async (
  files: BuilderFilesEnv["FILES"],
  reader: AnswerReader,
  answered: readonly AnswerFile[],
  path: string
): Promise<void> => {
  const failures: Error[] = [];
  const putOf = async (
    file: AnswerFile,
    readable: ReadableStream<Uint8Array>
  ): Promise<void> => {
    try {
      await files.put(file.key, readable, { sha256: file.sha256 });
    } catch (error) {
      // Storage refuses bytes other than the manifest's SHA-256.
      failures.push(
        unavailable("other bytes", { path, ...errorFields(error) })
      );
    }
  };
  const putting: Promise<void>[] = [];
  for (const file of answered) {
    if (putting.length >= storesAtOnce) {
      // oxlint-disable-next-line no-await-in-loop -- a place among the few
      await putting.shift();
    }
    if (failures.length > 0) {
      break;
    }
    const body = new FixedLengthStream(file.size);
    putting.push(putOf(file, body.readable));
    try {
      // oxlint-disable-next-line no-await-in-loop -- the answer's bytes, in order
      await reader.pipe(file.size, body.writable);
    } catch (error) {
      failures.push(unavailable("cut", { path, ...errorFields(error) }));
      break;
    }
  }
  await Promise.all(putting);
  const [first] = failures;
  if (first !== undefined) {
    throw first;
  }
};

/**
 * What `env`'s builder answers `request` (`/build` or `/types`), core
 * having keyed it by builder version `version`: a 422's refusal; or a
 * 200's manifest line, read as `read` reads it (`undefined` for one not
 * in its shape), and the files it lists (`filesOf`) streamed into storage
 * as they come, each checked against its SHA-256 as it is put, a piece
 * at a time, a few puts finishing at once (`storedAsRead`). Used only where the answer says builder
 * version `version` made it; `dependency.unchecked` for any other, and
 * for an answer that isn't whole (cut, not a manifest, a file short,
 * bytes after the last), none of it used.
 */
const askBuilder = async <T>(
  env: BuilderFilesEnv,
  request: BuildRequest,
  version: string,
  read: (line: string) => T | undefined | Promise<T | undefined>,
  filesOf: (manifest: T) => readonly AnswerFile[]
): Promise<Answered<T>> => {
  const path = "target" in request ? "/build" : "/types";
  const response = await asked(env, path, request);
  const { status } = response;
  if (
    (status === 200 || status === 422) &&
    response.headers.get(versionHeader) !== version
  ) {
    // Made by another version than the one it would be kept under, a
    // refusal as much as a build.
    await response.body?.cancel();
    throw unavailable("other version", { path, status });
  }
  if (status === 422) {
    const text = await smallBodyOf(response);
    let refused: z.ZodSafeParseResult<z.infer<typeof refusalSchema>>;
    try {
      refused = refusalSchema.safeParse(JSON.parse(text));
    } catch {
      throw unavailable("not JSON", { path, status });
    }
    if (!refused.success) {
      throw unavailable("other shape", { path, status });
    }
    return {
      refusal: refused.data.refusal,
      final: refused.data.final === true,
    };
  }
  if (status !== 200) {
    await response.body?.cancel();
    throw unavailable("refused the request", { path, status });
  }
  const reader = new AnswerReader(response.body);
  try {
    const line = await reader.line(packageManifestBytes);
    const manifest = line === undefined ? undefined : await read(line);
    if (line === undefined || manifest === undefined) {
      throw unavailable("other shape", { path, status });
    }
    await storedAsRead(env.FILES, reader, filesOf(manifest), path);
    if (!(await reader.ended())) {
      throw unavailable("bytes after its files", { path });
    }
    return { line, manifest };
  } catch (error) {
    await reader.cancel().catch(() => null);
    if (dependencyErrors.codeOf(error) !== undefined) {
      throw error;
    }
    throw unavailable("cut", { path, ...errorFields(error) });
  }
};

/** The kit's modules a page's package file may import, by flat name: none for an App's server. */
const kitNames = new Set(kitPeers.map(kitModuleName));

/** The most a build for `target` may come to, its files together. */
const mostOf = (target: "browser" | "worker"): number =>
  target === "worker" ? serverPackageBytes : pagePackageBytes;

/**
 * `line`, a build's manifest for `request`, read: what was asked and
 * approved, and no more. Every entry asked for and approved (one of a
 * direct dependency's, `isLockEntry`) among its entries or refused, never both, and
 * nothing else in either; each entry's file one of its modules, never
 * both a CommonJS module's stand-in and built whole (`commonJs`, `whole`),
 * as the builder builds no stand-in whole, and every
 * file each loads among its files too; the kit's modules only where a
 * page's module imports them (none in an App's server); a file that is no
 * module (a stylesheet, or a file one points at) only in a page's build,
 * at the address of its bytes' SHA-256 and its type
 * (`packageAssetAddress`), loading no module; and its files together
 * no more than its target takes (`serverPackageBytes`, `pagePackageBytes`).
 * `undefined` for anything else, which is no answer core keeps.
 */
const manifestOf = async (
  line: string,
  request: Extract<BuildRequest, { target: unknown }>
): Promise<PackageManifest | undefined> => {
  let parsed: z.ZodSafeParseResult<PackageManifest>;
  try {
    parsed = packageManifestSchema.safeParse(JSON.parse(line));
  } catch {
    return undefined;
  }
  if (!parsed.success) {
    return undefined;
  }
  const manifest = parsed.data;
  const approvedAsked = new Set(
    Object.keys(request.imports).filter((entry) =>
      isLockEntry(request.lock, entry)
    )
  );
  const built = Object.keys(manifest.entries);
  const refused = Object.keys(manifest.refused);
  const types = new Map(
    manifest.files.map(({ address, type }) => [address, type])
  );
  const kit = request.target === "browser" ? kitNames : new Set<string>();
  const addressed = await Promise.all(
    manifest.files.map(
      async ({ address, sha256, type }) =>
        type === "js" || address === (await packageAssetAddress(sha256, type))
    )
  );
  const assetsAddressed = addressed.every(Boolean);
  const whole =
    assetsAddressed &&
    types.size === manifest.files.length &&
    [...built, ...refused].every((entry) => approvedAsked.has(entry)) &&
    built.every((entry) => !Object.hasOwn(manifest.refused, entry)) &&
    [...approvedAsked].every(
      (entry) =>
        Object.hasOwn(manifest.entries, entry) ||
        Object.hasOwn(manifest.refused, entry)
    ) &&
    Object.values(manifest.entries).every(
      ({ file, commonJs, whole: builtWhole }) =>
        types.get(file) === "js" && !(commonJs && builtWhole)
    ) &&
    manifest.files.every(
      ({ type, imports, kit: kitImports }) =>
        imports.every((imported) => types.has(imported)) &&
        kitImports.every((name) => kit.has(name)) &&
        (type === "js" ||
          (request.target === "browser" &&
            kitImports.length === 0 &&
            imports.every((imported) => types.get(imported) !== "js")))
    ) &&
    manifest.files.reduce((sum, { size }) => sum + size, 0) <=
      mostOf(request.target);
  return whole ? manifest : undefined;
};

/**
 * What `env`'s builder makes of `request` (a lock, a target and what an
 * App imports of it), core having keyed it by builder version `version`
 * (`askBuilder`): its manifest, each file it lists kept by its SHA-256
 * (files.ts `packageFileKey`); or why it doesn't build. Logged as
 * `packages.built` with how long it took.
 */
export const builtByBuilder = async (
  env: BuilderFilesEnv,
  request: Extract<BuildRequest, { target: unknown }>,
  version: string
): Promise<Answered<PackageManifest>> => {
  const started = Date.now();
  const answered = await askBuilder(
    env,
    request,
    version,
    async (line) => await manifestOf(line, request),
    ({ files }) =>
      files.map(({ sha256, size }) => ({
        key: packageFileKey(sha256),
        sha256,
        size,
      }))
  );
  log.info("packages.built", {
    outcome: "line" in answered ? "built" : "refused",
    final: String(!("refusal" in answered) || answered.final),
    files: "line" in answered ? answered.manifest.files.length : 0,
    bytes:
      "line" in answered
        ? answered.manifest.files.reduce((sum, { size }) => sum + size, 0)
        : 0,
    ms: Date.now() - started,
  });
  return answered;
};

/**
 * `line`, a types head (`packageTypesHeadSchema`, at most what one check
 * holds), read as core kept it: its files' sizes adding up to its size;
 * `undefined` otherwise. Only ever one core read from the builder
 * against what it asked (`typesHeadOf`), kept under its MAC.
 */
export const keptTypesHeadOf = (line: string): PackageTypesHead | undefined => {
  let parsed: z.ZodSafeParseResult<PackageTypesHead>;
  try {
    parsed = packageTypesHeadSchema.safeParse(JSON.parse(line));
  } catch {
    return undefined;
  }
  return parsed.success &&
    parsed.data.list.files.reduce((sum, [, size]) => sum + size, 0) ===
      parsed.data.size
    ? parsed.data
    : undefined;
};

/** A file of a package's types, as `<name@version>/<path>`: its key, and its path inside it. */
const typesFilePattern =
  /^(?<key>(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@[^/@]+)\/(?<path>.+)$/u;

/** Whether `inner` is a path a package's types may hold: package.json, or a declaration file, under it, never out of it. */
const typesPathHolds = (inner: string): boolean =>
  (inner === "package.json" || /\.d\.[cm]?ts$/u.test(inner)) &&
  !inner.startsWith("/") &&
  !inner.includes("\\") &&
  inner
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");

/**
 * `line`, a types head for `request`, read: what was asked and approved,
 * and no more, as `manifestOf` reads a build's (`keptTypesHeadOf` first,
 * so never past what one check holds). Its packages, and those typed
 * loosely, among the lock's direct dependencies, none the kit types; each package it
 * links (`direct`, `edges`) one of the lock or its types-only part, by
 * the very version and edges they give it, none the kit types; and each
 * file under such a package's `<name@version>/`, its package.json or a
 * declaration file, never a path out of it. `undefined` for anything
 * else, which is no answer core keeps.
 */
const typesHeadOf = (
  line: string,
  request: Extract<BuildRequest, { types: unknown }>
): PackageTypesHead | undefined => {
  const head = keptTypesHeadOf(line);
  if (head === undefined) {
    return undefined;
  }
  const { lock, types } = request;
  const packages = new Map(
    Object.entries({ ...types.packages, ...lock.packages })
  );
  const direct = { ...lock.direct, ...types.direct };
  const { packages: typedNames, loose, tooLarge = [], files } = head.list;
  const approved = (name: string): boolean =>
    Object.hasOwn(lock.direct, name) && !kitTyped(name);
  const linked = (key: string): boolean => {
    const locked = packages.get(key);
    return locked !== undefined && !kitTyped(locked.name);
  };
  const edgesHold = Object.entries(head.list.edges).every(
    ([key, edges]) =>
      linked(key) &&
      canonicalJson(edges) ===
        canonicalJson(packages.get(key)?.dependencies ?? null)
  );
  const whole =
    [...typedNames, ...loose, ...tooLarge].every((name) => approved(name)) &&
    [...loose, ...tooLarge].every((name) => typedNames.includes(name)) &&
    Object.entries(head.list.direct).every(
      ([name, version]) =>
        direct[name] === version && linked(lockedKey(name, version))
    ) &&
    edgesHold &&
    files.every(([named]) => {
      const found = typesFilePattern.exec(named)?.groups;
      return (
        found?.key !== undefined &&
        found.path !== undefined &&
        Object.hasOwn(head.list.edges, found.key) &&
        typesPathHolds(found.path)
      );
    });
  return whole ? head : undefined;
};

/**
 * The types of `request`'s lock and its types-only part, as `env`'s
 * builder gathers them (`askBuilder`): their head, the blob of their
 * files kept by its SHA-256 (files.ts `packageTypesBlobKey`); or why
 * they can't be had.
 */
export const typesByBuilder = async (
  env: BuilderFilesEnv,
  request: Extract<BuildRequest, { types: unknown }>,
  version: string
): Promise<Answered<PackageTypesHead>> =>
  await askBuilder(
    env,
    request,
    version,
    (line) => typesHeadOf(line, request),
    ({ size, sha256 }) => [{ key: packageTypesBlobKey(sha256), sha256, size }]
  );
