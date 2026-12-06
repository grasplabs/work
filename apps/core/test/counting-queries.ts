import { env } from "cloudflare:workers";

import { countingQueries as counting } from "../src/db/d1.ts";

/**
 * A statement of the audit drain a write starts in the background
 * (audit-outbox.ts `drainSoon`): its take and settle of core's outbox and
 * its notes of what is handed over. A write's own event goes into the
 * outbox by an insert, in the write's batch, which counts.
 */
const isDrains = (query: string): boolean =>
  /^\s*(?:select|delete)\b[\s\S]*\baudit_outbox\b/iu.test(query) ||
  /\b(?:audit_outbox_rejected|brain_hand_overs)\b/iu.test(query);

/**
 * Core's database, counting the queries it runs as D1 counts them against
 * an invocation (`queriesPerInvocationMax`, d1.ts `countingQueries`). Pass
 * `{ ...env, DB: db }` to the code under test, then read `queries()`.
 * What a Durable Object it calls runs is its own invocation's, and isn't
 * counted. Nor is the audit drain a write starts in the background
 * (`isDrains`), which may run while the code is measured or after: its
 * three queries at most are counted apart, by the code that charges them
 * (event-waits.ts `drainQueries`).
 */
export const countingQueries = () =>
  counting(env.DB, (query) => !isDrains(query));
