import type { SavedBuild } from "@grasp-os/shared/apps";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { pageErrors } from "@grasp-os/shared/pages";
import type { ServerLog } from "@grasp-os/shared/pages";
import type { PreviewProblem } from "@grasp-os/shared/previews";

import { appPreview, brokeOnTheWay } from "../../platform/durable-objects.ts";
import { buildPassed } from "./gate.ts";
import type { GateAnswer } from "./gate.ts";

// Checking an App's draft, as publishing it does (apps/versions/publish.ts),
// and as a chat's agent does before it answers (chat/assistant/builds.ts).

/**
 * Most diagnostics or test failures a check answers with, of each kind,
 * and most diagnostics a write answers with in all.
 */
export const maxReported = 50;

/**
 * How long a check waits for the App's preview to report on the
 * draft's revision at all: a check right after a write would otherwise
 * read nothing yet, and a broken page could be published. A code run has
 * 30 seconds.
 */
const previewWaitMs = 3000;

/** Most characters of a preview problem's stack a check answers with. */
const maxReportedStack = 1000;

/**
 * Most lines of the draft's server output a check hands the model, and
 * most characters of them together: the newest. The preview keeps more
 * (preview-reports.ts), up to 100,000 characters, which would crowd the
 * model's context on every check.
 */
const maxReportedLogs = { lines: 20, characters: 4000 } as const;

/**
 * The newest of `logs` within {@link maxReportedLogs}, oldest first, and
 * how many older lines were left out.
 */
const newestLogs = (
  logs: readonly ServerLog[]
): { logs: ServerLog[]; logsLeftOut: number } => {
  const newest: ServerLog[] = [];
  let characters = 0;
  for (const line of logs.toReversed()) {
    characters += line.message.length;
    if (
      newest.length === maxReportedLogs.lines ||
      characters > maxReportedLogs.characters
    ) {
      break;
    }
    newest.push(line);
  }
  return {
    logs: newest.toReversed(),
    logsLeftOut: logs.length - newest.length,
  };
};

/** How a check of a draft went: what publishing it checks. */
export interface DraftCheck {
  /**
   * It all builds: what publishing needs. A build that couldn't run
   * (`error`) doesn't pass either.
   */
  passed: boolean;
  pages: SavedBuild;
  /**
   * Its server code of spec 8's layout, type-checked with every gate its
   * seal holds it to, against the references its seal generates, only
   * its registration run (`draftServerBuild`): what fails only once it
   * runs, its preview reports.
   */
  server: SavedBuild;
  /**
   * What Ultracite's rules (the repo's own bar) say of its TypeScript
   * (gate.ts): what fixes itself was fixed as it was written
   * (changes.ts `saveDraftChanges`), so what is left is the agent's to fix.
   */
  lint: SavedBuild;
  /** As a write's (chat/assistant/builds.ts `DraftWrite.kitChanges`). */
  kitChanges?: string;
  /**
   * What the App's preview of the draft ran into so far, open by any of
   * its builders (preview-reports.ts): any problem but a `warning` fails the check. `seen` is
   * false when it reported nothing on this revision within
   * {@link previewWaitMs}. With the newest of what the draft's server
   * code wrote with `console` there, the agent's calls included, which
   * fails nothing, and how many older lines were left out.
   */
  preview: {
    /**
     * As a call's (chat/assistant/builds.ts `DraftCall.testData`): its problems
     * and lines may quote it.
     */
    testData: true;
    problems: PreviewProblem[];
    logs: ServerLog[];
    logsLeftOut: number;
    seen: boolean;
  };
}

/** A build as a check answers it: its first diagnostics only. */
const reported = (build: SavedBuild): SavedBuild => ({
  ...build,
  diagnostics: build.diagnostics.slice(0, maxReported),
});

/**
 * What the App's preview of its draft at `revision` ran into so far, as a
 * check answers it (preview-reports.ts): once it reported on that
 * revision, or {@link previewWaitMs} passed, each problem's stack cut
 * short; with no wait while the code the preview runs doesn't build
 * (`runs` false: it can't report). It is what the draft's code wrote:
 * data, as the building section of the system prompt says
 * (chat/assistant/agent.ts).
 */
const previewOf = async (
  env: Env,
  app: AppId,
  revision: number,
  runs: boolean
): Promise<DraftCheck["preview"]> => {
  const { problems, logs, seen } = await appPreview(env, app).reports(
    revision,
    runs ? previewWaitMs : 0
  );
  return {
    testData: true,
    ...newestLogs(logs),
    seen,
    problems: problems.map(({ stack, ...problem }) =>
      stack === undefined
        ? problem
        : { ...problem, stack: stack.slice(0, maxReportedStack) }
    ),
  };
};

/**
 * The App's gate's verdict of its draft at `revision` (gate.ts,
 * `AppPreview.checked`), as a check reports it, with what the preview of
 * that revision ran into: a check fails while it has any problem. Builds
 * nothing here: the gate built the revision as it was written, and is
 * waited for while it builds; `page.build_slow` once its build outlasts
 * the build wait (apps/versions/builds.ts `buildWaitMs`), to check again in a
 * moment, never a check that fails with nothing to fix; `draft.conflict` once
 * the draft moved past `revision` before it built.
 */
export const checkedDraft = async (
  env: Env,
  app: AppId,
  revision: number,
  /** An explicit ask (`AppPreview.checked`): the agent's check, or publishing. */
  asked?: true
): Promise<DraftCheck> => {
  // One call, never again on its own: an object that reset or went under
  // the check (`brokeOnTheWay`) is the draft not checked now, in the
  // plain words of the packages it was building, and the next ask checks
  // it in the object as it is then.
  let gate: GateAnswer;
  try {
    gate = await appPreview(env, app).checked(revision, asked);
  } catch (error) {
    if (!brokeOnTheWay(error)) {
      throw error;
    }
    log.warn("draft.check_reset", { app, ...errorFields(error) });
    throw dependencyErrors.create("dependency.unchecked");
  }
  if (gate.outcome === "pending") {
    throw pageErrors.create("page.build_slow");
  }
  if (gate.outcome === "superseded") {
    throw draftErrors.create("draft.conflict");
  }
  const { pages, server, lint } = gate.builds;
  // The preview runs the draft's pages and server code: a lint finding
  // doesn't stop it, so the check still waits for what it runs into, and
  // the agent fixes both at once.
  const runs = [pages, server].every(buildPassed);
  const preview = await previewOf(env, app, revision, runs);
  return {
    // A warning (React's development warnings, say) shows, never fails.
    passed:
      gate.outcome === "passed" &&
      preview.problems.every(({ kind }) => kind === "warning"),
    pages: reported(pages),
    server: reported(server),
    lint: reported(lint),
    ...(gate.kitChanges === undefined ? {} : { kitChanges: gate.kitChanges }),
    preview,
  };
};
