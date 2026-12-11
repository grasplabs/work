import { describe, expect, it } from "vite-plus/test";

import {
  packageClassBytes,
  packageManifestSchema,
  stylesheetClassChars,
} from "../src/packages.ts";

// Pure: what core and the compiler read of the package builder's manifest
// (packageManifestSchema). The classes the builder names, and a page's
// build taking them, are the builder's and core's tests
// (packages/builder/test/builder.test.ts, app-packages-bundling.test.ts).

/** A manifest of one module and its stylesheet, the stylesheet's line with `classes` added. */
const manifest = (classes?: unknown) => ({
  files: [
    {
      address: "a".repeat(64),
      sha256: "b".repeat(64),
      size: 1,
      type: "js",
      imports: ["c".repeat(64)],
      kit: [],
    },
    {
      address: "c".repeat(64),
      sha256: "d".repeat(64),
      size: 1,
      type: "css",
      imports: [],
      kit: [],
      ...(classes === undefined ? {} : { classes }),
    },
  ],
  entries: {
    map: { file: "a".repeat(64), exports: [], commonJs: false, whole: false },
  },
  refused: {},
});

const classesRead = (classes?: unknown) => {
  const read = packageManifestSchema.safeParse(manifest(classes));
  return read.success ? read.data.files[1]?.classes : "refused";
};

describe("a package build's manifest", () => {
  it("reads the classes its stylesheet declares, and a stylesheet of a build made before the builder named them as naming none", () => {
    expect({
      named: classesRead(["leaflet-container", "x:y"]),
      before: classesRead(),
    }).toStrictEqual({
      named: ["leaflet-container", "x:y"],
      before: undefined,
    });
  });

  it("refuses a class longer than a page writes, an empty one, and more than a manifest holds", () => {
    expect({
      longest: classesRead(["l".repeat(stylesheetClassChars)]),
      longer: classesRead(["l".repeat(stylesheetClassChars + 1)]),
      empty: classesRead([""]),
      most: classesRead(
        Array.from({ length: packageClassBytes / 4 }, () => "x")
      )?.length,
      more: classesRead(
        Array.from({ length: packageClassBytes / 4 + 1 }, () => "x")
      ),
    }).toStrictEqual({
      longest: ["l".repeat(stylesheetClassChars)],
      longer: "refused",
      empty: "refused",
      most: packageClassBytes / 4,
      more: "refused",
    });
  });
});
