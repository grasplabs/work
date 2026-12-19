import {
  buildFiles,
  compilerVersion,
  isDesignRule,
  isGeneratedPath,
  isLintedCode,
  lintKey,
  lintRecordOf,
} from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import { symbolicModules } from "@grasp-os/runtime/host";
import type { SavedBuild } from "@grasp-os/shared/apps";
import { appErrors } from "@grasp-os/shared/apps";
import { isExpectedError } from "@grasp-os/shared/errors";
import { draftSealFailures } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";
import { pageErrors } from "@grasp-os/shared/pages";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { generatedPaths } from "./app-definition.ts";
import { sealedCheck } from "./app-releases.ts";
import type { Release } from "./app-releases.ts";
import { appKind } from "./apps.ts";
import { batchesOf, callSplitting, ultraciteBatch } from "./batches.ts";
import { countStages, timedStage } from "./build-stages.ts";
import { compiledPreview, framedPages } from "./builds.ts";
import type { BuiltPage, PreviewRecords } from "./builds.ts";
import migrations from "./db/draft-store/migrations/migrations.js";
import { buildRecords, gateResults } from "./db/draft-store/schema.ts";
import { migrateOnWake } from "./db/migrate.ts";
import {
  inspectDraft,
  pageModulesOf,
  withReferencesText,
} from "./draft-references.ts";
import type { DraftInspection } from "./draft-references.ts";
import { draftBuildRun, releaseReferences } from "./draft-runs.ts";
import type { BuildRun, Sealer } from "./draft-runs.ts";
import { sealedBy } from "./draft-seals.ts";
import { draftErased } from "./draft-store.ts";
import type { DraftState } from "./draft-store.ts";
import { filesOf } from "./drafts.ts";
import { allInOrder } from "./in-order.ts";
import { packageTypesNow } from "./packages/build.ts";
import type { PackageTypesNow } from "./packages/build.ts";
import { platformRunner } from "./platform-sandbox.ts";
import { stagedPreview } from "./preview-build.ts";
import { draftServerBuild, savedBuild } from "./save-builds.ts";

// The one gate every change of an App's draft passes before its preview
// shows it (draft-storage design §4.1), built in the App's own object
// (app-preview.ts), once per change: the draft's pages compiled, with
// every gate the compiler holds them to (imports, the design system's
// checks, the React Compiler), and type-checked in parts (the compiler's
// check-parts.ts), each kept by its files so an edit checks again only the
// parts it changed; its server code
// type-checked as its seal holds it (`draftServerBuild`); and Ultracite's
// lint of the TypeScript it changes, whose every error left blocks. Every finding is
// answered at once, none hiding another (agent-builds.ts
// `writtenDiagnostics`). The draft's frame takes a build only once it
// passed: a refused change leaves the last good build running, and the
// change itself is never refused, as it was written before the gate ran.
//
// What it made is kept in the App's object, beside the draft, and
// nowhere else: each module's transform and each file's lint, exactly the
// set the latest gate used, so the next gate compiles and lints only what
// changed; and its verdict of the draft's newest revision it built, which
// the write that made it, the turn's check and publishing look up rather
// than build again. A verdict the gate couldn't reach (a build that
// couldn't run, or didn't answer in time) is never kept: the next to ask
// builds again. Only core's code writes an object's storage, so nothing
// kept here carries a MAC.

/** A gate's builds of a draft: its pages, its server code and its lint. */
export interface GateBuilds {
  pages: SavedBuild;
  server: SavedBuild;
  lint: SavedBuild;
}

/**
 * The gate's verdict: every build passed; one found what to fix
 * (`refused`); or none found anything, but one couldn't run
 * (`unchecked`), which says nothing of the draft.
 */
export type GateVerdict = "passed" | "refused" | "unchecked";

/**
 * What a gate answers of the draft at `revision`: its verdict and every
 * build's findings; `superseded` once a newer revision was written before
 * it built, by whom, never with that revision's findings; `pending` while
 * its build outlasts the build wait (builds.ts `buildWaitMs`), to look up
 * again.
 */
