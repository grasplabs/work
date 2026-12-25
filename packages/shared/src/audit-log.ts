import { z } from "zod";

import type { AuditActor, AuditEvent } from "./audit.ts";
import { defineErrorFamily } from "./errors.ts";
import { identifierMaxLength, identifierSchema } from "./ids.ts";

// Reading the audit log: search, export and chain verification, for admins.
// Only what the log holds now is searched: events past the deployment's
// retention are archived out of it (see core's src/audit-log.ts).

/**
 * What kind of thing an event records, for filtering: a read of data, an
 * action with an effect, a decision put to a person or made by one, a
 * change to permissions, a model call, a change to configuration, or an
 * update of the platform.
 */
export const auditEventTypeSchema = z.enum([
  "read",
  "action",
  "decision",
  "permission",
  "model_call",
  "config",
  "platform_update",
]);
export type AuditEventType = z.infer<typeof auditEventTypeSchema>;

/**
 * The type of each action. The first rule whose `action` is the event's
 * action, or a dotted prefix of it, gives the type (`chat` covers
 * `chat.renamed`); a rule with `sideEffect` applies only to an event whose
 * `detail.sideEffect` is that value. An action no rule names has no type:
 * it is still found by every other filter. New actions add a rule. A
 * prefix stands for a family only where every action under it but those
 * of the closer rules before it is of that type, whenever it was recorded;
 * elsewhere each action Grasp records is named, so one nothing records
 * any more has no type rather than the type of a family it never had.
 *
 * Actions are stored in the hash-chained log, so they are a data contract:
 * never rename one, add a rule instead. A new action is `noun.verbed`, in
 * dotted segments from the general to the specific (`knowledge.document.
 * saved`, `workflow.run.started`), so a prefix finds its family. Older
 * actions that don't follow it (`connection.call`, `connection.offer_changed`)
 * keep their names.
 */
