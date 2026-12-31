import type { SkillLookup } from "@grasp-os/brain/skill-needs";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { allInOrder } from "@grasp-os/shared/in-order";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { skillErrors } from "@grasp-os/shared/skills";
import { stripIgnorables } from "@grasp-os/shared/visible-text";
import { z } from "zod";

import { normalizedEmail } from "../auth/erased-people.ts";
import { memberOf } from "../auth/identity.ts";
import type { Acting } from "../auth/identity.ts";
import { runOf } from "../workflows/resource-run-rows.ts";
import { stopResourceRun } from "../workflows/resource-run-stops.ts";
import { resourceRunFor } from "../workflows/resource-runs.ts";
import { requireWorkflowRole } from "../workflows/resources.ts";
import { startWorkflow } from "../workflows/starts.ts";
import { onlyLooksUp } from "../workflows/versions.ts";
import { mayAllRead } from "./access.ts";

// What is true right now, for a teammate's reply: the workflow a company
// skill names is run once and answers what an app says of the person the
// reply goes to. What could go wrong, and what stops it:
//
// - A mail that steers what is looked up: nothing of it goes in. The run
//   takes the address the reply goes to, and no more.
// - One customer told about another: each record states the address it
//   belongs to, and those of any other are dropped here, whatever the
//   workflow searched for. That holds as long as the address is the app's
//   own word, so a workflow may put the one it was asked for nowhere but in
//   its question to an app (`onlyLooksUp`). One that still finds something
//   for nobody, or for nobody at the company's own domain, is refused too.
//   What is left: an app that repeats the question in its answer, and a
//   workflow that writes that on the records. Core can't tell it from the
//   record's own address, so the guide says it to who builds the workflow,
//   and an admin approves the skill with that version in it.
// - One customer told about another they share a name with: a workflow that
//   finds the customer by address, and then the orders by something the
//   customer can set there, such as a name, puts the right address on the
//   wrong orders. It has to go on by the app's own ID. Core can't hold it to
//   that: an app may call its ID anything, and orders found by it may state
//   no address to compare. So the guide says this too.
// - A lookup that changes something: the workflow does nothing but read, as
//   its version was sealed, and only the version an admin approved starts.
//   Connect refuses a change at the call itself too (`readOnly`).
// - Somebody shown what they may not read: it runs for the teammate's owner,
//   with their role in the workflow, and only while everyone who checks the
//   reply may read what the workflow reads.

/** What was looked up for a reply: what each record says, without its address. */
export interface Found extends SkillLookup {
  records: z.infer<typeof saysSchema>;
}

/** What came of a lookup: `refused` when asking again answers the same, `silent` when it may not. */
export type LookedUp = Found | "refused" | "silent";

/** How long a reply waits for what is looked up, and how often it asks. */
const waitMostMs = 10_000;
const askEveryMs = 250;
/** Most characters of what was found, as the writer reads it. */
const foundMax = 16_000;

/** What keeps a workflow from starting for a while, and passes by itself. */
const passing: ReadonlySet<string> = new Set([
  "workflow.paused",
  "workflow.run_limit",
  "connect.server_unavailable",
]);

const saysSchema = z.array(z.record(z.string(), z.json()));
const answerSchema = z.strictObject({
  records: z.array(z.object({ address: z.string() }).catchall(z.json())),
});

/** What `workflow` answers for `address`, as `person` runs it; null when it fails or takes too long. Throws once `signal` aborts. */
const answered = async (
  env: Env,
  person: Acting,
  { workflow, version }: SkillLookup,
  address: string,
  signal?: AbortSignal
) => {
  signal?.throwIfAborted();
  // A key of its own: what an earlier run found is no answer to what holds now.
  const { runId } = await startWorkflow(
    env,
    { type: "person", person },
    workflow,
    { expected: version, args: { address }, key: crypto.randomUUID() }
  );
  const until = Date.now() + waitMostMs;
  let row = await runOf(env, runId);
  try {
    while (!row?.endedAt) {
      if (Date.now() >= until) {
        return null;
      }
      // oxlint-disable-next-line no-await-in-loop -- looks again until it ended
      await scheduler.wait(askEveryMs, { signal });
      // oxlint-disable-next-line no-await-in-loop
      row = await runOf(env, runId);
    }
  } finally {
    // Nobody waits for it any more, and a run left going counts toward its person's most.
    if (row && !row.endedAt) {
      await stopResourceRun(env, person.actor ?? actorOf(person), row);
    }
  }
  const { status, result } = await resourceRunFor(env, person, workflow, runId);
  if (status !== "completed") {
    return null;
  }
  const answer = answerSchema.safeParse(result);
  return answer.success ? answer.data.records : null;
};

