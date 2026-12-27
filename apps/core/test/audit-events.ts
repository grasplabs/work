import {
  auditDetailMaxKeys,
  auditEventSchema,
  auditIdentifierMaxLength,
  auditProvenanceMaxItems,
} from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { auditExportPath } from "@grasp-os/shared/audit-log";
import type { AuditApi, ChainVerification } from "@grasp-os/shared/audit-log";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Subject } from "@grasp-os/shared/subject";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { chainHash } from "../src/audit/chain.ts";
import type { AuditLog } from "../src/audit/log.ts";
import { auditLog } from "../src/audit/log.ts";
import { drainObjectOutbox } from "../src/audit/outbox.ts";
import { auditExportResponse } from "../src/audit/rpc.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  appPreview,
  connectorDraft,
  draftWatch,
} from "../src/platform/durable-objects.ts";

/** The log's events after position `after`, oldest first, with positions. */
const entriesAfter = async (
  after = 0
): Promise<{ seq: number; event: AuditEvent }[]> => {
  const log = auditLog(env);
  const entries: { seq: number; event: AuditEvent }[] = [];
  let page = await log.entries(after);
  while (page.length > 0) {
    for (const { seq, event } of page) {
      entries.push({ seq, event: auditEventSchema.parse(JSON.parse(event)) });
    }
    // Pages are read one after another.
    // oxlint-disable-next-line no-await-in-loop
    page = await log.entries(page.at(-1)?.seq);
  }
  return entries;
};

/**
 * Every event in the deployment's log, oldest first, as it is: without
 * draining the outboxes into it first.
 */
export const loggedEvents = async (): Promise<AuditEvent[]> => {
  const entries = await entriesAfter();
  return entries.map(({ event }) => event);
};

/**
 * Drains every outbox into the log, connect's included, as the clock
 * does, and the onboarding store's, which only the store itself drains (in
 * the background after each change, then by its alarm). A change drains its
 * own outbox in the background, so a test that reads the log drains first
 * rather than wait for that: under load that background drain can still be
 * on its way when the test reads, and the event isn't in the log yet. A
 * drain here that meets the store's own takes the same rows, and the log
 * keeps each event ID once.
 */
const drained = async (drafts: readonly Subject[] = []): Promise<void> => {
  await Promise.all([
    drainAuditOutboxes(env),
    ...[
      onboardingStore(env),
      ...drafts.map((draft) => {
        if (draft.kind === "app") {
          return appPreview(env, appIdSchema.parse(draft.id));
        }
        return draft.kind === "workflow"
          ? draftWatch(env, draft.id)
          : connectorDraft(env, draft.id);
      }),
    ].map(
      async (object) =>
        await runInDurableObject(
          object,
          async (_instance, state) =>
            await drainObjectOutbox(env, state.storage.sql, 0)
        )
    ),
  ]);
};

/**
 * The log's events after position `after`, outboxes drained, and the
 * position of the last of them (`after` when none): one read of the log,
 * so nothing appended between two reads is skipped.
 */
export const eventsAfterWithHead = async (
  after: number
): Promise<{ events: AuditEvent[]; head: number }> => {
  await drained();
  const entries = await entriesAfter(after);
  return {
    events: entries.map(({ event }) => event),
    head: entries.at(-1)?.seq ?? after,
  };
};

/** The events the deployment's log appended after position `after`. */
export const eventsAfter = async (after: number): Promise<AuditEvent[]> => {
  const { events } = await eventsAfterWithHead(after);
  return events;
};

/**
 * Every event in the deployment's log, oldest first, outboxes drained:
 * also those of the workflows' draft objects `drafts` names, which each
 * drain their own in the background after a change (apps/drafts/store.ts).
 */
export const allEvents = async (
  ...drafts: readonly Subject[]
): Promise<AuditEvent[]> => {
  await drained(drafts);
  return await loggedEvents();
};

/**
 * The position of the log's latest entry, outboxes drained: 0 while empty.
 * Read from the log's head, not its entries, so an entry stored in a
 * format this release doesn't read is no reason to fail.
 */
export const logHead = async (): Promise<number> => {
  await drained();
  const { seq } = await auditLog(env).head();
  return seq;
};

/**
 * The JSON export `session` asks for, read here in the Worker a chunk at a
 * time, as a client pulls it: a connection reads ahead, so this is how a
 * test changes something between two reads. `query` is the filter's fields,
 * and `archive`.
 */
export const exportReader = async (
  session: string,
  query: Record<string, string>
): Promise<ReadableStreamDefaultReader<Uint8Array>> => {
  const params = new URLSearchParams({ ...query, format: "json" });
  const { body } = await auditExportResponse(
    new Request(`https://core.test${auditExportPath}?${params.toString()}`, {
      headers: { cookie: session },
    }),
    env,
    crypto.randomUUID()
  );
  if (body === null) {
    throw new Error("The export has no body");
  }
  return body.getReader();
};

const full = "r".repeat(auditIdentifierMaxLength);

/**
 * Provenance and detail each at their bounds: valid to the event schema, but
 * together over the log's size cap.
 */
export const oversizedFields = {
  provenance: Array.from({ length: auditProvenanceMaxItems }, () => full),
  detail: Object.fromEntries(
    Array.from({ length: auditDetailMaxKeys }, (_, i) => [`key${i}`, full])
  ),
};

/** Verifies the whole chain a step at a time, as an admin does. */
export const verifyAll = async (api: {
  audit: Pick<AuditApi, "verify">;
}): Promise<ChainVerification> => {
  let result = await api.audit.verify();
  while (result.ok && !result.done) {
    // Each step starts where the one before it stopped.
    // oxlint-disable-next-line no-await-in-loop
    result = await api.audit.verify(result.through);
  }
  return result;
};

/**
 * Appends a stored entry at the head as the log would have, with its hash,
 * holding `event` as its stored text: what an older release wrote, or
 * something that isn't an event at all.
 */
export const appendStored = async (
  log: DurableObjectStub<AuditLog>,
  event: string,
  id: string = crypto.randomUUID()
): Promise<void> => {
  await runInDurableObject(log, async (instance, state) => {
    const head = instance.head();
    const entry = {
      version: 1,
      seq: head.seq + 1,
      prevHash: head.hash,
      receivedAt: new Date().toISOString(),
      event,
    };
    state.storage.sql.exec(
      "INSERT INTO events (seq, id, version, received_at, event, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
      entry.seq,
      id,
      entry.version,
      entry.receivedAt,
      event,
      entry.prevHash,
      await chainHash(entry)
    );
  });
};
