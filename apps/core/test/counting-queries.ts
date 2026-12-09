import { env } from "cloudflare:workers";

import { isDrainQuery } from "../src/audit-outbox.ts";
import { countingQueries as counting } from "../src/db/d1.ts";

/**
 * Core's database, counting the queries it runs as D1 counts them against
 * an invocation (`queriesPerInvocationMax`, d1.ts `countingQueries`). Pass
 * `{ ...env, DB: db }` to the code under test, then read `queries()`.
 * What a Durable Object it calls runs is its own invocation's, and isn't
 * counted. Nor is the audit drain a write starts in the background
 * (`isDrainQuery`), which may run while the code is measured or after: its
 * three queries at most are counted apart, by the code that charges them
 * (event-waits.ts `drainQueries`).
 */
export const countingQueries = () =>
  counting(env.DB, (query) => !isDrainQuery(query));
