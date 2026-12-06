import type { MonitoringRead } from "@grasp-os/shared/deployer/monitoring";
import { describe, expect, it } from "vite-plus/test";

import { costOf, operationClass } from "./cloudflare-prices.ts";

// What an organization's use comes to at Cloudflare's list prices: each
// resource worked out by hand from the prices the module names.

/** A week with nothing in it, every dataset read: `more` sets what a test needs. */
const readOf = (more: Partial<MonitoringRead> = {}): MonitoringRead => ({
  period: "week",
  since: "2026-11-28T12:00:00.000Z",
  until: "2026-12-05T12:00:00.000Z",
  bucket: "hour",
  buckets: [],
  scripts: 0,
  databaseNames: [],
  storeNames: [],
  workers: { state: "read", value: [] },
  speed: { state: "read", value: [] },
  workerSpeed: { state: "read", value: [] },
  previous: {
    state: "read",
    value: { requests: 0, errors: 0, coreWallP50: null },
  },
  objects: { state: "read", value: [] },
  objectUse: { state: "read", value: [] },
  objectStorage: { state: "read", value: [] },
  databases: { state: "read", value: [] },
  databaseSize: { state: "read", value: [] },
  fileStorage: { state: "read", value: [] },
  fileOperations: { state: "read", value: [] },
  ...more,
});

const at = "2026-12-05T10:00:00Z";
const later = "2026-12-05T11:00:00Z";

/** A resource's parts, by label, rounded to a millionth of a dollar. */
const partsOf = (read: MonitoringRead, resource: string) =>
  Object.fromEntries(
    (
      costOf(read).resources.find((each) => each.resource === resource)
        ?.parts ?? []
    ).map(({ label, dollars }) => [
      label,
      dollars === null ? null : Math.round(dollars * 1e6) / 1e6,
    ])
  );

