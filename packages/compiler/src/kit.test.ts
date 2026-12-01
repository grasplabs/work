import { describe, expect, it } from "vite-plus/test";

import { kitVersionOf } from "./kit.ts";
import type { KitFiles, KitVersionParts } from "./kit.ts";

// A kit version's ID names what an App will be built on: the same kit
// must give the same ID at every release that builds it, and any change
// an App's pages could see another. What can go wrong: an ID that moves
// with how the build happened to put a record together, so every
// release looks like a new kit; one that misses a part, so two kits that
// differ share an ID; one where the bytes of one part can pass for
// another's.

const encoder = new TextEncoder();

const files = (
  entries: Record<string, string>,
  lazy: string[] = []
): KitFiles => ({ version: "unused", files: entries, lazy });

const parts: KitVersionParts = {
  files: files({ "react.js": "a".repeat(64), "kit~base.js": "b".repeat(64) }, [
    "c".repeat(64),
  ]),
  previewFiles: files({
    "react.js": "d".repeat(64),
    "kit~base.js": "b".repeat(64),
  }),
  kit: '{"imports":["react"]}',
  types: encoder.encode("export type Given = 1;\n"),
  typesIndex:
    '{"files":{"/node_modules/given/index.d.ts":[0,23]},"resolved":{}}',
};

describe("a kit version's ID", () => {
  it("is the same for the same parts, however their records were put together", async () => {
    const reordered: KitVersionParts = {
      typesIndex: parts.typesIndex,
      types: new Uint8Array(parts.types),
      kit: parts.kit,
      previewFiles: files({
        "kit~base.js": "b".repeat(64),
        "react.js": "d".repeat(64),
      }),
      files: {
        lazy: ["c".repeat(64)],
        files: { "kit~base.js": "b".repeat(64), "react.js": "a".repeat(64) },
        // Its own version is the file map's hash, which the ID needn't trust.
        version: "other",
      },
    };

    await expect(kitVersionOf(reordered)).resolves.toBe(
      await kitVersionOf(parts)
    );
  });

  it("changes with each part: a file of either kit, what the compiler knows of the kit, a declaration, where the declarations are", async () => {
    const changed: Record<string, KitVersionParts> = {
      "a kit file": {
        ...parts,
        files: files(
          { ...parts.files.files, "kit~base.js": "e".repeat(64) },
          parts.files.lazy
        ),
      },
      "a file only an import() loads": {
        ...parts,
        files: files(parts.files.files, ["f".repeat(64)]),
      },
      "a preview kit file": {
        ...parts,
        previewFiles: files({
          ...parts.previewFiles.files,
          "react.js": "0".repeat(64),
        }),
      },
      "kit.json": { ...parts, kit: '{"imports":["react","recharts"]}' },
      "a declaration": {
        ...parts,
        types: encoder.encode("export type Given = 2;\n"),
      },
      "the declarations' index": {
        ...parts,
        typesIndex: parts.typesIndex.replace("[0,23]", "[0,22]"),
      },
      // The same bytes, moved from one part to the next.
      "bytes moved between parts": {
        ...parts,
        kit: `${parts.kit}export type Given = 1;\n`,
        types: new Uint8Array(),
      },
    };
    const original = await kitVersionOf(parts);
    const ids = Object.fromEntries(
      await Promise.all(
        Object.entries(changed).map(
          async ([what, version]) =>
            [what, await kitVersionOf(version)] as const
        )
      )
    );

    expect({
      unique: new Set([original, ...Object.values(ids)]).size,
      sha256: /^[0-9a-f]{64}$/u.test(original),
    }).toStrictEqual({
      unique: Object.keys(changed).length + 1,
      sha256: true,
    });
  });
});
