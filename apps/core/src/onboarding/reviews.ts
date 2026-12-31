import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { interviewReviewSchema } from "@grasp-os/shared/interview-review";
import type { ReviewTotals } from "@grasp-os/shared/interview-review";
import { log } from "@grasp-os/shared/log";
import { jsonOf } from "@grasp-os/shared/request-body";
import {
  and,
  asc,
  eq,
  gte,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import {
  drawFailures,
  interviewReviews,
  interviewStates,
  links,
  participations,
} from "../db/onboarding/schema.ts";
import {
  reviewedFromNotice,
  reviewInterview,
  reviewTotalsOf,
} from "./interview-review.ts";
import {
  givenUpAt,
  intakeRetryMs,
  intakeTriesMax,
  proposeClaimMs,
} from "./retries.ts";
import type { Took } from "./usage.ts";

// The reviews of agreed interviews, in the onboarding's object's SQLite
// (store.ts): whose is due, asking for it (interview-review.ts, which says
// who may read what), keeping it, and what they come to.

/**
 * Whose interview may be reviewed (GRA-2604, interview-review.ts), over
 * `interview_states` joined with `participations`: one that counts
 * (`agreedAt`), of someone taking part who hasn't withdrawn, who agreed
 * to take part under a notice that tells them of the review
 * (`reviewedFromNotice`) before the interview began. One begun under an
 * older notice never is, though they agree to the new one later to add
 * something.
 */
const reviewable = and(
  isNotNull(interviewStates.agreedAt),
  isNull(participations.withdrawnAt),
  gte(participations.notice, reviewedFromNotice),
  isNotNull(interviewStates.startedAt),
  lte(participations.at, interviewStates.startedAt)
);

/** What the reviews take from the store they are part of (store.ts). */
export interface ReviewsHost {
  env: () => Env;
  /** `person`'s interview as it is kept, or null when there is none to read. */
  progressOf: (person: string) => InterviewProgress | null;
  /** Counts what a model call took, at `at`. */
  meter: (took: Took, at: string) => void;
}

/** The reviews of agreed interviews, in the onboarding's object's storage. */
export class OnboardingReviews {
  readonly #storage: DurableObjectStorage;
  readonly #db: DrizzleSqliteDODatabase;
  readonly #host: ReviewsHost;

  constructor(
    storage: DurableObjectStorage,
    db: DrizzleSqliteDODatabase,
    host: ReviewsHost
  ) {
    this.#storage = storage;
    this.#db = db;
    this.#host = host;
  }

  /**
   * Whose agreed interviews are owed a review (`next`), the longest
   * waiting first, with when each is due: someone taking part, not
   * withdrawn, whose interview counts (`agreedAt`, as every step that
   * reads what was said goes by) and has no review yet. One asked or
   * failed is due once its row in `draw_failures` says so; one given up
   * never is.
   */
  due(): { person: string; after: number }[] {
    return this.#db
      .select({
        person: interviewStates.person,
        after: drawFailures.after,
      })
      .from(interviewStates)
      .innerJoin(
        participations,
        eq(participations.person, interviewStates.person)
      )
      .leftJoin(
        interviewReviews,
        eq(interviewReviews.person, interviewStates.person)
      )
      .leftJoin(
        drawFailures,
        eq(drawFailures.item, sql`'review:' || ${interviewStates.person}`)
      )
      .where(
        and(
          reviewable,
          isNull(interviewReviews.person),
          or(isNull(drawFailures.after), ne(drawFailures.after, givenUpAt))
        )
      )
      .orderBy(asc(interviewStates.agreedAt), asc(interviewStates.person))
      .all()
      .map(({ person, after }) => ({
        person,
        after: after === null ? 0 : Date.parse(after),
      }));
  }

  /**
   * Which of `person`'s interviews a review would be of: its start, its
   * agreement, how often something they approved stopped counting, and the
   * version of what is kept of it, which every save and every erasure in it
   * moves on (`links.version`); or null when none may be reviewed
   * (`reviewable`). A review written while it changed (a delete, a new
   * start, a withdrawal, a line taken out, a fact edited or revoked) is of
   * another, and is thrown away.
   */
  #mark(person: string): string | null {
    const [row] = this.#db
      .select({
        startedAt: interviewStates.startedAt,
        agreedAt: interviewStates.agreedAt,
        revocations: interviewStates.revocations,
        version: links.version,
      })
      .from(interviewStates)
      .innerJoin(
        participations,
        eq(participations.person, interviewStates.person)
      )
      .leftJoin(links, eq(links.person, interviewStates.person))
      .where(and(eq(interviewStates.person, person), reviewable))
      .all();
    if (row === undefined) {
      return null;
    }
    return `${row.startedAt ?? ""}|${row.agreedAt}|${row.revocations}|${String(row.version ?? "")}`;
  }

  /** Takes out `person`'s review, and its tries, in the caller's transaction. */
  forget(person: string): void {
    this.#db
      .delete(interviewReviews)
      .where(eq(interviewReviews.person, person))
      .run();
    this.#db
      .delete(drawFailures)
      .where(eq(drawFailures.item, `review:${person}`))
      .run();
  }

  /**
   * Reviews the next agreed interview owed one (GRA-2604,
   * interview-review.ts), for Grasp's staff: claimed first, past the longest
   * a model call takes (its row in `draw_failures`), so no second run asks
   * it meanwhile and a run cut off asks again once the claim runs out; then
   * asked, from the lines they kept. Kept only while the same interview
   * stands (`#mark`). Each claim counts as a try, as a team's intake does
   * (store.ts `#intakeDue`), so a run cut off is tried again on the same
   * back-off (`intakeRetryMs`) rather than at once, ahead of everything
   * behind it; what fails, is cut off or doesn't fit the review's schema is
   * given up after the same most tries (`intakeTriesMax`): that interview
   * stays without a review, and nothing waits on it. Returns whose it
   * reviewed or tried, or null.
   */
  async next(now: number = Date.now()): Promise<string | null> {
    const due = this.due().find(({ after }) => after <= now);
    if (due === undefined) {
      return null;
    }
    const { person } = due;
    const item = `review:${person}`;
    // Read again at each step, as the call may take a minute: `now` is a
    // test's to move.
    const started = Date.now();
    const clock = (): number => now + Date.now() - started;
    const [failed] = this.#db
      .select({ tries: drawFailures.tries })
      .from(drawFailures)
      .where(eq(drawFailures.item, item))
      .all();
    const tried = failed?.tries ?? 0;
    const mark = this.#mark(person);
    const [state] = this.#db
      .select({ kind: interviewStates.kind })
      .from(interviewStates)
      .where(eq(interviewStates.person, person))
      .all();
    const progress = this.#host.progressOf(person);
    if (
      mark === null ||
      state === undefined ||
      progress === null ||
      tried >= intakeTriesMax
    ) {
      // Nothing it could be written from, as the interview is kept, or
      // every try used, the last ones cut off before any could fail: given
      // up, so it isn't due again and again.
      if (tried >= intakeTriesMax) {
        log.error("onboarding.review_failed", {
          tries: tried,
          error: "cut_off",
        });
      }
      this.#db
        .insert(drawFailures)
        .values({ item, tries: tried, after: givenUpAt })
        .onConflictDoUpdate({
          target: drawFailures.item,
          set: { after: givenUpAt },
        })
        .run();
      return person;
    }
    // Claimed before the model is asked, and counted as a try.
    const tries = tried + 1;
    const wait = intakeRetryMs(tries);
    const claimed = new Date(
      clock() + Math.max(proposeClaimMs, wait ?? 0)
    ).toISOString();
    this.#db
      .insert(drawFailures)
      .values({ item, tries, after: claimed })
      .onConflictDoUpdate({
        target: drawFailures.item,
        set: { tries, after: claimed },
      })
      .run();
    const at = new Date(clock()).toISOString();
    try {
      const review = await reviewInterview(
        this.#host.env(),
        {
          kind: state.kind,
          lines: progress.lines
            .filter((line) => line.removed !== true)
            .map(({ from, text }) => ({ from, text })),
          phase: progress.phase,
          // As the admin counts them: kept, and taken out (erased too).
          facts: progress.facts.filter((fact) => fact.out !== true).length,
          out: progress.facts.filter((fact) => fact.out === true).length,
        },
        (took) => {
          this.#host.meter(took, at);
        }
      );
      this.#storage.transactionSync(() => {
        // Deleted, begun anew, withdrawn or edited meanwhile: kept for
        // none of it. Whatever stands now is due again, or not at all.
        // Only this run's own claim goes: the change may have taken it
        // already (`forget`), and a later run claimed it anew.
        if (this.#mark(person) !== mark) {
          this.#db
            .delete(drawFailures)
            .where(
              and(
                eq(drawFailures.item, item),
                eq(drawFailures.tries, tries),
                eq(drawFailures.after, claimed)
              )
            )
            .run();
          return;
        }
        this.#db
          .insert(interviewReviews)
          .values({
            person,
            review: JSON.stringify(review),
            at: new Date(clock()).toISOString(),
          })
          .onConflictDoNothing()
          .run();
        this.#db.delete(drawFailures).where(eq(drawFailures.item, item)).run();
      });
    } catch (error) {
      log.error("onboarding.review_failed", {
        tries,
        error: error instanceof Error ? error.name : "unknown",
      });
      const after =
        wait === undefined ? givenUpAt : new Date(clock() + wait).toISOString();
      // Only on this run's own claim, in the one statement: an interview
      // gone or begun anew meanwhile took its row with it (`forget`), and
      // a later run, once this one's claim ran out, claimed it anew or
      // wrote its review and took the row.
      this.#db
        .update(drawFailures)
        .set({ after })
        .where(
          and(
            eq(drawFailures.item, item),
            eq(drawFailures.tries, tries),
            eq(drawFailures.after, claimed)
          )
        )
        .run();
    }
    return person;
  }

  /**
   * What the interviews' reviews come to, for Grasp's staff (GRA-2604):
   * totals only, never whose, and none while too few are reviewed
   * (`reviewTotalsOf`). Each review as its schema reads it; one this core
   * can't read counts as none.
   */
  totals(): ReviewTotals | null {
    return reviewTotalsOf(
      this.#db
        .select({ review: interviewReviews.review })
        .from(interviewReviews)
        .all()
        .flatMap(({ review }) => {
          const read = interviewReviewSchema.safeParse(jsonOf(review));
          return read.success ? [read.data] : [];
        })
    );
  }
}
