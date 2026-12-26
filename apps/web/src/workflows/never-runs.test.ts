import { describe, expect, it } from "vite-plus/test";

/* oxlint-disable unicorn/no-thenable -- an if step's list is its then */
import { neverRuns, strandedBy } from "./never-runs.ts";
import { branch, waitAs } from "./workflow-edit-harness.ts";

/** A Stop, with a rule of its own where one is given. */
const stopAs = (id: string, rule?: string) => ({
  id,
  type: "raise",
  ...(rule === undefined ? {} : { if: { $expr: rule } }),
  error: { code: `run.${id}`, message: "Stopped." },
});

/** A workflow of these steps, of which `stop` stops the run. */
const listOf = (...ids: string[]) =>
  JSON.stringify({
    steps: ids.map((id) =>
      id === "stop"
        ? { id, type: "raise", error: { code: "run.stop", message: "x" } }
        : { id, type: "wait", for: "1 day" }
    ),
  });

/** A workflow of a branch, `route`, with these steps on its ways and after it. */
const routeOf = (yes: unknown[], no: unknown[], after: unknown[]) =>
  JSON.stringify({
    steps: [
      {
        id: "route",
        type: "if",
        condition: { $expr: "args.late" },
        then: yes,
        else: no,
      },
      ...after,
    ],
  });

describe(neverRuns, () => {
  it("knows which steps never run, by what stops the run before them, each list on its own", () => {
    const steps = [
      stopAs("sometimes", "args.late"),
      waitAs("runs"),
      {
        id: "caught",
        type: "try",
        try: [stopAs("inTry"), waitAs("behindInTry")],
        catch: { do: [waitAs("handles")] },
      },
      {
        id: "oneWay",
        type: "if",
        condition: { $expr: "args.late" },
        then: [stopAs("yes")],
        else: [waitAs("no")],
      },
      {
        id: "bothWays",
        type: "if",
        condition: { $expr: "args.late" },
        then: [stopAs("yesToo")],
        else: [stopAs("noToo")],
      },
      { ...branch("behind", "true"), then: [waitAs("within")] },
    ];

    expect(
      [...neverRuns({ steps })].map(([id, { id: by }]) => [id, by])
    ).toStrictEqual([
      ["behindInTry", "inTry"],
      ["behind", "bothWays"],
      ["within", "bothWays"],
    ]);
  });
});

describe(strandedBy, () => {
  it("tells a change that leaves a step behind a Stop from one that frees it, or leaves it where it was", () => {
    expect([
      strandedBy(listOf("a", "b", "stop"), listOf("a", "stop", "b"))?.id,
      strandedBy(listOf("a", "stop"), listOf("a", "stop", "b"))?.id,
      strandedBy(listOf("stop", "a", "b"), listOf("stop", "b", "a")),
      strandedBy(listOf("stop", "a", "b"), listOf("a", "stop", "b")),
      strandedBy(listOf("a", "stop", "b"), listOf("a", "b")),
    ]).toStrictEqual(["stop", "stop", undefined, undefined, undefined]);
  });

  it("tells a step newly left behind a branch each way of which stops from one behind a branch or a try that may go on", () => {
    const after = [waitAs("after")];
    const oneStops = routeOf([stopAs("yes")], [], after);
    const bothStop = routeOf([stopAs("yes")], [stopAs("no")], after);
    const caught = {
      id: "caught",
      type: "try",
      try: [stopAs("no")],
      catch: { do: [] },
    };

    expect([
      strandedBy(oneStops, bothStop)?.id,
      strandedBy(oneStops, routeOf([stopAs("yes")], [stopAs("no")], [])),
      strandedBy(
        oneStops,
        routeOf([stopAs("yes")], [stopAs("no", "x")], after)
      ),
      strandedBy(oneStops, routeOf([stopAs("yes")], [caught], after)),
      strandedBy(bothStop, bothStop),
    ]).toStrictEqual(["route", undefined, undefined, undefined, undefined]);
  });
});
