import { fileLimits } from "@grasp-os/shared/app-file-limits";
import type { AuditEntry } from "@grasp-os/shared/audit";
import {
  actionMaxRunning,
  streamMaxRunning,
} from "@grasp-os/shared/function-limits";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { liveReadLimitsOf, pageLimits } from "@grasp-os/shared/pages";
import type { AppErrorLog } from "@grasp-os/shared/pages";
import {
  statisticErrors,
  statisticReadLimitsOf,
} from "@grasp-os/shared/statistics";
import { TokenBuckets } from "@grasp-os/shared/token-bucket";
import { drizzle } from "drizzle-orm/d1";

import { ErrorLog } from "./app-error-log.ts";
import type { ReportedProblem } from "./app-error-log.ts";
import { acceptAppFollower, tellAppFollowers } from "./app-followers.ts";
import type { FrameGrant } from "./app-hosts.ts";
import { auditedBatch, outboxed } from "./audit-outbox.ts";
import { CoreObject } from "./durable-objects.ts";
import { watcherHandlers } from "./socket-watchers.ts";

// An App's host object: one per App, which every connection of every
// person to the App ends at, so what it counts can't be skipped by opening
// another. It keeps the App's error log and its rate buckets, tells the
// connections of open pages of its runs and revocations over sockets that
// hibernate with it (app-followers.ts), and holds the places of its
// running invocations. No App code runs here: an App's functions run in
// isolates of their own, from its sealed release (app-functions.ts).

/** How often, at most, the count of dropped reports is written to the log. */
const suppressedWriteMs = 60_000;
/** How often, at most, refused requests of an App's pages are logged. */
const refusalLogMs = 60_000;
/**
 * How often, at most, the same refusal of the App's data to a page (who,
 * which build, why, what and where) is audited (`auditOnce`).
 */
const refusalAuditMs = 10 * 60_000;
/** How many refusals `auditOnce` remembers at most. */
const refusalsKept = 1000;
/** The one bucket all of an App's reports share. */
const appBucket = "app";
/** Where the App's object keeps its frames' one-time codes (`keepFrameCode`). */
const frameCodePrefix = "frame-code:";

/** Where the App's object keeps `userId`'s held places of one kind. */
const invocationHoldsKey = (userId: string, streaming: boolean): string =>
  `${streaming ? "stream" : "action"}-holds:${userId}`;

/**
 * One App's host object (see above): core reaches it through `appHost`;
 * no App code does.
 */
export class App extends CoreObject {
  /** The platform's statistics the App read in the current minute. */
  #statisticsMinute = { minute: 0, read: 0 };

  /** The minute a read refused past its bounds was last audited. */
  #limitedAuditMinute = -1;

  // What the App's pages may ask and report, counted here because every
  // connection of every person to this App ends at this one object: a
  // count the page or one connection kept is skipped by opening another.
  // Kept in memory: a restart of this object starts the buckets full,
  // which an idle App's are anyway.

  /** Each person's requests of the App's pages. */
  readonly #requests = new TokenBuckets(pageLimits.requests);

