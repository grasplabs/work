import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  dayFrom,
  monthSpan,
  unansweredIn,
} from "@grasp-os/shared/stephen-requests";
import type {
  MonthBilled,
  StephenRequest,
  StephenRequestsApi,
  StephenWeek,
} from "@grasp-os/shared/stephen-requests";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { companyDay } from "./channels/stephen-requests.ts";
import { stephenRequestQuestions, stephenRequests } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// Stephen's requests as owners and admins read them (GRA-1267, GRA-1275):
// Stephen's week in Settings › Chat apps, and this month's billed
// requests for Settings › Billing.
// Built from the request records (channels/stephen-requests.ts) with
// @grasp-os/shared/stephen-requests.
//
// Threat model: re-identifying a person through small groups.
//
// - A group that points at a few people: a question is named only once
//   five or more people asked it (`unansweredIn`). A name follows the week
//   it is shown with, never the whole list: it goes again when its people
//   fall under five, an erased person's requests going with them.
// - Anyone else reading it: admins only, Grasp staff's every view audited
//   (staff-audit.ts); members get `role.forbidden`.
// - Words: none are kept (channels/stephen-requests.ts).

const requireReader = (by: Identity): void => {
  if (!isAdmin(by.role)) {
    throw roleErrors.create("role.forbidden");
  }
};

/** The requests of the days from `from` to `to`. */
const requestsIn = async (
  env: Env,
  from: string,
  to: string
): Promise<StephenRequest[]> =>
  await drizzle(env.DB)
    .select({
      day: stephenRequests.day,
      personId: stephenRequests.personId,
      outcome: stephenRequests.outcome,
      topic: stephenRequests.topicId,
      question: stephenRequests.questionId,
    })
    .from(stephenRequests)
    .where(and(gte(stephenRequests.day, from), lte(stephenRequests.day, to)));

/** The wording and role of the questions `ids` names. */
const questionsNamed = async (
  env: Env,
  ids: readonly string[]
): Promise<{ id: string; name: string; role: string | null }[]> => {
  if (ids.length === 0) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({
      id: stephenRequestQuestions.id,
      name: stephenRequestQuestions.wording,
      role: stephenRequestQuestions.role,
    })
    .from(stephenRequestQuestions)
    .where(inList(stephenRequestQuestions.id, [...new Set(ids)]));
  return rows;
};

/**
 * The requests billed this month, counted in the database: one number
 * for Settings › Billing, without the report.
 */
const billedOf = async (env: Env): Promise<MonthBilled> => {
  const month = monthSpan(await companyDay(env));
  const counted = await drizzle(env.DB)
    .select({ billed: sql<number>`count(*)` })
    .from(stephenRequests)
    .where(
      and(
        gte(stephenRequests.day, month.from),
        lte(stephenRequests.day, month.to),
        // Billed: what he finished.
        eq(stephenRequests.outcome, "done")
      )
    )
    .get();
  return { billed: counted?.billed ?? 0 };
};

/** Stephen's week, for the card in Settings › Chat apps. */
const weekOf = async (env: Env): Promise<StephenWeek> => {
  const today = await companyDay(env);
  const from = dayFrom(today, -29);
  const requests = await requestsIn(env, from, today);
  const weekFrom = dayFrom(today, -6);
  const asked = new Set(
    requests
      .filter(({ day }) => day >= weekFrom)
      .map(({ personId }) => personId)
  ).size;
  const unanswered = unansweredIn(requests, { from, to: today });
  const questions = await questionsNamed(
    env,
    unanswered.map(({ question }) => question)
  );
  const named = new Map(questions.map((row) => [row.id, row]));
  return {
    asked,
    unanswered: unanswered.flatMap(({ question, people }) => {
      const row = named.get(question);
      return row === undefined
        ? []
        : [{ question, wording: row.name, people, role: row.role }];
    }),
  };
};

/** A signed-in person's `stephenRequests`. */
export class StephenRequestsRpc
  extends CoreRpcTarget
  implements StephenRequestsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async billed(): Promise<MonthBilled> {
    return await withPerson(this.#check, async (by) => {
      requireReader(by);
      return await billedOf(this.#env);
    });
  }

  async week(): Promise<StephenWeek> {
    return await withPerson(this.#check, async (by) => {
      requireReader(by);
      return await weekOf(this.#env);
    });
  }
}
