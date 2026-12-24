---
title: Testing
description: Test server functions, permissions, live queries, and bound workflows against the real Grasp host before publishing.
sidebar:
  order: 6
---

Place your App's test suites in `tests/` as files named `*.test.ts`. Grasp executes every suite automatically whenever you publish a version and blocks publishing if any test fails, reporting each failing test name and reason.

Every test runs against the real Grasp function host on a fresh empty store that is discarded when the test finishes. Nothing in Grasp's core or database layer is mocked, and tests never reach external networks or outside systems.

Import `appTest` and `GraspError` from `@grasp-os/sdk/app/testing`. See the [Testing API reference](/reference/testing) for complete types.

## Write a test suite

Each test file default-exports `appTest(schema, tests)`, passing the App's generated `schema` from `../server/schema` and an object mapping test names to async test functions. Assert results using `expect` imported from `vitest`.

```ts tests/tasks.test.ts
import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";

import schema from "../server/schema";

export default appTest(schema, {
  "a task added is listed until it is done": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    const id = await ada.mutation(api.tasks.add, { title: "Call the bank" });
    const open = await ada.query(api.tasks.list, { done: false });
    expect(open).toMatchObject([{ _id: id, title: "Call the bank" }]);

    await ada.mutation(api.tasks.complete, { id });
    await expect(
      ada.query(api.tasks.list, { done: false })
    ).resolves.toStrictEqual([]);
  },
  "a task requires a non-empty title": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    await expect(
      ada.mutation(api.tasks.add, { title: " " })
    ).rejects.toMatchObject({ code: "contract.invalid_args" });
  },
});
```

Create test callers with `t.withIdentity({ name, role, teams })`. The `role` defaults to `"user"` (pass `"builder"` to act as an App builder), and `teams` defaults to `[]` (pass team IDs matching your table `team` row rules). Reusing the same `name` within a test refers to the same person, and redefining that person with a different role or team list fails the test.

Each identity calls your App's public functions through `api` (`identity.query`, `identity.mutation`, and `identity.action`) with full table access modes and row rules enforced. Failures reject with the same `GraspError` a Page receives, so match error codes with `rejects.toMatchObject({ code: "..." })`. Because tests bind no external permissions, any action call that touches a model, connector, or Brain permission rejects with `permission.unavailable`. Streaming actions cannot be called with `identity.action` (rejected both by TypeScript types and by the host with `function.mode_mismatch`).

`expect` is Vitest's assertion library (`toBe`, `toEqual`, `toMatchObject`, `resolves`, `rejects`, and standard matchers). Suites run inside Grasp's test sandbox rather than Vitest's CLI runner, so `test`, `describe`, and `vi` are not available. Tests in a suite run sequentially, each in its own isolated store.

## Seed and inspect tables directly

Use `t.run(async (ctx) => ...)` to read or write tables directly through `ctx.db` inside a single atomic transaction. `t.run` bypasses table access modes and row rules so tests can seed fixtures and inspect raw store state, while still enforcing schema validation. It commits when the callback returns and rolls back if the callback throws.

```ts tests/seeded.test.ts
import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";

import schema from "../server/schema";

export default appTest(schema, {
  "done tasks are excluded from the open list": async (t) => {
    await t.run(async (ctx) => {
      await ctx.db.insert("tasks", { title: "Filed", done: true });
    });
    const ada = t.withIdentity({ name: "Ada" });
    await expect(
      ada.query(api.tasks.list, { done: false })
    ).resolves.toStrictEqual([]);

    const all = await t.run(
      async (ctx) => await ctx.db.query("tasks").take(10)
    );
    expect(all).toHaveLength(1);
  },
});
```

Records inserted inside `t.run` belong to the test harness itself rather than any App user. Call `ada.run(async (ctx) => ...)` instead when you need seeded records owned by a specific identity (`_ownerId` set to Ada) to verify `owner`-scoped tables or row rules.

## Assert live query updates

Call `await identity.subscribe(ref, args)` to follow a public query. Grasp may combine several writes in one update. Pass a predicate to `live.next` to wait for the state you care about. Counting updates can miss the change or leave the test waiting for a snapshot that never arrives.

- `await live.next(predicate?)` resolves with the next pushed snapshot (or skips ahead until a snapshot satisfies `predicate`), bounded by the test's timeout.
- `await live.close()` releases the subscription early. Any subscription left open is closed automatically when the test finishes.

```ts tests/live.test.ts
import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";

import schema from "../server/schema";

export default appTest(schema, {
  "open task subscribers receive newly added tasks": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    const live = await ada.subscribe(api.tasks.list, { done: false });
    try {
      await expect(live.next()).resolves.toStrictEqual([]);

      const id = await ada.mutation(api.tasks.add, { title: "Send invoice" });
      const updated = await live.next((rows) => rows.length === 1);
      expect(updated).toMatchObject([{ _id: id, title: "Send invoice" }]);
    } finally {
      await live.close();
    }
  },
});
```