describe("what an organization's use costs at Cloudflare's list prices", () => {
  it("prices its Workers' requests, CPU time and scripts", () => {
    const read = readOf({
      scripts: 2,
      workers: {
        state: "read",
        value: [
          {
            at,
            worker: "core",
            status: "success",
            requests: 2_000_000,
            errors: 0,
            subrequests: 0,
            cpuMs: 10_000_000,
          },
          {
            at,
            worker: "connect",
            status: "scriptThrewException",
            requests: 1_000_000,
            errors: 1_000_000,
            subrequests: 0,
            cpuMs: 5_000_000,
          },
        ],
      },
    });

    // 3 million × $0.30; 15 million ms × $0.02 a million; 2 scripts ×
    // $0.02 a month for 7 of 30 days.
    expect(partsOf(read, "workers")).toStrictEqual({
      Requests: 0.9,
      "CPU time": 0.3,
      Scripts: 0.009333,
    });
  });

  it("prices its Durable Objects' requests, time awake, rows and what they store at the end", () => {
    const read = readOf({
      objects: {
        state: "read",
        value: [
          { at, worker: "core", kind: "ChatSession", requests: 4_000_000 },
        ],
      },
      objectUse: {
        state: "read",
        value: [
          {
            at,
            worker: "core",
            kind: "ChatSession",
            gbSeconds: 800_000,
            activeMs: 0,
            rowsRead: 2_000_000_000,
            rowsWritten: 3_000_000,
          },
        ],
      },
      objectStorage: {
        state: "read",
        value: [
          { at, worker: "core", kind: "ChatSession", bytes: 1_000_000_000 },
          {
            at: later,
            worker: "core",
            kind: "ChatSession",
            bytes: 2_000_000_000,
          },
          // A class of one name on both Workers: two kinds, both held.
          { at: later, worker: "core", kind: "Clock", bytes: 3_000_000_000 },
          { at: later, worker: "connect", kind: "Clock", bytes: 1_000_000_000 },
        ],
      },
    });

    // 4 million × $0.15; 0.8 million GB-s × $12.50; 2,000 million rows ×
    // $0.001; 3 million × $1.00; 6 GB at the end (2 + 3 + 1) × $0.20 × 7/30.
    expect(partsOf(read, "objects")).toStrictEqual({
      Requests: 0.6,
      "Time awake": 10,
      "Rows read": 2,
      "Rows written": 3,
      Storage: 0.28,
    });
  });

  it("prices its databases' rows and size, and nothing a database", () => {
    const read = readOf({
      databaseNames: ["grasp-os-connect", "grasp-os-core"],
      databases: {
        state: "read",
        value: [
          {
            at,
            database: "grasp-os-core",
            readQueries: 0,
            writeQueries: 0,
            rowsRead: 500_000_000,
            rowsWritten: 2_000_000,
          },
        ],
      },
      databaseSize: {
        state: "read",
        value: [
          { at, database: "grasp-os-core", bytes: 2_000_000_000 },
          { at, database: "grasp-os-connect", bytes: 1_000_000_000 },
        ],
      },
    });

    // 500 million × $0.001; 2 million × $1.00; 3 GB × $0.75 × 7/30; no
    // fee for the two databases, inside the account's first 100,000.
    expect(partsOf(read, "databases")).toStrictEqual({
      "Rows read": 0.5,
      "Rows written": 2,
      Storage: 0.525,
    });
  });

  it("prices its files' storage, and its operations by class, deletes free", () => {
    const read = readOf({
      fileStorage: {
        state: "read",
        value: [
          { at, store: "grasp-os-files", bytes: 100_000_000_000, objects: 9 },
        ],
      },
      fileOperations: {
        state: "read",
        value: [
          {
            at,
            store: "grasp-os-files",
            action: "PutObject",
            requests: 1_000_000,
          },
          {
            at,
            store: "grasp-os-files",
            action: "GetObject",
            requests: 2_000_000,
          },
          {
            at,
            store: "grasp-os-files",
            action: "DeleteObject",
            requests: 5_000_000,
          },
        ],
      },
    });

    // 100 GB × $0.015 × 7/30; 1 million Class A × $4.50; 2 million Class
    // B × $0.36; deletes nothing.
    expect(partsOf(read, "files")).toStrictEqual({
      Storage: 0.35,
      "Writes and lists": 4.5,
      Reads: 0.72,
    });
    expect(
      ["PutObject", "GetObject", "DeleteObject", "SomethingNew"].map(
        operationClass
      )
    ).toStrictEqual(["a", "b", "free", "a"]);
  });

  it("leaves out the storage of a database or bucket it has but the read gave no figure for, never pricing it as nothing", () => {
    const read = readOf({
      databaseNames: ["grasp-os-connect", "grasp-os-core"],
      storeNames: ["grasp-os-files"],
      databaseSize: {
        state: "read",
        value: [{ at, database: "grasp-os-core", bytes: 2_000_000_000 }],
      },
    });

    const estimate = costOf(read);
    const resource = (name: string) =>
      estimate.resources.find(({ resource: each }) => each === name);
    const storage = (name: string) =>
      resource(name)?.parts.find(({ label }) => label === "Storage");

    // 2 GB × $0.75 × 7/30 for the one it has a figure for; none for the files.
    expect({
      databases: storage("databases"),
      databasesPartial: resource("databases")?.partial,
      files: storage("files"),
      filesPartial: resource("files")?.partial,
      partial: estimate.partial,
    }).toStrictEqual({
      databases: {
        label: "Storage",
        dollars: 0.35,
        missing: ["grasp-os-connect"],
      },
      databasesPartial: true,
      files: { label: "Storage", dollars: null },
      filesPartial: true,
      partial: true,
    });
  });

  it("leaves out what couldn't be read, and says the total is partial", () => {
    const read = readOf({
      scripts: 2,
      databaseNames: ["grasp-os-core"],
      workers: { state: "unread" },
      fileStorage: { state: "unread" },
    });

    const estimate = costOf(read);
    const workers = estimate.resources.find(
      ({ resource }) => resource === "workers"
    );

    expect({
      requests: partsOf(read, "workers").Requests,
      workers: {
        dollars: Math.round((workers?.dollars ?? 0) * 1e6) / 1e6,
        partial: workers?.partial,
      },
      partial: estimate.partial,
      // Only the scripts were read: 2 × $0.02 × 7/30.
      total: Math.round(estimate.total * 1e6) / 1e6,
      perMonth: Math.round(estimate.perMonth * 1e6) / 1e6,
    }).toStrictEqual({
      requests: null,
      workers: { dollars: 0.009333, partial: true },
      partial: true,
      total: 0.009333,
      perMonth: 0.04,
    });
  });
});
