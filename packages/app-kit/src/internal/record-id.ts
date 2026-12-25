/** A record's `_id`, if it has one. */
export const idOf = (record: unknown): string | undefined =>
  typeof record === "object" &&
  record !== null &&
  "_id" in record &&
  typeof record._id === "string"
    ? record._id
    : undefined;
