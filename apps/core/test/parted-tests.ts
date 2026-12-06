// A run of tests that takes longer than one file should, split over files
// by the repository's one way to do so (scripts/test-file-parts.ts): each
// `<run>-<part>-of-<parts>.test.ts` runs the part of the run's tests its
// name says, and file-parts.test.ts checks that the parts' files together
// run every test once. The run's tests are written once, in a module of
// their own, against the `describe`, `it` and hooks handed to them
// (`PartedApi`): a part file hands Vitest's own, with an `it` that
// registers only its part's tests, and the check hands ones that only
// note the tests' names.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
} from "vite-plus/test";

import { filePart, partOf } from "../../../scripts/test-file-parts.ts";

/** A test's body, a hook's, or a describe's. */
type Body = () => void | Promise<void>;

/** A describe's or a test's arguments after its name: its body, or options and then its body. */
type DescribeRest = [body: Body] | [options: { timeout?: number }, body: Body];

/** What a run's tests are written against: Vitest's, or ones that note them. */
export interface PartedApi {
  describe: (name: string, ...rest: DescribeRest) => void;
  it: (name: string, ...rest: DescribeRest) => void;
  beforeAll: (hook: Body) => void;
  beforeEach: (hook: Body) => void;
  afterAll: (hook: Body) => void;
  afterEach: (hook: Body) => void;
}

/** A run's tests, written once against `api`. */
export type PartedTests = (api: PartedApi) => void;

/** Does nothing: a hook, as the names are noted. */
const noHook = (): void => {
  // Nothing: no test runs as the names are noted.
};

/** A describe's body, of the arguments after its name. */
const bodyOf = (rest: DescribeRest): Body =>
  rest.length === 1 ? rest[0] : rest[1];

/** A describe of a run's tests, as listed: the tests and describes it holds. */
interface ListedDescribe {
  /** The index of its first test, and of the first test after it. */
  from: number;
  to: number;
  /** How many describes it holds, at any depth. */
  inside: number;
}

/**
 * `tests`' tests' names, in the order they are written, under the names of
 * the `describe`s around them, and each describe, in the order it starts.
 * Nothing runs: the describes' bodies are called, the tests' and hooks'
 * never.
 */
const listed = (
  tests: PartedTests
): { names: string[]; describes: ListedDescribe[] } => {
  const names: string[] = [];
  const describes: ListedDescribe[] = [];
  const within: string[] = [];
  tests({
    describe: (name, ...rest) => {
      const listedDescribe = { from: names.length, to: 0, inside: 0 };
      const at = describes.length;
      describes.push(listedDescribe);
      within.push(name);
      try {
        void bodyOf(rest)();
      } finally {
        within.pop();
      }
      listedDescribe.to = names.length;
      listedDescribe.inside = describes.length - at - 1;
    },
    it: (...[name]) => {
      names.push([...within, name].join(" > "));
    },
    beforeAll: noHook,
    beforeEach: noHook,
    afterAll: noHook,
    afterEach: noHook,
  });
  return { names, describes };
};

/**
 * The names of `tests`' tests, in the order they are written, under the
 * names of the `describe`s around them.
 */
export const testNamesOf = (tests: PartedTests): string[] =>
  listed(tests).names;

/**
 * The indexes, in `testNamesOf`'s order, of the tests of the part of its
 * run that the file `file` (a path or URL) names: `partOf` the run's tests.
 */
export const partIndexes = (file: string, tests: PartedTests): number[] => {
  const { part, parts } = filePart(file);
  return partOf(
    testNamesOf(tests).map((_, index) => index),
    { part, parts }
  );
};

/**
 * Registers with Vitest the part of `tests` the file `file` (its
 * `import.meta.url`) names (`partIndexes`): of the tests only its part's,
 * in their order, inside the describes and with the hooks around them as
 * written, so each part sets up as the whole run did. A describe that
 * holds none of the part's tests isn't registered: Vitest fails a describe
 * with no test.
 */
export const partedTests = (file: string, tests: PartedTests): void => {
  const held = new Set(partIndexes(file, tests));
  const { describes } = listed(tests);
  let index = 0;
  let described = 0;
  tests({
    describe: (name, ...rest) => {
      const at = describes[described];
      described += 1;
      if (at === undefined) {
        throw new Error(`${name} wasn't listed: the run's tests changed`);
      }
      const holdsPart = [...held].some(
        (each) => each >= at.from && each < at.to
      );
      if (!holdsPart) {
        // Its tests and describes counted as passed over.
        index = at.to;
        described += at.inside;
        return;
      }
      if (rest.length === 1) {
        describe(name, rest[0]);
      } else {
        describe(name, rest[0], rest[1]);
      }
    },
    it: (name, ...rest) => {
      if (held.has(index)) {
        if (rest.length === 1) {
          it(name, rest[0]);
        } else {
          it(name, rest[0], rest[1]);
        }
      }
      index += 1;
    },
    beforeAll,
    beforeEach,
    afterAll,
    afterEach,
  });
};