const typeRules: readonly {
  action: string;
  type: AuditEventType;
  sideEffect?: boolean;
}[] = [
  // A person saying what became of a call of unknown outcome (or being
  // refused that): their word, never a send.
  { action: "connection.call.resolved", type: "decision" },
  { action: "connection.call.resolve_refused", type: "decision" },
  // An admin reading every person's calls of unknown outcome, without what
  // was sent: who looked at whose activity.
  { action: "connection.call.unknown_listed", type: "read" },
  // A connector call that changed something at the provider, or only read.
  { action: "connection.call", sideEffect: true, type: "action" },
  { action: "connection.call", type: "read" },
  { action: "connection.secret.sealed", type: "config" },
  { action: "connection.connect", type: "config" },
  // A disconnected account's access revoked at its provider by connect,
  // kept for one connected again, or given up on; an admin looking at what
  // is left to remove by hand; and a release removing the retired HTTP
  // connections, and one removing the connections made through a
  // third-party toolkit service.
  { action: "connection.revocations.viewed", type: "read" },
  { action: "connection.revoked", type: "action" },
  { action: "connection.revoke_superseded", type: "action" },
  { action: "connection.revoke_abandoned", type: "action" },
  { action: "connection.http_removed", type: "platform_update" },
  { action: "connection.toolkits_removed", type: "platform_update" },
  // A person asking for an app the catalogue doesn't offer yet, and connect
  // erasing an erased member's own connections.
  { action: "connection.app_requested", type: "action" },
  { action: "connection.person_erased", type: "action" },
  // An admin adding a connector by its MCP server's URL (GRA-1375).
  { action: "connector.added", type: "config" },
  // An admin removing one again, with how many revokes were given up and
  // held actions dropped; each connection it ended has its own event.
  { action: "connector.removed", type: "config" },
  // An admin suggesting one to Grasp's catalog, which then reaches Grasp's
  // admin with its address and name, or withdrawing that (GRA-2641).
  { action: "connector.suggested", type: "config" },
  { action: "connector.suggestion_withdrawn", type: "config" },
  // An admin asking what adding a server needs, which connect asks of the
  // host the event names. Nothing changes.
  { action: "connector.checked", type: "read" },
  // An admin having Grasp look for an app's server by its website: the
  // event names its domain and the address found under it. Nothing changes.
  { action: "connector.looked_up", type: "read" },
  // An admin entering the client their company registered for a built-in
  // that signs in with one (`registration: "client"` or `"grasp"`).
  { action: "connector.client_entered", type: "config" },
  // A connector's server changing a connection's tool list (counts of
  // tools added, removed and changed), and an admin blocking some of a
  // connector's or a suite's tools or letting them through again, at once
  // (counts of each).
  { action: "connector.tools.changed", type: "config" },
  { action: "connector.tool_blocks.changed", type: "config" },
  // A client connector's version proposed, approved (and so live) or
  // withdrawn (GRA-2455).
  { action: "connector.version.proposed", type: "config" },
  { action: "connector.version.approved", type: "config" },
  { action: "connector.version.withdrawn", type: "config" },
  // An admin, or a personal connection's owner, choosing what one of its
  // tools may do in chats: Never, Read or Write (GRA-2383).
  { action: "connection.tool.chosen", type: "config" },
  { action: "connector.moved", type: "config" },
  // An admin picking which places of a shared connection sync into the
  // Brain (shared drives, document libraries).
  { action: "connection.sync_places", type: "config" },
  // Connect sending, editing or deleting a message as the client's own bot
  // on a chat platform, or refusing a request core's chat adapters sent.
  { action: "channel.call", type: "action" },
  // A connection whose grant ran out given a new one, by signing in again.
  { action: "connection.reconnected", type: "config" },
  { action: "connection.disconnect", type: "config" },
  // An admin changing which connectors are offered.
  { action: "connection.offer_changed", type: "config" },
  // An admin turning a class of tools on or off, and for whom, and
  // changing who reaches Stephen, in every chat app or one place
  // (Settings › Chat apps).
  { action: "connection.class.changed", type: "config" },
  { action: "stephen.reach.changed", type: "config" },
  { action: "stephen.place.changed", type: "config" },
  { action: "teammate.created", type: "config" },
  { action: "teammate.changed", type: "config" },
  { action: "teammate.playbook.saved", type: "config" },
  { action: "teammate.fact.changed", type: "config" },
  { action: "teammate.erased", type: "config" },
  { action: "teammate.assigned", type: "action" },
  { action: "teammate.draft.copied", type: "action" },
  { action: "teammate.draft.copy_confirmed", type: "action" },
  { action: "teammate.draft.finished", type: "decision" },
  { action: "teammate.draft.written", type: "action" },
  { action: "teammate.contact.erased", type: "action" },
  { action: "teammate.draft.dismissed", type: "decision" },
  { action: "teammate.draft.undone", type: "decision" },
  { action: "teammate.draft.redrafted", type: "decision" },
  { action: "teammate.draft.erased", type: "action" },
  { action: "teammate.drafts.erased", type: "action" },
  // An admin making or changing one of the company's agents, pausing it
  // or turning it back on, and saying whom it reaches and for whom it has
  // a class of tools (core's src/agent-builder.ts).
  { action: "agent.made", type: "config" },
  { action: "agent.changed", type: "config" },
  { action: "agent.paused", type: "config" },
  { action: "agent.deleted", type: "config" },
  // A person offering one of their own agents to the company, and its
  // admins taking it on or declining it (core's src/agent-builder.ts).
  { action: "agent.offered", type: "config" },
  { action: "agent.adopted", type: "config" },
  { action: "agent.declined", type: "config" },
  // An agent's apps: one added or taken off by hand (core's
  // src/agent-apps.ts).
  { action: "agent.app.changed", type: "config" },
  { action: "agent.reach.changed", type: "config" },
  { action: "agent.class.changed", type: "config" },
  // An admin giving an agent a document to answer from, or taking one
  // away (core's src/agent-documents.ts).
  { action: "agent.document.added", type: "config" },
  { action: "agent.document.removed", type: "config" },
  // An admin making, pausing or deleting one of an agent's wake-ups
  // (core's src/agent-wakes.ts).
  { action: "agent.wake.made", type: "config" },
  { action: "agent.wake.paused", type: "config" },
  { action: "agent.wake.deleted", type: "config" },
  // An admin pointing Stephen at a shared mailbox, and for whom.
  { action: "connection.mailbox.pointed", type: "config" },
  // A connection's tokens stopped working: it needs signing in again.
  { action: "connection.needs_reauth", type: "config" },
  // Connect logging a session login's connection in again, because its
  // session ran out or the vendor refused it (connect's tokens.ts).
  { action: "connection.session_renewed", type: "config" },
  // A renewal of a connection's tokens found its account's address changed,
  // or no longer confirmed (connect's tokens.ts, GRA-1761).
  { action: "connection.account_changed", type: "config" },
  // Connect reading what changed at a connection for workflows' event
  // triggers, dropping an event it couldn't deliver, and starting or
  // stopping listening there, being refused it, or failing to read it.
  { action: "connection.events.read", type: "read" },
  // Connect dropping events no workflow will start on: a poll's events its
  // connector left out, each not what its event declares (`not_declared`,
  // with their `count`, and `droppingSince`, as a read's `dropped` has it:
  // when its source began leaving them out, by which the owners of its
  // triggers are told once); a connection's events not taken before it
  // was disconnected (`disconnected`, with their `count`); and one event
  // core refused (`invalid`) or that ran out of deliveries (`attempts`).
  { action: "connection.events.dropped", type: "action" },
  { action: "connection.events", type: "config" },
  // Event sources (core's src/event-sources.ts): an admin reading the
  // payload of a delivery one kept and sending one a test event (core's
  // src/workflows/source-deliveries.ts), then creating one, rotating or
  // revoking its secret, and deleting it.
  { action: "event_source.delivery.read", type: "read" },
  { action: "event_source.test_sent", type: "action" },
  { action: "event_source", type: "config" },
  // An event source's event a workflow's trigger refused for good (core's
  // src/workflows/source-events.ts), or a waiting run refused; its events
  // kept for a later wait expiring, or one not kept as it keeps all it
  // may (src/workflows/event-waits.ts).
  { action: "workflow.webhook", type: "action" },
  // The same for a connection's events (core's src/workflows/
  // connector-triggers.ts and event-waits.ts), and a page sending a
  // workflow an event, or refused that.
  { action: "workflow.event", type: "action" },
  // A held action dropped because nobody can confirm it any more, then a
  // person confirming or declining one (or being refused that).
  { action: "connection.action.dropped", type: "action" },
  { action: "connection.action", type: "decision" },
  // The onboarding: who works where, the plan, pausing it, the
  // agreements, and the gate that keeps the company out until Grasp's go.
  { action: "onboarding", type: "config" },
  // An admin adding records the brain is built from, and a purge
  // rewriting a record's words.
  { action: "brain.records", type: "action" },
  // A chat's agent's read through a connection kept as a source in the
  // new Brain, skipped, or failed (core's connection-capture.ts): IDs and
  // counts, never what was read; and every such source of a connection
  // erased once it was disconnected (`brain.capture.erased`, core's
  // capture-erasures.ts).
  { action: "brain.capture", type: "action" },
  // An admin choosing who may read in the Brain what agents read through
  // a shared connection (core's connection-audiences.ts, GRA-1831): the
  // connection and the audience, by IDs alone.
  { action: "brain.connection_audience", type: "config" },
  // A person changing which of their connections Home may read for them:
  // how many were added and removed, never which topics they chose.
  { action: "home.connections.changed", type: "config" },
  // A person's own routine made, changed, switched on or off, or removed,
  // and each time it asked its Soul (core's routines.ts): IDs alone,
  // never its name or its words.
  { action: "routine.made", type: "config" },
  { action: "routine.changed", type: "config" },
  { action: "routine.switched", type: "config" },
  { action: "routine.removed", type: "config" },
  { action: "routine.asked", type: "action" },
  // An admin asking to erase what the Brain kept from a shared connection,
  // and that erasure, or a disconnect's, ended (core's shared-reads.ts,
  // GRA-1831): the connection and how many records, by IDs and a count.
  { action: "brain.shared_reads", type: "action" },
  // Brain sync making a page of a connected system's changes into Brain
  // sources, and erasing what it copied once its connection was
  // disconnected (core's brain/sync.ts, GRA-1758): the connection, its
  // sync and counts, never an item.
  { action: "brain.sync", type: "action" },
  // An App, a workflow's run or a chat's code recalling from the Brain
  // for a person (core's src/brain/code-recall.ts): for whom, how many
  // passages and whether the budget cut it short, or why it was refused;
  // never the question or what was found.
  { action: "brain.recall", type: "read" },
  // A chat's code asking the Brain who knows about a topic for a person
  // (core's src/brain/code-recall.ts `whoKnowsFor`): for whom, how many people it named
  // and whether the budget cut it short, or why it was refused; never the
  // question, a name or who was named.
  { action: "brain.who_knows", type: "read" },
  // An App or a workflow's run selecting or reading the Brain's skills for
  // a person (core's src/brain/code-recall.ts): for whom, how many skills or
  // which version, or why it was refused; never the task, a name or a
  // text. Each named exactly: a release installing skills
  // (`brain.skills.installed`) is no read.
  { action: "brain.skills.select", type: "read" },
  { action: "brain.skills.read", type: "read" },
  // An App or a workflow's run reading the Brain's entities for a person
  // (core's src/brain/code-recall.ts): an entity's card, or a page of entities,
  // by ids and counts, or why it was refused; never a name, a statement
  // or a cursor. Each named exactly.
  { action: "brain.entities.get", type: "read" },
  { action: "brain.entities.find", type: "read" },
  // A release installing Grasp's own skills into the Brain: no read, the
  // platform's update.
  { action: "brain.skills.installed", type: "platform_update" },
  // A person downloading the export of their own Brain.
  { action: "brain.export.downloaded", type: "read" },
  // An admin arranging the company's groups of teams (and the saves of the
  // retired Settings › Brain), and asking Stephen to hear more people
  // about a piece of work.
  { action: "brain.team_groups", type: "config" },
  { action: "brain.work.more_voices_asked", type: "action" },
  // A Grasp staff member reaching a namespace, method or route of the
  // client's deployment (core's staff-audit.ts): what they looked at or
  // did there, by its surface and identifiers, never its content.
  { action: "staff.accessed", type: "read" },
  // A Grasp staff member asking whether a source or a person was erased
  // from the client's Brain (core's brain/report-routes.ts): a read of its
  // erasure ledger, whatever it answered.
  { action: "admin.brain.erasure.looked_up", type: "read" },
  // A gap's owner asked (Grasp's), and a person answering or closing it.
  { action: "brain.gap.asked", type: "action" },
  // An erased person forgotten as who answered gaps.
  { action: "brain.gap.answerer_erased", type: "action" },
  { action: "brain.gap", type: "decision" },
  // The new Brain's memories (core's src/brain/memory-actions.ts): one saved
  // for a person, or retired by them, its attempt and then its outcome.
  // Ids and codes only, never what a memory says.
  { action: "brain.memory", type: "action" },
  // Core handing a source over to the new Brain (GRA-1727): started, handed
  // over, refused, or skipped with why (a chat's noted question it may no
  // longer keep: deleted, not a member, no text), by ids alone.
  { action: "brain.source", type: "action" },
  // A file uploaded straight into the Brain (core's brain/uploads.ts):
  // added, refused with why, failed, deleted or a delete failed, by IDs and
  // counts, never its name or text; and an admin listing the shared
  // uploads to erase one, with how many.
  { action: "brain.upload.listed", type: "read" },
  { action: "brain.upload", type: "action" },
  // A person's run results taken out of use in the Brain once they lost
  // the workflow (core's brain/run-sources.ts): one event a loss, with the
  // person and how many runs it covered, by IDs and a count alone.
  { action: "brain.run_sources", type: "action" },
  // A Grasp staff member reading the client's Brain report, and asking for
  // an action on it and its outcome (core's brain/report-routes.ts).
  { action: "admin.brain.read", type: "read" },
  { action: "admin.brain.action", type: "action" },
  // A command Grasp's admin gives the deployment, whatever came of it
  // (core's admin-command.ts), and Grasp staff reading the deployment's
  // snapshot, its kickoff and its opportunity map (admin-snapshot.ts,
  // admin-kickoff.ts, admin-deck.ts).
  { action: "admin.command", type: "action" },
  // Grasp's staff setting, from Grasp's admin, the model Grasp's AI runs
  // on for the client and its monthly limit (core's grasp-ai.ts): from
  // what, to what.
  { action: "grasp_ai", type: "config" },
  { action: "admin.snapshot.read", type: "read" },
  { action: "admin.kickoff.read", type: "read" },
  { action: "admin.opportunity_deck.read", type: "read" },
  // Sharing a skill with the company (GRA-1754), by the share's ID or the
  // skill's name, never its text. A person asking; an admin's decision
  // (approving or declining a share, retiring a company skill); and each
  // decision's one outcome, as core's reconciler recorded it from the
  // Brain: added or retired (with the version), or superseded by a later
  // decision before it could be. A decision without an outcome yet is on
  // its way: the clock reconciles it.
  { action: "skill.share.requested", type: "action" },
  { action: "skill.share.added", type: "action" },
  { action: "skill.share.superseded", type: "action" },
  { action: "skill.share", type: "decision" },
  { action: "skill.retired", type: "config" },
  { action: "skill.retire_done", type: "config" },
  { action: "skill.retire_superseded", type: "action" },
  // A person making, renaming or deleting one of their chats; and a
  // question of their own chat noted to keep in their own Brain
  // (`chat.turn_noted`, GRA-1805), whose hand-over records how it ended
  // (`brain.source.*`).
  // A chat that handed its model or code something only its person may
  // read, so what it writes for others waits for them (core's
  // private-reads.ts); and a write to an App held for them since (held
  // by the agent's own `agent.call`, which names the hold), confirmed or
  // declined by them, how a confirmed one ended, that it waited past its
  // day unconfirmed, or that it was withdrawn unconfirmed as something
  // the chat read was erased (core's held-app-calls.ts).
  { action: "chat.private_read", type: "permission" },
  { action: "chat.app_call.ended", type: "action" },
  { action: "chat.app_call.lapsed", type: "action" },
  { action: "chat.app_call.withdrawn", type: "action" },
  { action: "chat.app_call", type: "decision" },
  { action: "chat", type: "action" },
  // A call of the chat agent's code that nothing else records: a listing,
  // a catalog or a run's status, or a call refused before it did anything.
  // Its calls that can change something (a connector call, an App's
  // export) record themselves under their own actions. The recall before a
  // chat's question (method `brain.recall`, core's turn-recall.ts) says
  // what it read as (`reads`, `TurnRecallReads` in audit.ts).
  { action: "agent.call", type: "read" },
  { action: "web.search", type: "read" },
  { action: "web.search_failed", type: "read" },
  { action: "web.open", type: "read" },
  { action: "web.open_failed", type: "read" },
  { action: "model", type: "model_call" },
  { action: "permission", type: "permission" },
  // A staff member signing in to the deployment.
  { action: "staff.session", type: "permission" },
  // A person signing out one of their devices: who can get in.
  { action: "session", type: "permission" },
  // An App's server code refused a use its sealed manifest doesn't allow
  // (core's src/function-host.ts): a function, resource or workflow it
  // doesn't list, or a request its declaration doesn't allow.
  { action: "app.use.refused", type: "permission" },
  // An App reading the organization's people for the person using it
  // (core's src/app-people.ts): which read, and how many people it
  // answered, never whom; and a read refused to an App that doesn't
  // declare it reads them.
  { action: "app.people.read", type: "read" },
  { action: "app.people.refused", type: "permission" },
  // Code refused an App's data (core's src/page-delivery.ts): a page
  // of a revoked release, or a call with no build mark while the App's data
  // isn't `ordinary`.
  { action: "app.artifact.refused", type: "action" },
  // An App's webhooks (core's src/app-webhooks.ts): an admin letting its
  // data go to one's URL, a delivery given up, and connect sending one
  // (`webhook.call`); adding and removing one are the App's configuration.
  // An App's data read and changed from its page (core's src/app-data.ts):
  // a builder or admin exporting a table, and importing rows into one.
  { action: "app.data.exported", type: "read" },
  // A table its schema declares sensitive read (core's
  // src/sensitive-reads.ts): by an App's function, once a call for each
  // function and table, or by the data browser or an export; who read,
  // which table and how many of its records, never what they hold.
  { action: "app.data.read", type: "read" },
  { action: "app.data.imported", type: "action" },
  // A defaulted field, or one the App answered for, filled in on the records
  // that lacked it as a version was published (core's store-host.ts): one
  // entry a field, saying how many records took its value.
  { action: "app.data.filled", type: "action" },
  // What else a version's schema did to an App's records as it was
  // published (core's store-host.ts): a table or field renamed, left out
  // and kept with its values, or rewritten by the version's migration
  // (with how many records). Names and counts only.
  { action: "app.data.renamed", type: "action" },
  { action: "app.data.kept", type: "action" },
  { action: "app.data.migrated", type: "action" },
  // An App's data reset (core's store-host.ts): by an admin of the
  // organization, or by a builder for data stored before stable IDs. Every
  // record gone, its current version applied to the empty store; one entry
  // more a table, with how many records it held.
  { action: "store.reset", type: "action" },
  { action: "app.data.erased", type: "action" },
  // A publish whose version's schema reached the App's store but that
  // core couldn't make current, the current version's schema not taken
  // back (core's app-schema.ts): only that version runs until it is
  // published again.
  { action: "app.version.unfinished", type: "action" },
  // The schema an App's first publish applied to its store, cleared as
  // core couldn't make that version current (core's store-host.ts): the
  // store, empty, as before the publish; how many tables went.
  { action: "app.schema.cleared", type: "action" },
  { action: "app.webhook.approved", type: "decision" },
  { action: "app.webhook.undeliverable", type: "action" },
  { action: "webhook.call", type: "action" },
  // The rest of what an App records, each a change to it: made, saved,
  // its settings, archived, removed or restored; its preview reset; a
  // version built or given its picture; marked a blueprint or not; its
  // members, integrations and own links; its releases sealed, held,
  // revoked or deleted; its definition exported; a notification it sent,
  // was refused or gave up, or one it asked for that couldn't be read;
  // whether its data goes to code outside Grasp; its webhooks added or
  // removed; and an admin approving or revoking its bindings.
  { action: "app.created", type: "config" },
  { action: "app.committed", type: "config" },
  { action: "app.updated", type: "config" },
  { action: "app.archived", type: "config" },
  { action: "app.removed", type: "config" },
  { action: "app.restored", type: "config" },
  { action: "app.preview.reset", type: "config" },
  { action: "app.version.built", type: "config" },
  { action: "app.version.picture_set", type: "config" },
  { action: "app.blueprint.marked", type: "config" },
  { action: "app.blueprint.unmarked", type: "config" },
  { action: "app.member.added", type: "config" },
  { action: "app.member.refused", type: "config" },
  { action: "app.member.removed", type: "config" },
  { action: "app.integration.added", type: "config" },
  { action: "app.integration.removed", type: "config" },
  { action: "app.link_opened", type: "config" },
  { action: "app.link_set", type: "config" },
  { action: "app.link_removed", type: "config" },
  { action: "app.release.sealed", type: "config" },
  { action: "app.release.held", type: "config" },
  { action: "app.release.hold_released", type: "config" },
  { action: "app.release.revoked", type: "config" },
  { action: "app.release.deleted", type: "config" },
  { action: "app.definition.exported", type: "config" },
  { action: "app.notification.sent", type: "config" },
  { action: "app.notification.refused", type: "config" },
  { action: "app.notification.abandoned", type: "config" },
  { action: "app.notify_intent.unreadable", type: "config" },
  { action: "app.output.classified", type: "config" },
  { action: "app.webhook.added", type: "config" },
  { action: "app.webhook.removed", type: "config" },
  { action: "app.resource_binding.approved", type: "config" },
  { action: "app.resource_binding.revoked", type: "config" },
  // A person linking a chat platform account to themselves, so the agent
  // knows them there, or unlinking it: who they are on that door.
  { action: "channel_account", type: "permission" },
  { action: "member", type: "config" },
  { action: "team", type: "config" },
  // An admin changing the organization's name, time zone or logo
  // (organization.ts, organization-logo.ts).
  { action: "organization", type: "config" },
  // An admin changing an organization setting (core's org-settings.ts):
  // billing, members' own agents, Grasp staff's access.
  { action: "org_settings", type: "config" },
  // The organization's AI: a provider's key added, replaced, removed or
  // tested, the models chosen, and Grasp's AI or the organization's own
  // key (core's and connect's ai-providers.ts).
  { action: "ai_provider.tested", type: "action" },
  { action: "ai_provider", type: "config" },
  { action: "personal_ai", type: "config" },
  // A directory's groups matched to teams, and its departments linked
  // (core's directory-groups.ts, directory-teams.ts); and the directory's
  // people read (directory-people.ts).
  { action: "directory.people_read", type: "read" },
  { action: "directory", type: "config" },
  // A builder's or admin's instruction files, saved.
  { action: "instructions", type: "config" },
  // An opportunity on the map dismissed, or brought back; a workflow linked
  // to it, a later version tracked, and its runs assessed.
  { action: "opportunity", type: "decision" },
  // A decision a run put to people: opened, asked, answered, timed out.
  { action: "workflow.decision", type: "decision" },
  // npm packages asked for an App or a workflow: the request, and another
  // taking its place.
  { action: "dependency.requested", type: "action" },
  { action: "dependency.superseded", type: "action" },
  // A resolve, an approval, a build or a rescan refused because a package
  // in the graph is known malware; an approval refused because whether it
  // is couldn't be checked; and a rescan finding an advisory the approval
  // didn't know.
  { action: "dependency.malware_refused", type: "action" },
  { action: "dependency.approval_refused", type: "action" },
  { action: "dependency.advisory_found", type: "action" },
  // An approved graph built for what uses it: its install.
  { action: "dependency.built", type: "action" },
  // What follows from a decision or a deletion, not one itself: an
  // approval replaced by a later one, and one withdrawn once its App or
  // workflow is gone or no kept release runs on it.
  { action: "dependency.retired", type: "action" },
  { action: "dependency.withdrawn", type: "action" },
  // A builder approving or denying a request, and core revoking one.
  { action: "dependency.approved", type: "decision" },
  { action: "dependency.denied", type: "decision" },
  { action: "dependency.revoked", type: "decision" },
  // Someone with a role in a workflow reading the organization's people
  // and teams, to name one in its start form (core's
  // src/workflow-start-form.ts): how many it answered, never whom.
  { action: "workflow.people.read", type: "read" },
  // An attachment of a message an independent workflow's email trigger
  // received, copied into the run it started as a file of the run.
  { action: "workflow.email.attachment", type: "action" },
  // A reply to a run's mail reaching its inbox (core's
  // src/workflows/inbound-email.ts): one the run took, and one dropped
  // (the run ended, its approval went, its inbox is full, or it may loop).
  { action: "workflow.email.reply", type: "action" },
  // A run's step refused a call of a binding its version's review doesn't
  // show it calling.
  { action: "workflow.call.refused", type: "permission" },
  { action: "workflow.run", type: "action" },
  // A wake the request that owed it didn't get through, sent by the
  // platform's repair (core's src/workflows/wakes.ts).
  { action: "workflow.wake.repaired", type: "action" },
  { action: "workflow.step", type: "action" },
  // What a workflow keeps between its runs: a step writing it, a builder
  // resetting it (core's src/workflow-state.ts).
  { action: "workflow.state", type: "action" },
  // An independent workflow's own settings (core's workflow-resources.ts,
  // workflow-deletion.ts, workflow-params.ts, workflow-pause.ts): made,
  // named, described, who may ask for it, its parameters, paused or resumed,
  // its name released, its contract published, and deleted, or refused one
  // of those.
  { action: "workflow.created", type: "config" },
  { action: "workflow.create_refused", type: "config" },
  { action: "workflow.title_set", type: "config" },
  { action: "workflow.process_set", type: "config" },
  { action: "workflow.askable_changed", type: "config" },
  { action: "workflow.params", type: "config" },
  { action: "workflow.paused", type: "config" },
  { action: "workflow.resumed", type: "config" },
  { action: "workflow.name", type: "config" },
  { action: "workflow.name_release_refused", type: "config" },
  { action: "workflow.contract", type: "config" },
  { action: "workflow.deleted", type: "config" },
  // What a workflow may reach: an admin approving or revoking its binding
  // of a resource (core's workflow-bindings.ts), and an App's workflow
  // bound to it or taken off (app-blueprints.ts, app-workflow-bindings.ts).
  { action: "workflow.binding", type: "permission" },
  { action: "workflow.app_binding", type: "config" },
  // A sealed run's call checked against its version's review before it
  // ran (core's workflows/sealed-run.ts).
  { action: "workflow.call.checked", type: "permission" },
  // A run's start held for a person's word, admitted, refused or withdrawn,
  // and that person confirming or declining it (core's workflow-starts.ts,
  // held-starts.ts).
  { action: "workflow.start.confirmed", type: "decision" },
  { action: "workflow.start.declined", type: "decision" },
  { action: "workflow.start", type: "action" },
  // A version built, a candidate run or an item's test started or ended, a
  // run's file downloaded, and an event a run sent, refused or abandoned.
  { action: "workflow.version", type: "action" },
  { action: "workflow.candidate", type: "action" },
  { action: "workflow.item_test", type: "action" },
  { action: "workflow.file.downloaded", type: "read" },
  { action: "workflow.send_event", type: "action" },
  // An email trigger's message refused or dropped.
  { action: "workflow.email.refused", type: "action" },
  { action: "workflow.email.dropped", type: "action" },
  // A schedule trigger's start refused for good, and its schedule stopped
  // after its starts kept failing (core's workflows/schedule-triggers.ts);
  // and a person starting a stopped schedule again (trigger-resources.ts).
  { action: "trigger.schedule.refused", type: "action" },
  { action: "trigger.schedule.stopped", type: "action" },
  { action: "trigger.schedule.restarted", type: "config" },
  // The draft of an App or a workflow saved, restored or discarded, and a
  // version of one published (core's drafts.ts and
  // publish.ts), each naming its App or workflow as the target.
  { action: "draft", type: "config" },
  { action: "version", type: "config" },
  // A client's own connector created or deleted by its builders (core's
  // client-connectors.ts).
  { action: "client_connector", type: "config" },
  { action: "platform", type: "platform_update" },
  // A store's cascade job deleting, after their commit, the records a
  // deletion reached past one commit's bound (core's src/store-host.ts):
  // started with the commit, each batch, its end, and a job set aside
  // after its batches kept failing.
  { action: "store.cascade_started", type: "action" },
  { action: "store.cascade_batch", type: "action" },
  { action: "store.cascade_finished", type: "action" },
  { action: "store.cascade_failed", type: "action" },
  // A data store made or deleted by a builder, or its deletion refused
  // (core's data-stores.ts, store-deletion.ts).
  { action: "store.created", type: "config" },
  { action: "store.deleted", type: "config" },
  { action: "store.delete_refused", type: "config" },
  // An App's file downloaded or previewed from its page, handed to a run,
  // published or deleted (core's app-file-route.ts, app-start-files.ts,
  // file-host.ts).
  { action: "file.downloaded", type: "read" },
  { action: "file.previewed", type: "read" },
  { action: "file", type: "action" },
  // Any other action of a connector or a connection, as the trail's words
  // for the family say it: a change to it. After every rule above that
  // names one more closely. And the rest of what a workflow records, each
  // a change to it: its members added, removed or refused, a start an App
  // asked for given up, refused or unreadable, and a deletion refused.
  { action: "connector", type: "config" },
  { action: "connection", type: "config" },
  { action: "workflow.member", type: "config" },
  { action: "workflow.start_intent", type: "config" },
  { action: "workflow.delete_refused", type: "config" },
  // The log's own events, each named, so an `audit` action added later has
  // no type until it gets a rule: retention moving events out and purging
  // them, gaps (outbox rows the log can't take, moved aside), then reading
  // the log.
  { action: "audit.archived", type: "action" },
  { action: "audit.purged", type: "action" },
  { action: "audit.gap", type: "action" },
  { action: "audit.searched", type: "read" },
  { action: "audit.exported", type: "read" },
  { action: "audit.verified", type: "read" },
];

