import { manifestText } from "@grasp-os/runtime/host";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { StoreId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { sweptBoth } from "../../clock/cleanup.ts";
import type { Swept } from "../../clock/cleanup.ts";
import {
  discardFixtureStore,
  openFixtureStore,
} from "../../data-stores/data-stores.ts";
import type { OpenStore } from "../../data-stores/data-stores.ts";
import type { SchemaIds } from "../../data-stores/schema-changes.ts";
import { appTestFixtures } from "../../db/core/schema.ts";
import { sweepFixtureRuns } from "../../workflows/fixture-runs.ts";
import type { Release } from "./releases.ts";

// The stores an App's tests run on, each made for one test
// (test-host.ts). Threat model, and how it is closed:
//
// - A test run dies half-way and leaves its stores: each is recorded
//   (`app_test_fixtures`) before its object is first touched, and the row
//   goes only once the object is discarded, so the clock's daily cleanup
//   discards what a run left (`sweepTestFixtures`).

/**
 * How long ago a fixture store must have been recorded for the sweep to
 * discard it: well past the longest a version's test run may take
 * (test-limits.ts, `defaultLimits.runMs`), so the sweep never discards the
 * store of a test still running. Raise it with the run's limit.
 */
const fixtureLeftAfterMs = 60 * 60_000;

/** Most leftover fixture stores one sweep discards. */
const sweepPage = 50;

/**
 * Creates fixture store `id` for a test of `release`: recorded first, so
 * the sweep finds it whatever happens next, then its tables defined with
 * the release's schema, for the release, as a seal defines them.
 */
export const createFixtureStore = async (
  env: Env,
  release: Release,
  ids: SchemaIds
): Promise<OpenStore> => {
  // A release's resource ID is the App it was sealed for.
  const app = appIdSchema.parse(release.manifest.resourceId);
  const id = storeIdSchema.parse(crypto.randomUUID());
  await drizzle(env.DB).insert(appTestFixtures).values({
    storeId: id,
    appId: app,
    version: release.manifest.resourceVersion,
    createdAt: new Date(),
  });
  const store = openFixtureStore(env, id);
  await store.applySchema({
    manifest: manifestText(release.app.schema),
    ids,
    actor: { type: "app", appId: app, part: "server" },
  });
  return store;
};

/**
 * Discards fixture store `id`, then forgets it: whether it went. Failing,
 * it is left recorded, for the sweep.
 */
export const discardFixture = async (
  env: Env,
  id: StoreId
): Promise<boolean> => {
  try {
    await discardFixtureStore(env, id);
    await drizzle(env.DB)
      .delete(appTestFixtures)
      .where(eq(appTestFixtures.storeId, id));
    return true;
  } catch (error) {
    log.error("app_tests.discard_failed", { store: id, ...errorFields(error) });
    return false;
  }
};

/**
 * Discards the fixture stores test runs left: recorded longer ago than
 * any run takes, at most a page at a time. From the clock's daily
 * cleanup.
 */
export const sweepTestFixtures = async (
  env: Env,
  now: Date
): Promise<Swept> => {
  // The runs dead tests left first, past their tests' deadlines: nothing of
  // them runs on against a store discarded below, nor waits behind it.
  const runs = await sweepFixtureRuns(env, now);
  const left = await drizzle(env.DB)
    .select({ storeId: appTestFixtures.storeId })
    .from(appTestFixtures)
    .where(
      lt(
        appTestFixtures.createdAt,
        new Date(now.getTime() - fixtureLeftAfterMs)
      )
    )
    .limit(sweepPage)
    .all();
  let discarded = 0;
  for (const { storeId } of left) {
    // One at a time: each is a store object's whole storage.
    // oxlint-disable-next-line no-await-in-loop -- see above
    if (await discardFixture(env, storeIdSchema.parse(storeId))) {
      discarded += 1;
    }
  }
  return sweptBoth(runs, {
    done: discarded,
    full: left.length === sweepPage,
  });
};
