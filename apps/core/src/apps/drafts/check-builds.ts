import { appCodeFiles, isGeneratedPath } from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import {
  serverFunctionsIn,
  undeclaredFunctions,
} from "@grasp-os/runtime/definition";
import { generateModules, symbolicModules } from "@grasp-os/runtime/host";
import type { BuildDiagnostic, SavedBuild } from "@grasp-os/shared/apps";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { diagnosticCategory } from "@grasp-os/shared/diagnostics";
import { messageOf } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { packageErrors } from "@grasp-os/shared/packages";
import { z } from "zod";

import type { PackageTypesNow } from "../../packages/build.ts";
import { buildAppCode } from "../versions/builds.ts";
import { hostModules } from "../versions/host-modules.ts";
import { fixturesFailedMessage } from "../versions/migration-run.ts";
import type { DraftInspection } from "./references.ts";

/** What a check says of a build that couldn't run; nothing of App code. */
const couldNotRun =
  "The build couldn't run now. It runs again at the next check.";

/**
 * Why a build that ran didn't finish: stopped at a bound, or its type
 * check unfinished (`rule: "check"`: the checker stopped, crashed or
 * couldn't be read). What it found so far is answered beside it.
 */
const couldNotFinish =
  "The build didn't finish this time. It runs again at the next check.";

/**
 * The most characters of a failed build's error message the warning
 * keeps: enough to tell the compiler unreachable, out of CPU or refused
 * apart, without logging a long message whole.
 */
const maxLoggedMessage = 300;

/**
 * What a check says of pages checked against stand-ins for the references
 * their server code didn't generate (`standIn`): checked for everything
 * else, never for their calls, so not checked as a whole.
 */
const checkedOnStandIns =
  "Checked without the references the server code generates, as it doesn't register yet: fix the server code and save again.";

/** A draft as it is checked: its App and version, for the log, and its files. */
interface CheckedDraft {
  app: AppId;
  version: number;
  files: Record<string, string>;
}

const toDiagnostic = ({
  file,
  line,
  column,
  rule,
  severity,
  message,
  fix,
}: Diagnostic): BuildDiagnostic => ({
  file: file ?? null,
  line: line ?? null,
  ...(column === undefined ? {} : { column }),
  rule,
  category: diagnosticCategory(rule),
  severity,
  message,
  ...(fix === undefined ? {} : { fix }),
});

/**
 * Why the App's approved packages kept a build from running, in their
 * own words, with the package builder's reasons (a graph too large to
 * build, the builder unavailable now, an approval revoked); undefined
 * for any other error.
 */
const packagesRefusal = (error: unknown): string | undefined => {
  if (
    packageErrors.codeOf(error) === undefined &&
    dependencyErrors.codeOf(error) === undefined
  ) {
    return undefined;
  }
  const details = z
    .object({ refusals: z.array(z.string()).optional() })
    .safeParse(error instanceof Error ? Reflect.get(error, "details") : null);
  return [messageOf(error), ...(details.data?.refusals ?? [])].join(" ");
};

/**
 * One build of a draft's files, as a check reports it (gate.ts):
 * `none` when there is nothing of its kind to build, and `error` when the
 * build threw (the compiler couldn't be reached, or ran out of CPU) or
 * didn't finish (`stopped`, or a type check that couldn't, `rule:
 * "check"`), with what it found so far: it runs again at its next check. It runs as long as its isolate's calls
 * may (sandbox/platform-sandbox.ts): whoever waits on the gate waits at most
 * the build wait (preview.ts `checked`), and the gate keeps what it finds
 * for the next to ask.
 */