export type GateAnswer =
  | {
      revision: number;
      outcome: GateVerdict;
      builds: GateBuilds;
      /**
       * With a refusal: what the kit's changelog names since the last good
       * build was built, when a release changed the kit since
       * (app-preview.ts `checked`).
       */
      kitChanges?: string;
    }
  | {
      revision: number;
      outcome: "superseded";
      by: { revision: number; personId: string | null };
    }
  | { revision: number; outcome: "pending" };

/**
 * Whether a build lets a draft through: it built, or had nothing to, and
 * never against stand-ins for references its server code didn't generate
 * (`standIn`): pages checked against those accept any call.
 */
export const buildPassed = ({ status, standIn }: SavedBuild): boolean =>
  (status === "ok" || status === "none") && standIn !== true;

/** The gate's verdict of `builds`. */
const verdictOf = (builds: GateBuilds): GateVerdict => {
  const all = [builds.pages, builds.server, builds.lint];
  if (all.every((build) => buildPassed(build))) {
    return "passed";
  }
  return all.some(({ status }) => status === "failed")
    ? "refused"
    : "unchecked";
};

/** Most errors a refusal names to a frame, as a build's details do. */
const maxNamed = 50;

/**
 * Why a refused draft's frame keeps its last good build
 * (`page.build_failed`), with the errors its builds found, each where it
 * is: what the frame says of the change being fixed.
 */
export const refusalOf = (builds: GateBuilds): Error =>
  pageErrors.create("page.build_failed", {
    version: null,
    diagnostics: [builds.pages, builds.server, builds.lint]
      .flatMap(({ diagnostics }) =>
        diagnostics.filter(({ severity }) => severity === "error")
      )
      .slice(0, maxNamed)
      .map(({ file, line, category, message }) => ({
        file,
        line,
        category,
        message,
      })),
  });

/**
 * The size of `texts` together, for the gate's line: their length, about
 * their bytes, as records are JSON, mostly ASCII. Nothing encoded only to
 * be measured.
 */
const bytesOf = (texts: Iterable<string>): number => {
  let bytes = 0;
  for (const text of texts) {
    bytes += text.length;
  }
  return bytes;
};

/**
 * Where the gate keeps a record of the toolchain now (`compilerVersion`:
 * the compiler, the kit, the SDKs and Ultracite's rules) under the key the
 * compiler works out for it: a release that changes the toolchain finds
 * none of the records made before it, compiles and lints everything
 * again, and lets them go with the set its gate used (`keep`).
 */
const storedKey = (key: string): string => `${compilerVersion}/${key}`;

/**
 * Most findings a gate answers and keeps of each build, what breaks the
 * App first: far more than any answer names (agent-builds.ts
 * `maxReported`), and a verdict's row far within SQLite's limit however
 * many a build found. The write that waited for the gate and a later
 * lookup of its verdict answer the same.
 */
const maxFindings = 500;

/** `build` as a gate answers it: at most {@link maxFindings} findings, what breaks the App first. */
const trimFindings = (build: SavedBuild): SavedBuild => {
  if (build.diagnostics.length <= maxFindings) {
    return build;
  }
  const errors = build.diagnostics.filter(
    ({ severity }) => severity === "error"
  );
  return {
    ...build,
    diagnostics: [
      ...errors.filter(({ category }) => category !== "code"),
      ...errors.filter(({ category }) => category === "code"),
      ...build.diagnostics.filter(({ severity }) => severity === "warning"),
    ].slice(0, maxFindings),
  };
};

/**
 * What the gate keeps in the App's object, beside its draft, in the
 * draft's own schema (db/draft-store): its records, the set the latest
 * gate used of each kind, and its verdict of the newest revision it
 * built. Migrated with the draft's store, whichever wakes first. Nothing is kept once the draft was
 * erased (draft-store.ts `erase`): a build under way as the App went
 * writes none of its code back.
 */
