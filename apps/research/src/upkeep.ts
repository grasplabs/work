import type { AnonymousBenchmark } from "@grasp-os/shared/interview-lab";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import type { AccessLog } from "./access-log.ts";
import type { ResearchAudio } from "./audio.ts";
import { benchmarks } from "./db/schema.ts";
import type { InterviewStore } from "./interviews.ts";
import { nextRateLimitExpiry, pruneRateLimits } from "./invitations.ts";
import { reviewInput } from "./progress.ts";
import {
  ProviderError,
  evaluateInterview,
  grader,
  supportsRubric,
  unknownConfiguration,
} from "./providers.ts";
import { benchmarkOf, noticeFor } from "./record.ts";
import type { StudyInterview } from "./record.ts";
import { reviewConfig } from "./settings.ts";
import type { Settings } from "./settings.ts";

const minute = 60_000;
const hour = 60 * minute;
// Each alarm deletes and erases at most this many interviews of each kind,
// then runs again for the rest.
const batchSize = 100;
// A review runs at most three times on the same transcript: once, then
// again a minute and five minutes after a provider that was throttled,
// down or too slow. Staff can ask again after that.
const reviewRetries = [minute, 5 * minute] as const;

// A review needs the grader's key, a current notice for a guided role,
// and a rubric the grader still has. Never the interviewer version: an
// archived one is still reviewed.
const reviewEnabled = (
  record: StudyInterview,
  config: Awaited<ReturnType<typeof reviewConfig>>
) =>
  config.LAB_MISTRAL_KEY !== undefined &&
  (!record.personaVersion?.factGuides || record.notice === noticeFor(record)) &&
  supportsRubric(
    record.configuration?.rubricRevision ?? unknownConfiguration.rubricRevision
  );

/** What falls due in the study, for its alarm: erasure first, then a review. */
export class Upkeep {
  readonly #db: DrizzleSqliteDODatabase;
  readonly #audio: ResearchAudio;
  readonly #interviews: InterviewStore;
  readonly #accessLog: AccessLog;
  #reviewing: string | null = null;

  constructor(
    db: DrizzleSqliteDODatabase,
    stores: {
      audio: ResearchAudio;
      interviews: InterviewStore;
      accessLog: AccessLog;
    }
  ) {
    this.#db = db;
    this.#audio = stores.audio;
    this.#interviews = stores.interviews;
    this.#accessLog = stores.accessLog;
  }

