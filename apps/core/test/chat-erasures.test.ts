import { describe, expect, it } from "vite-plus/test";

import { erasureKey } from "../src/erasure-notices.ts";
import {
  appRead,
  brainMemoryRead,
  brainPersonRead,
  brainVersionRead,
  erasureKeysOf,
} from "../src/history-access.ts";

// What a chat's reads are kept by for an erasure to find the chat
// (chat-erasures.ts): each key an erasure of the Brain's is told by, and
// nothing for a read no erasure takes.

describe("what a chat's reads are kept by for an erasure", () => {
  it("is each pinned source, a memory's source, writer and speaker, and each person told of, once, and nothing of an App's read", () => {
    const upload = { producer: "upload" as const, id: "invoice-7" };
    const drawnFrom = { producer: "upload" as const, id: "notes-3" };
    const keys = erasureKeysOf([
      brainVersionRead({ source: upload, version: 1 }),
      brainVersionRead({ source: upload, version: 2 }),
      brainMemoryRead({
        store: "shared",
        memory: crypto.randomUUID(),
        basis: {
          source: drawnFrom,
          writer: "app:ledger",
          learnedAt: 1,
          speaker: { kind: "internal", person: "user-ann" },
          about: crypto.randomUUID(),
          object: null,
        },
      }),
      brainMemoryRead({
        store: "own",
        memory: crypto.randomUUID(),
        basis: null,
      }),
      brainPersonRead("user-ben"),
      appRead("query", "app-1"),
    ]);

    expect(keys).toStrictEqual([
      erasureKey.source(upload),
      erasureKey.source(drawnFrom),
      erasureKey.writer("app:ledger"),
      erasureKey.person("user-ann"),
      erasureKey.person("user-ben"),
    ]);
  });
});
