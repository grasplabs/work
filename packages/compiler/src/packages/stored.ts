// oxlint-disable max-classes-per-file -- the refusal of a package that can't be stored, and the error of one read back other than stored
/**
 * A package version as it is stored, once, for every build of every App
 * that uses it: its tarball unpacked into one blob, each file of its
 * JavaScript and JSON deflated on its own, one after another, then its
 * declaration files the same way with their own index (for the type check
 * of the App code that imports it, never read by a build), and an index
 * at the end (its package.json, each file's place in the blob, the paths
 * of its other files, its declaration files among them, the `sideEffects`
 * of each nested package.json), deflated too. The pattern of a zip's
 * central directory: a build reads the index, then only the files it
 * loads, each by its range. Nothing of a package a build doesn't read is
 * ever held, and the declaration files cost a build nothing: its index is
 * what it would be without them.
 *
 * Made in the package builder's isolate from a tarball core checked
 * against the lock's integrity (`storeTarball`), and read back by builds
 * (`storedIndex`, `storedFile`) through a function core gives them. What
 * could go wrong, and what stops it:
 *
 * - An archive bomb: unpacking counts gzip's output as it streams and
 *   stops past `packageLimits.unpackedBytes`; what is stored stops past
 *   `packageLimits.storedBytes`, and the index past
 *   `packageLimits.indexBytes`, which bounds what a build holds of a
 *   package it loads from.
 * - Bytes changed in storage: each file's SHA-256, as stored, is in the
 *   index, and the index's own is core's, kept beside the blob's name; a
 *   build checks each read against them and uses nothing that differs
 *   (`CorruptError`).
 * - A read past the blob: every offset and length comes from the index,
 *   whose hash is checked first, and each read's length is checked as it
 *   arrives.
 */
import { chunkBytes } from "@grasp-os/shared/chunks";
import { toBase64, toHex } from "@grasp-os/shared/encoding";
import { megabytes, packageLimits } from "@grasp-os/shared/packages";
import type {
  PackageStoreAnswer,
  StoredBlob,
  StoredPackage,
} from "@grasp-os/shared/packages";
import { deflateSync, inflateSync } from "fflate";
import { createTarDecoder } from "modern-tar";

/** What a build reads of a package: its JavaScript and JSON, package.json among them. */
export const codeExtensions = [".js", ".mjs", ".cjs", ".json"];

export const isCode = (path: string): boolean =>
  codeExtensions.some((extension) => path.endsWith(extension));

/** Whether `path` is a declaration file, which only a type check reads. */
export const isDeclaration = (path: string): boolean =>
  /\.d\.[cm]?ts$/u.test(path);

/** A path within a package, normalised, or undefined if it would leave it. */
export const withinPackage = (path: string): string | undefined => {
  if (path.startsWith("/") || path.includes("\\")) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) {
        return undefined;
      }
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return segments.includes("node_modules") ? undefined : segments.join("/");
};

/** Whether `path` is a package.json: metadata, never a module a build loads. */
export const isManifest = (path: string): boolean =>
  path === "package.json" || path.endsWith("/package.json");

/** Why a package can't be stored or built, in words the person who asked for it reads. */
export class RefusedError extends Error {
  override name = "RefusedError";
  /** The limit of `packageLimits` the package is past, when that is why. */
  readonly limit: "unpackedBytes" | "storedBytes" | "indexBytes" | undefined;

  constructor(
    message: string,
    limit?: "unpackedBytes" | "storedBytes" | "indexBytes"
  ) {
    super(message);
    this.limit = limit;
  }
}

/**
 * What stored package `key` read back isn't what was stored: a range
 * whose SHA-256 isn't the index's, an index whose isn't core's, or a read
 * that didn't arrive whole. Nothing of it is used.
 */
export class CorruptError extends Error {
  override name = "CorruptError";
  readonly key: string;

  constructor(key: string) {
    super(`${key} isn't stored as it was made.`);
    this.key = key;
  }
}

/**
 * One file in a stored package's index: its path, its size as code, and
 * where it is in the blob, its length there and that range's SHA-256; at
 * -1 for a file past what one build may load, which is never stored, so
 * no build can load it.
 */
export type StoredFile = [
  path: string,
  size: number,
  at: number,
  length: number,
  sha256: string,
];

