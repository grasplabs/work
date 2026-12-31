// How much review a pull request gets, from the files it changes: a
// complexity (Low, Medium or High) and, beside it, whether it touches
// security. Security PRs also get a security review that starts from
// their threat model (AGENTS.md, "Branches, review and release"). CI
// labels each PR with the result (.github/workflows/review-tier.yml):
//
//   gh api repos/<repo>/pulls/<n>/files --paginate \
//     --jq '.[] | {filename, previous_filename, additions, deletions}' \
//     | node scripts/review-tier.ts
//
// Read from the paths and line counts only, the same way on every push,
// so neither an author nor a PR's text can talk a PR into less review.
//
// It imports no package: CI runs it from a checkout of this one file,
// beside a token that can write to pull requests, and installs nothing.
import { readFileSync } from "node:fs";

export type Complexity = "Low" | "Medium" | "High";

/** A changed file, as GitHub's pull request files API lists it. */
export interface ChangedFile {
  readonly filename: string;
  /** Where a renamed file was: it's judged by both paths. */
  readonly previous_filename?: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface Assessment {
  readonly complexity: Complexity;
  readonly security: boolean;
  /** Why, one line each, for the job's log and summary. */
  readonly reasons: readonly string[];
}

/** Written by tools, reviewed through what generates them. */
const generated =
  /(?:^|\/)(?:pnpm-lock\.yaml|worker-configuration\.d\.ts|routeTree\.gen\.ts|messages\.po|catalog\.d\.ts)$|\/migrations\/meta\/|^scripts\/test-runs\/(?:test|e2e)-durations\.json$/u;

/** The tests, and core's measurements (apps/core/evals), which ship nothing. */
const testFile =
  /\.(?:test|e2e)\.tsx?$|(?:^|\/)(?:test|e2e)\/|^apps\/core\/evals\//u;

/**
 * Where a change is a security change whatever it does: sign-in, and what
 * CI and the repository's rules trust. Tests don't count here or below: a
 * test can't open a hole. This is a floor, from names alone: most security
 * changes (who may read what, an audience's threshold) sit in ordinary
 * files, and the session that wrote the PR adds the label for them.
 */
const securityPaths: readonly RegExp[] = [
  /^apps\/core\/src\/auth\//u,
  // What CI runs, beside which secrets, the rules GitHub keeps for it,
  // and what updates its Actions and dependencies by itself (Renovate).
  /^\.github\//u,
  // Changes made to dependencies' code.
  /^patches\//u,
  // What builds, publishes and promotes a release, what deploys the
  // platform or runs beside its token, and what holds a Worker's config
  // and connect's on-prem networks to their limits. A script named for
  // what it guards is `guardedCode`'s.
  /^scripts\/(?:release\/|deploy\/|workerd\/workerd-connect-networks\.ts$|jsonc\.ts$|model-files\.ts$|github-setup\.ts$)/u,
  // What runs untrusted code in processes of its own on-prem, and kills it.
  /^packages\/sandbox\/src\//u,
  // What each Worker binds, and at which addresses it answers.
  /^apps\/[^/]+\/(?:wrangler\.jsonc|cloudflare\.config\.ts)$/u,
  // Core's folders that guard, whatever a file in them is called: the audit
  // log's chain, what an App or a workflow may use, where App code and pages
  // run and what they reach, and which App an address is.
  /^apps\/core\/src\/(?:audit|bindings|apps\/(?:functions|pages))\//u,
  // Guards whose names don't say so: what only one person may read, and
  // which servers and company networks connect may reach.
  /^apps\/core\/src\/chat\/private-reads\.ts$/u,
  /^apps\/connect\/src\/(?:mcp\/mcp-discovery|network\/company-network)\.ts$/u,
  /^\.secretlintrc\.json$/u,
  // What's installed, and what may run while installing (`allowBuilds`).
  /^(?:pnpm-workspace\.yaml|pnpm-lock\.yaml|\.npmrc)$/u,
  // This classifier: a PR that weakens it is classified by main's copy,
  // which this rule makes Security.
  /^scripts\/review-tier\.ts$/u,
];

/**
 * Server code and scripts named for what they guard: a word of a file's or
 * folder's name, in any case. The frontend, the UI kit and Damsko's
 * components (packages/ui) are left out: their `tokens` are the theme's,
 * and the boundaries they show are enforced in core.
 */
const guardedCode =
  /^(?:scripts|(?:apps\/(?!web\/)[^/]+|packages\/connectors\/[^/]+|packages\/(?!app-kit\/|ui\/|connectors\/)[^/]+)\/src)\/(?:.*[-_./])?(?:auth|authori[sz]e|authority|access|permissions?|approvals?|roles|sharing|readers|admission|polic(?:y|ies)|sandbox(?:ed)?|secrets?|tokens?|oauth|vault|credentials?|revocations?|egress|guard|isolate|seal(?:s|ed)?|grants?|rights|keys?|sign(?:ed|ing)|security|session-check|sign-in|login|idp|audit-chain)(?:[-_./]|$)/iu;

/** Code lines above which a PR is High, and up to which it can be Low. */
const highLines = 1000;
const lowLines = 80;
/** A test line weighs a quarter of a code line: it can't break the product. */
const testWeight = 0.25;
/** Apps or packages a High PR spans, at least. */
const highAreas = 4;

/**
 * The workspace a file belongs to: `apps/core`, `packages/runtime`, each
 * connector (`packages/connectors/microsoft-365`), or the repository's
 * root.
 */
const areaOf = (filename: string): string => {
  const [top, name, connector] = filename.split("/");
  if (top === "packages" && name === "connectors" && connector !== undefined) {
    return `packages/connectors/${connector}`;
  }
  return (top === "apps" || top === "packages") && name !== undefined
    ? `${top}/${name}`
    : "root";
};

const linesOf = (files: readonly ChangedFile[]): number => {
  let lines = 0;
  for (const { additions, deletions } of files) {
    lines += additions + deletions;
  }
  return lines;
};

/** A file's path, and where it was when it's a rename. */
const pathsOf = ({ filename, previous_filename }: ChangedFile): string[] =>
  previous_filename === undefined ? [filename] : [filename, previous_filename];

export const assess = (files: readonly ChangedFile[]): Assessment => {
  const reviewed = files.filter(({ filename }) => !generated.test(filename));
  const code = reviewed.filter(({ filename }) => !testFile.test(filename));
  const codeLines = linesOf(code);
  const weighted =
    codeLines + Math.round((linesOf(reviewed) - codeLines) * testWeight);
  const areas = new Set(code.flatMap((file) => pathsOf(file).map(areaOf)));
  // Generated files count here: a lockfile is generated, and what it
  // resolves is still what's installed.
  const guarded = files.filter(
    (file) =>
      !pathsOf(file).every((path) => testFile.test(path)) &&
      pathsOf(file).some((path) =>
        [...securityPaths, guardedCode].some((pattern) => pattern.test(path))
      )
  );

  const reasons = [
    `${codeLines} code lines, ${weighted} weighted with tests, in ${areas.size} ${areas.size === 1 ? "area" : "areas"}`,
  ];
  for (const { filename } of guarded.slice(0, 5)) {
    reasons.push(`security: ${filename}`);
  }

  let complexity: Complexity = "Medium";
  if (weighted > highLines || areas.size >= highAreas) {
    complexity = "High";
  } else if (weighted <= lowLines && areas.size <= 1) {
    complexity = "Low";
  }
  return { complexity, security: guarded.length > 0, reasons };
};

/**
 * A changed file as GitHub lists it, or an error: never a guess, which
 * could rank a pull request too low.
 */
const changedFile = (line: string): ChangedFile => {
  const file: unknown = JSON.parse(line);
  if (
    typeof file === "object" &&
    file !== null &&
    "filename" in file &&
    typeof file.filename === "string" &&
    "additions" in file &&
    typeof file.additions === "number" &&
    "deletions" in file &&
    typeof file.deletions === "number"
  ) {
    const { filename, additions, deletions } = file;
    const previous =
      "previous_filename" in file ? file.previous_filename : undefined;
    if (previous === undefined || previous === null) {
      return { filename, additions, deletions };
    }
    if (typeof previous === "string") {
      return { filename, previous_filename: previous, additions, deletions };
    }
  }
  throw new Error(`Not a changed file: ${line}`);
};

/**
 * One changed file per line, as `gh api --jq '.[] | …'` prints them. None
 * at all is an error, never a Low: a pull request changes something, so
 * an empty list means the listing failed.
 */
export const parseFiles = (text: string): ChangedFile[] => {
  const files = text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(changedFile);
  if (files.length === 0) {
    throw new Error("No changed files: the pull request's listing failed");
  }
  return files;
};

if (import.meta.main) {
  const { complexity, security, reasons } = assess(
    parseFiles(readFileSync(0, "utf-8"))
  );
  console.log(JSON.stringify({ complexity, security, reasons }));
}