/** Whether `action` is `prefix` or starts with it and a dot. */
export const actionHasPrefix = (action: string, prefix: string): boolean =>
  action === prefix || action.startsWith(`${prefix}.`);

/** The event's type, by the rules above; `null` when none names it. */
export const auditEventTypeOf = (
  event: Pick<AuditEvent, "action" | "detail">
): AuditEventType | null =>
  typeRules.find(
    ({ action, sideEffect }) =>
      actionHasPrefix(event.action, action) &&
      (sideEffect === undefined || event.detail.sideEffect === sideEffect)
  )?.type ?? null;

/** A dotted action or the start of one: `connection` or `connection.call`. */
export const auditActionPrefixSchema = z
  .string()
  .max(identifierMaxLength)
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u);

/** An ISO 8601 time, as the log writes its own (`toISOString`), to compare. */
const timeSchema = z.iso
  .datetime({ offset: true })
  .transform((time) => new Date(time).toISOString());

const actorTypes = [
  "person",
  "agent",
  "teammate",
  "app",
  "staff",
  "system",
] as const satisfies readonly AuditActor["type"][];

/**
 * Which events to find; every field narrows it, and none finds them all.
 * Times are when the log received the event, `from` included and `to` not.
 */
export const auditFilterSchema = z
  .strictObject({
    from: timeSchema.optional(),
    to: timeSchema.optional(),
    actorType: z.enum(actorTypes).optional(),
    /**
     * A person's or staff member's user ID, an agent's ID, or an App's ID
     * (its pages and server code), or a teammate's or its owner's ID.
     */
    actorId: identifierSchema.optional(),
    type: auditEventTypeSchema.optional(),
    /** The action or a dotted prefix of it: `connection` finds `connection.call`. */
    action: auditActionPrefixSchema.optional(),
    targetType: identifierSchema.optional(),
    targetId: identifierSchema.optional(),
    /** A resource the event names in its provenance or as `detail.resource`. */
    resource: identifierSchema.optional(),
  })
  .default({});