## Test bound workflow runs

An identity can start any workflow bound in `grasp.config.ts` with `await identity.start(workflows.<alias>, args, options)`, importing `workflows` from `@server/_generated/api`. Grasp executes the bound workflow's live version on the real workflow engine, isolated from organization data and cleaned up when the test ends.

Calls the workflow makes to this App's queries and mutations execute against the test's own store. Calls to external connections, the Brain, or actions reject with `permission.unavailable`.

Supply external fixtures and fault injection through `options`.

- `models` maps each model binding alias to its fixture response. No real model is ever called, and any unfixtured model request fails the run with `workflow.test_unfixtured`.
- `params` overrides workflow parameters. Any omitted parameter uses its declared default rather than your organization's live setting.
- `deciders` maps each decision binding alias to an array of test identities allowed to answer via `await identity.respond(run, task, { approved, value, run })` (pass `run` as a zero-based index when targeting a specific iteration of a decision inside a loop). Answering without permission, with invalid data, after closure, or for a missing decision rejects with `decision.forbidden`, `decision.invalid`, `decision.closed`, or `decision.not_found`.
- `restartAfterStep` terminates the run's execution right after the named model-calling task succeeds and journals its result, forcing the engine to replay from the journal. Only tasks that call a model accept this option, and naming any other task refuses the start.

Inspect run state, durability counts, and virtual time through `t.runs`, `t.effects`, and `t.clock`.

- `await t.runs.untilWaiting(run)` waits until the run pauses on a sleep, wait, or decision, or ends. Always call this before advancing the clock past a sleep because sleeps measure from the moment the run reaches them.
- `await t.clock.advance(ms)` moves virtual time forward by a non-negative integer number of milliseconds for all runs in the test so due sleeps, wait timeouts, and retries execute immediately.
- `await t.runs.untilTerminal(run)` waits for the run to finish and resolves to `{ status: "completed", result }`, `{ status: "failed", code, message }`, or `{ status: "cancelled" }`.
- `await t.effects.completedCount(run, task)` returns how many times the engine journaled completion for `task`.
- `await t.effects.modelRequestCount(run, task)` returns how many model requests the test harness actually answered for `task` (stays `1` when a step replays from its journal after a restart).

The example below binds a `review` workflow whose `assess` task calls a model aliased as `ai` and then sleeps for 24 hours before sending a reminder. See [Workflows](/guides/workflows) for workflow binding details.

```ts grasp.config.ts
import { binding, defineApp, v } from "@grasp-os/sdk/app";

export const bindings = {
  review: binding.workflow("review", {
    args: v.object({ task: v.id("tasks") }),
    returns: v.object({ approved: v.boolean() }),
  }),
};

export default defineApp({
  bindings: { workflows: [bindings.review] },
});
```

```ts tests/review.test.ts
import { appTest } from "@grasp-os/sdk/app/testing";
import { api, workflows } from "@server/_generated/api";
import { expect } from "vitest";

import schema from "../server/schema";

export default appTest(schema, {
  "a review survives a restart and asks the model once": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    const task = await ada.mutation(api.tasks.add, { title: "Call the bank" });
    const run = await ada.start(
      workflows.review,
      { task },
      { models: { ai: { approved: true } }, restartAfterStep: "assess" }
    );
    // Advance past the 24-hour reminder sleep, then wait for completion.
    await t.runs.untilWaiting(run);
    await t.clock.advance(24 * 60 * 60 * 1000);
    await expect(t.runs.untilTerminal(run)).resolves.toStrictEqual({
      status: "completed",
      result: { approved: true },
    });
    await expect(t.effects.completedCount(run, "assess")).resolves.toBe(1);
    await expect(t.effects.modelRequestCount(run, "assess")).resolves.toBe(1);
  },
  "a review waits a day before finishing": async (t) => {
    const ada = t.withIdentity({ name: "Ada" });
    const task = await ada.mutation(api.tasks.add, { title: "Call the bank" });
    const run = await ada.start(
      workflows.review,
      { task },
      { models: { ai: { approved: true } } }
    );
    await t.runs.untilWaiting(run);
    await t.clock.advance(24 * 60 * 60 * 1000);
    await expect(t.runs.untilTerminal(run)).resolves.toMatchObject({
      status: "completed",
    });
  },
});
```

## Limits

Grasp enforces hard bounds on test execution during publish.

| Limit                          | Maximum                                    |
| ------------------------------ | ------------------------------------------ |
| Duration per test              | 30 seconds                                 |
| Duration per suite             | 2 minutes                                  |
| Duration of all suites         | 10 minutes                                 |
| Workflow runs started per test | 10                                         |
| Identities created per test    | 20                                         |
| Tests per suite                | 100 (minimum 1, names 1 to 200 characters) |
| Suites per App                 | 20                                         |
