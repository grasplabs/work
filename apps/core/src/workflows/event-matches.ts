import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { MatchKey } from "@grasp-os/workflow-schema/format";

// What an event wait's match hashes to, apart and with nothing of the
// run's inbox imported: the run host hashes what a wait's enter step
// records (sealed-run.ts), and event-waits.ts matches events by the same.
// Which values a match takes is the format's rule (`isMatchKey`), which
// its check and the run host both hold a match to.

/** The value an event wait matches: at JSON Pointer `field`, exactly `key`. */
export interface EventMatchValue {
  readonly field: string;
  readonly key: MatchKey;
  readonly hash: string;
}

/** The hash a wait matches by: the field and the value it must have. */
export const matchHashOf = async (
  field: string,
  key: MatchKey
): Promise<string> => await sha256Hex(canonicalJson([field, key]));
