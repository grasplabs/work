import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { brainRecords } from "./db/core/schema.ts";

// The shared store checks before ranking, listing or reading a version,
// including history pins. Chat checks again before handing over a pass.
// Return only the missing keys across D1, even for a whole search index.
export const recordPrefix = "record:";

export const recordAccess = (env: Pick<Env, "DB">) => ({
  prefixes: [{ prefix: recordPrefix }],
  async withheld(keys: Iterable<string>): Promise<Set<string>> {
    const records = [...keys].filter((key) => key.startsWith(recordPrefix));
    if (records.length === 0) {
      return new Set();
    }
    const missing = await drizzle(env.DB).all<{ source: string }>(sql`
      SELECT value AS source FROM json_each(${JSON.stringify(records)})
      WHERE NOT EXISTS (
        SELECT 1 FROM ${brainRecords}
        WHERE ${brainRecords.projectedSource} = value
          AND ${brainRecords.forgottenAt} IS NULL
      )`);
    return new Set(missing.map(({ source }) => source));
  },
});