/**
 * A stored package's index: its package.json; each file of its code; the
 * paths of its other files but its declaration files (which only its
 * types section lists), which a build never reads but names when an
 * import reaches one; and the `sideEffects` of each nested package.json,
 * by its folder (`null` where it has none, or can't be read).
 */
export interface StoredIndex {
  manifest: Record<string, unknown>;
  files: StoredFile[];
  others: string[];
  nested: [folder: string, sideEffects: unknown][];
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const utf8Encoder = new TextEncoder();

/** `bytes`' SHA-256, in base64. */
const digestOf = async (bytes: Uint8Array): Promise<string> =>
  toBase64(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))
  );

/**
 * A gzipped tarball's bytes, decompressed as they are read, failing past
 * `budget.unpacked` bytes, which it spends.
 */
const gunzipped = (
  tarball: Uint8Array,
  budget: { unpacked: number }
): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(tarball);
      controller.close();
    },
  })
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          budget.unpacked -= chunk.byteLength;
          if (budget.unpacked < 0) {
            throw new RefusedError(
              `The package unpacks to more than ${megabytes(packageLimits.unpackedBytes)}, more than is stored of one.`,
              "unpackedBytes"
            );
          }
          controller.enqueue(chunk);
        },
      })
    );

/**
 * Reads `body` to its end, its bytes let go as they come: skipping an
 * entry this way, never by cancelling it, keeps modern-tar's decoder
 * going, and the bytes still count as unpacked.
 */
const drained = async (body: ReadableStream<Uint8Array>): Promise<void> => {
  const reader = body.getReader();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one chunk after another
    const { done } = await reader.read();
    if (done) {
      return;
    }
  }
};

/**
 * Each plain file of `tarball`, its first directory (npm's `package/`)
 * taken off, by its path inside the package, with its size and body,
 * which the consumer reads or reads past (`drained`) before the next.
 * Links, devices and other non-files, and paths that would leave the
 * package, are read past here.
 *
 * @yields {{ path: string; size: number; body: ReadableStream<Uint8Array> }} each file, in the tarball's order
 */
const filesOf = async function* filesOf(
  key: string,
  tarball: Uint8Array,
  budget: { unpacked: number }
): AsyncGenerator<{
  path: string;
  size: number;
  body: ReadableStream<Uint8Array>;
}> {
  const entries = gunzipped(tarball, budget)
    .pipeThrough(createTarDecoder({ strict: true }))
    .getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one entry after another, as the tarball streams
      const next = await entries.read();
      if (next.done) {
        return;
      }
      const { header, body } = next.value;
      // npm's `package/` taken off, as modern-tar's `strip: 1` does.
      const path = withinPackage(
        header.name.split("/").filter(Boolean).slice(1).join("/")
      );
      if (
        (header.type ?? "file") === "file" &&
        path !== undefined &&
        path !== ""
      ) {
        yield { path, size: header.size, body };
      } else {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await drained(body);
      }
    }
  } catch (error) {
    throw error instanceof RefusedError
      ? error
      : new RefusedError(`${key}: its tarball can't be read.`);
  }
};

/** `body` read whole. */
const bytesOf = async (body: ReadableStream<Uint8Array>): Promise<Uint8Array> =>
  new Uint8Array(await new Response(body).arrayBuffer());

/** `bytes` as a JSON object, if they are one. */
const objectOf = (bytes: Uint8Array): Record<string, unknown> | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8.decode(bytes));
  } catch {
    return undefined;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? { ...parsed }
    : undefined;
};

/** The bytes a specifier is quoted with (`"`, `'`, a backtick), and a path's slash. */
const quoteBytes = new Set([0x22, 0x27, 0x60]);
const slashByte = 0x2f;

/**
 * A search of code for `names` (packages it depends on) written where an
 * import does, in quotes, alone or followed by a path (`"prop-types"`,
 * `'react-is/cjs'`): each byte array searched adds what it names to
 * `named`. A search of the bytes, not a parse, never decoded to text. A
 * name in a comment or a string counts too; one written another way (an
 * escape) is missed, which a build's own check makes up for: the names
 * only guess which entries share packages.
 */
