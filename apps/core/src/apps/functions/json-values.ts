import type { Json } from "@grasp-os/shared/json";

const encoder = new TextEncoder();

/** The bytes of `value`'s JSON text, as UTF-8. */
export const bytesOf = (value: Json): number =>
  encoder.encode(JSON.stringify(value)).byteLength;

export const isJsonArray = (json: Json | undefined): json is readonly Json[] =>
  Array.isArray(json);

/** The entries of JSON object `json` whose keys `keep` keeps. */
export const entriesOf = (
  json: Readonly<Record<string, Json | undefined>>,
  keep: (key: string) => boolean = () => true
): Record<string, Json> =>
  Object.fromEntries(
    Object.entries(json).filter(
      (entry): entry is [string, Json] =>
        keep(entry[0]) && entry[1] !== undefined
    )
  );
