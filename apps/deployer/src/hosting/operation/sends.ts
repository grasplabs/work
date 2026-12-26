/**
 * Sending a call that changes a client's Workers: marked on the operation
 * while it is under way, and only once every other run's has settled.
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { CloudflareApiError } from "../../cloudflare/api.ts";
import type { AdminDatabase } from "../../db/act.ts";
import { clientProvisions } from "../../db/schema.ts";
import { stillHolds } from "../../runners.ts";
import type { HeldClient } from "../../runners.ts";
import { defaultObserveDelayMs } from "./run.ts";
import type { Loaded, ProvisionContext } from "./run.ts";
import { ProvisionOperationError } from "./state.ts";

/**
 * How long after it was sent a call that changes a client's Workers is
 * taken to have landed or gone with the run that sent it. An upload
 * answers in seconds; a run whose isolate died holds no request open, and
 * its mark stays behind until then (`othersSettled`).
 *
 * What's left: Cloudflare may still apply a call whose sender died, or one
 * still unanswered past this bound, after a rollback that waited it out
 * has made its own. Nothing here can see that call land; the client would
 * then run the deploy's Worker while the deployer records the rollback's,
 * until drift (src/rollout/drift.ts) shows it and the next run replaces it.
 */
const sendSettleMs = 5 * 60_000;

/**
 * How long a call that changes a client's Workers may wait for its answer
 * before it's aborted: well inside `sendSettleMs`, so no run's call is
 * still open, waited for, when a runner that took the client over goes on.
 */
const defaultSendTimeoutMs = 150_000;

/**
 * One sender's mark: the change it sent for, and when (ms). A null change
 * stands for marks that couldn't be read (`sendMarksOf`), and holds every
 * change.
 */
const sendMarkSchema = z.object({
  change: z.int().nullable(),
  at: z.number(),
  /** The script it changes. */
  script: z.string().optional(),
  /**
   * The fingerprint of the upload it sent (`uploadFingerprint`): one with
   * the same is the same call, landing late or not.
   */
  fingerprint: z.string().optional(),
});

/** An upload as its mark names it: its script, and its fingerprint. */
export interface MarkedUpload {
  script: string;
  fingerprint: string;
}

/** The marks on an operation (`clientProvisions.sending`), by sender. */
const sendMarksSchema = z.record(z.string(), sendMarkSchema);

/**
 * The marks in `stored`, last written at `updatedAt`. What doesn't parse
 * counts as a call still on its way, for any change, until it ages out
 * from that write: never as none, which would let a rollback or a retry
 * send past a call it can't see.
 */
const sendMarksOf = (
  stored: string | null,
  updatedAt: Date
): z.infer<typeof sendMarksSchema> => {
  if (stored === null) {
    return {};
  }
  const unreadable = { unreadable: { change: null, at: updatedAt.getTime() } };
  try {
    const parsed = sendMarksSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : unreadable;
  } catch {
    return unreadable;
  }
};

/**
 * Whether a call marked in `marks` by a sender other than `except`, for
 * change `change` or one before it, may still land: sent less than
 * `sendSettleMs` ago. With `sameUpload`, a mark of this change for that
 * upload's script with its fingerprint doesn't count, as it is the same
 * call, nor one of this change for another script, which it doesn't
 * change. An earlier change's counts too: a release or a
 * rollback that took the client over must not send before what the
 * change it replaced sent has landed, or that call would land after it
 * and undo it.
 */
const othersSending = (
  marks: z.infer<typeof sendMarksSchema>,
  change: number,
  except: string,
  now: number,
  sameUpload?: MarkedUpload
): boolean =>
  Object.entries(marks).some(
    ([sender, mark]) =>
      sender !== except &&
      (mark.change === null || mark.change <= change) &&
      now - mark.at < sendSettleMs &&
      !(
        sameUpload !== undefined &&
        mark.change === change &&
        mark.script !== undefined &&
        (mark.script !== sameUpload.script ||
          mark.fingerprint === sameUpload.fingerprint)
      )
  );

/** The marks on client `clientId`'s operation, as stored now. */
const sendMarks = async (db: AdminDatabase, clientId: string) => {
  const row = await db
    .select({
      sending: clientProvisions.sending,
      updatedAt: clientProvisions.updatedAt,
    })
    .from(clientProvisions)
    .where(eq(clientProvisions.clientId, clientId))
    .get();
  return row === undefined ? {} : sendMarksOf(row.sending, row.updatedAt);
};

/** Who marks a call `held` sends: its attempt at its step, or the runner. */
const senderOf = (held: HeldClient): string =>
  `${held.attemptKey ?? held.runId}#${String(held.attempt ?? 0)}`;

/**
 * `sender`'s path in an operation's marks, as SQLite's JSON functions take
 * it. Stripping quotes changes no key in practice: a sender is
 * `${attemptKey ?? runId}#${attempt}`, and neither Workerflow's
 * idempotency keys nor the deployer's run ids (UUIDs, `apply-…`,
 * `rollback-…`, `<client>-p…`) hold a double quote. It only keeps the
 * path's syntax whole.
 */
const markPath = (sender: string): string =>
  `$."${sender.replaceAll('"', "")}"`;

