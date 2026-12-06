import { describe, expect, it } from "vite-plus/test";

import {
  brainCompanyMemoryRead,
  brainMemoryRead,
  brainProfileMemoryRead,
  brainRestingMemoryRead,
  brainVersionRead,
  outsideReadOf,
} from "../src/history-access.ts";
import type { MemoryPin } from "../src/history-access.ts";

// What a run's record of a Brain read names as read from outside
// (`outsideReadOf`), which the recall before a question and `searchBrain`
// attribute through: a memory handed over names the connection it was
// drawn from even when no passage of that connection's record was handed
// over with it, read by words alone or by meaning. No Brain is asked, so
// nothing here depends on what recall finds.

/** A shared connection's ID, as connect names one. */
const connectionId = `connection-mail-${crypto.randomUUID()}`;

/** The connection's record a memory is drawn from. */
const record = {
  producer: "connected",
  id: `${connectionId}/0/${"0".repeat(64)}`,
} as const;

/** A memory of the shared store drawn from `source`. */
const pinOf = (
  source: NonNullable<MemoryPin["basis"]>["source"]
): MemoryPin => ({
  store: "shared",
  memory: crypto.randomUUID(),
  basis: {
    source,
    writer: null,
    learnedAt: Date.now(),
    speaker: { kind: "system" },
    about: crypto.randomUUID(),
    object: null,
  },
});

describe("what a run's Brain read names as read from outside", () => {
  it("names the connection a memory handed over was drawn from, at any reach, its record not handed over; and none for a memory a read only rests on, nor one drawn from an upload", () => {
    const fromRecord = pinOf(record);
    const fromUpload = pinOf({ producer: "upload", id: crypto.randomUUID() });
    const told = { connectionId, told: "brain" };

    expect({
      handedOver: outsideReadOf(brainMemoryRead(fromRecord)),
      profile: outsideReadOf(brainProfileMemoryRead(fromRecord)),
      company: outsideReadOf(brainCompanyMemoryRead(fromRecord)),
      resting: outsideReadOf(brainRestingMemoryRead(fromRecord)),
      upload: outsideReadOf(brainMemoryRead(fromUpload)),
      // The record itself, as a recalled version names it: the same.
      version: outsideReadOf(brainVersionRead({ source: record, version: 1 })),
    }).toStrictEqual({
      handedOver: told,
      profile: told,
      company: told,
      resting: undefined,
      upload: undefined,
      version: told,
    });
  });
});
