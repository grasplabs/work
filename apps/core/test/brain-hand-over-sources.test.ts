import {
  brainOf,
  personalBrainOf,
  recallBudgetMax,
  sourceIdMaxLength,
} from "@grasp-os/brain/contract";
import { auditOutboxTakeMax, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { permissionIdSchema } from "@grasp-os/shared/ids";
import { redact } from "@grasp-os/shared/redact";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  auditedBatch,
  coreOutbox,
  drainLogged,
  drainMaxBatches,
  outboxedEvent,
} from "../src/audit/outbox.ts";
import {
  handOverNotes,
  loneNotesPerDrain,
} from "../src/brain/handover-notes.ts";
import {
  erasePerson,
  eraseSource,
  queueHandOvers,
  readSourceVersionAs,
  recallAs,
  workBrain,
} from "../src/brain/index.ts";
import type {
  Handed,
  HandOverOutcome,
  Producers,
  SourceRef,
} from "../src/brain/index.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import {
  brainHandOvers,
  personErasures,
  runBrainVersions,
} from "../src/db/core/schema.ts";
import { statementsWithin } from "../src/db/d1.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { countedWork } from "../src/workflows/clock-batch.ts";
import { shareWorkflowResource } from "../src/workflows/members.ts";
import { brainDefaultId } from "../src/workflows/resource-authority.ts";
import { sweepWorkflowStartDetails } from "../src/workflows/retention.ts";
import {
  markOutsideData,
  recordRunVersions,
} from "../src/workflows/run-evidence.ts";
import { allEvents, loggedEvents } from "./audit-events.ts";
import { textOf } from "./brain-surfaces/probe.ts";
import { sourcesAs } from "./brain-surfaces/sources.ts";
import { parkedWithKeys } from "./brain-worked.ts";
import { refusingNotes } from "./refused-notes.ts";
import { storedGrant } from "./stored-grants.ts";
import { connectionOwnerOutage } from "./test-env.ts";
import { idleStep } from "./workflow-publishing.ts";
import {
  builder,
  definitionOf,
  ended,
  published,
  start,
} from "./workflow-resource-runs-harness.ts";

// What core hands over to the new Brain through its work queue (GRA-1727),
// through its real boundaries: a workflow run that ended, noted from its
// audit event as core's outbox drains, relayed to the Brain's work queue
// and handed over by a tick, as core's clock does. From the threat model
// on the issue, each way it can fail:
//
// - Readers wider than the producer's: a run's result recalled by anyone
//   but the person it acted for.
// - Duplicates: the same run handed over twice is two versions.
// - Content in the audit log.
// - What was erased, or is gone, added after all: a key erased while its
//   hand-over ran; a person erased between core's read and the add, with
//   the erasure the hand-over then owes failing once; a run past its
//   retention.
// - A hand-over lost: an intent noted again while the relay ran, an id
//   the Brain can't key, a noting that fails.
// - A note that keeps failing holding up the log: one event's, more
//   held than a batch, every note refused, two drains at once (GRA-1875).
// - A noted hand-over that ends in no outcome, or in two: a run gone or
//   past its retention records nothing; an attempt whose
//   answer was lost, or that failed after its outcome, records it again;
//   one that failed between its add and its outcome records none.
//   (An answer without readers
//   can't come from a run: the person it acted for is a required,
//   unchangeable reference. Core checks every answer's readers all the
//   same, brain/handovers.ts `handOver`.)

/** A word nothing else holds. */
const word = (): string => `w${crypto.randomUUID().replaceAll("-", "")}`;

/** The queue's clock across this file: only forward, as core's clock goes. */
const clock = { at: Date.now() };

/** A tick's time, `aheadMs` past the last one's (and never before now). */
const later = (aheadMs = 0): Date => {
  clock.at = Math.max(clock.at, Date.now()) + aheadMs;
  return new Date(clock.at);
};

/** One tick of the Brain with core's producers, as core's clock ticks it. */
const tick = async (into: Env, at: Date): Promise<void> => {
  await workBrain(into, at, producersOf(into));
};

/** Hands over what changed, as core's clock does: drain, relay, a tick. */
const handOverNow = async (): Promise<void> => {
  await drainAuditOutboxes(env);
  await relayHandOvers(env);
  await tick(env, later());
};

/** The sources `personId` recalls for `question`, each with its version. */
const recalled = async (
  personId: string,
  question: string
): Promise<{ source: SourceRef; version: number }[]> => {
  const { items } = await recallAs(env, personId, {
    question,
    budget: { tokens: recallBudgetMax },
    personal: true,
  });
  return items.map(({ source, version }) => ({ source, version }));
};

/** Whether each of `people` recalls `question`, in order. */
const whoRecalls = async (
  people: readonly { userId: string }[],
  question: string
): Promise<boolean[]> =>
  await Promise.all(
    people.map(async ({ userId }) => {
      const found = await recalled(userId, question);
      return found.length > 0;
    })
  );

/** The hand-over events recorded for source `id`, in order. */
const outcomesFor = async (id: string): Promise<string[]> => {
  const logged = await allEvents();
  return logged
    .filter(
      ({ action, target }) =>
        action.startsWith("brain.source.") && target?.id === id
    )
    .map(({ action }) => action);
};

/** How the hand-over of source `id` ended in the log: each outcome, with its reason. */
const endingsFor = async (id: string): Promise<string[]> => {
  const logged = await allEvents();
  return logged
    .filter(
      ({ action, target }) =>
        action.startsWith("brain.source.") &&
        action !== "brain.source.handover_started" &&
        target?.id === id
    )
    .map(({ action, detail }) =>
      typeof detail?.reason === "string" ? `${action}:${detail.reason}` : action
    );
};

/**
 * Core's producers, each source's outcome written and then answered as a
 * failure, once for each source: an answer lost on its way back to the
 * Brain's queue, which tries that item again. `lost` names the sources
 * whose answer was lost, by id.
 */
const answerLostOnce = (
  into: Env
): { producers: Producers; lost: ReadonlySet<string> } => {
  const core = producersOf(into);
  const lost = new Set<string>();
  return {
    lost,
    producers: {
      attempt: async (sources) => {
        const page = await core.attempt(sources);
        return {
          ...page,
          ended: async (ends) => {
            await page.ended(ends);
            const answered = ends.flatMap(({ at }) => sources[at]?.id ?? []);
            if (answered.some((id) => !lost.has(id))) {
              for (const id of answered) {
                lost.add(id);
              }
              throw new Error("The answer was lost");
            }
          },
        };
      },
    },
  };
};

/**
 * Core's producers, running `between` once, when the attempt at source
 * `id` has read its noted hand-over and its source and before it goes on:
 * another writer that gets there between the attempt's read and its write.
 */
const betweenReadAndWrite = (
  into: Env,
  id: string,
  between: () => Promise<void>
): Producers => {
  const core = producersOf(into);
  let ran = false;
  return {
    attempt: async (sources) => {
      const page = await core.attempt(sources);
      if (sources.some((source) => source.id === id) && !ran) {
        ran = true;
        await between();
      }
      return page;
    },
  };
};

/**
 * `real`, running `steps` in turn, each just before the next batch after
 * a statement matching `query` was prepared: one throwing fails that
 * batch.
 */
const inTurn = (
  real: D1Database,
  query: RegExp,
  steps: readonly (() => Promise<void>)[]
): D1Database => {
  const left = [...steps];
  let matched = false;
  return {
    prepare: (sql) => {
      matched ||= query.test(sql);
      return real.prepare(sql);
    },
    batch: async <T>(statements: D1PreparedStatement[]) => {
      if (matched) {
        matched = false;
        await left.shift()?.();
      }
      return await real.batch<T>(statements);
    },
    exec: async (sql) => await real.exec(sql),
    // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
    dump: async () => await real.dump(),
    withSession: (constraint) => real.withSession(constraint),
  };
};

/** The Brain's store, as core reaches it. */
const store = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** Whether hand-overs wait on the queue, and whether `source`'s is parked. */
const queuedFor = async (
  source: SourceRef
): Promise<{ waiting: boolean; parked: boolean }> => {
  const overview = await store().workOverview();
  const { waiting } = overview;
  const parked = await parkedWithKeys(overview);
  return {
    waiting: waiting.some(
      ({ kind, count }) => kind === "source.handover" && count > 0
    ),
    parked: parked.some(
      ({ kind, key }) =>
        kind === "source.handover" && key === `${source.producer}:${source.id}`
    ),
  };
};

