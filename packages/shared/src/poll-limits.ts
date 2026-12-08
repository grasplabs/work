// How much one poll of a connector's event or sync may answer, and one
// event carry, stated once for the connector's isolate (runtime/connector's
// protocol.ts), connect, which checks each answer and writes each event,
// and core, which takes what connect wrote (`connectorEventSchema` and
// `recordsChangedSchema` in workflows.ts). Plain values that import
// nothing: every connector bundles them, and evaluates them each time an
// isolate loads.

/**
 * Most JSON text of one event's payload, in characters, as core takes it
 * (`connectorEventSchema`): what connect writes of a sync's page goes in
 * parts no larger.
 */
export const maxEventPayloadLength = 64 * 1024;

/**
 * Most bytes of one event's `data`, and of one record a sync reads, as
 * JSON: an event says what happened and names the record, and a run reads
 * the rest with its tools (SEP-3415 on payload minimality). Well inside
 * `maxEventPayloadLength`: a record takes no more characters than bytes.
 */
export const maxEventDataBytes = 16 * 1024;

/**
 * Most events one poll answers: as many as core takes at once. A sync's
 * page answers at most as many records, and as many deleted IDs. A
 * connector with more says `hasMore` and answers the rest on the next.
 */
export const maxPollEvents = 100;

/**
 * Longest event ID a poll answers, its record's version included. A
 * record a sync reads is named by an ID as long as a native sync's item
 * (`syncItemLimits.idLength`).
 */
export const maxEventIdLength = 512;