const nameSearch = (
  names: readonly string[]
): { named: Set<string>; search: (bytes: Uint8Array) => void } => {
  const named = new Set<string>();
  // Each name's bytes, by its first byte.
  const byFirst = new Map<number, [string, Uint8Array][]>();
  for (const name of names) {
    const bytes = utf8Encoder.encode(name);
    const [first] = bytes;
    if (first !== undefined) {
      byFirst.set(first, [...(byFirst.get(first) ?? []), [name, bytes]]);
    }
  }
  const search = (bytes: Uint8Array): void => {
    for (let at = 0; at + 1 < bytes.length; at += 1) {
      const starting = quoteBytes.has(bytes[at] ?? 0)
        ? byFirst.get(bytes[at + 1] ?? 0)
        : undefined;
      for (const [name, spelt] of starting ?? []) {
        const after = bytes[at + 1 + spelt.length];
        if (
          !named.has(name) &&
          after !== undefined &&
          (quoteBytes.has(after) || after === slashByte) &&
          spelt.every((byte, offset) => bytes[at + 1 + offset] === byte)
        ) {
          named.add(name);
        }
      }
    }
  };
  return { named, search };
};

/**
 * The declaration files a version stores, held as the tarball gives them
 * until its code is in; once they pass `packageLimits.typesBytes`, none
 * is held (`within` false). None is in the index of its code, which a
 * build reads: a package's declaration files alone (@mui/icons-material
 * 9.6.0's, 43,004 of them) would take it past `packageLimits.indexBytes`.
 */
const declarationsOf = () => {
  const held: [path: string, bytes: Uint8Array][] = [];
  let bytes = 0;
  const within = (): boolean => bytes <= packageLimits.typesBytes;
  return {
    held,
    within,
    take: async (
      path: string,
      size: number,
      body: ReadableStream<Uint8Array>
    ): Promise<void> => {
      if (within() && bytes + size <= packageLimits.typesBytes) {
        bytes += size;
        held.push([path, await bytesOf(body)]);
        return;
      }
      bytes = Number.POSITIVE_INFINITY;
      held.length = 0;
      await drained(body);
    },
  };
};

/**
 * The parts of a blob, from `from`, that hold `declarations` (each path
 * and its bytes): each deflated, one after another, then their own index,
 * the records of where each is (`StoredFile`), deflated; and where that
 * index is (`StoredPackage.types`). None where there are none, or where
 * they would take the version past what it stores (`room` is what is
 * left) or their index past `packageLimits.indexBytes`: the package is
 * then typed loosely, never refused for them.
 */
const typesSection = async (
  declarations: ReturnType<typeof declarationsOf>,
  from: number,
  room: number
): Promise<{ parts: Uint8Array[]; at: StoredPackage["types"] }> => {
  const none = { parts: [], at: null };
  if (!declarations.within() || declarations.held.length === 0) {
    return none;
  }
  const files: StoredFile[] = [];
  const parts: Uint8Array[] = [];
  let size = 0;
  for (const [path, bytes] of declarations.held) {
    const deflated = deflateSync(bytes, { level: 1 });
    files.push([
      path,
      bytes.byteLength,
      from + size,
      deflated.byteLength,
      // oxlint-disable-next-line no-await-in-loop -- one file's hash after another
      await digestOf(deflated),
    ]);
    parts.push(deflated);
    size += deflated.byteLength;
  }
  const text = utf8Encoder.encode(JSON.stringify(files));
  const index = deflateSync(text, { level: 6 });
  if (
    text.byteLength > packageLimits.indexBytes ||
    size + index.byteLength > room
  ) {
    return none;
  }
  return {
    parts: [...parts, index],
    at: {
      at: from + size,
      length: index.byteLength,
      size: text.byteLength,
      sha256: await digestOf(index),
    },
  };
};

/**
 * Stores tarball `key` (checked against the lock's integrity by core),
 * which depends in its lock on the packages `names`: makes its blob
 * whole, then says what it is (`begin`: its size, SHA-256 and index) and
 * writes it through `write`, a piece of at most `chunkBytes` at a time,
 * in order, and answers the same; or why it can't be stored, before
 * anything is written. The same tarball always makes the same blob.
 */
