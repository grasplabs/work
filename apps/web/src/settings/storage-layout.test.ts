import { describe, expect, it } from "vite-plus/test";

import { blockAt, matrixBlocks } from "./storage-layout.ts";
import { storageBytes } from "./storage-parts.ts";

// Where each part of the storage stands on the dot matrix, and how byte
// totals format for complete scans (ordinary rounding) vs truncated scans
// (rounded down so minima never exceed measured sizes).

const gigabyte = 1_000_000_000;

describe("the storage matrix's blocks", () => {
  it("gives each part its share of the stored total, in order, filling the bar", () => {
    expect(
      matrixBlocks(
        [
          { id: "brain_sources", bytes: 300 * gigabyte },
          { id: "app_files", bytes: 100 * gigabyte },
          { id: "caches", bytes: 0 },
        ],
        80
      )
    ).toStrictEqual([
      { id: "brain_sources", start: 0, end: 60 },
      { id: "app_files", start: 60, end: 80 },
      { id: "caches", start: 80, end: 80 },
    ]);
  });

  it("gives a tiny non-empty part a 2-column sliver, taken from the widest", () => {
    const blocks = matrixBlocks(
      [
        { id: "brain_sources", bytes: 500 * gigabyte },
        { id: "chat_files", bytes: 1 },
        { id: "workspace_db", bytes: 4096 },
      ],
      80
    );
    expect(blocks).toStrictEqual([
      { id: "brain_sources", start: 0, end: 76 },
      { id: "chat_files", start: 76, end: 78 },
      { id: "workspace_db", start: 78, end: 80 },
    ]);
  });

  it("leaves every block empty when nothing is stored", () => {
    expect(
      matrixBlocks(
        [
          { id: "brain_index", bytes: 0 },
          { id: "audit_archive", bytes: 0 },
        ],
        80
      )
    ).toStrictEqual([
      { id: "brain_index", start: 0, end: 0 },
      { id: "audit_archive", start: 0, end: 0 },
    ]);
  });

  it("finds the part at a column, and none past the end", () => {
    const blocks = matrixBlocks(
      [
        { id: "app_files", bytes: 100 * gigabyte },
        { id: "caches", bytes: 50 * gigabyte },
      ],
      150
    );
    expect([
      blockAt(blocks, 0)?.id,
      blockAt(blocks, 99.5)?.id,
      blockAt(blocks, 100)?.id,
      blockAt(blocks, 150)?.id,
    ]).toStrictEqual(["app_files", "app_files", "caches", undefined]);
  });
});

describe("storageBytes formatting", () => {
  it("uses ordinary rounding for complete totals and rounds down for minima, including unit boundaries", () => {
    expect({
      completeNearTenth: storageBytes(1_060_000_000),
      floorNearTenth: storageBytes(1_060_000_000, { floor: true }),
      floorExactTenth: storageBytes(1_100_000_000, { floor: true }),
      completeBoundary: storageBytes(999_960_000),
      floorBoundary: storageBytes(999_960_000, { floor: true }),
      floorExactBoundary: storageBytes(1_000_000_000, { floor: true }),
    }).toStrictEqual({
      completeNearTenth: "1.1 GB",
      floorNearTenth: "1 GB",
      floorExactTenth: "1.1 GB",
      completeBoundary: "1 GB",
      floorBoundary: "999.9 MB",
      floorExactBoundary: "1 GB",
    });
  });
});
