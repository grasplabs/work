// What core and the spec reader share of checking a connector's source and
// generating its tools: what a connector's files may be, what the
// `connector` target's refusals say, how large a spec and the tools made
// from it may be, and what the spec reader answers (spec-reader.ts). How
// its files are type-checked is type-check.ts's (`connectorCheckRequest`).
// The spec is read in the spec reader alone (connector-spec.ts), never in
// core: core hands it over as bytes and reads none of it.

import type { Diagnostic } from "./diagnostic.ts";

/**
 * A connector's file: TypeScript, not a declaration file, by a path of
 * `/`-separated names within its folder, none of them `.`, `..` or
 * `node_modules`, where the type check and the build both find it.
 */
const connectorPath =
  /^(?!(?:.*\/)?(?:\.{1,2}|node_modules)(?:\/|$))(?:[^/\\]+\/)*[^/\\]+(?<!\.d)\.ts$/u;

/** What is wrong with a connector's `files` and `entry` before either is checked: nothing, or why. */
export const connectorFileProblems = (
  files: Readonly<Record<string, string>>,
  entry: string
): Diagnostic[] => [
  ...Object.keys(files)
    .filter((path) => !connectorPath.test(path))
    .map((file): Diagnostic => ({
      file,
      rule: "files",
      severity: "error",
      message:
        "A connector's files are TypeScript (.ts, not .d.ts), each by a path within its folder.",
    })),
  ...(Object.hasOwn(files, entry)
    ? []
    : [
        {
          rule: "files",
          severity: "error" as const,
          message: `Its entry, ${entry}, isn't among its files.`,
        },
      ]),
];

/** What the `connector` target refused, as diagnostics. */
export const buildDiagnostics = (refusals: readonly string[]): Diagnostic[] =>
  refusals.map((message) => ({ rule: "build", severity: "error", message }));

/** The largest spec read: the largest public ones are about 7 MB. */
export const specMaxBytes = 16 * 1024 * 1024;

/** What a spec larger than `specMaxBytes` is told. */
export const specTooLarge = `The spec is larger than ${specMaxBytes / 1024 / 1024} MiB. Use a smaller spec, or one with only the operations the connector needs.`;

/**
 * The most entries of a list the spec reader answers (the operations a spec
 * left out, a connector's problems): what a page shows. The rest are
 * counted, not listed.
 */
export const answerListMax = 50;

/**
 * The longest label, reason or message the spec reader answers. Each
 * piece of a spec's or a connector's text in one is cut shorter still
 * (shortened.ts); this bounds the whole.
 */
export const answerTextMaxLength = 2000;

/** The name the spec goes by as core hands it over a chunk at a time (`inOrderReader`). */
export const specPart = "spec";

/** An operation a spec has and no tool is made from, as an answer names it. */
export interface AnsweredSkip {
  /** Its method and path, the path cut where it is long (shortened.ts). */
  readonly operation: string;
  readonly reason: string;
}

/** What the spec reader's `connectorTools` answers. */
export type ConnectorToolsAnswer =
  | {
      readonly ok: true;
      /** The source of `tools.gen.ts`. */
      readonly source: string;
      /** The SHA-256 of the spec's text, which the source records. */
      readonly sha256: string;
      /** How many tools it made. */
      readonly tools: number;
      /** The first of the operations it left out (`answerListMax`), and why. */
      readonly skipped: readonly AnsweredSkip[];
      /** How many more it left out than `skipped` lists. */
      readonly moreSkipped: number;
    }
  | {
      readonly ok: false;
      /** At most `answerListMax`, and one that counts the rest. */
      readonly diagnostics: readonly Diagnostic[];
    };