export const storeTarball = async (
  key: string,
  tarball: Uint8Array,
  names: readonly string[],
  begin: (blob: StoredBlob) => Promise<unknown>,
  write: (piece: Uint8Array) => Promise<unknown>
): Promise<PackageStoreAnswer> => {
  try {
    const { named, search } = nameSearch(names);
    const index: StoredIndex = {
      manifest: {},
      files: [],
      others: [],
      nested: [],
    };
    const declarations = declarationsOf();
    let manifest: Record<string, unknown> | undefined;
    let holdsCode = false;
    // The blob's parts so far, each file deflated, and their size.
    const parts: Uint8Array[] = [];
    let size = 0;
    const put = (bytes: Uint8Array): void => {
      size += bytes.byteLength;
      if (size > packageLimits.storedBytes) {
        throw new RefusedError(
          `The package's code takes more than ${megabytes(packageLimits.storedBytes)} to store, even compressed.`,
          "storedBytes"
        );
      }
      parts.push(bytes);
    };
    for await (const file of filesOf(key, tarball, {
      unpacked: packageLimits.unpackedBytes,
    })) {
      const { path } = file;
      const manifestFile = isManifest(path);
      if (isDeclaration(path)) {
        await declarations.take(path, file.size, file.body);
        continue;
      }
      if (!isCode(path)) {
        index.others.push(path);
        await drained(file.body);
        continue;
      }
      holdsCode ||= !manifestFile;
      // Past what a build loads, never stored: a module no build can
      // load, or a nested package.json too large to read for its
      // `sideEffects` (its files then have them). The package's own
      // package.json is read whatever its size, within what one stores.
      if (file.size > packageLimits.buildBytes && path !== "package.json") {
        index.files.push([path, file.size, -1, 0, ""]);
        if (manifestFile) {
          index.nested.push([path.slice(0, -"/package.json".length), null]);
        }
        await drained(file.body);
        continue;
      }
      const bytes = await bytesOf(file.body);
      if (path === "package.json") {
        manifest = objectOf(bytes);
      } else if (manifestFile) {
        index.nested.push([
          path.slice(0, -"/package.json".length),
          objectOf(bytes)?.sideEffects ?? null,
        ]);
      } else {
        search(bytes);
      }
      const deflated = deflateSync(bytes, { level: 1 });
      index.files.push([
        path,
        bytes.byteLength,
        size,
        deflated.byteLength,
        await digestOf(deflated),
      ]);
      put(deflated);
    }
    if (manifest === undefined) {
      throw new RefusedError(`${key}: its package.json can't be read.`);
    }
    index.manifest = manifest;
    search(
      utf8Encoder.encode(JSON.stringify([manifest.browser, manifest.imports]))
    );
    const text = utf8Encoder.encode(JSON.stringify(index));
    if (text.byteLength > packageLimits.indexBytes) {
      throw new RefusedError(
        `The package has more files than a build reads the list of: its index is more than ${megabytes(packageLimits.indexBytes)}.`,
        "indexBytes"
      );
    }
    const deflatedIndex = deflateSync(text, { level: 6 });
    // The declaration files, where they fit beside the code and its index.
    const types = await typesSection(
      declarations,
      size,
      packageLimits.storedBytes - size - deflatedIndex.byteLength
    );
    for (const part of types.parts) {
      put(part);
    }
    const indexAt = size;
    put(deflatedIndex);
    // The blob whole, each part let go once it is in: its SHA-256 names
    // it before the first piece is written.
    const blob = new Uint8Array(size);
    for (
      let at = 0, part = parts.shift();
      part !== undefined;
      part = parts.shift()
    ) {
      blob.set(part, at);
      at += part.byteLength;
    }
    const answer: StoredBlob = {
      size,
      sha256: toHex(
        new Uint8Array(await crypto.subtle.digest("SHA-256", blob))
      ),
      index: {
        at: indexAt,
        length: deflatedIndex.byteLength,
        size: text.byteLength,
        sha256: await digestOf(deflatedIndex),
        unnamed: names.filter((name) => !named.has(name)).toSorted(),
        holdsCode,
        types: types.at,
      },
    };
    await begin(answer);
    for (let at = 0; at < size; at += chunkBytes) {
      // oxlint-disable-next-line no-await-in-loop -- in order, as core streams them to storage
      await write(blob.subarray(at, at + chunkBytes));
    }
    return { ok: true, ...answer };
  } catch (error) {
    if (!(error instanceof RefusedError)) {
      throw error;
    }
    return {
      ok: false,
      refusals: [error.message],
      ...(error.limit === undefined ? {} : { limit: error.limit }),
    };
  }
};

/**
 * Reads `length` bytes from `at` of stored package `key`'s blob: a range,
 * a chunk at most at a time, through the function core gave the build.
 */
export type StoredRead = (
  key: string,
  at: number,
  length: number
) => Promise<unknown>;