export class GateStore {
  readonly #ctx: DurableObjectState;
  readonly #db;

  constructor(ctx: DurableObjectState) {
    migrateOnWake(ctx, migrations);
    this.#ctx = ctx;
    this.#db = drizzle(ctx.storage);
  }

  /** Its records of `kind` as a draft's pages build reuses and keeps them (builds.ts): its modules', or its type check's parts'. */
  previewRecords(kind: "module" | "check"): PreviewRecords {
    return {
      reused: (keys) => this.records(kind, keys),
      keep: (keys, made) => {
        this.keep(kind, made, keys);
      },
    };
  }

  /** The records of `kind` kept under `keys`, by key, as their JSON text. */
  records(
    kind: "module" | "lint" | "check",
    keys: readonly string[]
  ): Record<string, string> {
    const wanted = new Map(keys.map((key) => [storedKey(key), key]));
    const found: Record<string, string> = {};
    for (const { key, text } of this.#db
      .select({ key: buildRecords.key, text: buildRecords.text })
      .from(buildRecords)
      .where(eq(buildRecords.kind, kind))
      .all()) {
      const asked = wanted.get(key);
      if (asked !== undefined) {
        found[asked] = text;
      }
    }
    countStages({
      [`${kind}RecordsRead`]: Object.keys(found).length,
      [`${kind}RecordsReadBytes`]: bytesOf(Object.values(found)),
    });
    return found;
  }

  /**
   * Keeps `made`, records of `kind` by key, and, given `used`, lets go of
   * every record of that kind under another key: the set a gate used.
   */
  keep(
    kind: "module" | "lint" | "check",
    made: Readonly<Record<string, string>>,
    used?: readonly string[]
  ): void {
    this.#ctx.storage.transactionSync(() => {
      if (draftErased(this.#ctx.storage)) {
        return;
      }
      for (const [key, text] of Object.entries(made)) {
        this.#db
          .insert(buildRecords)
          .values({ key: storedKey(key), kind, text })
          .onConflictDoUpdate({ target: buildRecords.key, set: { kind, text } })
          .run();
      }
      if (used !== undefined) {
        const kept = new Set(used.map((key) => storedKey(key)));
        for (const { key } of this.#db
          .select({ key: buildRecords.key })
          .from(buildRecords)
          .where(eq(buildRecords.kind, kind))
          .all()) {
          if (!kept.has(key)) {
            this.#db
              .delete(buildRecords)
              .where(eq(buildRecords.key, key))
              .run();
          }
        }
      }
    });
    countStages({
      [`${kind}RecordsWritten`]: Object.keys(made).length,
      [`${kind}RecordsWrittenBytes`]: bytesOf(Object.values(made)),
    });
  }

  /**
   * The verdict kept of the draft at `revision`, by the toolchain now
   * (`sealedBy`), against the App's approved packages as they are now
   * (`approval`, packages/build.ts `currentApproval`), over `base` when given: one of
   * another base (the version a never-written draft reads as moved) is
   * none, and so is one built against other approvals, whether or not
   * their change reached this object.
   */
  verdict(
    revision: number,
    approval: string | null,
    base?: number | null
  ): Extract<GateAnswer, { builds: GateBuilds }> | undefined {
    const row = this.#db
      .select()
      .from(gateResults)
      .where(eq(gateResults.revision, revision))
      .get();
    if (
      row === undefined ||
      row.toolchain !== sealedBy ||
      row.approval !== approval ||
      (base !== undefined && row.base !== base)
    ) {
      return undefined;
    }
    return { revision, outcome: row.outcome, builds: row.builds };
  }

  /**
   * Keeps the verdict of the draft at `revision` over `base`, built
   * against the approvals `approval` (read before it began), the only one
   * kept.
   */
  keepVerdict(
    revision: number,
    base: number | null,
    approval: string | null,
    outcome: "passed" | "refused",
    builds: GateBuilds
  ): void {
    this.#ctx.storage.transactionSync(() => {
      if (draftErased(this.#ctx.storage)) {
        return;
      }
      this.#db.delete(gateResults).run();
      this.#db
        .insert(gateResults)
        .values({
          revision,
          base,
          toolchain: sealedBy,
          approval,
          outcome,
          builds,
        })
        .run();
    });
  }

  /** Whether this toolchain's gate refused the draft at `revision`. */
  refused(revision: number): boolean {
    const row = this.#db
      .select({
        outcome: gateResults.outcome,
        toolchain: gateResults.toolchain,
      })
      .from(gateResults)
      .where(eq(gateResults.revision, revision))
      .get();
    return row?.outcome === "refused" && row.toolchain === sealedBy;
  }

  /**
   * Whether this toolchain's verdict of the draft at `revision` was
   * type-checked without the App's package types, which couldn't be had
   * then (`SavedBuild.typesLater`).
   */
  typesLater(revision: number): boolean {
    const row = this.#db
      .select({
        builds: gateResults.builds,
        toolchain: gateResults.toolchain,
      })
      .from(gateResults)
      .where(eq(gateResults.revision, revision))
      .get();
    return (
      row?.toolchain === sealedBy &&
      (row.builds.pages.typesLater === true ||
        row.builds.server.typesLater === true)
    );
  }

  /**
   * Forgets every verdict: what decides one changed under the same
   * revision (the App's approved packages), so the draft is built again.
   */
  dropVerdicts(): void {
    this.#db.delete(gateResults).run();
  }

  /** Erases everything the gate kept: the App went. */
  erase(): void {
    this.#ctx.storage.transactionSync(() => {
      this.#db.delete(buildRecords).run();
      this.#db.delete(gateResults).run();
    });
  }
}

