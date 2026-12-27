// The key core's test builds are kept by (prebuilt.ts), on a checkout of
// its own: a change to what the builds read changes it, and a change only
// to what none reads (tests, Vitest's configs) keeps it, so a merge queue
// entry that changes tests alone restores what main saved.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { prebuiltKey } from "./prebuilt.ts";

/** A file of each kind the key tells apart, as the repo lays them out. */
const layout = [
  "package.json",
  "pnpm-lock.yaml",
  "vite.config.ts",
  "packages/runtime/package.json",
  "packages/runtime/src/values.ts",
  "packages/runtime/src/connector/test/sample.ts",
  "packages/runtime/test/values.test.ts",
  "packages/runtime/test/value-cases.ts",
  "packages/runtime/vite.config.ts",
  "packages/runtime/vite.browser.config.ts",
  "packages/connectors/google-workspace/src/connector.ts",
  "packages/connectors/google-workspace/test/connector.test.ts",
  "apps/connect/build.ts",
  "apps/connect/src/events/event-polling.ts",
  "apps/connect/test/events.test.ts",
  "apps/connect/test/sample-api.ts",
  "apps/connect/test/workerd/pool.ts",
  "apps/connect/test/fixtures/sample-deals/connector.ts",
  "apps/core/src/files/extractor/text.ts",
  "apps/core/test/global-setup.ts",
  "apps/core/test/prebuilt-key.node.test.ts",
  "scripts/test-runs/build-core-test-prebuilt.ts",
] as const;

let checkout = "";

const git = (...args: string[]): void => {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: checkout,
    stdio: "ignore",
  });
};

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(checkout, file)), { recursive: true });
  writeFileSync(path.join(checkout, file), text);
};

/** The key once `file` changed, committed, and once only on disk. */
const keysAfterChanging = (file: string) => {
  write(file, `${file} changed\n`);
  const onDisk = prebuiltKey(checkout);
  git("commit", "-qam", "change");
  return { onDisk, committed: prebuiltKey(checkout) };
};

describe("the key core's test builds are kept by", () => {
  beforeEach(() => {
    checkout = mkdtempSync(path.join(tmpdir(), "prebuilt-key-"));
    git("init", "-q");
    for (const file of layout) {
      write(file, `${file}\n`);
    }
    git("add", ".");
    git("commit", "-qm", "start");
  });

  afterEach(() => {
    rmSync(checkout, { recursive: true, force: true });
  });

  it.each([
    "pnpm-lock.yaml",
    "packages/runtime/src/values.ts",
    "packages/runtime/src/connector/test/sample.ts",
    "packages/connectors/google-workspace/src/connector.ts",
    "apps/connect/build.ts",
    "apps/connect/src/events/event-polling.ts",
    "apps/connect/test/fixtures/sample-deals/connector.ts",
    "apps/core/src/files/extractor/text.ts",
    "scripts/test-runs/build-core-test-prebuilt.ts",
  ])("changes with %s, which a build reads", (file) => {
    const before = prebuiltKey(checkout);
    const { onDisk, committed } = keysAfterChanging(file);
    expect({
      onDisk: onDisk === before,
      committed: committed === before,
    }).toStrictEqual({
      onDisk: false,
      committed: false,
    });
  });

  it.each([
    "vite.config.ts",
    "packages/runtime/test/values.test.ts",
    "packages/runtime/test/value-cases.ts",
    "packages/runtime/vite.config.ts",
    "packages/runtime/vite.browser.config.ts",
    "packages/connectors/google-workspace/test/connector.test.ts",
    "apps/connect/test/events.test.ts",
    "apps/connect/test/sample-api.ts",
    "apps/connect/test/workerd/pool.ts",
    "apps/core/test/prebuilt-key.node.test.ts",
    "apps/core/test/global-setup.ts",
  ])("stays the same with %s, which no build reads", (file) => {
    const before = prebuiltKey(checkout);
    expect(keysAfterChanging(file)).toStrictEqual({
      onDisk: before,
      committed: before,
    });
  });
});