/**
 * Bytes `at` to `at + length` of `key`'s blob, through `read`, whose
 * SHA-256 must be `sha256`: else, or where fewer or other bytes come
 * back, a `CorruptError`, nothing of it used. A read that fails is
 * thrown as it is: storage that couldn't answer isn't corrupt.
 */
const checkedRange = async (
  read: StoredRead,
  key: string,
  at: number,
  length: number,
  sha256: string
): Promise<Uint8Array> => {
  const bytes = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += chunkBytes) {
    const want = Math.min(chunkBytes, length - offset);
    // oxlint-disable-next-line no-await-in-loop -- a large file's pieces in turn
    const piece = await read(key, at + offset, want);
    if (!(piece instanceof Uint8Array) || piece.byteLength !== want) {
      throw new CorruptError(key);
    }
    bytes.set(piece, offset);
  }
  if ((await digestOf(bytes)) !== sha256) {
    throw new CorruptError(key);
  }
  return bytes;
};

/** `deflated`, inflated to exactly `size` bytes, or a `CorruptError` for `key`. */
const inflatedTo = (
  key: string,
  deflated: Uint8Array,
  size: number
): Uint8Array => {
  try {
    const out = inflateSync(deflated, { out: new Uint8Array(size) });
    if (out.byteLength === size) {
      return out;
    }
  } catch {
    // Below, as for a size that differs.
  }
  throw new CorruptError(key);
};

/**
 * Stored package `key`'s index, deflated as stored, read through `read`
 * from where core says it is (`stored`), checked against core's SHA-256.
 */
export const storedIndexBytes = async (
  read: StoredRead,
  key: string,
  stored: StoredPackage
): Promise<Uint8Array> =>
  await checkedRange(read, key, stored.at, stored.length, stored.sha256);

const isStoredFile = (value: unknown): value is StoredFile =>
  Array.isArray(value) &&
  value.length === 5 &&
  typeof value[0] === "string" &&
  [value[1], value[2], value[3]].every(
    (number) => typeof number === "number" && Number.isSafeInteger(number)
  ) &&
  typeof value[4] === "string";

/**
 * Stored package `key`'s declaration files (`StoredPackage.types`), each
 * where it is in its blob, read through `read`: none where it stores none.
 * A section that reads back other than stored is a `CorruptError`.
 */
export const storedTypes = async (
  read: StoredRead,
  key: string,
  stored: StoredPackage
): Promise<StoredFile[]> => {
  if (stored.types === null) {
    return [];
  }
  const { at, length, size, sha256 } = stored.types;
  const text = utf8.decode(
    inflatedTo(key, await checkedRange(read, key, at, length, sha256), size)
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CorruptError(key);
  }
  if (!Array.isArray(parsed) || !parsed.every((file) => isStoredFile(file))) {
    throw new CorruptError(key);
  }
  return parsed.filter((file) => isStoredFile(file));
};

/** Stored package `key`'s index from its deflated bytes, `size` once inflated. */
export const storedIndex = (
  key: string,
  deflated: Uint8Array,
  size: number
): StoredIndex => {
  const parsed = objectOf(inflatedTo(key, deflated, size));
  const { manifest, files, others, nested } = parsed ?? {};
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    Array.isArray(manifest) ||
    !Array.isArray(files) ||
    !files.every((file) => isStoredFile(file)) ||
    !Array.isArray(others) ||
    !others.every((path) => typeof path === "string") ||
    !Array.isArray(nested) ||
    !nested.every(
      (each) =>
        Array.isArray(each) && each.length === 2 && typeof each[0] === "string"
    )
  ) {
    throw new CorruptError(key);
  }
  return {
    manifest: { ...manifest },
    files: files.filter((file) => isStoredFile(file)),
    others: others.filter((path) => typeof path === "string"),
    nested: nested.flatMap((each): [string, unknown][] =>
      Array.isArray(each) && typeof each[0] === "string"
        ? [[each[0], each[1]]]
        : []
    ),
  };
};

/**
 * One stored file of package `key` as code: its range read through
 * `read` and checked against the index's SHA-256, then inflated to its
 * size; a `CorruptError` where either differs.
 */
export const storedFile = async (
  read: StoredRead,
  key: string,
  [, size, at, length, sha256]: StoredFile
): Promise<Uint8Array> =>
  inflatedTo(key, await checkedRange(read, key, at, length, sha256), size);