/**
 * The files Ultracite's rules read (`lint`): the App's TypeScript, but its
 * declarations, what core generates, and the config and schema its
 * definition generates (app-definition.ts), which no one edits.
 */
const lintedFiles = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(files).filter(
      ([path]) =>
        isLintedCode(path) &&
        !isGeneratedPath(path) &&
        !generatedPaths.has(path)
    )
  );

/** A diagnostic as platform code answered it (the compiler's `Diagnostic`). */
export const diagnosticSchema = z.object({
  file: z.string().optional(),
  line: z.number().optional(),
  column: z.number().optional(),
  rule: z.string(),
  severity: z.enum(["error", "warning"]),
  message: z.string(),
  fix: z.string().optional(),
});

/** What Ultracite's `lint` answers: each file's diagnostics, by path. */
const lintedSchema = z.record(z.string(), z.array(diagnosticSchema));

/**
 * What a file whose lint stopped at the isolate's bounds by itself, in a
 * fresh isolate too (`run`'s `once`), says: an error, so a draft never
 * passes unlinted. The lint is unfinished (`savedBuild`'s `stopped`): its
 * findings are answered, no verdict is kept, and the next ask lints the
 * file again.
 */
const unlinted = (file: string): Diagnostic => ({
  file,
  rule: "lint",
  severity: "error",
  message:
    "Ultracite's lint stopped at its isolate's limits on this file alone: split it into smaller files.",
});

/**
 * What Ultracite's rules say of a draft's TypeScript (Ultracite's
 * `lint`), in an isolate of its own, beside the gate's other builds. Each
 * file's lint is kept in the App's object under the key of its content
 * (`lintKey`), so a gate lints only the files that changed. The files it
 * lacks go a batch at a time (`ultraciteBatch`), each batch's results
 * kept as it answers, so a lint stopped part way resumes where it
 * stopped; a batch stopped at a bound is split (`callSplitting`). Failed
 * while any of its errors is left; its warnings stay warnings. Never
 * throws (`savedBuild`).
 */