/** A write to core's audit outbox: a hand-over's first is its `handover_started`. */
const auditWrite = /^insert into "audit_outbox"/iu;

/**
 * `real`, running `first` once just before the first batch after a
 * statement matching `query` was prepared: another writer that gets there
 * first, or (when `first` throws) the database failing that batch.
 */
const racing = (
  real: D1Database,
  query: RegExp,
  first: () => Promise<void>
): D1Database => {
  let matched = false;
  let raced = false;
  return {
    prepare: (sql) => {
      matched ||= query.test(sql);
      return real.prepare(sql);
    },
    batch: async <T>(statements: D1PreparedStatement[]) => {
      if (matched && !raced) {
        raced = true;
        await first();
      }
      return await real.batch<T>(statements);
    },
    exec: async (sql) => await real.exec(sql),
    // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
    dump: async () => await real.dump(),
    withSession: (constraint) => real.withSession(constraint),
  };
};

/**
 * Notes a hand-over of run `id`, as its end's event would: built here, not
 * checked, so an id no event could name is noted too.
 */
const noteRun = async (id: string): Promise<void> => {
  const held = await handOverNotes(env, loneNotesPerDrain).required([
    {
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      source: "core",
      actor: { type: "system" },
      action: "workflow.run.completed",
      target: { type: "workflow_run", id },
      provenance: [],
      detail: {},
    },
  ]);
  expect(held.ids, "the note was refused").toStrictEqual([]);
};

/** A run of a new workflow `by` publishes that ended, returning `text`: its id. */
const endedRun = async (
  by: Awaited<ReturnType<typeof builder>>,
  text: string
): Promise<string> => {
  const workflow = await published(
    by,
    definitionOf([idleStep], { value: { status: text } })
  );
  const { runId } = await start(by, workflow.id);
  await ended(by, workflow.id, runId);
  return runId ?? "";
};

/** `count` runs of one new workflow `by` publishes, each ended: their ids. */
const endedRuns = async (
  by: Awaited<ReturnType<typeof builder>>,
  count: number
): Promise<string[]> => {
  const workflow = await published(
    by,
    definitionOf([idleStep], { value: { status: word() } })
  );
  const ids: string[] = [];
  for (let at = 0; at < count; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after the other
    const { runId } = await start(by, workflow.id);
    // oxlint-disable-next-line no-await-in-loop -- one run after the other
    await ended(by, workflow.id, runId);
    ids.push(runId ?? "");
  }
  return ids;
};

/** Puts the noted hand-overs on the Brain's queue, as the clock does. */
const relayNow = async (): Promise<void> => {
  await drainAuditOutboxes(env);
  await relayHandOvers(env);
};

/** `target`'s `property`, a method called on `target` itself. */
const forwarded = (target: object, property: string | symbol): unknown => {
  const value: unknown = Reflect.get(target, property);
  if (typeof value !== "function") {
    return value;
  }
  return (...args: unknown[]): unknown => {
    const result: unknown = Reflect.apply(value, target, args);
    return result;
  };
};

/**
 * The Brain's store binding `real`, whose first call of `method` fails as
 * the store out of reach for a moment.
 */
const failsOnce = (
  real: Env["BRAIN_STORE"],
  method: "addMemories" | "addSource" | "eraseSource"
): Env["BRAIN_STORE"] => {
  let failed = false;
  const stubOf = (stub: object): object =>
    new Proxy(stub, {
      get: (target, property) => {
        if (property === method && !failed) {
          return async () => {
            failed = true;
            await Promise.resolve();
            throw new Error("The Brain is out of reach");
          };
        }
        return forwarded(target, property);
      },
    });
  const namespaceOf = (namespace: Env["BRAIN_STORE"]): Env["BRAIN_STORE"] =>
    new Proxy(namespace, {
      get: (target, property) => {
        if (property === "jurisdiction") {
          return (jurisdiction: DurableObjectJurisdiction) =>
            namespaceOf(target.jurisdiction(jurisdiction));
        }
        if (property === "getByName") {
          return (name: string) => stubOf(target.getByName(name));
        }
        return forwarded(target, property);
      },
    });
  return namespaceOf(real);
};

/** What each store has of `source`'s key: the shared one, and `personId`'s own. */
const keyStatesOf = async (source: SourceRef, personId: string) => {
  const key = `${source.producer}:${source.id}`;
  const namespace = inJurisdiction(env, env.BRAIN_STORE);
  return {
    shared: await brainOf(namespace).keyState(key),
    own: await personalBrainOf(namespace, personId).keyState(key),
  };
};

/**
 * Core's record that `personId`'s erasure began, as the person-erasure
 * area writes it before it asks the Brain to erase them.
 */
const erasureRecorded = async (personId: string): Promise<void> => {
  await drizzle(env.DB).insert(personErasures).values({
    userId: personId,
    name: "Erased",
    emailHash: null,
    emailKeyVersion: 1,
    requestedBy: personId,
    requestedAt: new Date(),
  });
};

/** The hand-overs noted and not yet ended, among `ids`, and those not yet relayed. */
const openAmong = async (
  ids: readonly string[]
): Promise<{ open: string[]; unrelayed: string[] }> => {
  // One bound value, however many: D1 binds 100 a statement.
  const { results: rows } = await env.DB.prepare(
    "SELECT source_id AS sourceId, relayed_at AS relayedAt FROM brain_hand_overs WHERE source_id IN (SELECT value FROM json_each(?))"
  )
    .bind(JSON.stringify(ids))
    .all<{ sourceId: string; relayedAt: number | null }>();
  return {
    open: rows.map(({ sourceId }) => sourceId).toSorted(),
    unrelayed: rows
      .filter(({ relayedAt }) => relayedAt === null)
      .map(({ sourceId }) => sourceId)
      .toSorted(),
  };
};

/** A person signing in, as core's outbox keeps it. */
const signIn = (): AuditEvent =>
  createAuditEvent(
    {
      actor: { type: "person", userId: crypto.randomUUID() },
      action: "member.signed_in_from_directory",
    },
    "core"
  );

/** A permission granted, as core's outbox keeps it. */
const permissionGranted = (): AuditEvent =>
  createAuditEvent(
    {
      actor: { type: "person", userId: crypto.randomUUID() },
      action: "permission.granted",
      target: { type: "app", id: crypto.randomUUID() },
    },
    "core"
  );

/** A run's end, as core's outbox keeps it, for run `id`. */
const runEnd = (id: string): AuditEvent =>
  createAuditEvent(
    {
      actor: { type: "system" },
      action: "workflow.run.completed",
      target: { type: "workflow_run", id },
    },
    "core"
  );

/** Stores `events` in core's outbox, one after another, as changes do. */
const outboxed = async (...events: AuditEvent[]): Promise<string[]> => {
  const db = drizzle(env.DB);
  for (const event of events) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, in order
    await outboxedEvent(db, event);
  }
  return events.map(({ id }) => id);
};

/** Those of `ids` still in core's outbox, in the order they were stored. */
const waitingOf = async (ids: readonly string[]): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT id FROM audit_outbox WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid"
  )
    .bind(JSON.stringify(ids))
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

/**
 * How the log holds `ids`, read without draining: each one's count, and
 * whether those it holds are in the order of `ids`.
 */
const loggedOf = async (
  ids: readonly string[]
): Promise<{ counts: number[]; inOrder: boolean }> => {
  const events = await loggedEvents();
  const logged = events.map(({ id }) => id);
  const positions = ids.map((id) => logged.indexOf(id));
  const present = positions.filter((at) => at !== -1);
  return {
    counts: ids.map((id) => logged.filter((each) => each === id).length),
    inOrder: present.every(
      (at, index) => index === 0 || at > (present[index - 1] ?? at)
    ),
  };
};