export type AuditFilter = z.input<typeof auditFilterSchema>;
export type ParsedAuditFilter = z.output<typeof auditFilterSchema>;

/** A position in the chain, from 1; 0 is before the first entry. */
export const auditPositionSchema = z.int().nonnegative();

/** One event as the log holds it, with its place in the hash chain. */
export interface AuditRecord {
  /** Live directory state, separate from the signed historical event. */
  teammateDeleted?: true;
  /** Position in the chain, from 1. */
  seq: number;
  /** When the log received it (ISO 8601), set by the log. */
  receivedAt: string;
  /**
   * The event exactly as it was stored and hashed: its canonical JSON
   * (RFC 8785). This, not `event`, is what the hash covers.
   */
  eventJson: string;
  /** The event, read with today's schema; `null` if what's stored isn't one. */
  event: AuditEvent | null;
  type: AuditEventType | null;
  /** The hash format, the hash of the entry before it, and its own hash. */
  version: number;
  prevHash: string;
  hash: string;
  /**
   * Whether it's an event, its hash matches `eventJson` and its other
   * fields, and it links to the entry before it as the log holds that now.
   */
  verified: boolean;
}

/** A page of search results, newest first. */
export interface AuditPage {
  records: AuditRecord[];
  /**
   * Pass as `before` for the next, older page; `null` once nothing older is
   * left. A page may hold fewer records than the most, or none, and still
   * have a next one: each page reads a bounded stretch of the log.
   */
  next: number | null;
}