const draftLint = async (
  env: Env,
  store: Pick<GateStore, "records" | "keep">,
  source: { app: AppId; version: number; files: Record<string, string> }
): Promise<SavedBuild> => {
  const built = await savedBuild("lint", source, lintedFiles, async () => {
    const files = lintedFiles(source.files);
    const keyed = await Promise.all(
      Object.entries(files).map(
        async ([path, text]) => [path, await lintKey(path, text)] as const
      )
    );
    const keys = keyed.map(([, key]) => key);
    const kept: Record<string, Diagnostic[]> = {};
    const records = store.records("lint", keys);
    for (const [path, key] of keyed) {
      const text = records[key];
      const record =
        text === undefined ? undefined : lintRecordOf(JSON.parse(text), path);
      if (record !== undefined) {
        kept[path] = record.diagnostics;
      }
    }
    const missing = Object.entries(files).filter(
      ([path]) => !Object.hasOwn(kept, path)
    );
    const linted: Record<string, Diagnostic[]> = {};
    let unfinished = false;
    const keyOf = new Map(keyed);
    const runner = platformRunner(env, source.app);
    for (const batch of batchesOf(missing, ultraciteBatch)) {
      // oxlint-disable-next-line no-await-in-loop -- one call at a time, each within its bounds
      const stopped = await callSplitting(batch, async (part) => {
        const found = lintedSchema.parse(
          await runner.run("ultracite", "lint", [part], { once: true })
        );
        store.keep(
          "lint",
          Object.fromEntries(
            Object.entries(found).flatMap(([path, diagnostics]) => {
              const key = keyOf.get(path);
              return key === undefined
                ? []
                : [[key, JSON.stringify({ path, diagnostics })]];
            })
          )
        );
        Object.assign(linted, found);
      });
      // A stop of the load's (a deadline, a crash) is thrown, not split:
      // this lint couldn't run, and a later one tries it again.
      for (const file of stopped) {
        linted[file] = [unlinted(file)];
        unfinished = true;
      }
    }
    store.keep("lint", {}, keys);
    const diagnostics = Object.keys(files)
      .toSorted()
      .flatMap((path) => kept[path] ?? linted[path] ?? []);
    return {
      ok: diagnostics.every(({ severity }) => severity !== "error"),
      diagnostics,
      ...(unfinished ? { stopped: true as const } : {}),
    };
  });
  return {
    ...built,
    diagnostics: built.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      category: isDesignRule(diagnostic.rule ?? "")
        ? ("design-system" as const)
        : ("code" as const),
    })),
  };
};

/**
 * Pages staged for the draft's frames, once they compiled (app-preview.ts
 * keeps them once they passed).
 */
export interface GateFrame {
  page: BuiltPage;
  /** Its frame's artifact (page-frame.ts `previewFrame`). */
  artifact: string;
  /** Staged now, as no build before had staged it (`stageFrame`). */
  staged: boolean;
  /** The name each of its package files is served under, by address (preview-build.ts `stagedPreview`). */
  packages: Record<string, string>;
  /** Its CSS, its packages' stylesheets imported first, as its frame puts it in place (preview-build.ts `stagedPreview`). */
  css: string;
  /** Whether its server code reads what sample data stands in for (sample-resources.ts `readsSamples`). */
  sampleData: boolean;
  /**
   * What its pages' calls run on: the server code they were built
   * against; none for an App with no server code.
   */
  run?: BuildRun;
  /** The approved package graph its server code bundles, as sealed: none where it bundles none. */
  serverGraph?: string;
}

/**
 * What the draft's seal refuses it for that is the draft's own doing, the
 * same at every try, and a change of it fixes: refused, saying why. Every
 * other way a seal stops (its wait passed, `version.seal_slow`; the
 * sandbox away; an entry kept in R2 that doesn't read; storage) couldn't
 * run, and the gate answers unchecked, building again at the next ask.
 *
 * | Code | Raised by | Refused |
 * | --- | --- | --- |
 * | `version.build_failed` | `builtCode`, `checkedCode` | yes |
 * | `version.inspection_failed` | `inspected` | yes, never kept (app-preview.ts `#gateNow`) |
 * | `version.invalid_manifest` | `readManifest` | yes |
 * | `version.function_undeclared` | `requireDeclaredFunctions` | yes |
 * | `version.invalid_migration` | `requireMigrationsTarget` | yes |
 * | `dependency.revoked` | `requireApprovedPackages` | yes |
 * | `version.seal_slow`, `version.manifest_corrupt`, `version.artifact_corrupt`, any other | | no: unchecked |
 */