describe("what core hands over to the new Brain", () => {
  it("hands a run's result over once it ended, for the person it acted for alone", async () => {
    const [owner, actedFor, admin, outsider] = await Promise.all([
      builder(),
      builder("user"),
      builder("admin"),
      builder("user"),
    ]);
    const secret = word();
    const workflow = await published(
      owner,
      definitionOf([idleStep], { value: { status: secret } })
    );
    await shareWorkflowResource(env, owner, workflow.id, {
      type: "person",
      id: actedFor.userId,
      role: "user",
    });
    const { runId } = await start(actedFor, workflow.id);
    const run = await ended(actedFor, workflow.id, runId);

    await handOverNow();
    const mine = sourcesAs(actedFor.userId);
    const { id } = run;
    const available = { version: 1, saved: false };
    await expect(mine.runBookmark(id)).resolves.toStrictEqual(available);
    // Handed over again, as a repeat would. The file is already there,
    // but even this transfer must finish before saving.
    await noteRun(id);
    await expect(mine.runBookmark(id, true)).resolves.toBeNull();
    await handOverNow();
    const saved = { version: 1, saved: true };
    const other = sourcesAs(admin.userId);
    expect({
      save: await mine.runBookmark(id, true),
      repeat: await mine.runBookmark(id, true),
      adminSave: await other.runBookmark(id, true),
      adminRemove: await other.runBookmark(id, false),
      adminList: await other.list(null, true),
      mine: await mine.runBookmark(id),
      listed: await mine.list(null, true),
      search: await mine.search(secret),
    }).toMatchObject({
      save: saved,
      repeat: saved,
      adminSave: null,
      adminRemove: null,
      adminList: { sources: [] },
      mine: saved,
      listed: {
        sources: [
          {
            source: { producer: "run", id },
            personal: true,
            version: 1,
            versions: 1,
          },
        ],
      },
      search: {
        memories: [],
        items: [{ source: { producer: "run", id }, version: 1 }],
      },
    });
    expect({
      unsave: await mine.runBookmark(id, false),
      listed: await mine.list(null, true),
      history: await mine.versions({ producer: "run", id }),
    }).toMatchObject({
      unsave: available,
      listed: { sources: [] },
      history: { versions: [{ version: 1 }] },
    });

    expect({
      status: run.status,
      actedFor: await recalled(actedFor.userId, secret),
      others: await whoRecalls([owner, admin, outsider], secret),
    }).toStrictEqual({
      status: "completed",
      actedFor: [{ source: { producer: "run", id: runId }, version: 1 }],
      others: [false, false, false],
    });
  });

  it("records each hand-over before its text leaves core and once it ended, by ids alone, and why a run that isn't there was not handed over", async () => {
    const runner = await builder();
    const secret = word();
    const runId = await endedRun(runner, secret);
    const missing = crypto.randomUUID();
    await noteRun(missing);

    await handOverNow();
    const logged = await allEvents();
    const events = logged.filter(({ action }) =>
      action.startsWith("brain.source.")
    );
    const about = (id: string) =>
      events
        .filter(({ target }) => target?.id === id)
        .map(({ action, actor, target, detail }) => ({
          action,
          actor,
          target,
          detail,
        }));

    expect({
      handed: about(runId),
      missing: about(missing),
      content: textOf(events).includes(secret),
    }).toStrictEqual({
      handed: [
        {
          action: "brain.source.handover_started",
          actor: { type: "system" },
          target: { type: "workflow_run", id: runId },
          detail: { producer: "run" },
        },
        {
          action: "brain.source.handed_over",
          actor: { type: "system" },
          target: { type: "workflow_run", id: runId },
          detail: { producer: "run", version: 1 },
        },
      ],
      missing: [
        {
          action: "brain.source.handover_skipped",
          actor: { type: "system" },
          target: { type: "workflow_run", id: missing },
          detail: { producer: "run", reason: "deleted" },
        },
      ],
      content: false,
    });
  });

  it("keeps a run's result without the credentials an outside system's answer carried, while the run itself shows what it returned", async () => {
    const runner = await builder();
    const [marker, password, token, signature, plain] = [
      word(),
      word(),
      word(),
      word(),
      word(),
    ];
    // What a run copies from an answer it read: a credential written in
    // its text, one as a member of a record on one line, and a signed
    // link, beside what carries none.
    const returned = {
      status: `${marker} signed in with password: ${password} and done`,
      record: { name: marker, token },
      link: `https://files.example/report.pdf?sig=${signature}&name=${marker}`,
    };
    const workflow = await published(
      runner,
      definitionOf([idleStep], {
        output: {
          status: { kind: "string" },
          record: {
            kind: "object",
            fields: { name: { kind: "string" }, token: { kind: "string" } },
          },
          link: { kind: "string" },
        },
        value: returned,
      })
    );
    const { runId } = await start(runner, workflow.id);
    const run = await ended(runner, workflow.id, runId);
    const clean = await endedRun(runner, plain);
    // A mark arriving after a run ended leaves it as it ended. Its clean
    // result still reaches the Brain.
    await markOutsideData(env, clean);
    await handOverNow();
    const keptOf = async (id: string | null) =>
      await readSourceVersionAs(env, runner.userId, {
        source: { producer: "run", id: id ?? "" },
        version: 1,
      });
    const [kept, keptClean] = await Promise.all([keptOf(runId), keptOf(clean)]);
    // What was kept before redaction: the result as the run's read gives it.
    const asReturned = `Workflow run completed.\n\n${JSON.stringify(run.result)}`;
    const found = await Promise.all(
      [marker, password, token, signature].map(async (question) => {
        const items = await recalled(runner.userId, question);
        return items.map(({ source }) => source.id);
      })
    );

    expect({
      shown: run.result,
      kept: kept?.text,
      found,
      clean: keptClean?.text,
    }).toStrictEqual({
      shown: returned,
      kept: redact(asReturned),
      found: [[runId], [], [], []],
      clean: `Workflow run completed.\n\n${JSON.stringify({ status: plain })}`,
    });
    // `redact` as it stands removes each: the kept text holds none of them.
    expect(
      [password, token, signature].filter((secret) =>
        (kept?.text ?? "").includes(secret)
      )
    ).toStrictEqual([]);
  });
});

/** What core logs of hand-overs failing while `run` runs. */
const failuresLogged = async (run: () => Promise<unknown>) => {
  const warned = vi.spyOn(console, "warn").mockReturnValue();
  try {
    await run();
    return warned.mock.calls
      .map(([fields]: unknown[]) => fields)
      .filter(
        (fields) =>
          typeof fields === "object" &&
          fields !== null &&
          Reflect.get(fields, "event") === "brain.hand_over.failed"
      );
  } finally {
    warned.mockRestore();
  }
};

/** Core's producers, each of whose sources is as `handed` says. */
const handing = (handed: () => Promise<Handed>): Producers => ({
  attempt: async (sources) => ({
    handed: await Promise.allSettled(sources.map(handed)),
    started: async (at) => await Promise.resolve(at.map(() => true)),
    ended: async () => {
      await Promise.resolve();
    },
  }),
});

/** What core logs of a run's hand-over failing at `step`. */
const failedAt = (step: string) => ({
  event: "brain.hand_over.failed",
  step,
  producer: "run",
  errorName: "Error",
});

/** What core logs of handing over `into`, a try after the last one's wait. */
const loggedOver = async (into: Env, producers: Producers) =>
  await failuresLogged(async () => {
    await workBrain(into, later(60 * 60_000), producers);
  });

/** Core's env whose Brain store fails its first `method`. */
const failingOnce = (method: Parameters<typeof failsOnce>[1]): Env => ({
  ...env,
  BRAIN_STORE: failsOnce(env.BRAIN_STORE, method),
});