/**
 * Waits until no other sender (an attempt that timed out and went on, or
 * a run of an earlier change) has a call to client `loaded.held.clientId`'s
 * Workers on its way for this change or one before it: each mark cleared,
 * or aged out under `sendSettleMs`. A step
 * waits here before it reads what its call is built from, so a call that
 * lands meanwhile is read, never sent over (`upload`), and again right
 * before it sends (`sendHolding`).
 */
export const othersSettled = async (
  context: ProvisionContext,
  { operation, held }: Pick<Loaded, "operation" | "held">,
  sameUpload?: MarkedUpload
): Promise<void> => {
  const sender = senderOf(held);
  const delayMs = context.observe?.retryDelayMs ?? defaultObserveDelayMs;
  // oxlint-disable no-await-in-loop -- reads in turn, waiting between
  while (
    othersSending(
      await sendMarks(context.db, held.clientId),
      operation.change,
      sender,
      Date.now(),
      sameUpload
    )
  ) {
    await scheduler.wait(delayMs);
  }
  // oxlint-enable no-await-in-loop
};

/**
 * Waits until no call any runner sent to client `clientId`'s Workers may
 * still land: every mark on its operation (`clientProvisions.sending`)
 * cleared, or aged out under `sendSettleMs`, whatever change it's for.
 * What stopping the client (src/hosting/offboarding.ts) waits for, holding
 * the client, so an upload a timed-out attempt still had on its way lands
 * before the stop, never after it. Holding it, no runner sends anew: each
 * marks its call conditional on its claim (`sendHolding`).
 */
export const sendsSettled = async (
  db: AdminDatabase,
  clientId: string,
  delayMs = defaultObserveDelayMs
): Promise<void> => {
  // oxlint-disable no-await-in-loop -- reads in turn, waiting between
  while (
    othersSending(
      await sendMarks(db, clientId),
      Number.MAX_SAFE_INTEGER,
      "",
      Date.now()
    )
  ) {
    await scheduler.wait(delayMs);
  }
  // oxlint-enable no-await-in-loop
};

/**
 * Sends `send`, a call that changes client `loaded.held.clientId`'s
 * Workers, while `loaded.held` holds the client, marked on its operation
 * under its own sender (`clientProvisions.sending`: this attempt at its
 * step) from before it's sent until Cloudflare answers it. `send` is given
 * the signal that aborts it after `sendTimeoutMs`.
 *
 * A call already sent can't be stopped, only waited for, so it lands
 * before anything sent after it:
 * - a release or a rollback that took the client waits, before it sends,
 *   for every mark of the changes before it (`othersSettled`);
 * - a retry of a step waits, before it sends, for any call another
 *   attempt (one that timed out and went on, or died) still has on its
 *   way, but the very upload it makes itself, once its script is at the
 *   release's last migration (`upload`). Each mark names its upload's
 *   script and fingerprint for this.
 *
 * Marked in the same statement that checks the claim, so a call is sent
 * only marked; cleared by the sender alone, and by the change, not the
 * claim, so a call answered after its runner lost the client still clears
 * its own mark, never another's. A call with no answer (aborted, or the
 * connection lost) may still land, so its mark stays until it ages out.
 *
 * A removal of a Worker's stray secrets (`removal`, `removeStrays`) is
 * marked under a key of its own for that Worker: an attempt goes on past
 * one with no answer, and its next upload, another Worker's, must not
 * take that mark's place. A later upload of that Worker that gives a
 * secret back (another fingerprint) waits for it, so the removal can't
 * land after it and take the secret away.
 */
export const sendHolding = async (
  context: ProvisionContext,
  { operation, held }: Loaded,
  send: (signal: AbortSignal) => Promise<void>,
  {
    upload,
    same,
    removal = false,
  }: { upload: MarkedUpload; same: boolean; removal?: boolean }
): Promise<void> => {
  const { db } = context;
  const sender = removal
    ? `${senderOf(held)}:removal:${upload.script}`
    : senderOf(held);
  await othersSettled(context, { operation, held }, same ? upload : undefined);
  const marked = await db
    .update(clientProvisions)
    .set({
      sending: sql`json_set(coalesce(${clientProvisions.sending}, '{}'), ${markPath(sender)}, json(${JSON.stringify({ change: operation.change, at: Date.now(), ...upload })}))`,
    })
    .where(and(eq(clientProvisions.id, operation.id), stillHolds(held)))
    .returning({ id: clientProvisions.id });
  if (marked.length === 0) {
    throw new ProvisionOperationError(
      "runner_replaced",
      `${held.runId} no longer holds ${held.clientId}`
    );
  }
  const clear = async (): Promise<void> => {
    await db
      .update(clientProvisions)
      .set({
        sending: sql`json_remove(${clientProvisions.sending}, ${markPath(sender)})`,
      })
      .where(
        and(
          eq(clientProvisions.id, operation.id),
          eq(clientProvisions.change, operation.change)
        )
      );
  };
  try {
    await send(
      AbortSignal.timeout(context.sendTimeoutMs ?? defaultSendTimeoutMs)
    );
  } catch (error) {
    // Answered, refused or not: it won't land later.
    if (error instanceof CloudflareApiError && error.status > 0) {
      await clear();
    }
    throw error;
  }
  await clear();
};