export const auditExportFormatSchema = z.enum(["json", "csv"]);
export type AuditExportFormat = z.infer<typeof auditExportFormatSchema>;

/**
 * How an export reads: `archive` takes in what retention moved to the
 * archive, as `export` describes. Without it, what the log holds alone.
 */
export const auditExportOptionsSchema = z
  .strictObject({ archive: z.boolean().optional() })
  .optional();
export type AuditExportOptions = z.input<typeof auditExportOptionsSchema>;

/** Why the chain breaks at a position: see core's src/audit-chain.ts. */
export type ChainBreak = "missing" | "unlinked" | "altered";

/**
 * One step of verifying the chain. The chain is checked a stretch at a
 * time: a step checks the entries after position `after`, from the hash
 * the log holds for that position, and says how far it got. Pass `through`
 * as the next step's `after` until `done`. A broken step names the first
 * position where the chain breaks; nothing after it is verified.
 */
export type ChainVerification =
  | {
      ok: true;
      through: number;
      head: string;
      done: boolean;
      /**
       * Set when the step's stretch was purged by retention: the log
       * recorded the purge (`audit.purged`), and the stretch still links
       * the chain before it to the chain after it, but its entries are gone
       * and weren't checked.
       */
      purged?: true;
    }
  | { ok: false; brokenAt: number; reason: ChainBreak };

