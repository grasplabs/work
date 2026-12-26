import { writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

import { modelFilesOf, shippedModel } from "@grasp-os/embed/model-files";
import { devResetPath } from "@grasp-os/shared/dev-reset";

import { isCached } from "../scripts/model-files.ts";
import { seedConnections } from "./connections-seed.ts";
import { signInCast } from "./people.ts";
import { warmPlatform } from "./platform-warm-up.ts";
import { objectDatabases, origin } from "./stack.ts";

/**
 * How long the stack may take to warm the question embedder: its first
 * load copied the model's 99 MB token table in 8 to 10 s on a CI runner
 * (November 2026).
 */
const warmWithinMs = 120_000;

/** How often the embedders' databases are read while none has loaded the model. */
const readEveryMs = 250;

/**
 * Whether the embedder whose database is `file` has loaded its model, by
 * its own record (`loaded_model`, @grasp-os/embed's embedder.ts). A file
 * without the table (Miniflare's `metadata.sqlite`) hasn't.
 */
const modelLoadedIn = (file: string): boolean => {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const hasTable =
      database
        .prepare(
          "select 1 from sqlite_master where type = 'table' and name = 'loaded_model'"
        )
        .get() !== undefined;
    return (
      hasTable &&
      database.prepare("select 1 from loaded_model").get() !== undefined
    );
  } finally {
    database.close();
  }
};

/**
 * Whether the stack has the model's files: the stack's start puts them in
 * its bucket from this machine's cache, and only then
 * (scripts/local-model-files.ts).
 */
const stackHasModel = async (): Promise<boolean> => {
  const cached = await Promise.all(modelFilesOf(shippedModel).map(isCached));
  return cached.every(Boolean);
};

/**
 * Resolves once core has warmed the question embedder up, which its
 * clock does at its first alarm, a second after the stack's first request
 * arms it (apps/core/src/clock/clock.ts). With the model's files there, that
 * first load copies the model into the embedder's storage and holds the
 * stack's one workerd thread for seconds: core answers nothing meanwhile.
 * A sign-in's callback caught in it had its fetch of the IdP's keys time
 * out after the 5 s the SSO plugin gives it, and was refused as
 * `token_not_verified` (merge queue, November 2026). So the setup sends
 * the first request itself, here, and signs nobody in before an embedder
 * records the model loaded. Without the model's files nothing loads, and
 * there is nothing to wait for. Throws, with what it last met, when the
 * load takes longer than `warmWithinMs`.
 */
const stackWarm = async (): Promise<void> => {
  const deadline = AbortSignal.timeout(warmWithinMs);
  // Any request core routes arms the clock (apps/core/src/routes.ts).
  const first = await fetch(new URL("/health", origin), { signal: deadline });
  await first.body?.cancel();
  if (!first.ok) {
    throw new Error(`Core answered /health with ${first.status}`);
  }
  if (!(await stackHasModel())) {
    return;
  }
  let met = "no load of it recorded yet";
  while (!deadline.aborted) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- read until it has loaded
      const embedders = await objectDatabases("Embedder");
      if (embedders.some(modelLoadedIn)) {
        return;
      }
      met = "no load of it recorded yet";
    } catch (error) {
      // The state's folders before core first writes them, or a database
      // core holds at that moment: read again.
      met = String(error);
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- read until it has loaded
      await sleep(readEveryMs, undefined, { signal: deadline });
    } catch {
      // The deadline passed while waiting.
    }
  }
  throw new Error(
    `Core's question embedder did not load its model within ${warmWithinMs / 1000} s (last: ${met})`
  );
};

/**
 * Throws unless core runs the release's code (playwright.config.ts's
 * `--define 'import.meta.env.DEV:false'`, after `dev:start`'s `true`): a
 * local stack's own route is no route there, so it answers 404, where a
 * development build's would ask who is there (401).
 */
const releaseCode = async (): Promise<void> => {
  const response = await fetch(new URL(devResetPath, origin), {
    method: "POST",
  });
  await response.body?.cancel();
  if (response.status !== 404) {
    throw new Error(
      `Core answered ${devResetPath} with ${response.status}, not 404: the stack runs a development build, not the release's code`
    );
  }
};