describe("how a hand-over fails closed", () => {
  it("logs the step that failed and its producer, never the source or the error's words", async () => {
    const key = `run:${word()}`;
    // Read by no one, so no other test finds it.
    const source: Handed = {
      kind: "source",
      change: word(),
      text: `The plan ${word()}`,
      whenTooLarge: "The plan",
      readers: { kind: "none" },
      filed: { entities: [], memories: [] },
    };
    const breaks = async (): Promise<never> => {
      await Promise.resolve();
      throw new Error(`Failed on ${source.text}`);
    };
    const given = async () => await Promise.resolve(source);
    await store().handOver({
      items: [{ source: key, priority: "conversation" }],
    });

    // One item, failing a step further at each try.
    const page = await loggedOver(env, { attempt: breaks });
    const read = await loggedOver(env, handing(breaks));
    const add = await loggedOver(failingOnce("addSource"), handing(given));
    const file = await loggedOver(failingOnce("addMemories"), handing(given));
    const done = await loggedOver(env, handing(given));

    expect({ page, read, add, file, done }).toStrictEqual({
      page: [
        { event: "brain.hand_over.failed", step: "page", errorName: "Error" },
      ],
      read: [failedAt("read")],
      add: [failedAt("add")],
      file: [failedAt("file")],
      done: [],
    });
  });

  it("keeps unrelated run results when connection ownership cannot be checked", async () => {
    const runner = await builder();
    const workflow = await published(
      runner,
      definitionOf([idleStep], { value: { status: word() } })
    );
    const { runId } = await start(runner, workflow.id);
    await ended(runner, workflow.id, runId);
    await storedGrant(
      { type: "workflow", id: workflow.id },
      { type: "connection", id: crypto.randomUUID() },
      ["mail.search"],
      "MAIL"
    );
    const plain = word();
    const clean = await endedRun(runner, plain);
    await relayNow();
    await tick(connectionOwnerOutage(), later());
    const kept = async (id: string) => {
      const version = await readSourceVersionAs(env, runner.userId, {
        source: { producer: "run", id },
        version: 1,
      });
      return version?.text;
    };
    // Handed over as its status alone, and served to no one while the
    // workflow's sources can't be read (brain/run-access.ts): connect
    // knows no such connection.
    await expect(endingsFor(runId ?? "")).resolves.toStrictEqual([
      "brain.source.handed_over",
    ]);
    await expect(kept(runId ?? "")).resolves.toBeUndefined();
    await expect(kept(clean)).resolves.toContain(plain);
  });

  it("adds nothing of a run whose key was erased while its hand-over read it, and refuses every later hand-over of it for good, audited and never tried again", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    const source: SourceRef = { producer: "run", id };
    await relayNow();
    // The run's erasure lands once the hand-over has read its result (its
    // first audit event), before its add.
    await tick(
      {
        ...env,
        DB: racing(env.DB, auditWrite, async () => {
          // A run's readers: the person it ran for, as its producer names.
          await eraseSource(env, {
            source,
            readers: { kind: "owner", personId: runner.userId },
            reason: "retention",
          });
        }),
      },
      later()
    );
    const afterErasure = await outcomesFor(id);
    // Noted again, as a repeat would; then ticks past any backoff.
    await noteRun(id);
    await relayHandOvers(env);
    await tick(env, later());
    await tick(env, later(20 * 60_000));

    expect({
      afterErasure,
      after: await outcomesFor(id),
      version: await readSourceVersionAs(env, runner.userId, {
        source,
        version: 1,
      }),
      recalled: await recalled(runner.userId, said),
      queued: await queuedFor(source),
    }).toStrictEqual({
      afterErasure: [
        "brain.source.handover_started",
        "brain.source.handover_refused",
      ],
      after: [
        "brain.source.handover_started",
        "brain.source.handover_refused",
        "brain.source.handover_started",
        "brain.source.handover_refused",
      ],
      version: null,
      recalled: [],
      queued: { waiting: false, parked: false },
    });
  });

  it("erases a person's own source whose add landed after their erasure began, its key closed in both stores, refused once and run once", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    const source: SourceRef = { producer: "run", id };
    await relayNow();
    // Core's record of the person's erasure lands once the hand-over has
    // read their run, before its add: the add lands in their own store,
    // whose erasure by the Brain comes after.
    await tick(
      {
        ...env,
        DB: racing(env.DB, auditWrite, async () => {
          await erasureRecorded(runner.userId);
        }),
      },
      later()
    );
    const closed = await keyStatesOf(source, runner.userId);
    await tick(env, later(2 * 60_000));
    const outcomes = await outcomesFor(id);
    await Promise.allSettled([
      erasePerson(env, { personId: runner.userId, reason: "person_erased" }),
    ]);

    expect({
      closed,
      outcomes,
      queued: await queuedFor(source),
    }).toStrictEqual({
      closed: { shared: "erased", own: "erased" },
      // Refused once, as erased, and never run again.
      outcomes: [
        "brain.source.handover_started",
        "brain.source.handover_refused",
      ],
      queued: { waiting: false, parked: false },
    });
  });

  it("erases a person's own source whose add landed after their erasure began, also when closing its key failed once", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    const source: SourceRef = { producer: "run", id };
    await relayNow();
    // As above; the close of its key fails once, so the item is tried
    // again and closes it then, its refusal recorded once.
    const logged = await failuresLogged(async () => {
      await tick(
        {
          ...env,
          DB: racing(env.DB, auditWrite, async () => {
            await erasureRecorded(runner.userId);
          }),
          BRAIN_STORE: failsOnce(env.BRAIN_STORE, "eraseSource"),
        },
        later()
      );
    });
    const afterFailure = {
      logged,
      outcomes: await outcomesFor(id),
      landed: await readSourceVersionAs(env, runner.userId, {
        source,
        version: 1,
      }),
    };
    // Past the failed attempt's backoff.
    await tick(env, later(2 * 60_000));

    expect({
      afterFailure: {
        logged: afterFailure.logged,
        outcomes: afterFailure.outcomes,
        landed: afterFailure.landed?.text.includes(said),
      },
      after: await outcomesFor(id),
      closed: await keyStatesOf(source, runner.userId),
      queued: await queuedFor(source),
    }).toStrictEqual({
      afterFailure: {
        logged: [
          {
            event: "brain.hand_over.failed",
            step: "close",
            producer: "run",
            errorName: "Error",
          },
        ],
        outcomes: [
          "brain.source.handover_started",
          "brain.source.handover_refused",
        ],
        landed: true,
      },
      after: ["brain.source.handover_started", "brain.source.handover_refused"],
      closed: { shared: "erased", own: "erased" },
      queued: { waiting: false, parked: false },
    });
  });

  it("records the refusal of a hand-over their own store refused as its person was erased, also when that record failed once", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    const source: SourceRef = { producer: "run", id };
    await relayNow();
    // The person's erasure begins once the hand-over has read their run
    // (its first audit write), before its add: core's record, then the
    // Brain's, which erases their own store whole, so the add is refused
    // there; the next audit write, the refusal's, fails once.
    await tick(
      {
        ...env,
        DB: inTurn(env.DB, auditWrite, [
          async () => {
            await drizzle(env.DB).insert(personErasures).values({
              userId: runner.userId,
              name: "Erased",
              emailHash: null,
              emailKeyVersion: 1,
              requestedBy: runner.userId,
              requestedAt: new Date(),
            });
            await erasePerson(env, {
              personId: runner.userId,
              reason: "person_erased",
            });
          },
          async () => {
            await Promise.resolve();
            throw new Error("D1 is out of reach");
          },
        ]),
      },
      later()
    );
    const afterFailure = await outcomesFor(id);
    // Past the failed attempt's backoff.
    await tick(env, later(2 * 60_000));

    expect({
      afterFailure,
      after: await outcomesFor(id),
      version: await readSourceVersionAs(env, runner.userId, {
        source,
        version: 1,
      }),
      queued: await queuedFor(source),
    }).toStrictEqual({
      afterFailure: ["brain.source.handover_started"],
      after: ["brain.source.handover_started", "brain.source.handover_refused"],
      version: null,
      queued: { waiting: false, parked: false },
    });
  });

  it("refuses for good, as invalid, a hand-over whose text and whenTooLarge are whitespace alone, as an empty or image-only file gives, and never reads it again", async () => {
    const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
    const reads: string[] = [];
    const ends: HandOverOutcome[] = [];
    const blank: Producers = {
      attempt: async (asked) => {
        await Promise.resolve();
        reads.push(...asked.map(({ id }) => id));
        return {
          handed: asked.map(() => ({
            status: "fulfilled",
            value: {
              kind: "source",
              change: "v1",
              text: " \n\t ",
              whenTooLarge: "\n",
              readers: { kind: "everyone" },
            },
          })),
          started: async (at) => {
            await Promise.resolve();
            return at.map(() => true);
          },
          ended: async (page) => {
            await Promise.resolve();
            ends.push(...page.map(({ outcome }) => outcome));
          },
        };
      },
    };
    await queueHandOvers(env, [source]);

    await workBrain(env, later(), blank);
    // Long past any retry's wait: a refused item is done, never read again.
    await workBrain(env, later(60 * 60 * 1000), blank);

    expect({
      reads: reads.length,
      ends,
      kept: await store().keyState(`upload:${source.id}`),
    }).toStrictEqual({
      reads: 1,
      ends: [{ kind: "refused", reason: "invalid" }],
      kept: "free",
    });
  });

  it("keeps a run whose result is past the Brain's bound as how it ended, saying the result was too large, never a cut part of it", async () => {
    const runner = await builder();
    // Small as given, past the bound as the word index folds it: each
    // character is 3 bytes, and 33 folded.
    const id = await endedRun(runner, "\uFDFA".repeat(31_000));
    const source: SourceRef = { producer: "run", id };
    await handOverNow();
    const kept = await readSourceVersionAs(env, runner.userId, {
      source,
      version: 1,
    });

    expect({
      outcomes: await outcomesFor(id),
      text: kept?.text,
      bookmark: await sourcesAs(runner.userId).runBookmark(id, true),
      queued: await queuedFor(source),
    }).toStrictEqual({
      outcomes: ["brain.source.handover_started", "brain.source.handed_over"],
      text: "Workflow run completed.\n\nIts result was too large to keep.",
      bookmark: null,
      queued: { waiting: false, parked: false },
    });
  });

  it("hands nothing over of a run whose details are past their retention, records why, and is done with it", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    // The retention's sweep, as if the run ended a retention ago.
    await sweepWorkflowStartDetails(
      env,
      new Date(Date.now() + 60_000),
      new Date()
    );
    await handOverNow();

    expect({
      outcomes: await endingsFor(id),
      recalled: await recalled(runner.userId, said),
      queued: await queuedFor({ producer: "run", id }),
      open: await openAmong([id]),
    }).toStrictEqual({
      outcomes: ["brain.source.handover_skipped:past_retention"],
      recalled: [],
      queued: { waiting: false, parked: false },
      open: { open: [], unrelayed: [] },
    });
  });

  it("keeps a hand-over noted again while the relay put it on the queue, for the next relay", async () => {
    const id = crypto.randomUUID();
    await noteRun(id);
    await relayHandOvers({
      ...env,
      DB: racing(env.DB, /^update "brain_hand_overs"/iu, async () => {
        await noteRun(id);
      }),
    });
    const kept = await openAmong([id]);
    await relayHandOvers(env);

    expect({ kept, after: await openAmong([id]) }).toStrictEqual({
      kept: { open: [id], unrelayed: [id] },
      after: { open: [id], unrelayed: [] },
    });
  });

  it("removes a hand-over the Brain can't key without holding up the rest", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    const unkeyable = [`${word()}\u0007`, "x".repeat(sourceIdMaxLength + 1)];
    for (const each of unkeyable) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await noteRun(each);
    }
    await handOverNow();

    expect({
      noted: await openAmong([...unkeyable, id]),
      recalled: await recalled(runner.userId, said),
    }).toStrictEqual({
      noted: { open: [], unrelayed: [] },
      recalled: [{ source: { producer: "run", id }, version: 1 }],
    });
  });

  it("notes each event alone in the same drain when its batch's note fails, keeps none in the outbox, and says so once, by the errors' names", async () => {
    // Two runs' ends, as core's outbox holds their events until a drain
    // takes them.
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const events = await outboxed(...ids.map(runEnd));
    const warned = vi.spyOn(console, "warn").mockReturnValue();
    try {
      // The batch's note fails; each note after it, alone, goes through.
      await drainAuditOutboxes({
        ...env,
        DB: racing(env.DB, /^insert into "brain_hand_overs"/iu, async () => {
          await Promise.resolve();
          throw new Error("D1 failed this batch");
        }),
      });

      expect({
        waiting: await waitingOf(events),
        noted: await openAmong(ids),
        warned: warned.mock.calls
          .map(([fields]: unknown[]) => fields)
          .filter(
            (fields) =>
              typeof fields === "object" &&
              fields !== null &&
              Reflect.get(fields, "event") === "brain.hand_overs.noted_alone"
          ),
      }).toStrictEqual({
        waiting: [],
        noted: { open: ids.toSorted(), unrelayed: ids.toSorted() },
        warned: [
          {
            event: "brain.hand_overs.noted_alone",
            notings: 2,
            errors: "Error",
          },
        ],
      });
    } finally {
      warned.mockRestore();
    }
  });

  it("notes every run whose end a drain takes at once, however many, and empties the outbox", async () => {
    // More run ends than one insert of notings binds (D1's 100 parameters),
    // in core's outbox at once: the log out of reach a while, say.
    const ids = Array.from({ length: 30 }, () => crypto.randomUUID());
    const events = ids.map((id) =>
      createAuditEvent(
        {
          actor: { type: "system" },
          action: "workflow.run.completed",
          target: { type: "workflow_run", id },
        },
        "core"
      )
    );
    const db = drizzle(env.DB);
    for (const event of events) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, in order
      await outboxedEvent(db, event);
    }

    await drainAuditOutboxes(env);

    const { results } = await env.DB.prepare(
      "SELECT count(*) AS count FROM audit_outbox WHERE id IN (SELECT value FROM json_each(?))"
    )
      .bind(JSON.stringify(events.map(({ id }) => id)))
      .all<{ count: number }>();
    expect({
      left: results[0]?.count,
      noted: await openAmong(ids),
    }).toStrictEqual({
      left: 0,
      noted: { open: ids.toSorted(), unrelayed: ids.toSorted() },
    });
  });

  it("writes rows of any shape in statements within D1's bound parameters, each statement's own counted", async () => {
    const db = drizzle(env.DB);
    const at = new Date();
    // The first row leaves its optional column out, which binds nothing;
    // the 40 after it bind it.
    const rows = Array.from({ length: 41 }, (_, index) => ({
      producer: "run",
      sourceId: crypto.randomUUID(),
      noting: crypto.randomUUID(),
      notedAt: at,
      ...(index === 0 ? {} : { relayedAt: at }),
    }));
    const [first, ...rest] = statementsWithin(rows, (part) =>
      db.insert(brainHandOvers).values(part)
    );
    if (first !== undefined) {
      await db.batch([first, ...rest]);
    }
    const ids = rows.map(({ sourceId }) => sourceId);

    await expect(openAmong(ids)).resolves.toStrictEqual({
      open: ids.toSorted(),
      unrelayed: [rows[0]?.sourceId],
    });
  });

  it("ends a noted hand-over in one outcome when the answer to its record was lost, and the attempt tried again records nothing more", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    const missing = crypto.randomUUID();
    await noteRun(missing);
    await relayNow();
    // Each source's outcome is written, then its answer lost once: the
    // queue tries each item again past its backoff.
    const { producers, lost } = answerLostOnce(env);
    await workBrain(env, later(), producers);
    await workBrain(env, later(2 * 60_000), producers);
    await workBrain(env, later(20 * 60_000), producers);

    expect({
      lost: [id, missing].map((each) => lost.has(each)),
      handed: await outcomesFor(id),
      missing: await endingsFor(missing),
      recalled: await recalled(runner.userId, said),
      open: await openAmong([id, missing]),
      queued: await queuedFor({ producer: "run", id }),
    }).toStrictEqual({
      // Both lost their answer once: the handed-over path and the skipped.
      lost: [true, true],
      handed: ["brain.source.handover_started", "brain.source.handed_over"],
      missing: ["brain.source.handover_skipped:deleted"],
      recalled: [{ source: { producer: "run", id }, version: 1 }],
      open: { open: [], unrelayed: [] },
      queued: { waiting: false, parked: false },
    });
  });

  it("records nothing for an attempt whose noted hand-over another attempt ended after it read it", async () => {
    const missing = crypto.randomUUID();
    await noteRun(missing);
    await relayNow();
    const source: SourceRef = { producer: "run", id: missing };
    // Another attempt at the same source, run whole between this one's
    // read and its write: it ends the hand-over first.
    await workBrain(
      env,
      later(),
      betweenReadAndWrite(env, missing, async () => {
        const other = await producersOf(env).attempt([source]);
        const [read] = other.handed;
        if (read?.status === "fulfilled" && read.value.kind === "gone") {
          await other.ended([
            { at: 0, outcome: { kind: "skipped", reason: read.value.skipped } },
          ]);
        }
      })
    );

    expect({
      ended: await endingsFor(missing),
      open: await openAmong([missing]),
    }).toStrictEqual({
      ended: ["brain.source.handover_skipped:deleted"],
      open: { open: [], unrelayed: [] },
    });
  });

  it("leaves a run noted anew between an attempt's read and its write to the newer noting, which ends it once", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    await relayNow();
    // The run noted again by another event once the attempt read it: the
    // attempt adds and records nothing, and the newer noting's item ends it.
    await workBrain(
      env,
      later(),
      betweenReadAndWrite(env, id, async () => {
        await noteRun(id);
      })
    );
    const afterRace = await outcomesFor(id);
    await relayHandOvers(env);
    await tick(env, later());

    expect({
      afterRace,
      after: await outcomesFor(id),
      recalled: await recalled(runner.userId, said),
      open: await openAmong([id]),
    }).toStrictEqual({
      afterRace: [],
      after: ["brain.source.handover_started", "brain.source.handed_over"],
      recalled: [{ source: { producer: "run", id }, version: 1 }],
      open: { open: [], unrelayed: [] },
    });
  });

  it("records one outcome for a hand-over whose record failed after its add, once it is tried again", async () => {
    const runner = await builder();
    const said = word();
    const id = await endedRun(runner, said);
    await relayNow();
    // Its start's write goes through; the outcome's, after the add, fails.
    await tick(
      {
        ...env,
        DB: inTurn(env.DB, auditWrite, [
          async () => {
            await Promise.resolve();
          },
          async () => {
            await Promise.resolve();
            throw new Error("D1 is out of reach");
          },
        ]),
      },
      later()
    );
    const afterFailure = await outcomesFor(id);
    // Past the failed attempt's backoff.
    await tick(env, later(2 * 60_000));

    expect({
      afterFailure,
      after: await outcomesFor(id),
      recalled: await recalled(runner.userId, said),
      open: await openAmong([id]),
    }).toStrictEqual({
      afterFailure: ["brain.source.handover_started"],
      // Each attempt whose text left core records its start; the hand-over
      // ends once.
      after: [
        "brain.source.handover_started",
        "brain.source.handover_started",
        "brain.source.handed_over",
      ],
      recalled: [{ source: { producer: "run", id }, version: 1 }],
      open: { open: [], unrelayed: [] },
    });
  });
});