const sealRefused = (error: unknown): error is Error & { code: string } =>
  error instanceof Error &&
  isExpectedError(error) &&
  (draftSealFailures.has(error.code) || error.code === "dependency.revoked");

/** What the server check finds of the draft's code itself, by inspecting it again (`gate`). */
const inspectedAgain: ReadonlySet<string> = new Set([
  "version.build_failed",
  "version.function_undeclared",
  "dependency.revoked",
]);

/**
 * The pages of a draft (its `files`, by path) through the gate: built
 * against the references the release its calls run on generates (its
 * seal, `release`), reusing the module records `store` keeps;
 * staged for its frame while their type check runs, once they compiled.
 * While its server code doesn't seal, its pages are checked against the
 * stand-ins inspection loads (`symbolicModules`), typed permissively, and
 * never pass (`standIn`): the server build names the one reason, and a
 * page is checked for everything else rather than failing on each import
 * of `@server/_generated/api`.
 */
const gatePages = async (
  env: Env,
  store: GateStore,
  source: { app: AppId; version: number; files: Record<string, string> },
  release: () => Promise<Release>,
  staging: Staging,
  packageTypes: PackageTypesNow | undefined
): Promise<{
  pages: SavedBuild;
  frame?: Omit<GateFrame, "run" | "sampleData">;
}> => {
  const { app } = source;
  let frame: Omit<GateFrame, "run" | "sampleData"> | undefined;
  const pages = await savedBuild("pages", source, buildFiles, async () => {
    let standIn = false;
    let unread: Error | undefined;
    const withReferences = await withReferencesText(source.files, async () => {
      try {
        return (
          (await releaseReferences(await release(), source.files)) ?? undefined
        );
      } catch (error) {
        if (sealRefused(error)) {
          standIn = true;
        } else {
          // The seal couldn't be had now (the sandbox away, its wait
          // passed): no verdict on the pages, which build again.
          unread = error instanceof Error ? error : new Error(String(error));
        }
        return pageModulesOf(symbolicModules());
      }
    });
    if (unread !== undefined) {
      throw unread;
    }
    const compiled = await compiledPreview(
      env,
      app,
      withReferences,
      store.previewRecords("module"),
      store.previewRecords("check"),
      packageTypes
    );
    const { built } = compiled;
    // Stopped at a bound: unfinished (`savedBuild`), built again next time.
    if (!built.ok && "stopped" in built) {
      return { ...built, stopped: true as const };
    }
    // Both settled before the pass goes on, whatever either does, so
    // nothing is staged after it.
    const framing =
      built.ok && !standIn
        ? timedStage("stageMs", async () => {
            const page = await framedPages(env, built, "preview");
            const { artifact, staged, packages, css } = await stagedPreview(
              env,
              app,
              page,
              { updates: true, staging }
            );
            frame = { page, artifact, staged, packages, css };
          })
        : undefined;
    const [checked] = await allInOrder([compiled.check(), framing]);
    // A type check that couldn't finish (`rule: "check"`) is unfinished
    // too (`savedBuild`), its compile's findings answered beside it.
    return standIn ? { ...checked, standIn: true as const } : checked;
  });
  return frame === undefined ? { pages } : { pages, frame };
};

/** What one gate made of a draft: its verdict, its builds, and its frame. */
export interface GateRun {
  outcome: GateVerdict;
  builds: GateBuilds;
  /** The pages staged for its frame, once they compiled on real references. */
  frame?: GateFrame;
  /** Whether its verdict may be kept (`concluded`). */
  lasting: boolean;
}

