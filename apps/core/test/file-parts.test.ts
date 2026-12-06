import { describe, expect, it } from "vite-plus/test";

import { filePart } from "../../../scripts/test-file-parts.ts";
import { appPackagesTests } from "./app-packages-tests.ts";
import { appPreviewTests } from "./app-preview-tests.ts";
import { brainNextInterviewsTests } from "./brain-next-interviews-tests.ts";
import { brainNextLeaksErasureTests } from "./brain-next-leaks-erasure-tests.ts";
import { brainNextLeaksMeaningTests } from "./brain-next-leaks-meaning-tests.ts";
import { brainNextLeaksTests } from "./brain-next-leaks-tests.ts";
import { partIndexes, testNamesOf } from "./parted-tests.ts";
import type { PartedTests } from "./parted-tests.ts";
import { skillInterleavingsTests } from "./skill-interleavings-tests.ts";

// The runs of core's tests split over files (parted-tests.ts), each by its
// tests' module: together a run's parts' files run every one of its tests,
// each once. Stephen's eval checks its own parts (stephen-eval-parts.ts).

/** Each run split over files, by the name its parts' files share. */
const runs: Readonly<Record<string, PartedTests>> = {
  "app-packages": appPackagesTests,
  "app-preview": appPreviewTests,
  "brain-next-interviews": brainNextInterviewsTests,
  "brain-next-leaks": brainNextLeaksTests,
  "brain-next-leaks-erasure": brainNextLeaksErasureTests,
  "brain-next-leaks-meaning": brainNextLeaksMeaningTests,
  "skill-interleavings": skillInterleavingsTests,
};

/** Runs split over files that check their parts themselves. */
const checkedElsewhere = new Set(["stephen-eval", "stephen-eval-google"]);

/** Every part file here, by name (Vite lists them without loading them). */
const partFiles = Object.keys(import.meta.glob("./*-*-of-*.test.ts"));

describe("the runs of core's tests split over files", () => {
  it("knows every run its parts' files name", () => {
    const named = new Set(partFiles.map((file) => filePart(file).run));
    expect(
      [...named].filter((run) => !checkedElsewhere.has(run)).toSorted()
    ).toStrictEqual(Object.keys(runs).toSorted());
  });

  it.each(Object.entries(runs))(
    "runs every test of %s in its parts' files, each once",
    (run, tests) => {
      const files = partFiles.filter((file) => filePart(file).run === run);
      const names = testNamesOf(tests);
      const ran = files
        .flatMap((file) => partIndexes(file, tests))
        .toSorted((a, b) => a - b);
      expect({
        parts: files
          .map((file) => filePart(file).part)
          .toSorted((a, b) => a - b),
        partsSaid: [...new Set(files.map((file) => filePart(file).parts))],
        ran: ran.map((index) => names[index]),
      }).toStrictEqual({
        parts: files.map((_, index) => index + 1),
        partsSaid: [files.length],
        ran: names,
      });
    }
  );
});
