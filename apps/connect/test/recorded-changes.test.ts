import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { pruneCallChanges } from "../src/calls/recorded-changes.ts";
import { callChanges } from "../src/db/schema.ts";

const dayMs = 24 * 60 * 60 * 1000;

/** A change a call made `days` ago, named after its age. */
const changeOfAge = (days: number): typeof callChanges.$inferInsert => ({
  id: `${days} days`,
  requestId: crypto.randomUUID(),
  connectionId: "connection",
  action: "drives.items.workbook.tables.rows.itemAt.range.update",
  onBehalfOf: "anna",
  change: JSON.stringify({ before: ["1200"], after: ["1350"] }),
  hash: "hash",
  createdAt: new Date(Date.now() - days * dayMs),
});

describe("the values a call changed", () => {
  it("are kept for the 180 days the audit log keeps the call's event, then forgotten", async () => {
    const db = drizzle(env.DB);
    await db.insert(callChanges).values([0, 179, 181, 400].map(changeOfAge));
    await pruneCallChanges(env);
    const kept = await db.select({ id: callChanges.id }).from(callChanges);
    expect(kept.map(({ id }) => id).toSorted()).toStrictEqual([
      "0 days",
      "179 days",
    ]);
  });
});
