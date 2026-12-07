import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { describe, expect, it, vi } from "vite-plus/test";

import StallReporter, { budgetMs, reportDelayMs } from "./stall-reporter.ts";
import type { ReportedCase, ReportedModule } from "./stall-reporter.ts";

/** A report due 60 ms after the run starts, written to `written`. */
const reporting = (progressFile?: string) => {
  const written: string[] = [];
  const reporter = new StallReporter({
    reportAfterMinutes: 0.001,
    uptimeSeconds: () => 0,
    progressFile,
    write: (text) => {
      written.push(text);
    },
  });
  return { reporter, written };
};

/** Long enough for a report due 60 ms after the run starts to be out. */
const pastTheReport = 200;

/** The tests of each file, as `test` makes them. */
const testsOf = new WeakMap<ReportedModule, ReportedCase[]>();

/**
 * Where Vitest's state has each test and file, as its `result()` and
 * `state()` read it, by ID: running until `finish` or `finishFile`.
 */
const states = new Map<string, string>();

/** The errors Vitest's state has for each failed test, by ID. */
const errorsOf = new Map<string, { message: string }[]>();

/** How long Vitest timed each file, hooks included, by ID. */
const durationsOf = new Map<string, number>();

let files = 0;

const file = (name: string): ReportedModule => {
  const tests: ReportedCase[] = [];
  files += 1;
  const id = `file ${files}`;
  states.set(id, "pending");
  const testModule: ReportedModule = {
    id,
    project: { name: "core" },
    relativeModuleId: `test/${name}.test.ts`,
    children: { allTests: () => tests },
    state: () => states.get(id) ?? "pending",
    diagnostic: () => ({
      setupDuration: 4100,
      collectDuration: 900,
      duration: durationsOf.get(id) ?? 0,
    }),
  };
  testsOf.set(testModule, tests);
  return testModule;
};

/**
 * Another object for the same test, as Vitest may hand over with a later
 * event.
 */
const sameTest = (testCase: ReportedCase): ReportedCase => ({ ...testCase });

const test = (
  module: ReportedModule,
  fullName: string,
  options?: ReportedCase["options"]
): ReportedCase => {
  const id = `${module.id} > ${fullName}`;
  states.set(id, "pending");
  const testCase: ReportedCase = {
    id,
    module,
    fullName,
    options: options ?? { timeout: 60_000 },
    result: () => ({
      state: states.get(id) ?? "pending",
      errors: errorsOf.get(id),
    }),
  };
  testsOf.get(module)?.push(testCase);
  return testCase;
};

/** `testCase`, passed in Vitest's state. */
const finish = (testCase: ReportedCase): ReportedCase => {
  states.set(testCase.id, "passed");
  return testCase;
};

/** `testCase`, failed in Vitest's state with `message`. */
const fail = (testCase: ReportedCase, message: string): ReportedCase => {
  states.set(testCase.id, "failed");
  errorsOf.set(testCase.id, [{ message }]);
  return testCase;
};

/** `testCase`, timed out by Vitest, in its own words. */
const timeOut = (testCase: ReportedCase): ReportedCase =>
  fail(
    testCase,
    'Test timed out in 60000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".'
  );

/** `testModule`, run to its end in Vitest's state. */
const finishFile = (testModule: ReportedModule): ReportedModule => {
  states.set(testModule.id, "passed");
  return testModule;
};

/**
 * A reporter that ends the run once a test runs `graceSeconds` (50 ms by
 * default) past its timeout, looking every 10 ms: `ended` counts how often
 * it did.
 */
const ending = (graceSeconds = 0.05) => {
  const written: string[] = [];
  const state = { ended: 0 };
  const reporter = new StallReporter({
    overdueGraceSeconds: graceSeconds,
    overdueCheckMs: 10,
    write: (text) => {
      written.push(text);
    },
    end: () => {
      state.ended += 1;
    },
  });
  return { reporter, written, state };
};