export const checkedBuild = async (
  kind: "pages" | "server" | "lint",
  { app, version, files }: CheckedDraft,
  select: (files: Record<string, string>) => Record<string, string>,
  build: () => Promise<{
    ok: boolean;
    diagnostics?: Diagnostic[];
    standIn?: true;
    stopped?: true;
  }>
): Promise<SavedBuild> => {
  try {
    if (Object.keys(select(files)).length === 0) {
      return { status: "none", diagnostics: [] };
    }
    const built = await build();
    const diagnostics = (built.diagnostics ?? []).map((item) =>
      toDiagnostic(item)
    );
    if (
      built.stopped === true ||
      diagnostics.some(({ rule }) => rule === "check")
    ) {
      return { status: "error", diagnostics, error: couldNotFinish };
    }
    // Never `ok` on stand-ins, so whoever reads the status alone isn't
    // misled: `error` (not checked) with why, or `failed` for what it found.
    if (built.standIn === true) {
      return {
        status: built.ok ? "error" : "failed",
        diagnostics,
        error: checkedOnStandIns,
        standIn: true,
      };
    }
    return { status: built.ok ? "ok" : "failed", diagnostics };
  } catch (error) {
    // The App's packages, not its code, kept it from building: told as
    // the draft's refusal in their own words (`imports`), never kept with
    // the gate's verdict (`packages`, gate.ts `concluded`): what the
    // builder answered is held by the App's object (preview.ts).
    const refused = packagesRefusal(error);
    if (refused !== undefined) {
      return {
        status: "failed",
        diagnostics: [
          {
            file: null,
            line: null,
            rule: "imports",
            category: "imports",
            severity: "error",
            message: refused,
          },
        ],
        packages: true,
      };
    }
    log.warn("app.draft_check_build_failed", {
      appId: app,
      version,
      kind,
      errorName: error instanceof Error ? error.name : typeof error,
      // Why it couldn't run (the compiler unreachable, a Loader or asset
      // error, a sandbox stop): the name alone doesn't say which. Never
      // the stack, and cut short.
      ...(error instanceof Error
        ? { errorMessage: error.message.slice(0, maxLoggedMessage) }
        : {}),
    });
    return { status: "error", diagnostics: [], error: couldNotRun };
  }
};

/**
 * What a refusal of server code that builds says beside its message: where
 * inspecting it located what it threw (apps/versions/inspection.ts), or the
 * migration whose `toSchema` isn't the schema's hash, and that hash
 * (apps/versions/migration-run.ts `requireMigrationsTarget`).
 */
const inspectionDetailsSchema = z.object({
  message: z.string().optional(),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  migration: z.string().optional(),
  toSchema: z.string().optional(),
});

/**
 * Why sealing server code that builds refused it, as one diagnostic:
 * what its registration threw, at the line of the App's file it threw
 * from when its stack named one; the SDK's reason its manifest doesn't
 * read; or the migration to point at the schema's hash.
 */
const inspectionProblem = (
  error: Error & { details?: unknown }
): Diagnostic => {
  const details = inspectionDetailsSchema.safeParse(error.details);
  const {
    message: said = "",
    migration,
    toSchema,
    ...at
  } = details.success ? details.data : {};
  const named =
    migration === undefined || toSchema === undefined
      ? said
      : `Migration \`${migration}\`: set its toSchema to "${toSchema}".`;
  return {
    ...at,
    rule: "server",
    severity: "error",
    message: named === "" ? error.message : `${error.message} ${named}`,
  };
};

/**
 * `files`' server code type-checked as its seal type-checks it
 * (`buildAppCode`, with every gate), against the references the seal
 * generates: from what its registration answers, inspected in the sandbox
 * as a check inspects it for its pages (`filesManifest`). What the App
 * binds changes no type: only the seal's `contracts.json` records a
 * binding's pin. So what a check passes,
 * the seal's type check passes too; once the draft sealed, that check is
 * this one (`DraftInspection.checked`). `inspection` is the one its
 * pages' references come from too (gate.ts `gate`: the draft's
 * seal's).
 *
 * Server code that doesn't build or register is type-checked all the same,
 * against the stand-ins inspection loads (`symbolicModules`, typed `any`):
 * what doesn't build, its type errors, and why its registration threw
 * come back together, never one hiding another, and never one error per
 * file that names a reference.
 */