  /**
   * Each person's reads of their live queries that writes caused
   * (`querySubscriptionLimits.liveReads`, query-subscriptions.ts).
   */
  readonly #liveReads = new TokenBuckets(
    liveReadLimitsOf(this.env.LIVE_READ_LIMITS)
  );

  /**
   * Each person's chunk requests of the App's files: a budget of their
   * own (an upload is many chunks), charged before a chunk costs anything.
   */
  readonly #chunks = new TokenBuckets(fileLimits.chunkRequests);

  /** Chunks refused since the last line logged of them, and when that was. */
  #refusedChunks = { chunks: 0, loggedAt: 0 };

  /** The reports kept of each person's pages, and of all of them. */
  readonly #callerReports = new TokenBuckets(pageLimits.callerReports);
  readonly #appReports = new TokenBuckets(pageLimits.appReports);

  /** The App's error log, in this object's own storage. */
  readonly #errorLog = new ErrorLog(this.ctx.storage);

  /** Reports dropped unread and not yet in the log's count, and when it was last written. */
  readonly #suppressed = { writtenAt: 0, writing: false };

  /** Requests refused since the last line logged of them, and when that was. */
  #refused = { requests: 0, loggedAt: 0 };

  /** When each refusal of a page was last audited, oldest first (`auditOnce`). */
  readonly #refusalsAudited = new Map<string, number>();

  /** The refusals whose rows are being written now (`auditOnce`). */
  readonly #refusalsWriting = new Map<string, Promise<void>>();

  get #app(): AppId {
    return appIdSchema.parse(this.ctx.id.name);
  }

  /**
   * Audits what `refusal` names, with `entry`: a page's refusal of the
   * App's data (who, which build, why, what and where); unless it was
   * audited within `refusalAuditMs`, so a page opened over and over, or
   * a page retrying, adds a row a window, not one a try. The check and the
   * write are one operation per refusal here: the same refusal arriving
   * while its row is being written waits for that write instead of
   * writing its own. It counts as audited only once the row is written;
   * a write that fails fails each that waited on it, and the next refusal
   * writes again. Kept in memory, so a restart of this object audits each
   * once more; past `refusalsKept`, the oldest are forgotten first, which
   * only audits them again.
   */
  async auditOnce(refusal: string, entry: AuditEntry): Promise<void> {
    const audited = this.#refusalsAudited.get(refusal);
    if (audited !== undefined && Date.now() - audited < refusalAuditMs) {
      return;
    }
    const writing = this.#refusalsWriting.get(refusal);
    if (writing !== undefined) {
      await writing;
      return;
    }
    const write = this.#writeRefusal(refusal, entry);
    this.#refusalsWriting.set(refusal, write);
    try {
      await write;
    } finally {
      this.#refusalsWriting.delete(refusal);
    }
  }

  /** Writes `refusal`'s row, then notes it audited. */
  async #writeRefusal(refusal: string, entry: AuditEntry): Promise<void> {
    const db = drizzle(this.env.DB);
    await auditedBatch(this.env, db, [outboxed(db, entry)]);
    this.#refusalsAudited.delete(refusal);
    this.#refusalsAudited.set(refusal, Date.now());
    for (const [oldest] of this.#refusalsAudited) {
      if (this.#refusalsAudited.size <= refusalsKept) {
        break;
      }
      this.#refusalsAudited.delete(oldest);
    }
  }

  /**
   * Whether core may read one more of `userId`'s live queries of the App
   * now because a write changed what it read
   * (`querySubscriptionLimits.liveReads`): each page a paginated list
   * follows is one. One that may not waits.
   */
  admitLiveRead(userId: string): boolean {
    return this.#liveReads.take(userId, Date.now(), 1);
  }

  /**
   * Whether `userId` may start the action invocation `name` now, which
   * runs until `until` at most: holds a place for it if so. A person runs
   * at most `streamMaxRunning` streaming actions and `actionMaxRunning`
   * plain ones at once in the App, each kind counted apart. A hold past
   * its time no longer counts, so a run whose end was never told frees its
   * place by its deadline. Stored, not only in memory: a restart of this
   * object while invocations run (each in an object of its own) must not
   * give their places back.
   */
  holdInvocation(
    userId: string,
    name: string,
    until: number,
    streaming: boolean
  ): boolean {
    const now = Date.now();
    const key = invocationHoldsKey(userId, streaming);
    const held = Object.entries(this.#invocationHolds(key)).filter(
      ([, end]) => end > now
    );
    const most = streaming ? streamMaxRunning : actionMaxRunning;
    if (!held.some(([running]) => running === name) && held.length >= most) {
      return false;
    }
    this.ctx.storage.kv.put(key, {
      ...Object.fromEntries(held),
      [name]: until,
    });
    return true;
  }

  /** Frees `userId`'s place for the invocation `name`, which has ended. */
  releaseInvocation(userId: string, name: string, streaming: boolean): void {
    const now = Date.now();
    const key = invocationHoldsKey(userId, streaming);
    const held = Object.entries(this.#invocationHolds(key)).filter(
      ([running, end]) => running !== name && end > now
    );
    if (held.length === 0) {
      this.ctx.storage.kv.delete(key);
      return;
    }
    this.ctx.storage.kv.put(key, Object.fromEntries(held));
  }

  /** The places held under `key`, by invocation name, each until when. */
  #invocationHolds(key: string): Readonly<Record<string, number>> {
    return this.ctx.storage.kv.get<Record<string, number>>(key) ?? {};
  }

  /**
   * Keeps a frame's one-time code and key (app-hosts.ts), each by its hash
   * and for its own use (`open`, `enter`), with what they open, until
   * `grant.until`; the open's names its key, which it may take away
   * (`takeFrameOpen`). Codes past theirs go as it does.
   */
  keepFrameCode(
    { code, key }: { code: string; key: string },
    grant: FrameGrant
  ): void {
    const now = Date.now();
    for (const [kept, held] of this.ctx.storage.kv.list<FrameGrant>({
      prefix: frameCodePrefix,
    })) {
      if (held.until <= now) {
        this.ctx.storage.kv.delete(kept);
      }
    }
    this.ctx.storage.kv.put(`${frameCodePrefix}open:${code}`, {
      ...grant,
      key,
    });
    this.ctx.storage.kv.put(`${frameCodePrefix}enter:${key}`, grant);
  }

  /**
   * What the code whose hash is `hash` opens, once, on `host`, and whether
   * `by` (the session the open's cookie names) entered already: then, or
   * when it isn't this host's, its key goes in the same call, as nothing
   * may enter with it. Undefined for a code never kept, taken already,
   * past its time or of another host.
   */
  takeFrameOpen(
    hash: string,
    host: string,
    by: Pick<FrameGrant, "userId" | "sessionId"> | undefined
  ): { grant: FrameGrant & { key: string }; entered: boolean } | undefined {
    const kept = `${frameCodePrefix}open:${hash}`;
    const found = this.ctx.storage.kv.get<FrameGrant & { key: string }>(kept);
    if (found === undefined) {
      return undefined;
    }
    this.ctx.storage.kv.delete(kept);
    const { key, ...grant } = found;
    const entered =
      by?.userId === grant.userId && by.sessionId === grant.sessionId;
    const opens = grant.until > Date.now() && grant.host === host;
    if (entered || !opens) {
      this.dropFrameKey(key);
    }
    return opens ? { grant: { ...grant, key }, entered } : undefined;
  }

  /** Takes away the key whose hash is `key`: nothing enters with it any more. */
  dropFrameKey(key: string): void {
    this.ctx.storage.kv.delete(`${frameCodePrefix}enter:${key}`);
  }

  /**
   * What the key whose hash is `hash` enters (`enter`), or the seal that
   * finishes an entry (`seal`), once: gone as it is taken, and undefined
   * for one never kept, taken already or past its time.
   */
  takeFrameKey(use: "enter" | "seal", hash: string): FrameGrant | undefined {
    const kept = `${frameCodePrefix}${use}:${hash}`;
    const grant = this.ctx.storage.kv.get<FrameGrant>(kept);
    if (grant === undefined) {
      return undefined;
    }
    this.ctx.storage.kv.delete(kept);
    return grant.until > Date.now() ? grant : undefined;
  }

  /**
   * Keeps the seal whose hash is `hash`, which finishes the entry `grant`
   * began once its frame forgot what its address kept (app-hosts.ts).
   */
  keepFrameSeal(hash: string, grant: FrameGrant): void {
    this.ctx.storage.kv.put(`${frameCodePrefix}seal:${hash}`, grant);
  }

  /**
   * Whether `userId`'s page may ask the App one more thing now
   * (`pageLimits.requests`). Asked before the request is read, so one
   * that is refused or malformed counts too.
   */
  admitRequest(userId: string): boolean {
    const now = Date.now();
    const admitted = this.#requests.take(userId, now, 1);
    if (!admitted) {
      this.#refused.requests += 1;
      // One line a minute for whoever audits it, not one a request.
      if (now - this.#refused.loggedAt >= refusalLogMs) {
        log.warn("page.requests_limited", {
          appId: this.#app,
          refused: this.#refused.requests,
        });
        this.#refused = { requests: 0, loggedAt: now };
      }
    }
    return admitted;
  }

  /**
   * Whether `userId`'s page may send one more chunk of a file now
   * (`fileLimits.chunkRequests`): asked before the chunk is read or
   * anything is looked up, so a refused, duplicate or malformed chunk
   * counts too. Refusals reach the log at most once a minute.
   */
  admitChunk(userId: string): boolean {
    const now = Date.now();
    const admitted = this.#chunks.take(userId, now);
    if (!admitted) {
      this.#refusedChunks.chunks += 1;
      if (now - this.#refusedChunks.loggedAt >= refusalLogMs) {
        log.warn("app_file.chunks_limited", {
          appId: this.#app,
          refused: this.#refusedChunks.chunks,
        });
        this.#refusedChunks = { chunks: 0, loggedAt: now };
      }
    }
    return admitted;
  }

  /**
   * Whether one more report of `userId`'s page is kept now: within what
   * one person's pages may report, and all of the App's together. One
   * that isn't is only counted. The count reaches the log at once the
   * first time and at most once a minute after, so a flood of reports
   * writes one number, not a record each.
   */
  async admitReport(userId: string): Promise<boolean> {
    const now = Date.now();
    // Asked of the App's bucket first, taken from it last: a report the
    // App has no room for must not use up the person's own.
    const admitted =
      this.#appReports.has(appBucket, now) &&
      this.#callerReports.take(userId, now) &&
      this.#appReports.take(appBucket, now);
    if (!admitted) {
      await this.#dropReport(now);
    }
    return admitted;
  }

  /**
   * Counts one report as dropped unread: written to the log at once the
   * first time, and at most once a minute after.
   */
  async #dropReport(now: number): Promise<void> {
    this.#errorLog.suppress();
    if (
      !this.#suppressed.writing &&
      now - this.#suppressed.writtenAt >= suppressedWriteMs
    ) {
      await this.#writeSuppressed(now);
    }
  }

  /**
   * Writes the count of dropped reports to the log. The time of the write
   * moves on only once the log has it: after one that fails, the next
   * dropped report tries again.
   */
  async #writeSuppressed(now: number): Promise<void> {
    this.#suppressed.writing = true;
    try {
      const reports = await this.#errorLog.writeSuppressed();
      this.#suppressed.writtenAt = now;
      // One line for the operator too, as often as the number is written.
      if (reports > 0) {
        log.warn("page.reports_suppressed", { appId: this.#app, reports });
      }
    } finally {
      this.#suppressed.writing = false;
    }
  }

  /** Adds an admitted report to the App's error log (app-error-log.ts). */
  async logError(reported: ReportedProblem): Promise<void> {
    await this.#errorLog.add(reported);
  }

  /**
   * The App's error log, with every report dropped so far counted.
   * Reading it writes nothing: the count is written only as reports are
   * dropped, at most once a minute (`admitReport`).
   */
  async errors(): Promise<AppErrorLog> {
    return await this.#errorLog.read();
  }

  /**
   * Takes core's socket for a connection that follows the App's live
   * queries (app-followers.ts): told by the methods below what to look at
   * again.
   */
  override fetch(request: Request): Response {
    return acceptAppFollower(this.ctx, request);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }

  /**
   * Tells the connections of `userIds` (of everyone, when `null`) that
   * follow the App's live queries that their role in it may have dropped
   * (access-revocations.ts): each checks again now, and clears what its
   * pages show if it has. Returns at once, with how many it told.
   */
  accessRevoked(userIds: readonly string[] | null): number {
    return tellAppFollowers(this.ctx, { revoked: true }, userIds);
  }

  /**
   * Tells every connection that follows the App that another of its
   * versions was made current (apps.ts, `activateVersion`): each tells the
   * pages that follow its version (pages-rpc.ts, `watchVersion`), which
   * read it again as their person. Returns at once, with how many it told.
   */
  versionChanged(): number {
    return tellAppFollowers(this.ctx, { versionChanged: true }, null);
  }

  /**
   * Tells the connections of `userId` that follow the App's live queries
   * that their independent runs the App started changed (run-changes.ts,
   * `tellQueryFollowers`): each reads its workflow queries of the App
   * again, as its person. Returns at once, with how many it told.
   */
  workflowRunsChanged(userId: string): number {
    return tellAppFollowers(this.ctx, { runsChanged: true }, [userId]);
  }

  /**
   * Tells every connection that follows the App's live queries that what
   * the App may start may have changed (a permission of the App granted or
   * revoked, permissions.ts): each reads its workflow queries
   * of the App again, as its person, so a page's `canStart` and
   * `canCancel` follow the grant (page-workflows.ts). Returns at once,
   * with how many it told.
   */
  workflowPolicyChanged(): number {
    return tellAppFollowers(this.ctx, { runsChanged: true }, null);
  }

  /**
   * Tells every connection that follows the App's live queries that a
   * decision of an independent run the App started opened, closed or was
   * answered (run-changes.ts, `tellDecisionFollowers`): each reads its
   * decision queries of the App again, as its person, since a decision
   * asks people other than its run's. Nothing of the decision goes with
   * it. Returns at once, with how many it told.
   */
  workflowDecisionsChanged(): number {
    return tellAppFollowers(this.ctx, { decisionsChanged: true }, null);
  }

  /**
   * Counts one read of the platform's statistics by a sealed function
   * (resource-grasp.ts) against the App's minute, all the App's calls
   * together. `statistics.rate_limited` past it. Each call's own bound is
   * core's (the invocation's counts).
   */
  claimStatisticMinute(): void {
    const minute = Math.floor(Date.now() / 60_000);
    if (this.#statisticsMinute.minute !== minute) {
      this.#statisticsMinute = { minute, read: 0 };
    }
    const { perCall, perMinute } = statisticReadLimitsOf(
      this.env.STATISTICS_READ_LIMITS
    );
    if (this.#statisticsMinute.read >= perMinute) {
      throw statisticErrors.create("statistics.rate_limited", {
        perCall,
        perMinute,
      });
    }
    this.#statisticsMinute.read += 1;
  }

  /**
   * Whether a sealed function's platform read refused past its bounds is
   * the App's first in this minute, the one audited, so a loop can't
   * flood the audit log.
   */
  limitedReadAuditDue(): boolean {
    const minute = Math.floor(Date.now() / 60_000);
    if (this.#limitedAuditMinute === minute) {
      return false;
    }
    this.#limitedAuditMinute = minute;
    return true;
  }
}
