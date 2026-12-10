import { describe, expect, it } from "vite-plus/test";

import { blockAt, matrixBlocks } from "./storage-layout.ts";

// Where each part of the storage stands on the dot matrix: its share of
// the columns, whole columns, in order, and a few at least for a part that
// holds anything, so the smallest can still be seen and pointed at.

const gigabyte = 1_000_000_000;

describe("the storage matrix's blocks", () => {
  it("gives each part its share of the plan's storage, in order, the rest left free", () => {
    expect(
      matrixBlocks(
        [
          { id: "brain_sources", bytes: 250 * gigabyte },
          { id: "app_files", bytes: 125 * gigabyte },
          { id: "caches", bytes: 0 },
        ],
        500 * gigabyte,
        80
      )
    ).toStrictEqual([
      { id: "brain_sources", start: 0, end: 40 },
      { id: "app_files", start: 40, end: 60 },
      { id: "caches", start: 60, end: 60 },
    ]);
  });

  it("gives a part holding anything a few columns, taken from the widest", () => {
    const blocks = matrixBlocks(
      [
        { id: "brain_sources", bytes: 500 * gigabyte },
        { id: "chat_files", bytes: 1 },
        { id: "workspace_db", bytes: 4096 },
      ],
      500 * gigabyte,
      80
    );
    expect(blocks).toStrictEqual([
      { id: "brain_sources", start: 0, end: 48 },
      { id: "chat_files", start: 48, end: 64 },
      { id: "workspace_db", start: 64, end: 80 },
    ]);
  });

  it("stands for all that is stored once that is more than the plan's", () => {
    expect(
      matrixBlocks(
        [
          { id: "brain_index", bytes: 600 * gigabyte },
          { id: "audit_archive", bytes: 200 * gigabyte },
        ],
        500 * gigabyte,
        80
      )
    ).toStrictEqual([
      { id: "brain_index", start: 0, end: 60 },
      { id: "audit_archive", start: 60, end: 80 },
    ]);
  });

  it("finds the part at a column, and none in the free room", () => {
    const blocks = matrixBlocks(
      [
        { id: "app_files", bytes: 100 * gigabyte },
        { id: "caches", bytes: 50 * gigabyte },
      ],
      500 * gigabyte,
      500
    );
    expect([
      blockAt(blocks, 0)?.id,
      blockAt(blocks, 99.5)?.id,
      blockAt(blocks, 100)?.id,
      blockAt(blocks, 200)?.id,
    ]).toStrictEqual(["app_files", "app_files", "caches", undefined]);
  });
});