/**
 * What `lookup` finds now of whom the reply goes to (`address`), for a
 * teammate: started for its owner and audited as its own (`actor`), and only
 * while each of `reviewers` may read it. It never fails what it is asked for.
 */
export const lookUp = async (
  env: Env,
  {
    actor,
    reviewers,
    address,
    lookup,
    signal,
  }: {
    actor: Extract<AuditActor, { type: "teammate" }>;
    reviewers: readonly string[];
    address: string;
    lookup: SkillLookup;
    /** Stops looking, and the run, once nobody wants the answer. */
    signal?: AbortSignal | undefined;
  }
): Promise<LookedUp> => {
  try {
    const [owner, may] = await Promise.all([
      memberOf(env, actor.ownerId),
      mayAllRead(env, reviewers, lookup.workflow),
    ]);
    if (owner === undefined || may === "changed") {
      return "refused";
    }
    if (may === "unavailable") {
      return "silent";
    }
    const records = await answered(
      env,
      { ...owner, actor },
      lookup,
      address,
      signal
    );
    const theirs = records?.flatMap(({ address: whose, ...says }) =>
      normalizedEmail(whose) === normalizedEmail(address) ? [says] : []
    );
    if (theirs === undefined) {
      log.warn("teammate.lookup_unanswered", { workflow: lookup.workflow });
      return "silent";
    }
    // Left out in part, it would read as all there is; asking again answers the same.
    if (JSON.stringify(theirs).length > foundMax) {
      log.warn("teammate.lookup_unanswered", { workflow: lookup.workflow });
      return "refused";
    }
    return {
      ...lookup,
      // An app holds what a customer typed too: nobody is told what can't be seen.
      records: saysSchema.parse(
        JSON.parse(stripIgnorables(JSON.stringify(theirs), "emoji"))
      ),
    };
  } catch (error) {
    signal?.throwIfAborted();
    log.warn("teammate.lookup_failed", errorFields(error));
    return isExpectedError(error) && !passing.has(error.code)
      ? "refused"
      : "silent";
  }
};

/** The records of a lookup as one text, the same in whatever order. */
const textOf = ({ records }: Found): string =>
  canonicalJson(records.map((record) => canonicalJson(record)).toSorted());

/** Whether two lookups found the same, in whatever order. */
export const sameFound = (one: Found, other: Found): boolean =>
  textOf(one) === textOf(other);

/**
 * What a lookup found, hashed: all that is kept of it where only `sameFound` is
 * asked later (home/knowledge.ts).
 */
export const saidIn = async (found: Found): Promise<string> =>
  await sha256Hex(textOf(found));

/**
 * Refuses a skill of `by`'s whose workflow isn't fit to look things up with:
 * one that does more than read, or that finds something for an address nobody
 * has, elsewhere or at `by`'s own domain, which most of a company's apps know.
 * Asked once, as it is shared: a version never changes.
 */
export const requireLookup = async (
  env: Env,
  by: Identity,
  lookup: SkillLookup
): Promise<void> => {
  let records: Awaited<ReturnType<typeof answered>> = null;
  try {
    await requireWorkflowRole(env, by, lookup.workflow, "user");
    // Before it runs: one that changes something is never tried.
    if (await onlyLooksUp(env, lookup.workflow, lookup.version)) {
      const nobody = `nobody-${crypto.randomUUID()}`;
      const own = by.email.slice(by.email.lastIndexOf("@"));
      const answers = await allInOrder(
        ["@example.invalid", own].map(
          async (domain) =>
            await answered(env, by, lookup, `${nobody}${domain}`)
        )
      );
      records = answers.includes(null)
        ? null
        : answers.flatMap((found) => found ?? []);
    }
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
  }
  if (records === null) {
    throw skillErrors.create("skills.lookup_unfit");
  }
  if (records.length > 0) {
    throw skillErrors.create("skills.lookup_loose");
  }
};