/**
 * The one rule for keeping a verdict: every build in it ran to a
 * conclusion, the same at every try. A build that threw, stopped at a
 * bound, or whose type check couldn't finish is `error` (`savedBuild`),
 * unfinished; one checked on stand-ins (`standIn`) follows its server
 * code's own refusal, which is a conclusion. A seal refused as the server
 * code registered (`version.inspection_failed`) may be the sandbox's
 * deadline or a platform error as well as the App's code throwing, so it
 * is unfinished too (`registered`). An unfinished gate still answers what
 * it found; nothing is kept, and the next ask builds again (the seal's
 * failures kept for a minute keep that cheap, draft-seals.ts).
 *
 * | Part | Outcome | Kept |
 * | --- | --- | --- |
 * | pages compile | ok, failed (findings, `limits`, imports, design system, React Compiler) | yes |
 * | pages compile | stopped at a bound, threw (compiler away, deadline), seal unread | no |
 * | pages type check | ok, type errors | yes |
 * | pages type check | `rule: "check"` (tsrs stopped, crashed, answer unread), checker away | no |
 * | pages | checked on stand-ins (`standIn`) while the seal refuses the server code | yes |
 * | server check | ok, none, failed (type errors, undeclared functions, a migration's fixtures failing, a seal refusal of the draft's own) | yes |
 * | server check | `version.inspection_failed`, stopped, `rule: "check"`, threw | no |
 * | lint | ok, none, failed (Ultracite's findings) | yes |
 * | lint | a file stopped at its bounds alone (`unlinted`), a batch thrown (deadline, crash) | no |
 * | packages | checked against their types, or loosely without them | yes |
 * | packages | refused, for good or for now, or the builder unavailable (save-builds.ts `packages`) | no: held by the App's object (app-preview.ts) |
 */
const concluded = (builds: GateBuilds, registered: boolean): boolean =>
  registered &&
  [builds.pages, builds.server, builds.lint].every(
    ({ status, standIn, packages }) =>
      (status !== "error" || standIn === true) && packages !== true
  );

/**
 * What the App's object is told of a build of its pages before it is
 * staged: its frame's artifact and its App modules' addresses
 * (preview-build.ts `stagedPreview`).
 */
type Staging = (artifact: string, modules: readonly string[]) => void;

/**
 * The gate of `draft`, App `app`'s draft at one revision (or the version
 * it shows while it changes nothing): its pages, its server code and its
 * lint at once, each stage timed on the line of the build under way
 * (build-stages.ts). Its seals are `sealer`'s; its frame is told to
 * `staging` before it is staged. Throws only what isn't a build's own (the
 * draft unread); a build that couldn't run is in its verdict.
 */