/** A progress line's time, and how long its test took when known. */
const progressPrefix = /^\S+ (?<state>\S+)(?: \d+ms)? /u;

/** A finished file's line, beside its tests'. */
const fileLine = /^\S+ file \d+ms /u;

/** Well past a 20 ms test's timeout and the 50 ms grace. */
const pastTheGrace = 300;

/**
 * Another file, running on meanwhile without a test yet: the run isn't
 * idle, so only what a test or file does can end it.
 */
const elsewhere = (reporter: StallReporter): void => {
  reporter.onTestModuleCollected(file("elsewhere"));
};

describe("when the stall report is due", () => {
  it("counts from the process's start, not from when the tests start", () => {
    expect([
      reportDelayMs(15, 0),
      reportDelayMs(15, 90),
      reportDelayMs(0.5, 10.5),
    ]).toStrictEqual([900_000, 810_000, 19_500]);
  });

  it("is at once when the process has already run that long", () => {
    expect([reportDelayMs(15, 900), reportDelayMs(15, 1000)]).toStrictEqual([
      0, 0,
    ]);
  });
});

describe("the stall report", () => {
  it("names exactly the files and tests still running", async () => {
    const { reporter, written } = reporting();
    const builds = file("package-builds");
    const board = file("board-page");
    const admin = file("admin");
    const done = test(builds, "builds the browser target");
    const stuck = test(builds, "resolves each target by its own conditions");
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestModuleStart(board);
    reporter.onTestModuleStart(admin);
    reporter.onTestCaseReady(done);
    reporter.onTestCaseResult(finish(done));
    reporter.onTestCaseReady(stuck);
    reporter.onTestCaseReady(test(board, "reads the board"));
    reporter.onTestCaseResult(finish(test(board, "another board test")));
    reporter.onTestCaseReady(test(admin, "lists the members"));
    reporter.onTestModuleEnd(finishFile(admin));
    await wait(pastTheReport);

    const report = written.join("");
    const named = report
      .split("\n")
      .filter((line) => line.startsWith("  "))
      .map((line) => line.replace(/ \(for \d+s\)$/u, "").trim());
    expect({
      heading: report.includes("2 tests."),
      named,
    }).toStrictEqual({
      heading: true,
      named: [
        "file core test/package-builds.test.ts",
        "file core test/board-page.test.ts",
        "test core test/package-builds.test.ts > resolves each target by its own conditions",
        "test core test/board-page.test.ts > reads the board",
      ],
    });
  });

  it("prints nothing for a run that ends in time", async () => {
    const { reporter, written } = reporting();
    const builds = file("package-builds");
    const done = test(builds, "builds the browser target");
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestCaseReady(done);
    reporter.onTestCaseResult(finish(done));
    reporter.onTestModuleEnd(builds);
    await reporter.onTestRunEnd();
    await wait(pastTheReport);

    expect(written).toStrictEqual([]);
  });
});

describe("the progress file", () => {
  it("holds every finished test once the run's end resolves", async () => {
    const progressFile = path.join(
      await mkdtemp(path.join(tmpdir(), "stall-reporter-")),
      "progress.log"
    );
    const { reporter } = reporting(progressFile);
    const builds = file("package-builds");
    const tests = Array.from({ length: 500 }, (_, index) =>
      test(builds, `test ${index}`)
    );
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    for (const each of tests) {
      reporter.onTestCaseReady(each);
      reporter.onTestCaseResult(finish(each));
    }
    durationsOf.set(builds.id, 91_234.5);
    reporter.onTestModuleEnd(finishFile(builds));
    await reporter.onTestRunEnd();

    const written = await readFile(progressFile, "utf-8");
    const lines = written.trimEnd().split("\n");
    expect(
      lines.map((line) =>
        line.replace(/^\S+ (?<state>\S+) \d+ms /u, "$<state> ")
      )
    ).toStrictEqual([
      ...tests.map(
        ({ fullName }) =>
          `passed core test/package-builds.test.ts > ${fullName}`
      ),
      // The file's own time, its hooks', setup's and import's included,
      // as Vitest timed them.
      "file core test/package-builds.test.ts",
    ]);
    expect(lines.at(-1)).toMatch(/ file 96235ms core /u);
  });
});