/** Statement methods that run a query: each one of D1's queries a Worker invocation. */
const queryMethods = new Set(["all", "first", "raw", "run"]);

/** Whether `value` is a prepared statement, as `bind` answers one. */
const isStatement = (value: unknown): value is D1PreparedStatement =>
  typeof value === "object" && value !== null && "bind" in value;

/**
 * `statement`, adding each query it runs to `counted`, and to `notes`
 * (with what it binds) when `note` says it notes a hand-over.
 */
const countedStatement = (
  statement: D1PreparedStatement,
  counted: { queries: number },
  notes: WeakSet<D1PreparedStatement>,
  note: boolean
): D1PreparedStatement => {
  const proxy = new Proxy(statement, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        if (typeof property === "string" && queryMethods.has(property)) {
          counted.queries += 1;
        }
        const result: unknown = Reflect.apply(value, target, args);
        return property === "bind" && isStatement(result)
          ? countedStatement(result, counted, notes, note)
          : result;
      };
    },
  });
  if (note) {
    notes.add(proxy);
  }
  return proxy;
};

/**
 * `real`, counting the queries D1 charges an invocation (a statement run
 * on its own, or a batch, as one), and refusing a note's batch of more
 * than one statement: here, a note too large for D1, as #2237's was,
 * which each note alone fits.
 */