export const gate = async (
  env: Env,
  app: AppId,
  draft: DraftState,
  store: GateStore,
  sealer: Sealer,
  staging: Staging
): Promise<GateRun> => {
  // Read once as it starts, for every check of it.
  const packageTypes = await packageTypesNow(env, app);
  const files = Object.fromEntries(
    await timedStage(
      "draftMs",
      async () => await filesOf(env, appKind, app, draft)
    )
  );
  const source = { app, version: draft.base ?? 0, files };
  // Linted: what the draft changes over its base, which was published
  // through this gate, or was the App's first.
  const changed = {
    ...source,
    files: Object.fromEntries(
      Object.entries(files).filter(
        ([path]) => draft.changes[path] !== undefined
      )
    ),
  };
  // Sealed once, for its pages' references and its server check's
  // registration alike: one inspection of its server code, so the two
  // never disagree on whether it registered (a sandbox ending one of two
  // inspections would check the pages against stand-ins while the server
  // passed, or the other way round).
  let sealing: Promise<{ release: Release; run: BuildRun } | null> | undefined;
  const sealedRun = async (): Promise<{
    release: Release;
    run: BuildRun;
  } | null> => {
    sealing ??= timedStage(
      "sealMs",
      async () => await draftBuildRun(env, app, draft, sealer)
    );
    return await sealing;
  };
  const release = async (): Promise<Release> => {
    const built = await sealedRun();
    // What the preview shows always holds something (app-preview.ts
    // `#shownOf`).
    if (built === null) {
      throw appErrors.create("app.not_running");
    }
    return built.release;
  };
  let registered = true;
  const inspection = async (): Promise<DraftInspection> => {
    try {
      const sealed = await release();
      // Its migrations ran on their fixtures as it sealed: one that
      // failed fails the server check, as it would refuse the publish.
      // When the App has no approved packages, its code already
      // type-checked against the same inputs as it sealed; with
      // approved packages, the server check still runs against this
      // gate's package types (so types ready after a cached loose seal
      // are checked, and a missing types blob marks `typesLater`).
      return {
        manifest: sealed.app,
        evidence: sealed.manifest.migrationEvidence,
        ...(packageTypes === undefined ? { checked: sealedCheck } : {}),
      };
    } catch (error) {
      if (!sealRefused(error)) {
        throw error;
      }
      registered = error.code !== "version.inspection_failed";
      // What the server check finds itself, and names each where it is,
      // against the references its registration generates: its code that
      // doesn't build or type-check, a function it doesn't declare as it
      // registers it, a package no longer approved. So inspected for
      // that, as the seal inspects it. A draft whose seal refuses it never
      // passes, its pages checked against stand-ins, so the two
      // inspections can't let it through on a disagreement.
      return inspectedAgain.has(error.code)
        ? await inspectDraft(env, app, files, { profile: "preview" })
        : { failed: error };
    }
  };
  const [{ pages, frame }, server, lint] = await Promise.all([
    gatePages(env, store, source, release, staging, packageTypes),
    timedStage(
      "serverMs",
      async () => await draftServerBuild(env, source, inspection, packageTypes)
    ),
    timedStage("lintMs", async () => await draftLint(env, store, changed)),
  ]);
  // Checked without the App's package types, which couldn't be had now:
  // kept all the same, and said, so an explicit check checks it again and
  // publishing refuses it for now (app-preview.ts `checked`).
  const later = packageTypes?.missed() === true;
  const typed = (build: SavedBuild): SavedBuild =>
    later && build.status !== "none" && build.packages !== true
      ? { ...trimFindings(build), typesLater: true }
      : trimFindings(build);
  const builds = {
    pages: typed(pages),
    server: typed(server),
    lint: trimFindings(lint),
  };
  // What its pages' calls run on: its server code as sealed, whatever the
  // verdict, none for an App with none. A refused build is kept only as
  // the App's version (a draft that changes nothing, app-preview.ts
  // `#gateNow`, `#keepVersion`), never as a change of the draft; it needs
  // its seal all the same. Server code that didn't seal leaves no frame
  // to keep (the seal's failure, memoized, already judged the server
  // check), so nothing is kept whose calls can't run, and the preview says
  // why.
  const sealed =
    frame === undefined
      ? undefined
      : await sealedRun().catch(() => "unsealed" as const);
  const { readsSamples } = await import("./sample-resources.ts");
  const kept =
    frame === undefined || sealed === undefined || sealed === "unsealed"
      ? undefined
      : {
          ...frame,
          sampleData: sealed !== null && readsSamples(sealed.release.app),
          ...(sealed === null ? {} : { run: sealed.run }),
          ...(sealed === null || sealed.release.packageGraph === null
            ? {}
            : { serverGraph: sealed.release.packageGraph }),
        };
  // One checked without the App's package types, which weren't ready
  // (or can't be made here, air-gapped), is kept all the same: checked
  // loosely, a conclusion until the next change, so no check asks for
  // them again (packages/build.ts); they are checked again with them
  // once they are made after an approval (app-preview.ts
  // `packagesApproved`).
  return {
    outcome: verdictOf(builds),
    builds,
    ...(kept === undefined ? {} : { frame: kept }),
    lasting: concluded(builds, registered),
  };
};
