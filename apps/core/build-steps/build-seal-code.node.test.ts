import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { sealCode, sealCodeVersion } from "./build-seal-code.ts";

// The version of core's seal code (build-seal-code.ts), in Node (the root
// config's "scripts" project): the same for the same code wherever core's
// folder is, and another once code that decides a seal changes. Each test
// copies that code into a directory of its own, as a checkout of it
// would hold it, and changes only its copy.

const made: string[] = [];

/**
 * Core's folder in a checkout of its own, under a folder whose name reads
 * as a test's (`.test.`), with the code that decides a seal copied in at
 * its own paths.
 */
const checkout = (): string => {
  const top = mkdtempSync(path.join(tmpdir(), "seal.test."));
  made.push(top);
  const core = path.join(top, "apps", "core");
  for (const at of sealCode) {
    cpSync(path.join(import.meta.dirname, "..", at), path.join(core, at), {
      recursive: true,
    });
  }
  return core;
};

describe("the version of core's seal code", () => {
  afterEach(() => {
    for (const at of made.splice(0)) {
      rmSync(at, { recursive: true, force: true });
    }
  });

  it("is the same for the same code wherever core's folder is, a test's files beside it left out by their names", () => {
    const core = checkout();
    // A test beside the runtime's code decides no seal.
    writeFileSync(
      path.join(core, "../../packages/runtime/src/seal.test.ts"),
      "export {};\n"
    );

    expect(sealCodeVersion(core)).toBe(sealCodeVersion());
  });

  it("is another once code that decides a seal changes: how a page's build fails, the JSON a release is written in, the definition it holds", () => {
    const pages = checkout();
    appendFileSync(
      path.join(pages, "src/apps/versions/builds.ts"),
      "\n// changed\n"
    );
    const json = checkout();
    appendFileSync(
      path.join(json, "../../packages/shared/src/json.ts"),
      "\n// changed\n"
    );

    const definition = checkout();
    appendFileSync(
      path.join(definition, "src/versions/versions.ts"),
      "\n// changed\n"
    );

    expect({
      pages: sealCodeVersion(pages) === sealCodeVersion(),
      json: sealCodeVersion(json) === sealCodeVersion(),
      definition: sealCodeVersion(definition) === sealCodeVersion(),
    }).toStrictEqual({ pages: false, json: false, definition: false });
  });
});
