// How much one poll of a connector's event or sync may answer, stated once
// for the connector's isolate (runtime/connector's protocol.ts), connect,
// which checks each answer, and core, which takes what connect read
// (`recordsChangedSchema` in workflows.ts). Plain values that import
// nothing: every connector bundles them, and evaluates them each time an
// isolate loads.

/**
 * Most bytes of one event's `data`, and of one record a sync reads, as
 * JSON: an event says what happened and names the record, and a run reads
 * the rest with its tools (SEP-3415 on payload minimality). Well inside
 * the 64 Ki characters core takes of an event's payload.
 */
export const maxEventDataBytes = 16 * 1024;

/**
 * Most events one poll answers: as many as core takes at once. A sync's
 * page answers at most as many records, and as many deleted IDs. A
 * connector with more says `hasMore` and answers the rest on the next.
 */
export const maxPollEvents = 100;

/**
 * Longest event ID a poll answers, its record's version included; and
 * longest ID of a record a sync reads.
 */
export const maxEventIdLength = 512;
