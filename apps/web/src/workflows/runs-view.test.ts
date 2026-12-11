import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { ListedRun } from "@grasp-os/shared/workflows";
import { describe, expect, it } from "vite-plus/test";

import {
  countsOf,
  dayOfRun,
  durationWords,
  isNarrowed,
  runsIn,
  tookMs,
} from "./runs-view.ts";

// What Workflows › Runs narrows its log to on the page: the UTC day a run
// started (the day core counts it on the week's chart), its workflow and
// the words searched, whatever their case; how many runs each status
// holds, as core's status filter sorts them; and how long a run took.

const runOf = (id: string, fields: Partial<ListedRun>): ListedRun => ({
  id: runIdSchema.parse(id),
  workflowId: workflowResourceIdSchema.parse("invoices"),
  name: "invoices",
  version: 2,
  startedBy: { type: "person", userId: "user-ada" },
  status: "completed",
  createdAt: "2026-12-04T23:30:00.000Z",
  endedAt: "2026-12-04T23:31:05.000Z",
  ...fields,
});

const runs = [
  runOf("run-late", {}),
  runOf("run-next", {
    workflowId: workflowResourceIdSchema.parse("quotes"),
    name: "quotes",
    status: "waiting",
    createdAt: "2026-12-05T00:10:00.000Z",
    endedAt: null,
  }),
  runOf("run-failed", { status: "failed" }),
  runOf("run-stopped", { status: "cancelled" }),
  runOf("run-queued", { status: "queued", endedAt: null }),
];

/** What a run's search looks in: its workflow's name and its ID. */
const wordsOf = (run: ListedRun): string[] => [run.name, run.id];

describe("the runs log's narrowing", () => {
  it("keeps a run on the UTC day it started, as the week counts it", () => {
    expect({
      day: runsIn(runs, { day: "2026-12-05", query: "" }, wordsOf, "en").map(
        ({ id }) => id
      ),
      of: dayOfRun(runs[0] ?? runOf("none", {})),
    }).toStrictEqual({ day: ["run-next"], of: "2026-12-04" });
  });

  it("keeps a workflow's runs, and those whose words hold the search, whatever its case", () => {
    expect({
      workflow: runsIn(
        runs,
        { workflow: "quotes", query: "" },
        wordsOf,
        "en"
      ).map(({ id }) => id),
      search: runsIn(runs, { query: "  RUN-FAIL " }, wordsOf, "en").map(
        ({ id }) => id
      ),
      narrowed: [
        isNarrowed({ query: " " }),
        isNarrowed({ query: "", workflow: "quotes" }),
      ],
    }).toStrictEqual({
      workflow: ["run-next"],
      search: ["run-failed"],
      narrowed: [false, true],
    });
  });

  it("counts each status as core's filter sorts runs: stopped ones done, queued ones running", () => {
    expect(countsOf(runs)).toStrictEqual({
      all: 5,
      waiting: 1,
      running: 1,
      failed: 1,
      done: 2,
    });
  });
});

describe("how long a run took", () => {
  it("is said in its two largest units, the second left out where it is none", () => {
    expect([
      durationWords(400, "en"),
      durationWords(12_000, "en"),
      durationWords(134_000, "en"),
      durationWords(3 * 3_600_000, "en"),
      durationWords(2 * 86_400_000 + 4 * 3_600_000 + 59_000, "en"),
    ]).toStrictEqual(["0s", "12s", "2m 14s", "3h", "2d 4h"]);
  });

  it("is none while a run hasn't ended", () => {
    expect([
      tookMs(runs[0] ?? runOf("none", {})),
      tookMs(runs[1] ?? runOf("none", {})),
    ]).toStrictEqual([65_000, undefined]);
  });
});