const refusingLargeNotes = (
  real: D1Database
): { db: D1Database; counted: { queries: number } } => {
  const counted = { queries: 0 };
  const notes = new WeakSet<D1PreparedStatement>();
  return {
    counted,
    db: {
      prepare: (query) =>
        countedStatement(
          real.prepare(query),
          counted,
          notes,
          query.includes("brain_hand_overs")
        ),
      batch: async <T>(statements: D1PreparedStatement[]) => {
        counted.queries += 1;
        if (
          statements.length > 1 &&
          statements.some((statement) => notes.has(statement))
        ) {
          await Promise.resolve();
          throw new Error("D1 refused a note this large");
        }
        return await real.batch<T>(statements);
      },
      exec: async (query) => await real.exec(query),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    },
  };
};

/** Stores `events` in core's outbox in the order given, many to a batch. */
const outboxedMany = async (
  events: readonly AuditEvent[]
): Promise<string[]> => {
  const at = Date.now();
  const statements = events.map((event) =>
    env.DB.prepare(
      "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)"
    ).bind(event.id, JSON.stringify(event), at)
  );
  const perBatch = 500;
  for (let from = 0; from < statements.length; from += perBatch) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    await env.DB.batch(statements.slice(from, from + perBatch));
  }
  return events.map(({ id }) => id);
};

