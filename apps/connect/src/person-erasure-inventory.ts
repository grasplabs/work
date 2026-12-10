// Where a person's data lives in connect's database, and what erasing them
// does to each place (GRA-903, GRA-1189): every table, classified as core's
// own inventory classifies core's (core's person-erasure-inventory.ts),
// whether a column's name suggests a person (@grasp-os/shared/person-
// columns) or not. A test fails when a table is added that isn't listed,
// in connect's database or in a Durable Object's schema under src/db/
// (its tables as `<folder>.<table>`, the folder's dashes as underscores).

/** What erasing a person does to a table of connect's. */
export type ErasureClass =
  | {
      readonly erased: "connect";
      /** What the table keeps of them, as the company's, when anything. */
      readonly keeps?: string;
    }
  | { readonly company: string }
  | { readonly kept: string }
  | { readonly none: string };

/** A table that holds no person at all. */
export const noPerson = { none: "holds no person" } as const;

/**
 * A sync source's index (sync-index.ts), one object per connection, feed
 * and place: the ids and hashes of the records a source read, and the
 * vendor's checkpoints, of a person's personal connection too, read for
 * a workflow or for the Brain alike (`event_sources.consumer`). Erased with
 * its source, whenever it ends (events.ts `stopSource`), and by a person's
 * erasure for each source of their connections before their sources go
 * (person-erasure.ts), which completes only once each is. A shared
 * connection's is the company's, erased when its source ends.
 */
const syncIndexErased = { erased: "connect" } as const;

/** Every table of connect's database, and of its objects' schemas. */
export const erasureInventory: Readonly<Record<string, ErasureClass>> = {
  // Their personal connections are emptied (accounts, addresses, and the
  // groups their accounts are in: reader-groups.ts), and everything read
  // through them or still to be done with them goes.
  connections: {
    erased: "connect",
    keeps: "a shared connection they made keeps them as `connected_by`",
  },
  connection_tokens: { erased: "connect" },
  // Goes with its grant's `connection_tokens` row (ON DELETE CASCADE).
  connector_events: { erased: "connect" },
  // What a connector's server listed for a connection of theirs.
  connection_tools: { erased: "connect" },
  // What each tool of a connection may do: a personal connection's goes
  // with it; a shared one's is the company's.
  connection_tool_choices: {
    erased: "connect",
    keeps:
      "a shared connection's choice an admin set keeps them as `chosen_by`",
  },
  connectors: {
    company:
      "the organization's connectors made from a URL; `created_by` names the admin who added one",
  },
  connector_versions: {
    company:
      "the versions of the organization's connectors, made from a URL or built in Grasp; `created_by` names the admin whose URL one was generated from or the person who proposed one, `approved_by` the admin who approved one last",
  },
  client_connectors: {
    company:
      "the connectors the organization built in Grasp, and which version of each is live; no person's column",
  },
  connector_blocked_tools: {
    company:
      "the tools an admin blocked on a connector; `blocked_by` names the admin who blocked one",
  },
  suite_blocked_tools: {
    company:
      "the tools an admin blocked on a native suite; `blocked_by` names the admin who blocked one",
  },
  event_sources: { erased: "connect" },
  idempotent_calls: { erased: "connect" },
  pending_actions: { erased: "connect" },
  oauth_flows: { erased: "connect" },
  composio_flows: { erased: "connect" },
  call_changes: { erased: "connect" },
  composio_cleanups: { kept: "what Composio still has to delete, by its IDs" },
  composio_tool_sends: {
    kept: "tool lists sent to Composio, by connection ID, gone once answered",
  },
  token_revocations: {
    kept: "revokes still owed at a provider, by connection ID: the erasure waits for them",
  },
  given_up_revocations: {
    kept: "revokes given up on, by connection ID, for admins to do by hand",
  },
  // Connect's listings of a personal connection's places for the Brain
  // (brain-listings.ts): the IDs of their mailbox's folders, deleted with
  // their connections, at a disconnect and at their erasure.
  brain_listings: { erased: "connect" },
  brain_listed_places: { erased: "connect" },
  sync_picks: {
    none: "places of shared connections picked to sync, by connection ID",
  },
  ai_provider_keys: { none: "the organization's own AI provider keys" },
  erased_people: {
    kept: "whose erasure began, by ID: what keeps connect from making anything of theirs again",
  },
  audit_outbox: { kept: "audit events on their way to the log (D2)" },
  audit_outbox_rejected: { kept: "audit events the log refused (D2)" },
  // A sync source's index (sync-index.ts): see `syncIndexErased`.
  "sync_index.records": syncIndexErased,
  "sync_index.checkpoints": syncIndexErased,
  // The SHA-256 of each checkpoint the listing under way reached.
  "sync_index.listing_checkpoints": syncIndexErased,
  "sync_index.staged": syncIndexErased,
  "sync_index.staged_records": syncIndexErased,
  "sync_index.tombstones": syncIndexErased,
  // The record IDs a change deleted while the daily relist went on.
  "sync_index.relist_gone": syncIndexErased,
  // Counters, random page IDs, and the daily relist's times and turn.
  "sync_index.state": noPerson,
  // The random IDs of the event sources erased there, kept for good: what
  // refuses a late write of one.
  "sync_index.erased_sources": noPerson,
};

/**
 * The columns of each table that name or hold a person
 * (@grasp-os/shared/person-columns), as they were reviewed when the table
 * was classified above; a table with none isn't listed. A column added to
 * a table already classified fails the test until it is listed here, and
 * whether the table's classification still holds for it is decided then.
 */
export const reviewedPersonColumns: Readonly<
  Record<string, readonly string[]>
> = {
  call_changes: ["on_behalf_of"],
  // `composio_user_id` is the deployment's host, Composio's one user of
  // it, never a person; the flow, with `user_id`, is erased whole.
  composio_flows: ["composio_user_id", "user_id"],
  connection_tool_choices: ["chosen_by"],
  connectors: ["created_by"],
  connector_versions: ["approved_by", "created_by"],
  connector_blocked_tools: ["blocked_by"],
  connections: [
    "account_email",
    "account_senders",
    "connected_by",
    "owner_user_id",
    "past_verified_emails",
    "verified_email",
    "verified_email_at",
  ],
  erased_people: ["user_id"],
  idempotent_calls: ["on_behalf_of", "subject_id", "subject_type"],
  oauth_flows: ["user_id"],
  pending_actions: ["on_behalf_of", "subject_id", "subject_type"],
  suite_blocked_tools: ["blocked_by"],
};