  /** When the first thing falls due, if anything will. */
  nextDue(): number | null {
    const times = [
      this.#interviews.nextDue(),
      this.#audio.nextCleanup(),
      nextRateLimitExpiry(this.#db),
      this.#accessLog.nextExpiry(),
    ].filter((at) => at !== null);
    return times.length ? Math.min(...times) : null;
  }

  /** Whether an AI review of `id` is under way. */
  isReviewing(id: string) {
    return this.#reviewing === id;
  }

  /**
   * Does what is due, and says when the alarm may run again at the
   * earliest. After a failure that is an hour on: a row that fails every
   * time, still due, would otherwise run the alarm again and again.
   */
  async run(env: Settings): Promise<number | undefined> {
    const now = Date.now();
    try {
      // Erasure first: nothing after it may keep what is due to go.
      this.#accessLog.prune(now);
      pruneRateLimits(this.#db, now);
      const cleared = this.#expire(now);
      this.#eraseContacts(now);
      await this.#audio.clean(env.RESEARCH_AUDIO);
      await this.#review(env, now);
      return cleared ? undefined : now + hour;
    } catch {
      console.error("research.alarm_failed");
      return now + hour;
    }
  }

  // Only an interview that runs its course leaves its statistics. Deleting,
  // withdrawing or revoking it earlier leaves nothing. One that can't be
  // summed up, or even read, is still deleted on time, and one that fails
  // leaves the others to go ahead. Says whether every one went.
  #expire(now: number) {
    let cleared = true;
    for (const id of this.#interviews.expired(now, batchSize)) {
      let benchmark: AnonymousBenchmark | null = null;
      try {
        const expired = this.#interviews.read(id);
        benchmark = expired ? benchmarkOf(expired) : null;
      } catch {
        console.error("research.benchmark_failed");
      }
      try {
        this.#db.transaction(() => {
          if (benchmark) {
            this.#db
              .insert(benchmarks)
              .values({
                id: crypto.randomUUID(),
                dataJson: JSON.stringify(benchmark),
              })
              .run();
          }
          this.#audio.remove(id);
          this.#interviews.erase(id);
        });
      } catch {
        console.error("research.expiry_failed");
        cleared = false;
      }
    }
    return cleared;
  }

  #eraseContacts(now: number) {
    for (const id of this.#interviews.contactsDue(now, batchSize)) {
      try {
        const record = this.#interviews.live(id);
        if (!record) {
          // An index row without its interview must never stay due.
          this.#interviews.setContactDue(id, null);
          continue;
        }
        // Persist the redaction applied on read. Schedule once after the batch.
        this.#interviews.write(record);
      } catch {
        // Tried again in an hour, not at once: the alarm would otherwise
        // run again and again on the one that fails.
        console.error("research.contact_erasure_failed");
        this.#interviews.setContactDue(id, now + hour);
      }
    }
  }

  async #review(env: Settings, now: number) {
    const id = this.#interviews.reviewDue(now);
    const record = id === undefined ? undefined : this.#interviews.live(id);
    if (!record) {
      return;
    }
    if (!record.state.progress) {
      record.reviewAt = null;
      this.#interviews.write(record);
      return;
    }
    // Before the paid call, count the run and schedule its retry, so an
    // eviction mid-call retries, at most the runs a transcript gets,
    // rather than calling again at once or never. A newer revision or
    // deletion wins the race.
    record.reviewAttempts += 1;
    const retry = reviewRetries[record.reviewAttempts - 1];
    record.reviewAt = retry === undefined ? null : now + retry;
    record.reviewStatus = retry === undefined ? "failed" : "pending";
    this.#interviews.write(record);
    // Alarms are serialized. While this object is live, show the in-flight
    // review and refuse manual retries. After eviction staff can retry.
    this.#reviewing = record.id;
    try {
      const config = await reviewConfig(env);
      const unchanged = (live: StudyInterview | undefined) =>
        live !== undefined &&
        !live.revoked &&
        live.reviewAttempts === record.reviewAttempts &&
        reviewInput(live.state) === reviewInput(record.state);
      if (!unchanged(this.#interviews.live(record.id))) {
        return;
      }
      let outcome:
        | Awaited<ReturnType<typeof evaluateInterview>>
        | ProviderError
        | null = null;
      if (reviewEnabled(record, config)) {
        outcome = await evaluateInterview(
          config,
          record.invite.kind,
          record.state.progress,
          record.state.corrected,
          record.personaVersion,
          record.invite.persona?.variant
        ).catch((error: unknown) =>
          error instanceof ProviderError
            ? error
            : new ProviderError("mistral", "schema")
        );
      }
      const current = this.#interviews.live(record.id);
      if (!current || !unchanged(current)) {
        return;
      }
      if (outcome === null || outcome instanceof ProviderError) {
        const retrying =
          outcome?.transient === true && current.reviewAt !== null;
        if (!retrying) {
          current.reviewAt = null;
          current.reviewStatus =
            outcome === null || outcome.unavailable ? "unavailable" : "failed";
        }
      } else {
        current.discovered = outcome.discovered;
        current.roleReview = outcome.roleReview;
        current.review = outcome.review;
        current.grader = grader;
        current.findings = outcome.findings;
        current.reviewStatus = "ready";
        current.reviewAt = null;
      }
      this.#interviews.write(current);
    } finally {
      this.#reviewing = null;
    }
  }
}