const checkedDraftCode = async (
  env: Env,
  { app, files }: Pick<CheckedDraft, "app" | "files">,
  inspection: () => Promise<DraftInspection>,
  packageTypes: PackageTypesNow | undefined
): Promise<{ ok: boolean; diagnostics?: Diagnostic[] }> => {
  // Whatever the draft holds under `.grasp/` is the host's to generate.
  const code = Object.fromEntries(
    Object.entries(files).filter(([path]) => !isGeneratedPath(path))
  );
  const options = {
    profile: "preview",
    ...(packageTypes === undefined ? {} : { packageTypes }),
  } as const;
  const inspected = await inspection();
  if ("failed" in inspected) {
    const { failed: error } = inspected;
    const checked = await buildAppCode(
      env,
      {
        ...code,
        ...symbolicModules(),
        ...hostModules,
      },
      app,
      options
    );
    // What doesn't build, the check names with its type errors; what
    // built but didn't register, inspection says.
    return Reflect.get(error, "code") === "version.build_failed"
      ? checked
      : {
          ok: false,
          diagnostics: [
            inspectionProblem(error),
            ...(checked.ok ? [] : checked.diagnostics),
          ],
        };
  }
  const { manifest, evidence = [] } = inspected;
  const functions = serverFunctionsIn(code);
  // Checked as it sealed, where it did (apps/versions/releases.ts
  // `sealedCheck`): with the references it generates and the workflows it
  // binds, so never type-checked twice.
  const checked =
    inspected.checked ??
    (await buildAppCode(
      env,
      { ...code, ...(await generateModules(manifest, functions)) },
      app,
      options
    ));
  // What a seal refuses (apps/versions/releases.ts,
  // `requireDeclaredFunctions`), the check says first, by name.
  const undeclared = undeclaredFunctions(manifest, functions).map(
    (path): Diagnostic => ({
      file: `server/${path.split(".").slice(0, -1).join("/")}.ts`,
      rule: "server",
      severity: "error",
      message: `\`${path}\` isn't declared as its code registers it: declare it as \`export const ${path.split(".").at(-1) ?? path} = query({ … })\`, with the builder of its kind and visibility from @server/_generated/server called by name, never an alias of one or a wrapper, in a file that parses. Its App can't be published until it is.`,
    })
  );
  // A migration that failed on its fixtures as the draft sealed refuses
  // its publish (apps/versions/migration-run.ts `requireMigrationEvidence`):
  // named too.
  const failedFixtures = evidence
    .filter(({ passed }) => !passed)
    .map((failed): Diagnostic => ({
      rule: "server",
      severity: "error",
      message: fixturesFailedMessage(failed),
    }));
  const refused = [...undeclared, ...failedFixtures];
  return refused.length === 0
    ? checked
    : {
        ok: false,
        diagnostics: [...refused, ...(checked.ok ? [] : checked.diagnostics)],
      };
};

/**
 * A draft's server code (`grasp.config.ts`, `values.ts`,
 * `server/`), checked as a check reports it: type
 * errors and every gate a seal holds it to, against the references its
 * seal would generate (`checkedDraftCode`); its registration runs in the
 * sandbox to say what they are, none of its functions (server code with
 * no app.ts and schema.ts fails there, saying so); `none` when it has
 * no server code. Never throws, as
 * `checkedBuild`. `inspection` is the one its caller shares with the
 * pages' build (gate.ts `gate`).
 */
export const draftServerBuild = async (
  env: Env,
  source: CheckedDraft,
  inspection: () => Promise<DraftInspection>,
  /** The App's package types as its gate read them as it started. */
  packageTypes?: PackageTypesNow
): Promise<SavedBuild> =>
  await checkedBuild(
    "server",
    source,
    appCodeFiles,
    async () => await checkedDraftCode(env, source, inspection, packageTypes)
  );