/**
 * The last pass that verified the whole chain, from its first position, in
 * unbroken steps: when it ran, and how it ended. `purgedThrough` is the
 * last position of the purged stretches it went across, if any: those it
 * found linked, but couldn't check.
 */
export type FullVerification = {
  startedAt: string;
  finishedAt: string;
  purgedThrough?: number;
} & (
  | { ok: true; through: number; head: string }
  | { ok: false; brokenAt: number; reason: ChainBreak }
);

/**
 * The audit log, over `/rpc`, for admins only. Every search that returns
 * records, every first page of a search, every export, and every
 * verification that finishes or finds a break is itself recorded in the log.
 */
export interface AuditApi {
  /** The events that match `filter`, newest first, from before `before`. */
  search: (filter?: AuditFilter, before?: number) => Promise<AuditPage>;
  /**
   * Every event that matches `filter`, oldest first, up to the head the log
   * had when the export began, as a download.
   *
   * `json`: one document, `{ exportedAt, filter, chain, records,
   * recordCheck, lastFullVerification, openObligations }`. `chain` is the
   * log's head when the export began. `recordCheck` says whether each
   * exported record verified on its own and against the entry before it;
   * that is not a verification of the whole chain, which
   * `lastFullVerification` (the last full `verify` pass, or `null`)
   * reports. `openObligations` is every person's calls of unknown outcome
   * as the export ends, `{ listedAt, complete, obligations }`: the
   * export's filter doesn't apply to it, only to `records`. Each obligation
   * is an `UnknownOutcomeListing` without its `cursor`; its
   * `effectKeyHash` is the one the call's events and its
   * resolution's carry. It holds at most 1,000, and `complete` says whether
   * that is all of them; it is `null` for anyone but an admin (Grasp staff
   * reach it as admins, while their access lasts, as they do the log).
   * It is read page by page from `listedAt`, not as one snapshot: a call
   * that becomes of unknown outcome while it is read may be missing, and
   * one resolved meanwhile may still be listed.
   *
   * `csv`: a header and a row per record; its `verified`, `prev_hash` and
   * `hash` columns are the record check. A cell that a spreadsheet would
   * read as a formula starts with `'`, so the CSV is for reading. The
   * `event` column is the stored event, which starts with `{`, except for a
   * stored row that isn't an event (`verified` false): it gets the `'` too
   * when it starts with a formula character. JSON is the exact form.
   *
   * Either way each record carries `eventJson`, its event byte for byte as
   * stored and hashed, so anyone can recompute its hash (see core's
   * src/audit-chain.ts) and compare it with the live chain. An export stops
   * with `audit.export_too_large` past {@link auditExportMaxRecords}, and
   * with `audit.export_interrupted` if retention archives events it hasn't
   * read yet.
   *
   * With `{ archive: true }` (`archive=1` on the download), it takes in
   * the archive too: every record, archived or held, in one order, by its
   * position in the chain, oldest first, so archived ones come before the
   * ones the log holds. Retention archiving under it is no interruption:
   * what moved is read from the archive. A stretch purged by archive
   * retention has nothing left: it is passed over, and JSON names it in
   * `archive.purged` (`[{ from, through }]`, positions). An archived
   * stretch that can't be read stops it with `audit.archive_unreadable`.
   * The export is recorded with `archive: true` and `purged`, how many
   * purged stretches it passes over as it begins.
   */
  export: (
    filter: AuditFilter | undefined,
    format: AuditExportFormat,
    options?: AuditExportOptions
  ) => Promise<ReadableStream<Uint8Array>>;
  /** One step of verifying the whole chain, archived stretches included. */
  verify: (after?: number) => Promise<ChainVerification>;
  /**
   * The last pass of `verify` that ran from the chain's first position and
   * ended, as JSON exports report it; `null` before one has. Not recorded
   * in the log: it reads what passes already recorded.
   */
  lastVerification: () => Promise<FullVerification | null>;
  /**
   * The archived events that match `filter`, newest first, from before
   * `before`: what retention moved out of the log, while it is kept (until
   * archive retention purges it). Each page reads one archived stretch, so
   * it may hold none and still have a next one. Recorded as a search is,
   * marked as of the archive. Refused with `audit.archive_unreadable` at a
   * stretch whose archived copy can't be read.
   */
  searchArchive: (filter?: AuditFilter, before?: number) => Promise<AuditPage>;
  /** How long Grasp keeps events and run details. Not recorded. */
  retention: () => Promise<AuditRetention>;
}

/** How long Grasp keeps what it records, in days, as fixed in code. */
export interface AuditRetention {
  /** Events stay in the log, where a search finds them, then are archived. */
  auditDays: number;
  /** Events are kept in all, archive included, then purged. */
  archiveDays: number;
  /** A run keeps its details after it ends, then they are removed. */
  runDays: number;
}

/**
 * Where a browser downloads an export: `GET` with `format` (`json` or
 * `csv`) and the filter's fields as query parameters, on the admin's
 * session cookie. The same export as `AuditApi.export`, written to disk as
 * it arrives.
 */
export const auditExportPath = "/api/audit/export";

/** Most records one export holds. */
export const auditExportMaxRecords = 100_000;

/** Why a read of the audit log was refused or stopped. */
export const auditErrors = defineErrorFamily({
  "audit.invalid": "That isn't a valid audit log query.",
  "audit.export_too_large":
    "Too many events for one export. Narrow the time range or the filter.",
  "audit.export_interrupted":
    "Older events were archived while exporting. Export again.",
  "audit.archive_unreadable":
    "Part of the archived audit trail can't be read. Choose Check now under Integrity and archive to see where.",
});