describe("a hand-over whose note keeps failing", () => {
  it("holds only the run end whose note fails, across drains, while sign-ins and permission changes before and after it reach the log in order, and is noted once, then handed over once, when it can be", async () => {
    const runner = await builder();
    const said = word();
    const workflow = await published(
      runner,
      definitionOf([idleStep], { value: { status: said } })
    );
    const { runId } = await start(runner, workflow.id);
    const id = runId ?? "";
    const before = await outboxed(signIn(), permissionGranted());
    const lift = await refusingNotes({ id });
    await ended(runner, workflow.id, runId);
    const after = await outboxed(signIn(), permissionGranted());
    // Three clock drains while its note is refused.
    const waiting: string[][] = [];
    for (let drain = 0; drain < 3; drain += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one drain after another
      await drainAuditOutboxes(env);
      // oxlint-disable-next-line no-await-in-loop -- read after each drain
      waiting.push(await waitingOf([...before, ...after]));
    }
    const events = await loggedEvents();
    const end = events.find(
      ({ action, target }) =>
        action === "workflow.run.completed" && target?.id === id
    );
    const endId = end?.id ?? "";
    const whileRefused = {
      waiting,
      end: await waitingOf([endId]),
      logged: await loggedOf([...before, endId, ...after]),
      noted: await openAmong([id]),
    };
    await lift();
    await handOverNow();

    expect({
      whileRefused,
      after: {
        end: await waitingOf([endId]),
        logged: await loggedOf([...before, endId, ...after]),
        ended: await endingsFor(id),
        recalled: await recalled(runner.userId, said),
        open: await openAmong([id]),
      },
    }).toStrictEqual({
      whileRefused: {
        waiting: [[], [], []],
        end: [endId],
        logged: { counts: [1, 1, 1, 1, 1], inOrder: true },
        noted: { open: [], unrelayed: [] },
      },
      after: {
        end: [],
        logged: { counts: [1, 1, 1, 1, 1], inOrder: true },
        ended: ["brain.source.handed_over"],
        recalled: [{ source: { producer: "run", id }, version: 1 }],
        open: { open: [], unrelayed: [] },
      },
    });
  });

  it("tries no more notes alone than a drain's share of D1's queries when every batch's note is too large, and notes each once over the drains after", async () => {
    const runs = Array.from({ length: 1200 }, () => crypto.randomUUID());
    const events = runs.map(runEnd);
    const ids = await outboxedMany(events);
    const { db, counted } = refusingLargeNotes(env.DB);
    const probed = { ...env, DB: db };
    // The clock's drain, a minute at a time, until the outbox is empty: at
    // most as many as the notes take a drain's tries alone.
    const queries: number[] = [];
    const drainsMost = runs.length / loneNotesPerDrain + 1;
    for (let drain = 0; drain < drainsMost; drain += 1) {
      counted.queries = 0;
      // oxlint-disable-next-line no-await-in-loop -- one drain after another
      await drainAuditOutboxes(probed);
      queries.push(counted.queries);
      // oxlint-disable-next-line no-await-in-loop -- read after each drain
      const left = await waitingOf(ids);
      if (left.length === 0) {
        break;
      }
    }
    const noted = await env.DB.prepare(
      "SELECT count(*) AS rows, sum(noting IN (SELECT value FROM json_each(?))) AS own FROM brain_hand_overs WHERE source_id IN (SELECT value FROM json_each(?))"
    )
      .bind(JSON.stringify(ids), JSON.stringify(runs))
      .first<{ rows: number; own: number }>();

    expect({
      drains: queries.length,
      overBudget: queries.filter(
        (made) => made > loneNotesPerDrain + 3 * drainMaxBatches
      ),
      waiting: await waitingOf(ids),
      noted,
      logged: await loggedOf(ids),
    }).toStrictEqual({
      drains: runs.length / loneNotesPerDrain,
      overBudget: [],
      waiting: [],
      noted: { rows: runs.length, own: runs.length },
      logged: { counts: ids.map(() => 1), inOrder: true },
    });
  });

  it("tries no note alone in the drains soon after writes, however many share an invocation, and leaves each held note to the clock's drain, which notes it once", async () => {
    // A batch of run ends at the head whose note D1 refuses as too large,
    // then ten writes in one invocation, as a clock task or a request's
    // loop makes them: each drains core's outbox soon after.
    const runs = Array.from({ length: auditOutboxTakeMax }, () =>
      crypto.randomUUID()
    );
    const held = await outboxedMany(runs.map(runEnd));
    const { db, counted } = refusingLargeNotes(env.DB);
    const probed = { ...env, DB: db };
    const writes = Array.from({ length: 10 }, signIn);
    const warned = vi.spyOn(console, "warn").mockReturnValue();
    // A drain that held or noted alone ends in one of these.
    const endings = new Set([
      "audit.outbox.held",
      "brain.hand_overs.noted_alone",
    ]);
    const drainsEnded = (): number =>
      warned.mock.calls.filter(
        ([fields]: unknown[]) =>
          typeof fields === "object" &&
          fields !== null &&
          endings.has(String(Reflect.get(fields, "event")))
      ).length;
    let soon: number;
    try {
      await Promise.all(
        writes.map(async (event) => {
          const written = drizzle(db);
          await auditedBatch(probed, written, [outboxedEvent(written, event)]);
        })
      );
      await vi.waitFor(
        () => {
          expect(drainsEnded(), "every drain soon ended").toBe(writes.length);
        },
        { timeout: 10_000, interval: 50 }
      );
      soon = counted.queries;
    } finally {
      warned.mockRestore();
    }
    const waiting = await waitingOf(held);
    await drainAuditOutboxes(probed);
    const noted = await env.DB.prepare(
      "SELECT count(*) AS rows, sum(noting IN (SELECT value FROM json_each(?))) AS own FROM brain_hand_overs WHERE source_id IN (SELECT value FROM json_each(?))"
    )
      .bind(JSON.stringify(held), JSON.stringify(runs))
      .first<{ rows: number; own: number }>();
    const written = writes.map(({ id }) => id);
    const ids = [...held, ...written];
    // The writes, at once, are stored in no order of their own.
    const writesLogged = await loggedOf(written);

    expect({
      // Each write's own batch, and its drain soon's take, note and settle.
      withinSoon: soon <= writes.length * 4,
      waiting,
      after: {
        waiting: await waitingOf(ids),
        noted,
        held: await loggedOf(held),
        writes: writesLogged.counts,
      },
    }).toStrictEqual({
      withinSoon: true,
      waiting: held,
      after: {
        waiting: [],
        noted: { rows: runs.length, own: runs.length },
        held: { counts: held.map(() => 1), inOrder: true },
        writes: written.map(() => 1),
      },
    });
  });

  it("lets newer events through past more held notes than a drain takes at once, and notes every one once they can be", async () => {
    const marker = crypto.randomUUID();
    // A full batch of run ends whose notes are refused, and one more,
    // ahead of a sign-in, a run end that can be noted, and a permission.
    const refused = Array.from(
      { length: auditOutboxTakeMax + 1 },
      (_, index) => `${marker}-${index}`
    );
    const lift = await refusingNotes({ prefix: `${marker}-` });
    const held = await outboxed(...refused.map(runEnd));
    const newerRun = crypto.randomUUID();
    const newer = await outboxed(
      signIn(),
      runEnd(newerRun),
      permissionGranted()
    );

    await drainAuditOutboxes(env);
    const whileRefused = {
      held: await waitingOf(held),
      newerOthers: await waitingOf([newer[0] ?? "", newer[2] ?? ""]),
      logged: await loggedOf([...held, ...newer]),
    };
    await lift();
    await drainAuditOutboxes(env);

    expect({
      whileRefused,
      after: {
        waiting: await waitingOf([...held, ...newer]),
        logged: await loggedOf([...held, ...newer]),
        noted: await openAmong([...refused, newerRun]),
      },
    }).toStrictEqual({
      whileRefused: {
        held,
        newerOthers: [],
        logged: { counts: [...held, ...newer].map(() => 1), inOrder: true },
      },
      after: {
        waiting: [],
        logged: { counts: [...held, ...newer].map(() => 1), inOrder: true },
        noted: {
          open: [...refused, newerRun].toSorted(),
          unrelayed: [...refused, newerRun].toSorted(),
        },
      },
    });
  });

  it("holds every run end while the database refuses every note, skips none, lets every other event through, and notes each once it can", async () => {
    const runs = [crypto.randomUUID(), crypto.randomUUID()];
    const lift = await refusingNotes();
    const events = [
      signIn(),
      runEnd(runs[0] ?? ""),
      permissionGranted(),
      runEnd(runs[1] ?? ""),
      signIn(),
    ];
    const ids = await outboxed(...events);
    const ends = [ids[1] ?? "", ids[3] ?? ""];

    await drainAuditOutboxes(env);
    await drainAuditOutboxes(env);
    const whileRefused = {
      waiting: await waitingOf(ids),
      logged: await loggedOf(ids),
      noted: await openAmong(runs),
    };
    await lift();
    await drainAuditOutboxes(env);

    expect({
      whileRefused,
      after: {
        waiting: await waitingOf(ids),
        logged: await loggedOf(ids),
        noted: await openAmong(runs),
      },
    }).toStrictEqual({
      whileRefused: {
        waiting: ends,
        logged: { counts: [1, 1, 1, 1, 1], inOrder: true },
        noted: { open: [], unrelayed: [] },
      },
      after: {
        waiting: [],
        logged: { counts: [1, 1, 1, 1, 1], inOrder: true },
        noted: { open: runs.toSorted(), unrelayed: runs.toSorted() },
      },
    });
  });

  it("keeps the stored order and loses or doubles nothing when the clock's drain and a drain soon after a write run at once past a held note", async () => {
    const refusedRun = crypto.randomUUID();
    const lift = await refusingNotes({ id: refusedRun });
    const [heldEnd = ""] = await outboxed(runEnd(refusedRun));
    // More than a batch behind it: sign-ins, permissions and run ends.
    const runs = Array.from({ length: 50 }, () => crypto.randomUUID());
    const behind = await outboxed(
      ...runs.flatMap((run) => [signIn(), runEnd(run), permissionGranted()])
    );

    await Promise.all([
      drainAuditOutboxes(env),
      // What a write's drain soon runs: one batch of core's outbox, no
      // note tried alone.
      drainLogged(env, coreOutbox(env, 0), 1),
    ]);
    const whileRefused = {
      waiting: await waitingOf([heldEnd, ...behind]),
      logged: await loggedOf([heldEnd, ...behind]),
      noted: await openAmong(runs),
    };
    await lift();
    await Promise.all([
      drainAuditOutboxes(env),
      drainLogged(env, coreOutbox(env, 0), 1),
    ]);

    expect({
      whileRefused,
      after: {
        waiting: await waitingOf([heldEnd]),
        logged: await loggedOf([heldEnd, ...behind]),
        noted: await openAmong([refusedRun]),
      },
    }).toStrictEqual({
      whileRefused: {
        waiting: [heldEnd],
        logged: {
          counts: [heldEnd, ...behind].map(() => 1),
          inOrder: true,
        },
        noted: { open: runs.toSorted(), unrelayed: runs.toSorted() },
      },
      after: {
        waiting: [],
        logged: {
          counts: [heldEnd, ...behind].map(() => 1),
          inOrder: true,
        },
        noted: { open: [refusedRun], unrelayed: [refusedRun] },
      },
    });
  });
});