/**
 * Where a failed setup keeps the stack's clocks as it found them, in
 * Playwright's output folder, which CI keeps with the traces.
 */
const clockAtFailure = path.join(
  import.meta.dirname,
  "../test-results/clock-at-setup-failure.json"
);

/**
 * Each task of core's and connect's clocks as its record stands now: how
 * often it ran, how its last run ended and how many of its runs in a row
 * failed, and for how long a run of it has been going. A Clock database without the table (Miniflare's
 * `metadata.sqlite`) has none; one that can't be read says why.
 */
const clockTasksNow = async (): Promise<Record<string, unknown>[]> => {
  const now = Date.now();
  const files = await Promise.all([
    objectDatabases("Clock"),
    objectDatabases("WorkflowClock"),
  ]);
  return files.flat().flatMap((file): Record<string, unknown>[] => {
    // Its Worker's, by the folder Miniflare keeps it in (`grasp-os-core-Clock`).
    const clock = path.basename(path.dirname(file));
    try {
      const database = new DatabaseSync(file, { readOnly: true });
      try {
        const hasTasks =
          database
            .prepare(
              "select 1 from sqlite_master where type = 'table' and name = 'clock_schedule'"
            )
            .get() !== undefined;
        if (!hasTasks) {
          return [];
        }
        return database
          .prepare(
            "select name, runs, outcome, failures, running_since from clock_schedule order by running_since desc, name"
          )
          .all()
          .map(({ name, runs, outcome, failures, running_since: since }) => ({
            clock,
            name,
            runs,
            outcome,
            failures,
            runningForMs: typeof since === "number" ? now - since : null,
          }));
      } finally {
        database.close();
      }
    } catch (error) {
      return [{ clock, unread: String(error) }];
    }
  });
};

/**
 * Keeps the clocks' tasks as they stand (`clockTasksNow`) beside the
 * traces, for a setup that failed: what the stack's one workerd thread
 * was running then. A sign-in in a run's setup was refused when its fetch of
 * the IdP's keys waited past 5 s on a core that answered nothing for
 * seconds, with nothing in its log saying why (December 2026). Costs a
 * passing run nothing; never hides the setup's own error.
 */
const keepClockAtFailure = async (): Promise<void> => {
  try {
    const tasks = await clockTasksNow();
    await writeFile(clockAtFailure, `${JSON.stringify(tasks, null, 2)}\n`);
    console.error(`The clocks' tasks as the setup failed: ${clockAtFailure}`);
  } catch (error) {
    console.error(`The clocks' tasks couldn't be kept: ${String(error)}`);
  }
};

/**
 * Waits for the stack to warm the question embedder up (`stackWarm`),
 * checks that it runs the release's code (`releaseCode`), then
 * signs in the configured admin, the warm-up's builder and the connections
 * scene, connects the stack's AI providers, writes the connections every
 * test finds, then loads the platform's code once (`warmPlatform`). Each
 * test file's other people are signed in as it starts (`fileCast`,
 * e2e/contexts.ts). The brain-meaning part skips the platform's warm-up.
 * Playwright runs it once the web server is up and before any test.
 */
const prepare = async (): Promise<void> => {
  await stackWarm();
  await releaseCode();
  const [first] = await signInCast();
  if (first === undefined) {
    throw new Error("Nobody is signed in for the first attempt");
  }
  await seedConnections(first, 0);
  // The brain-meaning part writes no App, so it needs the platform's code
  // never; its stack's model loads instead (playwright.config.ts).
  if (process.env.GRASP_E2E_PART === "brain-meaning") {
    return;
  }
  const builder = first.platformWarmUp?.builder;
  if (builder === undefined) {
    throw new Error("Nobody is signed in to warm the platform up");
  }
  await warmPlatform(builder);
};

/** `prepare`, keeping the clocks' tasks beside the traces if it fails. */
const setup = async (): Promise<void> => {
  try {
    await prepare();
  } catch (error) {
    await keepClockAtFailure();
    throw error;
  }
};

export default setup;