describe("how long a test may run", () => {
  it("is its timeout for every attempt its retries and repeats allow, and the grace", () => {
    const builds = file("package-builds");
    expect([
      budgetMs(test(builds, "once", { timeout: 60_000 }), 120_000),
      budgetMs(test(builds, "retried", { timeout: 1000, retry: 2 }), 500),
      budgetMs(
        test(builds, "retried by count", {
          timeout: 1000,
          retry: { count: 1 },
          repeats: 1,
        }),
        0
      ),
      budgetMs(test(builds, "untimed", {}), 500),
    ]).toStrictEqual([180_000, 3500, 4000, undefined]);
  });
});

describe("a test past its timeout", () => {
  it("ends the run once, naming it, when Vitest never reports it", async () => {
    const { reporter, written, state } = ending();
    const builds = file("package-builds");
    const spinning = test(builds, "spins forever", { timeout: 20 });
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestCaseReady(spinning);
    await wait(pastTheGrace);

    const report = written.join("");
    expect({
      ended: state.ended,
      heading: report.includes(
        "no longer times it out: core test/package-builds.test.ts > spins forever has run for"
      ),
      named: report.includes(
        "  test core test/package-builds.test.ts > spins forever"
      ),
    }).toStrictEqual({ ended: 1, heading: true, named: true });
  });

  it("ends the run when its file goes quiet, even before Vitest says it started", async () => {
    const { reporter, written, state } = ending();
    const builds = file("package-builds");
    const done = test(builds, "builds", { timeout: 20 });

    test(builds, "spins forever", { timeout: 20 });

    reporter.onTestRunStart();
    reporter.onTestModuleCollected(builds);
    reporter.onTestCaseReady(done);
    reporter.onTestCaseResult(finish(done));
    await wait(pastTheGrace);

    expect({
      ended: state.ended,
      heading: written
        .join("")
        .includes(
          "no longer times it out: core test/package-builds.test.ts has reported nothing for"
        ),
    }).toStrictEqual({ ended: 1, heading: true });
  });

  it("leaves a run alone whose tests Vitest reports, timed out or not", async () => {
    // A 200 ms grace: the timed-out test is reported well within it, however
    // late the 40 ms wait ends on a loaded machine.
    const { reporter, written, state } = ending(0.2);
    const builds = file("package-builds");
    const timedOut = test(builds, "times out", { timeout: 20 });
    const untimed = test(builds, "has no timeout", {});
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestCaseReady(timedOut);
    reporter.onTestCaseReady(untimed);
    await wait(40);
    reporter.onTestCaseResult(finish(timedOut));
    await wait(pastTheGrace);
    reporter.onTestCaseResult(finish(untimed));
    reporter.onTestModuleEnd(builds);
    await reporter.onTestRunEnd();

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("leaves a file alone while it is quiet for less than its tests may take, and once it ends", async () => {
    // Every test of the file has a timeout, so its quiet is checked: 20 ms
    // and a 200 ms grace.
    const { reporter, written, state } = ending(0.2);
    const builds = file("package-builds");
    const done = test(builds, "builds", { timeout: 20 });

    test(builds, "resolves", { timeout: 20 });

    reporter.onTestRunStart();
    reporter.onTestModuleCollected(builds);
    reporter.onTestCaseReady(done);
    reporter.onTestCaseResult(finish(done));
    await wait(40);
    const whileQuiet = state.ended;
    reporter.onTestModuleEnd(builds);
    elsewhere(reporter);
    await wait(pastTheGrace);

    expect({ whileQuiet, ended: state.ended, written }).toStrictEqual({
      whileQuiet: 0,
      ended: 0,
      written: [],
    });
  });

  it("ends a run that hangs once its files have ended, outside any test", async () => {
    const { reporter, written, state } = ending();
    const builds = file("package-builds");
    const done = test(builds, "builds", { timeout: 20 });
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestCaseReady(done);
    reporter.onTestCaseResult(finish(done));
    reporter.onTestModuleEnd(finishFile(builds));
    await wait(pastTheGrace);

    expect({
      ended: state.ended,
      heading: written
        .join("")
        .includes("no longer times it out: no file has run for"),
    }).toStrictEqual({ ended: 1, heading: true });
  });

  it("leaves a run alone that is between files for less than the grace", async () => {
    const { reporter, written, state } = ending(0.2);
    const builds = file("package-builds");
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestModuleEnd(finishFile(builds));
    await wait(40);
    reporter.onTestModuleCollected(file("package-installs"));
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("leaves a run alone that ends once its files have, and one no file has started in yet", async () => {
    const { reporter, written, state } = ending();
    const builds = file("package-builds");
    reporter.onTestRunStart();
    await wait(pastTheGrace);
    const beforeAnyFile = state.ended;
    reporter.onTestModuleStart(builds);
    reporter.onTestModuleEnd(finishFile(builds));
    await reporter.onTestRunEnd();
    await wait(pastTheGrace);

    expect({ beforeAnyFile, ended: state.ended, written }).toStrictEqual({
      beforeAnyFile: 0,
      ended: 0,
      written: [],
    });
  });

  it("never ends a run without a grace set", async () => {
    const written: string[] = [];
    const state = { ended: 0 };
    const reporter = new StallReporter({
      overdueCheckMs: 10,
      write: (text) => {
        written.push(text);
      },
      end: () => {
        state.ended += 1;
      },
    });
    const builds = file("package-builds");
    reporter.onTestRunStart();
    reporter.onTestCaseReady(test(builds, "spins forever", { timeout: 20 }));
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });
});

// Vitest's events for a test can arrive out of order, for another object
// than the one before, or not at all, while its state still records how
// the test ended (see the reporter's header). What counts is that state.
describe("a test whose events Vitest delivers unreliably", () => {
  it("leaves the run alone when the test has ended in Vitest's state, though its result never arrived", async () => {
    const { reporter, written, state } = ending();
    const workflows = file("lifecycle");
    const paused = test(workflows, "pauses a sleeping run", { timeout: 20 });
    reporter.onTestRunStart();
    elsewhere(reporter);
    reporter.onTestModuleStart(workflows);
    reporter.onTestCaseReady(paused);
    // Neither its result nor its file's end arrives.
    finish(paused);
    finishFile(workflows);
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("leaves the run alone when the test's result arrives before its start", async () => {
    const { reporter, written, state } = ending();
    const bridge = file("page-bridge");
    const flood = test(bridge, "passes on twenty reports", { timeout: 20 });
    reporter.onTestRunStart();
    elsewhere(reporter);
    reporter.onTestModuleStart(bridge);
    reporter.onTestCaseResult(finish(flood));
    reporter.onTestCaseReady(flood);
    reporter.onTestModuleEnd(finishFile(bridge));
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("leaves the run alone when the test's result comes with another object for it", async () => {
    const { reporter, written, state } = ending();
    const workflows = file("batches");
    const deleted = test(workflows, "deletes each ID once", { timeout: 20 });
    reporter.onTestRunStart();
    elsewhere(reporter);
    reporter.onTestModuleStart(workflows);
    reporter.onTestCaseReady(deleted);
    reporter.onTestCaseResult(sameTest(finish(deleted)));
    reporter.onTestModuleEnd(finishFile(workflows));
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("counts none of a file's tests as running once the file has ended", async () => {
    const { reporter, written, state } = ending();
    const workflows = file("results");
    reporter.onTestRunStart();
    elsewhere(reporter);
    reporter.onTestModuleStart(workflows);
    reporter.onTestCaseReady(test(workflows, "streams", { timeout: 20 }));
    reporter.onTestModuleEnd(finishFile(workflows));
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("leaves a quiet file alone that has ended in Vitest's state, though its end never arrived", async () => {
    const { reporter, written, state } = ending();
    const artifacts = file("package-artifacts");
    const served = test(artifacts, "serves", { timeout: 20 });
    reporter.onTestRunStart();
    elsewhere(reporter);
    reporter.onTestModuleCollected(artifacts);
    reporter.onTestCaseReady(served);
    finish(served);
    finishFile(artifacts);
    await wait(pastTheGrace);

    expect({ ended: state.ended, written }).toStrictEqual({
      ended: 0,
      written: [],
    });
  });

  it("still ends the run for a test that hasn't ended in Vitest's state either", async () => {
    const { reporter, state } = ending();
    const workflows = file("lifecycle");
    const spinning = test(workflows, "spins forever", { timeout: 20 });
    reporter.onTestRunStart();
    reporter.onTestModuleStart(workflows);
    reporter.onTestCaseReady(spinning);
    reporter.onTestCaseReady(sameTest(spinning));
    await wait(pastTheGrace);

    expect(state.ended).toBe(1);
  });

  it("writes the test's result to the progress file once, however its events arrive", async () => {
    const progressFile = path.join(
      await mkdtemp(path.join(tmpdir(), "stall-reporter-")),
      "progress.log"
    );
    const { reporter } = reporting(progressFile);
    const workflows = file("lifecycle");
    const early = test(workflows, "result first");
    const lost = test(workflows, "result lost");
    const twice = test(workflows, "result twice");
    reporter.onTestRunStart();
    reporter.onTestModuleStart(workflows);
    reporter.onTestCaseResult(finish(early));
    reporter.onTestCaseReady(early);
    reporter.onTestCaseReady(lost);
    finish(lost);
    reporter.onTestCaseReady(twice);
    reporter.onTestCaseResult(finish(twice));
    reporter.onTestCaseResult(sameTest(twice));
    reporter.onTestModuleEnd(finishFile(workflows));
    await reporter.onTestRunEnd();

    const progress = await readFile(progressFile, "utf-8");
    const lines = progress
      .trimEnd()
      .split("\n")
      .filter((line) => !fileLine.test(line))
      .map((line) => line.replace(progressPrefix, "$<state> "))
      .toSorted();
    expect(lines).toStrictEqual([
      "passed core test/lifecycle.test.ts > result first",
      "passed core test/lifecycle.test.ts > result lost",
      "passed core test/lifecycle.test.ts > result twice",
    ]);
  });

  it("writes a test's result once its state has it, though its result event came before", async () => {
    const progressFile = path.join(
      await mkdtemp(path.join(tmpdir(), "stall-reporter-")),
      "progress.log"
    );
    const { reporter } = reporting(progressFile);
    const workflows = file("batches");
    const early = test(workflows, "result event early");
    const settled = test(workflows, "result event early, state later");
    reporter.onTestRunStart();
    reporter.onTestModuleStart(workflows);
    reporter.onTestCaseReady(early);
    reporter.onTestCaseResult(early);
    reporter.onTestCaseResult(finish(sameTest(early)));
    reporter.onTestCaseResult(settled);
    finish(settled);
    reporter.onTestModuleEnd(finishFile(workflows));
    await reporter.onTestRunEnd();

    const progress = await readFile(progressFile, "utf-8");
    expect(
      progress
        .trimEnd()
        .split("\n")
        .filter((line) => !fileLine.test(line))
        .map((line) => line.replace(progressPrefix, "$<state> "))
        .toSorted()
    ).toStrictEqual([
      "passed core test/batches.test.ts > result event early",
      "passed core test/batches.test.ts > result event early, state later",
    ]);
  });

  it("writes the result of a test none of whose events arrived, once, by its file's end or the run's", async () => {
    const progressFile = path.join(
      await mkdtemp(path.join(tmpdir(), "stall-reporter-")),
      "progress.log"
    );
    const { reporter } = reporting(progressFile);
    const ended = file("results");
    const unended = file("retries");
    const silent = finish(test(ended, "no events"));
    finish(test(unended, "no events, nor its file's end"));
    reporter.onTestRunStart();
    reporter.onTestModuleStart(ended);
    reporter.onTestModuleStart(unended);
    reporter.onTestModuleEnd(finishFile(ended));
    reporter.onTestCaseResult(silent);
    await reporter.onTestRunEnd([ended, finishFile(unended)]);

    const progress = await readFile(progressFile, "utf-8");
    expect(
      progress
        .trimEnd()
        .split("\n")
        .filter((line) => !fileLine.test(line))
        .map((line) => line.replace(progressPrefix, "$<state> "))
        .toSorted()
    ).toStrictEqual([
      "passed core test/results.test.ts > no events",
      "passed core test/retries.test.ts > no events, nor its file's end",
    ]);
  });
});

/** A reporter that explains a run's end in a summary file, annotated. */
const explaining = async (graceSeconds?: number) => {
  const summaryFile = path.join(
    await mkdtemp(path.join(tmpdir(), "stall-reporter-")),
    "summary.md"
  );
  const written: string[] = [];
  const state = { ended: 0 };
  const reporter = new StallReporter({
    overdueGraceSeconds: graceSeconds,
    overdueCheckMs: 10,
    summaryFile,
    annotate: true,
    write: (text) => {
      written.push(text);
    },
    end: () => {
      state.ended += 1;
    },
  });
  const summary = async (): Promise<string> => {
    try {
      return await readFile(summaryFile, "utf-8");
    } catch {
      return "";
    }
  };
  return { reporter, written, state, summary };
};

describe("why a run ended", () => {
  it("is the reporter's own verdict, with what still ran and the memory, when it ends the run", async () => {
    const { reporter, written, state, summary } = await explaining(0.05);
    const builds = file("package-builds");
    reporter.onTestRunStart();
    // A clock a millisecond on at every reading while the test starts, as
    // a loaded runner's can be between two readings, then held just past
    // the test's timeout and grace (70 ms) from its first reading.
    const start = Date.now();
    let clock = start;
    let step = 1;
    const now = vi.spyOn(Date, "now").mockImplementation(() => {
      const reading = clock;
      clock += step;
      return reading;
    });
    try {
      reporter.onTestModuleStart(builds);
      reporter.onTestCaseReady(test(builds, "spins forever", { timeout: 20 }));
      step = 0;
      clock = start + 72;
      // Ended by the reporter's own check, however long that takes here.
      await vi.waitFor(
        () => {
          expect(state.ended).toBe(1);
        },
        { timeout: 10_000, interval: 10 }
      );
    } finally {
      now.mockRestore();
    }

    const explained = await summary();
    expect({
      ended: state.ended,
      verdict: explained.includes(
        "Ending the run, as Vitest no longer times it out: core test/package-builds.test.ts > spins forever has run for"
      ),
      stillRan: explained.includes(
        "- test core test/package-builds.test.ts > spins forever"
      ),
      memory: explained.includes("MiB free of"),
      annotated: written.some((text) =>
        text.startsWith(
          "::error title=vp test::Ending the run, as Vitest no longer times it out"
        )
      ),
    }).toStrictEqual({
      ended: 1,
      verdict: true,
      stillRan: true,
      memory: true,
      annotated: true,
    });
  });

  it("is Vitest's failed files and unhandled errors when Vitest fails the run", async () => {
    const { reporter, written, summary } = await explaining();
    const failing = file("ledger");
    const passing = file("budgets");
    states.set(failing.id, "failed");
    reporter.onTestRunStart();
    await reporter.onTestRunEnd(
      [failing, finishFile(passing)],
      [
        {
          name: "Error",
          message: "Worker exited unexpectedly\n    at somewhere",
        },
      ],
      "failed"
    );

    const explained = await summary();
    expect({
      heading: explained.includes(
        "Vitest ended the run failed: 1 files failed, 1 unhandled errors."
      ),
      failed: explained.includes("- failed: core test/ledger.test.ts"),
      passedLeftOut: explained.includes("budgets"),
      error: explained.includes(
        "- unhandled: Error: Worker exited unexpectedly\n"
      ),
      annotated: written.some((text) =>
        text.startsWith("::error title=vp test::Vitest ended the run failed")
      ),
    }).toStrictEqual({
      heading: true,
      failed: true,
      passedLeftOut: false,
      error: true,
      annotated: true,
    });
  });

  it("is left unsaid for a run that passes", async () => {
    const { reporter, written, summary } = await explaining();
    reporter.onTestRunStart();
    await reporter.onTestRunEnd([finishFile(file("budgets"))], [], "passed");

    expect({ summary: await summary(), written }).toStrictEqual({
      summary: "",
      written: [],
    });
  });
});

/** A reporter as `ending` makes, that dumps stacks with `dumpStacks`. */
const endingWithStacks = (
  dumpStacks: () => Promise<string>,
  stackDumpTimeoutMs = 100,
  outputFlushed: () => Promise<void> = async () => {
    await Promise.resolve();
  }
) => {
  const written: string[] = [];
  const state = { ended: 0, writtenAtEnd: 0 };
  const reporter = new StallReporter({
    overdueGraceSeconds: 0.05,
    overdueCheckMs: 10,
    dumpStacks,
    stackDumpTimeoutMs,
    outputFlushed,
    outputFlushTimeoutMs: 100,
    write: (text) => {
      written.push(text);
    },
    end: () => {
      state.ended += 1;
      state.writtenAtEnd = written.length;
    },
  });
  return { reporter, written, state };
};

/** Starts a test that never reports, overdue once `pastTheGrace` is over. */
const stall = (reporter: StallReporter): void => {
  const builds = file("package-builds");
  reporter.onTestRunStart();
  reporter.onTestModuleStart(builds);
  reporter.onTestCaseReady(test(builds, "spins forever", { timeout: 20 }));
};

describe("the stacks of a stalled run", () => {
  it("have left stdout before the run is ended", async () => {
    const order: string[] = [];
    const { reporter, state } = endingWithStacks(
      async () => {
        await Promise.resolve();
        return "--- workerd 150 ---\n";
      },
      100,
      async () => {
        await wait(30);
        order.push(`flushed, ended ${state.ended} times`);
      }
    );
    stall(reporter);
    await wait(pastTheGrace);

    expect({ order, ended: state.ended }).toStrictEqual({
      order: ["flushed, ended 0 times"],
      ended: 1,
    });
  });

  it("don't keep the run from ending when stdout never takes them", async () => {
    const { reporter, state } = endingWithStacks(
      async () => {
        await Promise.resolve();
        return "--- workerd 150 ---\n";
      },
      100,
      async () => {
        await Promise.withResolvers<undefined>().promise;
      }
    );
    stall(reporter);
    await wait(pastTheGrace + 150);

    expect(state.ended).toBe(1);
  });

  it("are printed, once, before the run is ended", async () => {
    let dumps = 0;
    const { reporter, written, state } = endingWithStacks(async () => {
      dumps += 1;
      await wait(10);
      return "--- workerd 150 ---\n#0 epoll_wait\n";
    });
    stall(reporter);
    await wait(pastTheGrace);

    const beforeEnd = written.slice(0, state.writtenAtEnd).join("");
    expect({
      dumps,
      ended: state.ended,
      printed: beforeEnd.includes(
        "What the stalled run is stuck in (stack-dump.ts):\n--- workerd 150 ---\n#0 epoll_wait"
      ),
    }).toStrictEqual({ dumps: 1, ended: 1, printed: true });
  });

  it("don't keep the run from ending when the dump never does", async () => {
    const { reporter, written, state } = endingWithStacks(
      async () => await Promise.withResolvers<string>().promise,
      50
    );
    stall(reporter);
    await wait(pastTheGrace + 100);

    expect({
      ended: state.ended,
      said: written.join("").includes("[the stack dump took too long]"),
    }).toStrictEqual({ ended: 1, said: true });
  });

  it("don't keep the run from ending when the dump fails", async () => {
    const { reporter, written, state } = endingWithStacks(async () => {
      await Promise.resolve();
      throw new Error("gdb: ptrace not permitted");
    });
    stall(reporter);
    await wait(pastTheGrace);

    expect({
      ended: state.ended,
      said: written
        .join("")
        .includes("[the stack dump failed: gdb: ptrace not permitted]"),
    }).toStrictEqual({ ended: 1, said: true });
  });

  it("aren't dumped for a run that ends in time", async () => {
    let dumps = 0;
    const { reporter, state } = endingWithStacks(async () => {
      dumps += 1;
      await Promise.resolve();
      return "";
    });
    const builds = file("package-builds");
    const done = test(builds, "builds", { timeout: 20 });
    reporter.onTestRunStart();
    reporter.onTestModuleStart(builds);
    reporter.onTestCaseReady(done);
    reporter.onTestCaseResult(finish(done));
    reporter.onTestModuleEnd(finishFile(builds));
    await reporter.onTestRunEnd([builds]);
    await wait(pastTheGrace);

    expect({ dumps, ended: state.ended }).toStrictEqual({
      dumps: 0,
      ended: 0,
    });
  });
});

describe("tests that time out one after another", () => {
  it("end the run once, with the stacks, when the last three to end, in whichever files, all timed out", async () => {
    let dumps = 0;
    const { reporter, written, state } = endingWithStacks(async () => {
      dumps += 1;
      await Promise.resolve();
      return "--- workerd 150 ---\n#0 epoll_wait\n";
    });
    const removal = file("app-removal");
    const webhooks = file("app-webhooks");
    const notifications = file("app-notifications");
    const passing = test(notifications, "notifies");
    const hung = [
      test(removal, "removes it"),
      test(webhooks, "sends a form"),
      test(removal, "ends its grants"),
      test(webhooks, "is approved"),
    ];
    reporter.onTestRunStart();
    for (const testModule of [removal, webhooks, notifications]) {
      reporter.onTestModuleStart(testModule);
    }
    reporter.onTestCaseReady(passing);
    reporter.onTestCaseResult(finish(passing));
    for (const each of hung) {
      reporter.onTestCaseReady(each);
      reporter.onTestCaseResult(timeOut(each));
    }
    await vi.waitFor(
      () => {
        expect(state.ended).toBe(1);
      },
      { timeout: 10_000, interval: 10 }
    );

    const beforeEnd = written.slice(0, state.writtenAtEnd).join("");
    expect({
      dumps,
      ended: state.ended,
      verdict: beforeEnd.includes(
        "Ending the run, as the last 3 tests to end all timed out"
      ),
      stacks: beforeEnd.includes("--- workerd 150 ---\n#0 epoll_wait"),
    }).toStrictEqual({ dumps: 1, ended: 1, verdict: true, stacks: true });
  });

  it("leave the run alone when a test between them ends otherwise, or a test fails for another reason", async () => {
    const { reporter, state } = ending(10);
    const removal = file("app-removal");
    const results = [
      timeOut(test(removal, "times out")),
      timeOut(test(removal, "times out too")),
      finish(test(removal, "passes")),
      timeOut(test(removal, "times out again")),
      fail(test(removal, "fails"), "expected 1 to be 2"),
      timeOut(test(removal, "times out once more")),
      timeOut(test(removal, "and again")),
    ];
    reporter.onTestRunStart();
    reporter.onTestModuleStart(removal);
    for (const each of results) {
      reporter.onTestCaseReady(each);
      reporter.onTestCaseResult(each);
    }
    await wait(pastTheGrace);
    reporter.onTestModuleEnd(finishFile(removal));
    await reporter.onTestRunEnd([removal], [], "failed");

    expect(state.ended).toBe(0);
  });
});