/** One tick's queries, as D1 charges an invocation (drains at their most), handing `count` runs over. */
const spentOn = async (count: number) => {
  const runner = await builder();
  const ids = await endedRuns(runner, count);
  await relayNow();
  const { counted, spent } = countedWork(env);
  await tick(counted, later());
  return {
    spent: spent(),
    ended: await Promise.all(ids.map(async (id) => await outcomesFor(id))),
  };
};

/**
 * Adds to run `runId`'s evidence that it read version 1 of `source`, as a
 * recall the Brain gave it by default would.
 */
const readByRun = async (
  runId: string,
  source: { producer: string; id: string }
): Promise<void> => {
  await recordRunVersions(
    env,
    runId,
    permissionIdSchema.parse(brainDefaultId),
    [{ source, version: 1 }]
  );
};

/** How the hand-over of each of `ids` stands: its events, and whether it is still open. */
const standing = async (ids: readonly string[]) => {
  const { open } = await openAmong(ids);
  return await Promise.all(
    ids.map(async (id) => ({
      outcomes: await outcomesFor(id),
      open: open.includes(id),
    }))
  );
};

/** A hand-over that ended once: its start and its add. */
const handedOnce = {
  outcomes: ["brain.source.handover_started", "brain.source.handed_over"],
  open: false,
};

/** A hand-over its page left to be tried again: nothing recorded, still open. */
const leftOpen = { outcomes: [], open: true };

describe("a page of hand-overs", () => {
  it("hands a page of runs over in the database queries of the page, not a few of each run's", async () => {
    // Nothing earlier left waiting: the ticks below count their own page.
    await handOverNow();
    const one = await spentOn(1);
    const page = await spentOn(8);

    expect({
      ended: page.ended,
      // Seven runs more cost fewer queries than seven: none of their own.
      moreThanOne: page.spent - one.spent < 7,
    }).toStrictEqual({
      ended: page.ended.map(() => [
        "brain.source.handover_started",
        "brain.source.handed_over",
      ]),
      moreThanOne: true,
    });
  });

  it("ends each run of a page on its own: one whose person's erasure began as the page was read is refused and its key closed, the other handed over", async () => {
    const [keeps, leaves] = await Promise.all([builder(), builder()]);
    const said = word();
    const kept = await endedRun(keeps, said);
    const erased = await endedRun(leaves, said);
    await relayNow();
    // Core's record of one person's erasure lands once the page read both
    // runs, before it records their starts and adds them.
    await tick(
      {
        ...env,
        DB: racing(env.DB, auditWrite, async () => {
          await erasureRecorded(leaves.userId);
        }),
      },
      later()
    );
    const closed = await keyStatesOf(
      { producer: "run", id: erased },
      leaves.userId
    );
    const outcomes = {
      kept: await outcomesFor(kept),
      erased: await endingsFor(erased),
    };
    await Promise.allSettled([
      erasePerson(env, { personId: leaves.userId, reason: "person_erased" }),
    ]);

    expect({
      outcomes,
      closed,
      recalled: await recalled(keeps.userId, said),
    }).toStrictEqual({
      outcomes: {
        kept: ["brain.source.handover_started", "brain.source.handed_over"],
        erased: ["brain.source.handover_refused:erased"],
      },
      closed: { shared: "erased", own: "erased" },
      recalled: [{ source: { producer: "run", id: kept }, version: 1 }],
    });
  });

  it("fails alone a run of the page whose evidence can't be checked, though it shares its person with the others, and hands it over once it can be", async () => {
    const runner = await builder();
    const [poisoned, ...healthy] = await endedRuns(runner, 3);
    // Each read something the company may no longer read, so what it
    // returned is withheld; one also holds a stored row of a producer the
    // Brain doesn't know, which fails the check of its person's runs.
    for (const runId of healthy) {
      // oxlint-disable-next-line no-await-in-loop -- one run after the other
      await readByRun(runId ?? "", { producer: "upload", id: word() });
    }
    await readByRun(poisoned ?? "", { producer: "nonsense", id: word() });
    await relayNow();
    await tick(env, later());
    const once = await standing([poisoned ?? "", ...healthy]);
    await expect(
      sourcesAs(runner.userId).runBookmark(healthy[0] ?? "", true)
    ).resolves.toBeNull();
    await drizzle(env.DB)
      .delete(runBrainVersions)
      .where(eq(runBrainVersions.producer, "nonsense"));
    // Past the failed attempt's backoff.
    await tick(env, later(2 * 60_000));

    expect({
      once,
      after: await standing([poisoned ?? ""]),
    }).toStrictEqual({
      once: [leftOpen, handedOnce, handedOnce],
      after: [handedOnce],
    });
  });

  it("fails alone a run of the page whose kept state can't be read, beside others' runs, and hands it over once it can be", async () => {
    const [one, other] = await Promise.all([builder(), builder()]);
    const beside = await endedRun(one, word());
    const another = await endedRun(other, word());
    // A run of `one`'s that failed, having frozen as it started a state
    // whose stored snapshot can't be read: its failure is its row's, so
    // reading it asks no engine.
    const workflow = await published(
      one,
      definitionOf([idleStep], { value: { status: word() } })
    );
    const poisoned = crypto.randomUUID();
    const hash = word();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO workflow_state_snapshots (hash, body, created_at) VALUES (?, 'not a snapshot', ?)"
      ).bind(hash, Date.now()),
      env.DB.prepare(
        "INSERT INTO workflow_start_receipts (id, invoker_type, invoker_id, idempotency_key, workflow_resource_id, workflow_resource_version, manifest_hash, principal_id, authority_generation, input_hash, state_hash, created_at) VALUES (?, 'person', ?, ?, ?, 1, 'manifest', ?, 0, 'input', ?, ?)"
      ).bind(
        poisoned,
        one.userId,
        word(),
        workflow.id,
        one.userId,
        hash,
        Date.now()
      ),
      env.DB.prepare(
        "INSERT INTO workflow_resource_runs (id, workflow_resource_id, version, manifest_hash, build_hash, principal_id, status, failure_code, created_at, ended_at) VALUES (?, ?, 1, 'manifest', 'build', ?, 'failed', 'step.failed', ?, ?)"
      ).bind(poisoned, workflow.id, one.userId, Date.now(), Date.now()),
    ]);
    await noteRun(poisoned);
    await relayNow();
    await tick(env, later());
    const once = await standing([poisoned, beside, another]);
    await env.DB.prepare(
      "UPDATE workflow_state_snapshots SET body = '{}' WHERE hash = ?"
    )
      .bind(hash)
      .run();
    // Past the failed attempt's backoff.
    await tick(env, later(2 * 60_000));

    expect({
      once,
      after: await standing([poisoned]),
    }).toStrictEqual({
      once: [leftOpen, handedOnce, handedOnce],
      after: [handedOnce],
    });
  });

  it("ends each run of a page as its own noting stands: one noted anew between the page's read and its write is left to the newer noting, the other handed over", async () => {
    const runner = await builder();
    const [renoted, kept] = await endedRuns(runner, 2);
    await relayNow();
    await workBrain(
      env,
      later(),
      betweenReadAndWrite(env, renoted ?? "", async () => {
        await noteRun(renoted ?? "");
      })
    );
    const once = await standing([renoted ?? "", kept ?? ""]);
    await relayHandOvers(env);
    await tick(env, later());

    expect({
      once,
      after: await standing([renoted ?? ""]),
    }).toStrictEqual({
      once: [leftOpen, handedOnce],
      after: [handedOnce],
    });
  });

  it("fails alone a key of the page that names no source, and hands the rest over", async () => {
    const runner = await builder();
    const id = await endedRun(runner, word());
    await relayNow();
    const unnamed = `nonsense:${word()}`;
    await store().handOver({
      items: [{ source: unnamed, priority: "conversation" }],
    });
    const logged = await failuresLogged(async () => {
      await tick(env, later());
    });
    const { waiting } = await store().workOverview();

    expect({
      logged,
      handed: await standing([id]),
      unnamedWaits: waiting.some(
        ({ kind, count }) => kind === "source.handover" && count > 0
      ),
    }).toStrictEqual({
      logged: [
        { event: "brain.hand_over.failed", step: "key", errorName: "Error" },
      ],
      handed: [handedOnce],
      unnamedWaits: true,
    });
  });
});
