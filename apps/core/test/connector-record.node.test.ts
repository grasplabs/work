import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  contractRecordText,
  nextContractRecord,
} from "@grasp-os/runtime/connector";
import type {
  ActionManifest,
  ConnectorManifest,
  ContractRecord,
} from "@grasp-os/runtime/connector";
import { connectorCatalogSource } from "@grasp-os/runtime/host";
import { afterEach, describe, expect, test } from "vite-plus/test";

import {
  catalogOf,
  recordAtBase,
  recordBase,
  recordPath,
  settled,
} from "../build-connector-catalog.ts";

// How typegen starts the record of connector contracts
// (build-connector-catalog.ts): from the record at the commit a build
// starts from, read with git, then settled by the one choice of what a
// break does, and the catalogue written at the majors it gives.

/** A connector named `example` whose `items.list` takes `{ q }` of `q`. */
const example = (
  q: ActionManifest["contract"]["input"]
): ConnectorManifest => ({
  name: "example",
  provider: "example",
  scopes: [],
  hosts: ["api.example.test"],
  credentialHosts: ["api.example.test"],
  actions: {
    "items.list": {
      description: "Lists items.",
      routes: [{ method: "GET", host: "api.example.test", path: "/items" }],
      readOnly: true,
      reach: "own",
      recovery: "none",
      resource: null,
      input: [],
      contract: {
        input: {
          type: "object",
          properties: { q },
          required: ["q"],
          additionalProperties: false,
        },
        output: { type: "object", properties: {}, additionalProperties: false },
      },
    },
  },
});

const first = nextContractRecord({}, [example({ type: "string" })]);
/** `example.items` raised to 2: `q` taken as a number now. */
const raised = nextContractRecord(first, [example({ type: "number" })]);
/** `example.items` raised to 3: `q` taken as a boolean now. */
const third = nextContractRecord(raised, [example({ type: "boolean" })]);

/** The repositories each test made, removed after it. */
const made: string[] = [];

/** Runs git in `root`, answering what it printed. */
const git = (root: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd: root, encoding: "utf-8" }).trim();

/** A new repository with no commit. */
const repository = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "contract-record-"));
  made.push(root);
  git(root, "init", "--quiet");
  git(root, "config", "user.email", "test@example.test");
  git(root, "config", "user.name", "Test");
  git(root, "config", "commit.gpgsign", "false");
  return root;
};

/** Commits `record` as the record file, or with none another file. */
const commit = (root: string, record: ContractRecord | null): string => {
  const file = path.join(root, ...recordPath.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  if (record === null) {
    writeFileSync(path.join(root, "README.md"), `${made.length}\n`);
    git(root, "add", "README.md");
  } else {
    writeFileSync(file, contractRecordText(record));
    git(root, "add", recordPath);
  }
  git(root, "commit", "--quiet", "--allow-empty", "--message", "change");
  return git(root, "rev-parse", "HEAD");
};

describe(recordBase, () => {
  test("starts from the commit a queue entry is built on, and elsewhere from where HEAD left main", () => {
    expect(recordBase("merge_group")).toStrictEqual([
      "rev-parse",
      "--verify",
      "HEAD^1",
    ]);
    for (const event of ["pull_request", "push", undefined]) {
      expect(recordBase(event)).toStrictEqual([
        "merge-base",
        "origin/main",
        "HEAD",
      ]);
    }
  });
});

describe(recordAtBase, () => {
  afterEach(() => {
    for (const root of made.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reads the record where HEAD left main, and none where main holds none", () => {
    const root = repository();
    const main = commit(root, null);
    git(root, "update-ref", "refs/remotes/origin/main", main);
    commit(root, raised);
    expect(recordAtBase(root)).toStrictEqual({});
    git(root, "update-ref", "refs/remotes/origin/main", commit(root, raised));
    commit(root, first);
    expect(recordAtBase(root)).toStrictEqual(raised);
  });

  test("reads a record longer than Node's default 1 MiB of a command's output", () => {
    const root = repository();
    const contract = raised["example.items"];
    expect(contract).toBeDefined();
    const long: ContractRecord = {
      "example.items": {
        major: 2,
        raisedBy: ["x".repeat(2 * 1024 * 1024)],
        actions: contract?.actions ?? {},
      },
    };
    git(root, "update-ref", "refs/remotes/origin/main", commit(root, long));
    expect(recordAtBase(root)).toStrictEqual(long);
  });

  test("asks for origin/main where there is none", () => {
    const root = repository();
    commit(root, raised);
    expect(() => recordAtBase(root, "pull_request")).toThrow(
      /where this branch left main, and git couldn't find it \(.+\): fetch origin\/main if it is missing/u
    );
  });

  test("fails, never reads none, where git can't read the record it lists", () => {
    const root = repository();
    const main = commit(root, raised);
    git(root, "update-ref", "refs/remotes/origin/main", main);
    commit(root, first);
    // The record's content gone from the object store, as a blobless
    // clone that can't fetch it has it.
    const blob = git(root, "rev-parse", `${main}:${recordPath}`);
    rmSync(path.join(root, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    expect(() => recordAtBase(root)).toThrow(
      /couldn't read apps\/connect\/contracts\.gen\.json at/u
    );
  });

  test("in the merge queue, reads the record of the entry ahead, not main's", () => {
    const root = repository();
    const main = commit(root, first);
    git(root, "update-ref", "refs/remotes/origin/main", main);
    // The entry ahead raised the contract; this one, built on it, raised
    // it again.
    commit(root, raised);
    commit(root, third);
    expect(recordAtBase(root, "merge_group")).toStrictEqual(raised);
    expect(recordAtBase(root, "pull_request")).toStrictEqual(first);
  });

  test("in the merge queue, stops where the entry is built on nothing", () => {
    const root = repository();
    commit(root, first);
    expect(() => recordAtBase(root, "merge_group")).toThrow(
      /^Typegen reads the record of connector contracts at the commit this queue entry is built on, and git found none: /u
    );
  });

  test("fails, never reads none, where git can't list the base's tree", () => {
    const root = repository();
    const main = commit(root, first);
    git(root, "update-ref", "refs/remotes/origin/main", main);
    commit(root, raised);
    const tree = git(root, "rev-parse", `${main}^{tree}`);
    rmSync(path.join(root, ".git", "objects", tree.slice(0, 2), tree.slice(2)));
    expect(() => recordAtBase(root)).toThrow(
      /^Typegen couldn't list apps\/connect\/contracts\.gen\.json at /u
    );
  });
});

describe(settled, () => {
  test("raises a major that breaks, or refuses it, naming the contract and why", () => {
    expect(settled(first, raised, "raise")).toBe(raised);
    expect(raised["example.items"]?.major).toBe(2);
    expect(() => settled(first, raised, "refuse")).toThrow(
      /^example\.items no longer serves its bindings: list input\.q: /u
    );
    expect(settled(first, first, "refuse")).toBe(first);
  });
});

describe(catalogOf, () => {
  test("writes each contract at the major the record gives it", () => {
    const catalog = catalogOf([example({ type: "number" })], raised);
    expect([...catalog.keys()]).toStrictEqual(["example.items@2"]);
    expect(connectorCatalogSource(catalog)).toContain('"example.items@2"');
    expect([...catalogOf([example({ type: "number" })]).keys()]).toStrictEqual([
      "example.items@1",
    ]);
  });
});
