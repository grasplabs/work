import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { serverPackageBytes } from "@grasp-os/shared/packages";
import { describe, expect, it } from "vite-plus/test";

import { withPackageTexts } from "../src/server-packages.ts";
import type { PackageReader, ServerPackage } from "../src/server-packages.ts";

// The package texts a core isolate holds for App server code
// (server-packages.ts `withPackageTexts`), each read from storage before
// a call: what is read, and how often.

const encoder = new TextEncoder();

/** A package file of `text`, as storage keeps it, and as a call names it. */
const fileOf = async (
  name: string,
  text: string
): Promise<{ file: ServerPackage; bytes: Uint8Array }> => {
  const bytes = encoder.encode(text);
  return {
    file: { name, sha256: await sha256HexOfBytes(bytes), bytes: bytes.length },
    bytes,
  };
};

/** Storage holding `files`, counting what is read of it, by SHA-256. */
const storageOf = (
  files: readonly { file: ServerPackage; bytes: Uint8Array }[]
): { read: PackageReader; reads: string[] } => {
  const reads: string[] = [];
  const bySha256 = new Map(
    files.map(({ file, bytes }) => [file.sha256, bytes])
  );
  return {
    reads,
    read: async (sha256) => {
      reads.push(sha256);
      return await Promise.resolve(bySha256.get(sha256));
    },
  };
};

/** A call of server code that loads `files`, answering each one's length. */
const calledWith = async (
  read: PackageReader,
  files: readonly ServerPackage[]
): Promise<number[]> =>
  await withPackageTexts(
    read,
    files,
    async (texts) =>
      await Promise.resolve(files.map(({ name }) => texts[name]?.length ?? -1))
  );

/** What `call` failed with, or that it ran. */
const failed = async (call: Promise<unknown>): Promise<string> => {
  try {
    await call;
    return "ran";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/** Calls loading each of `texts` in turn, then the first again: what that last call read. */
const readAgain = async (texts: readonly string[]): Promise<number> => {
  const files = await Promise.all(
    texts.map(
      async (text, at) => await fileOf(`packages/${String(at)}.js`, text)
    )
  );
  const storage = storageOf(files);
  for (const { file } of files) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other
    await calledWith(storage.read, [file]);
  }
  const before = storage.reads.length;
  await calledWith(
    storage.read,
    files.slice(0, 1).map(({ file }) => file)
  );
  return storage.reads.length - before;
};

/**
 * Most of what an App's server packages may be: three such texts held two
 * bytes a character are past what a core isolate holds, three plain ones
 * aren't.
 */
const large = (serverPackageBytes / 16) * 11;

describe("the package texts a core isolate holds", () => {
  it("reads a package file once for calls that need it at once, each running with its text", async () => {
    const { file, bytes } = await fileOf(
      "packages/at-once.js",
      "export const once = 1;"
    );
    const reached = Promise.withResolvers<null>();
    const stored = Promise.withResolvers<null>();
    let reads = 0;
    const read: PackageReader = async () => {
      reads += 1;
      reached.resolve(null);
      await stored.promise;
      return bytes;
    };
    const first = calledWith(read, [file]);
    // The first call's read under way: the second arrives meanwhile.
    await reached.promise;
    const second = calledWith(read, [file]);
    stored.resolve(null);

    expect({
      answers: await Promise.all([first, second]),
      reads,
    }).toStrictEqual({ answers: [[file.bytes], [file.bytes]], reads: 1 });
  });

  it("fails every call waiting for a read that fails, and the next call reads again", async () => {
    const { file, bytes } = await fileOf(
      "packages/failing.js",
      "export const failing = 1;"
    );
    const reached = Promise.withResolvers<null>();
    const stored = Promise.withResolvers<null>();
    let reads = 0;
    const read: PackageReader = async () => {
      reads += 1;
      if (reads === 1) {
        reached.resolve(null);
        await stored.promise;
        throw new Error("R2 timed out.");
      }
      return await Promise.resolve(bytes);
    };
    const first = failed(calledWith(read, [file]));
    await reached.promise;
    const second = failed(calledWith(read, [file]));
    stored.resolve(null);
    const both = await Promise.all([first, second]);
    const next = await calledWith(read, [file]);

    expect({ both, next, reads }).toStrictEqual({
      both: ["R2 timed out.", "R2 timed out."],
      next: [file.bytes],
      reads: 2,
    });
  });

  it("counts a text with a character past U+00FF at twice its length, as memory holds it: three large plain texts are all held, one such and two plain ones aren't", async () => {
    const filler = "a".repeat(large);
    const plain = await readAgain(
      ["plain-first", "plain-second", "plain-third"].map(
        (name) => `// ${name}\n${filler}`
      )
    );
    // One character past U+00FF: the whole text is held two bytes a
    // character.
    const wide = await readAgain(
      ["wide-first €", "wide-second", "wide-third"].map(
        (name) => `// ${name}\n${filler}`
      )
    );

    expect({ plain, wide }).toStrictEqual({ plain: 0, wide: 1 });
  });
});
