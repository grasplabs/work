import { errorName, log } from "@grasp-os/shared/log";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { brainRecords } from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";

// The shared store checks before ranking, listing or reading a version,
// including history pins. Chat checks again before handing over a pass.
// Return only the missing keys across D1, even for a whole search index.
export const recordPrefix = "record:";

// Only a recorded withdrawal is permanent. An unknown key or an add
// awaiting acknowledgement is withheld too, but may become readable.
export const owedRecordErasures = async (
  env: Pick<Env, "DB">,
  keys: readonly string[]
): Promise<string[]> => {
  const records = keys.filter((key) => key.startsWith(recordPrefix));
  if (records.length === 0) {
    return [];
  }
  const owed = await drizzle(env.DB).all<{ source: string }>(sql`
    SELECT ${brainRecords.projectedSource} AS source FROM ${brainRecords}
    WHERE ${inList(brainRecords.projectedSource, records)}
      AND (${brainRecords.projection} = 'erase' OR ${brainRecords.forgottenAt} IS NOT NULL)`);
  return owed.map(({ source }) => source);
};

export const recordAccess = (env: Pick<Env, "DB">) => ({
  prefixes: [{ prefix: recordPrefix }],
  async withheld(
    keys: Iterable<string>,
    failure: "deny" | "retry" = "deny"
  ): Promise<Set<string>> {
    const records = [...keys].filter((key) => key.startsWith(recordPrefix));
    if (records.length === 0) {
      return new Set();
    }
    try {
      const missing = await drizzle(env.DB).all<{ source: string }>(sql`
        SELECT value AS source FROM json_each(${JSON.stringify(records)})
        WHERE NOT EXISTS (
          SELECT 1 FROM ${brainRecords}
          WHERE ${brainRecords.projectedSource} = value
            AND ${brainRecords.projection} IS NULL
            AND ${brainRecords.forgottenAt} IS NULL
        )`);
      return new Set(missing.map(({ source }) => source));
    } catch (error) {
      if (failure === "retry") {
        throw error;
      }
      log.warn("brain.record_access_failed", { errorName: errorName(error) });
      return new Set(records);
    }
  },
});
