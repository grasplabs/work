import type { AuditEvent } from "@grasp-os/shared/audit";
import { actionHasPrefix, auditEventTypeOf } from "@grasp-os/shared/audit-log";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural, t } from "@lingui/core/macro";

// What each audit entry did, in words, as the prototype's audit trail says
// it (`routes/settings/audit.tsx`): a sentence per action, read under who
// did it and to what. Keyed by the action or a dotted prefix of it, as
// core files actions into types (`@grasp-os/shared/audit-log`), so an
// action core adds later reads as its family until it gets its own words.

/** One action, or a family of them, and what it did in words. */
export interface ActionWords {
  action: string;
  text: MessageDescriptor;
}

/**
 * Every action and family the trail has words for: what each entry did,
 * and what the trail's event filter offers to find.
 */
export const actionWordList: readonly ActionWords[] = [
  { action: "connection.call", text: msg`Used a connected tool` },
  {
    action: "connection.call.unknown_listed",
    text: msg`Read everyone's calls of unknown outcome`,
  },
  {
    action: "connection.secret.sealed",
    text: msg`Saved encrypted sign-in details`,
  },
  { action: "connection.connect", text: msg`Connected an account` },
  {
    action: "channel.call",
    // Recorded for refusals and failures too: the words say what was
    // asked, and the entry's outcome says how it ended.
    text: msg`Asked to send, edit or delete a chat app message as the company's bot`,
  },
  {
    action: "connection.reconnected",
    text: msg`Signed in to a connection again`,
  },
  { action: "connection.disconnect", text: msg`Disconnected an account` },
  { action: "connection.consent", text: msg`Gave consent for a connection` },
  {
    // Recorded with the consent, naming the tools of its allowlist the
    // admin marked as reads: no longer recorded, kept for the events
    // already in the log.
    action: "connection.consent.read_tools",
    text: msg`Marked which tools of a connected app only read`,
  },
  {
    action: "home.connections.changed",
    text: msg`Changed which connections Home may read`,
  },
  {
    action: "connection.offer_changed",
    text: msg`Changed which connectors are offered`,
  },
  {
    action: "connection.needs_reauth",
    text: msg`A connection needs signing in again`,
  },
  {
    action: "connection.session_renewed",
    text: msg`Signed a connection in again with its login`,
  },
  {
    action: "connection.revoked",
    text: msg`Revoked a disconnected account's access at its provider`,
  },
  {
    action: "connection.revoke_superseded",
    text: msg`Kept access at the provider for an account connected again`,
  },
  {
    action: "connection.revocations.viewed",
    text: msg`Looked at the access to remove by hand`,
  },
  {
    action: "connection.revoke_abandoned",
    text: msg`Gave up revoking a disconnected account's access at its provider`,
  },
  {
    action: "connection.events.read",
    text: msg`Read what changed at a connection`,
  },
  {
    action: "connection.events.dropped",
    text: msg`Dropped an event no workflow could take`,
  },
  {
    action: "connection.events.started",
    text: msg`Started following what changes at a connection`,
  },
  {
    action: "connection.events.stopped",
    text: msg`Stopped following what changes at a connection`,
  },
  {
    action: "connection.events.refused",
    text: msg`A connection refused to say what changed`,
  },
  {
    action: "connection.events.failed",
    text: msg`Reading what changed at a connection failed`,
  },
  {
    action: "connection.events.truncated",
    text: msg`A connection sent only part of what changed, so some changes may have been missed`,
  },
  {
    action: "connection.events.primed_late",
    text: msg`Started following a connection late: changes before then weren't read`,
  },
  {
    action: "connection.events",
    text: msg`Changed what a connection listens for`,
  },
  {
    action: "connection.action.dropped",
    text: msg`Dropped a held action nobody can confirm`,
  },
  { action: "connection.action", text: msg`Decided on a held action` },
  {
    action: "connection.http_removed",
    text: msg`Removed the HTTP connections, which Grasp no longer has, with a release`,
  },
  {
    action: "connection.toolkits_removed",
    text: msg`Removed the third-party app connections, which Grasp no longer has, with a release`,
  },
  { action: "connection", text: msg`Changed a connection` },
  { action: "knowledge.search", text: msg`Searched knowledge` },
  { action: "knowledge.read", text: msg`Read a knowledge document` },
  {
    action: "knowledge.signals.computed",
    text: msg`Worked out how knowledge is used`,
  },
  { action: "knowledge.signals.read", text: msg`Read how knowledge is used` },
  {
    action: "knowledge.signal.dismissed",
    text: msg`Dismissed a knowledge signal`,
  },
  { action: "knowledge.collection.created", text: msg`Created a collection` },
  { action: "knowledge.collection", text: msg`Changed a collection` },
  { action: "knowledge.upload", text: msg`Uploaded to knowledge` },
  { action: "knowledge", text: msg`Changed knowledge` },
  { action: "chat.created", text: msg`Started a chat` },
  {
    action: "chat.history_withheld",
    text: msg`Kept something the chat can no longer read from the model`,
  },
  { action: "chat.file_attached", text: msg`Attached a file to a chat` },
  {
    action: "chat.file_removed",
    text: msg`Removed a file from a chat before sending it`,
  },
  {
    action: "chat.turn_noted",
    text: msg`Noted a question asked in a chat, to keep in its person's own Brain`,
  },
  {
    action: "chat.private_read",
    text: msg`Used something only its person can read, so what it writes for others waits for them`,
  },
  {
    action: "chat.app_call.confirmed",
    text: msg`Confirmed a write to an App`,
  },
  {
    action: "chat.app_call.ended",
    text: msg`Carried out a confirmed write to an App, or failed to`,
  },
  {
    action: "chat.app_call.lapsed",
    text: msg`Ended a held write to an App nobody confirmed within a day`,
  },
  {
    action: "chat.app_call.withdrawn",
    text: msg`Withdrew a held write to an App, as something its chat read was erased`,
  },
  {
    action: "chat.app_call.declined",
    text: msg`Declined a write to an App`,
  },
  {
    action: "chat.apps_deleted",
    text: msg`Deleted their conversations in chat apps`,
  },
  { action: "chat", text: msg`Changed a chat` },
  {
    action: "brain.source.handover_skipped",
    text: msg`Didn't keep something noted for the Brain, and recorded why`,
  },
  {
    action: "brain.capture.erased",
    text: msg`Erased what the Brain kept from a connection, as it was disconnected`,
  },
  {
    action: "brain.sync.applied",
    text: msg`Brought changes from a connected system into the Brain`,
  },
  {
    action: "brain.sync.erased",
    text: msg`Erased what the Brain copied from a connection, as it was disconnected`,
  },
  {
    action: "brain.run_sources.removed",
    text: msg`Stopped the Brain using someone's workflow results, as they lost the workflow`,
  },
  { action: "agent.call", text: msg`The agent looked something up` },
  { action: "web.search", text: msg`Searched the web` },
  { action: "web.search_failed", text: msg`Web search failed` },
  { action: "model.refused", text: msg`A model call was refused` },
  { action: "model", text: msg`Called a model` },
  { action: "permission.requested", text: msg`Asked for a permission` },
  { action: "permission.granted", text: msg`Granted a permission` },
  { action: "permission.revoked", text: msg`Revoked a permission` },
  { action: "permission", text: msg`Changed a permission` },
  // No longer recorded (restricted mode was retired), but past records stay.
  {
    action: "context.restricted",
    text: msg`Read restricted sources, and is held to them`,
  },
  { action: "staff.session", text: msg`Grasp staff signed in` },
  {
    action: "org_settings.staff_access",
    text: msg`Changed whether Grasp staff may sign in`,
  },
  { action: "app.data.read", text: msg`Read records of a sensitive table` },
  { action: "app.call", text: msg`Called another App` },
  { action: "app.called", text: msg`Was called by another App` },
  { action: "app.member.added", text: msg`Added a member to an App` },
  {
    action: "app.member.refused",
    text: msg`Was refused adding a member to an App`,
  },
  // No longer recorded (pages need no approval), but past records stay.
  { action: "app.artifact.approved", text: msg`Approved a page's code` },
  {
    action: "app.artifact.revoked",
    text: msg`Took back the approval of a page's code`,
  },
  {
    action: "app.artifact.refused",
    text: msg`A page was refused the App's data`,
  },
  {
    action: "app.output.classified",
    text: msg`Changed whether an App's data goes to code outside Grasp`,
  },
  { action: "app.webhook.added", text: msg`Added a webhook to an App` },
  {
    action: "app.webhook.approved",
    text: msg`Let an App's data go to a webhook`,
  },
  {
    action: "app.webhook.removed",
    text: msg`Removed a webhook from an App`,
  },
  {
    action: "app.webhook.undeliverable",
    text: msg`Gave up sending an App's event to a webhook`,
  },
  {
    action: "webhook.call",
    // Recorded for refusals and failures too, as a channel call is.
    text: msg`Sent an App's event to a webhook`,
  },
  { action: "app", text: msg`Changed an App` },
  { action: "session.ended", text: msg`Signed out a device` },
  { action: "organization.renamed", text: msg`Renamed the organization` },
  {
    action: "organization.logo.updated",
    text: msg`Changed the organization's logo`,
  },
  {
    action: "organization.logo.removed",
    text: msg`Removed the organization's logo`,
  },
  {
    action: "organization.time_zone.updated",
    text: msg`Changed the organization's time zone`,
  },
  { action: "member.removed", text: msg`Removed a member` },
  {
    action: "member.erasure.requested",
    text: msg`Asked to erase a removed member`,
  },
  { action: "member.erased", text: msg`Erased a removed member` },
  {
    action: "member.address.released",
    text: msg`Let an erased member's old address in again`,
  },
  { action: "member.role", text: msg`Changed a member's role` },
  { action: "member.invited", text: msg`Invited someone` },
  {
    action: "member.invitation.withdrawn",
    text: msg`Withdrew an invitation`,
  },
  {
    action: "member.invitation.accepted",
    text: msg`Joined through an invitation`,
  },
  {
    action: "member.joined_from_directory",
    text: msg`Joined from the directory, writing to Stephen`,
  },
  {
    action: "member.signed_in_from_directory",
    text: msg`Signed in for the first time, after joining from the directory`,
  },
  { action: "member.guest_invited", text: msg`Invited a guest` },
  {
    action: "member.guest_code_sent",
    text: msg`Was sent a code to sign in as a guest`,
  },
  { action: "member.guest_signed_in", text: msg`Signed in as a guest` },
  { action: "member", text: msg`Changed a member` },
  { action: "team.created", text: msg`Created a team` },
  { action: "team.deleted", text: msg`Deleted a team` },
  { action: "team.member.added", text: msg`Added someone to a team` },
  { action: "team.member.removed", text: msg`Took someone off a team` },
  { action: "team", text: msg`Changed a team` },
  {
    action: "workflow.decision.prepared",
    text: msg`Prepared a decision for review`,
  },
  {
    action: "workflow.decision.asked",
    text: msg`Asked people for a decision`,
  },
  {
    action: "workflow.decision",
    text: msg`A decision was put to people, or answered`,
  },
  { action: "dependency.requested", text: msg`Proposed packages` },
  { action: "dependency.approved", text: msg`Approved packages` },
  { action: "dependency.denied", text: msg`Denied packages` },
  { action: "dependency.built", text: msg`Built approved packages` },
  {
    action: "dependency.superseded",
    text: msg`Replaced a request for packages`,
  },
  { action: "dependency.revoked", text: msg`Revoked packages as malware` },
  {
    action: "dependency.advisory_found",
    text: msg`Found a new advisory against approved packages`,
  },
  {
    action: "dependency.approval_refused",
    text: msg`Was refused approving packages that couldn't be checked`,
  },
  {
    action: "dependency.malware_refused",
    text: msg`Was refused packages known as malware`,
  },
  { action: "dependency", text: msg`Changed a request for packages` },
  {
    action: "event_source.created",
    text: msg`Created a webhook source`,
  },
  {
    action: "event_source.secret_rotated",
    text: msg`Made a webhook source a new secret`,
  },
  {
    action: "event_source.secret_revoked",
    text: msg`Revoked a webhook source's secret`,
  },
  { action: "event_source.deleted", text: msg`Deleted a webhook source` },
  {
    action: "event_source.delivery.read",
    text: msg`Read the payload of a webhook event`,
  },
  {
    action: "event_source.test_sent",
    text: msg`Sent a webhook source a test event`,
  },
  {
    action: "workflow.webhook.refused",
    text: msg`Didn't start a workflow from a webhook event`,
  },
  {
    action: "workflow.webhook.wait_refused",
    text: msg`Didn't hand a webhook event to the run waiting for it`,
  },
  {
    action: "workflow.webhook.kept_expired",
    text: msg`Let webhook events no run waited for expire`,
  },
  {
    action: "workflow.webhook.kept_full",
    text: msg`Didn't keep a webhook event: its source keeps as many as it may`,
  },
  {
    action: "workflow.event.wait_refused",
    text: msg`Didn't hand a connection's event to the run waiting for it`,
  },
  {
    action: "workflow.event.kept_expired",
    text: msg`Let a connection's events no run waited for expire`,
  },
  {
    action: "workflow.event.kept_full",
    text: msg`Didn't keep a connection's event: it keeps as many as it may`,
  },
  { action: "workflow.email.read", text: msg`Read an email attachment` },
  {
    action: "workflow.email.attachment.sent",
    text: msg`Handed an email attachment to a run`,
  },
  {
    action: "workflow.email.reply.received",
    text: msg`Took a reply to a run's email`,
  },
  {
    action: "workflow.email.reply.dropped",
    text: msg`Dropped a reply to a run's email`,
  },
  { action: "workflow.run.fix_asked", text: msg`Asked the agent to fix a run` },
  { action: "workflow.run", text: msg`Ran a workflow` },
  {
    action: "workflow.wake.repaired",
    text: msg`Woke a waiting run whose wake hadn't got through`,
  },
  { action: "workflow.step", text: msg`Ran a step of a workflow` },
  { action: "workflow.param", text: msg`Changed a workflow's parameter` },
  {
    action: "workflow.schedule",
    text: msg`Stopped a schedule that kept failing`,
  },
  { action: "workflow", text: msg`Changed a workflow` },
  { action: "ai_provider.added", text: msg`Added an AI provider's key` },
  { action: "ai_provider.replaced", text: msg`Replaced an AI provider's key` },
  { action: "ai_provider.removed", text: msg`Deleted an AI provider's key` },
  { action: "ai_provider.tested", text: msg`Tested an AI provider's key` },
  {
    action: "ai_provider.models_set",
    text: msg`Changed the main and fallback models`,
  },
  {
    action: "ai_provider.small_model_set",
    text: msg`Changed the small-task model`,
  },
  {
    action: "ai_provider.source_set",
    text: msg`Chose between Grasp's AI and the organization's own key`,
  },
  { action: "ai_provider", text: msg`Changed the AI providers` },
  {
    action: "grasp_ai.model_set",
    text: msg`Changed the model Grasp's AI runs on`,
  },
  {
    action: "grasp_ai.limit_set",
    text: msg`Changed the monthly limit of Grasp's AI`,
  },
  { action: "platform", text: msg`Updated Grasp` },
  {
    action: "improvement.signals.computed",
    text: msg`Worked out what could be improved`,
  },
  {
    action: "improvement.signals.read",
    text: msg`Read what could be improved`,
  },
  { action: "brain.recall", text: msg`Recalled from the Brain` },
  {
    action: "brain.who_knows",
    text: msg`Asked the Brain who knows about something`,
  },
  { action: "brain.upload", text: msg`Uploaded a file into the Brain` },
  { action: "brain.upload.added", text: msg`Uploaded a file into the Brain` },
  {
    action: "brain.upload.refused",
    text: msg`Was refused an upload into the Brain, or its removal`,
  },
  { action: "brain.upload.failed", text: msg`An upload into the Brain failed` },
  {
    action: "brain.upload.deleted",
    text: msg`Erased an upload from the Brain for good`,
  },
  {
    action: "brain.upload.delete_failed",
    text: msg`Couldn't erase an upload from the Brain`,
  },
  {
    action: "brain.upload.listed",
    text: msg`Looked at the uploads shared with a team or everyone`,
  },
  // Each named exactly: a release installing skills is no read.
  { action: "brain.skills.select", text: msg`Read skills from the Brain` },
  { action: "brain.skills.read", text: msg`Read skills from the Brain` },
  // An App or a workflow reading entities: each named exactly.
  { action: "brain.entities.get", text: msg`Read entities from the Brain` },
  { action: "brain.entities.find", text: msg`Read entities from the Brain` },
  {
    action: "audit.archived",
    text: msg`Moved old entries out of the audit trail`,
  },
  { action: "audit.purged", text: msg`Deleted entries past their retention` },
  {
    action: "audit.gap",
    text: msg`Set aside entries the audit trail couldn't take`,
  },
  { action: "audit.searched", text: msg`Searched the audit trail` },
  { action: "audit.exported", text: msg`Exported the audit trail` },
  { action: "audit.verified", text: msg`Checked the audit trail's chain` },
  {
    action: "admin.brain.erasure.looked_up",
    text: msg`Looked up whether something was erased from the Brain`,
  },
  { action: "admin.brain.read", text: msg`Read the Brain's report` },
  { action: "admin.command", text: msg`Sent a change from Grasp's admin` },
  { action: "admin.kickoff.read", text: msg`Read the onboarding kickoff` },
  {
    action: "admin.opportunity_deck.read",
    text: msg`Read the opportunity map`,
  },
  {
    action: "admin.snapshot.read",
    text: msg`Read a snapshot of the workspace`,
  },
  {
    action: "agent.adopted",
    text: msg`Took on an agent offered to the company`,
  },
  { action: "agent.app.changed", text: msg`Changed an App an agent may use` },
  {
    action: "agent.apps.worked_out",
    text: msg`Asked Grasp which Apps an agent needs`,
  },
  { action: "agent.changed", text: msg`Changed an agent` },
  {
    action: "agent.class.changed",
    text: msg`Changed for whom an agent has a kind of tool`,
  },
  {
    action: "agent.declined",
    text: msg`Declined an agent offered to the company`,
  },
  { action: "agent.deleted", text: msg`Deleted an agent` },
  { action: "agent.document.added", text: msg`Added a document to an agent` },
  {
    action: "agent.document.removed",
    text: msg`Removed a document from an agent`,
  },
  { action: "agent.made", text: msg`Made an agent` },
  {
    action: "agent.offered",
    text: msg`Offered an agent to the company, or took the offer back`,
  },
  { action: "agent.paused", text: msg`Paused or resumed an agent` },
  {
    action: "agent.reach.changed",
    text: msg`Turned an agent on or off, or changed who may reach it`,
  },
  { action: "agent.wake.deleted", text: msg`Deleted an agent's schedule` },
  { action: "agent.wake.made", text: msg`Set up a schedule for an agent` },
  {
    action: "agent.wake.paused",
    text: msg`Paused or resumed an agent's schedule`,
  },
  {
    action: "brain.connection_audience.changed",
    text: msg`Changed who may use a shared connection`,
  },
  {
    action: "brain.gap.answerer_erased",
    text: msg`Forgot an erased member as the one who answered the Brain's questions`,
  },
  {
    action: "brain.gap.asked",
    text: msg`Asked people to fill a gap in the Brain`,
  },
  {
    action: "brain.gap.redacted",
    text: msg`Took away an answer to the Brain's question`,
  },
  { action: "brain.records.added", text: msg`Added records to the Brain` },
  {
    action: "brain.records.forgotten",
    text: msg`Had the Brain forget a record`,
  },
  {
    action: "brain.shared_reads.erase_requested",
    text: msg`Asked to erase what the Brain kept from a shared connection`,
  },
  {
    action: "brain.shared_reads.erased",
    text: msg`Erased what the Brain kept from a shared connection`,
  },
  {
    action: "brain.skills.installed",
    text: msg`Installed Grasp's skills with a release`,
  },
  {
    action: "brain.source.handover_started",
    text: msg`Started handing something over to the Brain`,
  },
  {
    action: "brain.team_groups.arranged",
    text: msg`Arranged the company's groups of teams`,
  },
  // No longer made (Settings › Brain is gone), but the trail keeps the
  // admins' earlier saves, and says them in words.
  {
    action: "brain.team_groups.saved",
    text: msg`Saved the company's groups of teams`,
  },
  {
    action: "brain.work.more_voices_asked",
    text: msg`Asked Stephen to hear more people about a piece of work`,
  },
  { action: "channel_account.linked", text: msg`Linked a chat app account` },
  {
    action: "channel_account.unlinked",
    text: msg`Unlinked a chat app account`,
  },
  {
    action: "directory.group_mapped",
    text: msg`Matched a directory group to a team`,
  },
  {
    action: "directory.group_unmapped",
    text: msg`Stopped matching a directory group to a team`,
  },
  { action: "file.downloaded", text: msg`Downloaded a file` },
  { action: "file.previewed", text: msg`Previewed a file` },
  { action: "file.sent_to_run", text: msg`Handed a file to a run` },
  { action: "instructions.saved", text: msg`Saved instructions` },
  {
    action: "onboarding.directory_read",
    text: msg`Read the directory for the onboarding`,
  },
  {
    action: "onboarding.document_fetched",
    text: msg`Shared a document for the onboarding`,
  },
  { action: "onboarding.gate.closed", text: msg`Closed Grasp to the company` },
  {
    action: "onboarding.gate.opened",
    text: msg`Opened Grasp to the whole company`,
  },
  {
    action: "onboarding.gate.threshold_set",
    text: msg`Set how much Grasp must know before it opens to the company`,
  },
  {
    action: "onboarding.hr_read",
    text: msg`Read the HR system for the onboarding`,
  },
  {
    action: "opportunity.workflow_linked",
    text: msg`Linked a workflow to an opportunity`,
  },
  {
    action: "opportunity.run_assessed",
    text: msg`Assessed a run of an opportunity's workflow`,
  },
  {
    action: "opportunity.assessment_corrected",
    text: msg`Corrected an assessment of an opportunity's workflow run`,
  },
  {
    action: "opportunity.assessment_withdrawn",
    text: msg`Withdrew an assessment of an opportunity's workflow run`,
  },
  {
    action: "opportunity.version_tracked",
    text: msg`Tracked an improved version of an opportunity's workflow`,
  },
  { action: "opportunity.dismissed", text: msg`Dismissed an opportunity` },
  {
    action: "opportunity.restored",
    text: msg`Brought back a dismissed opportunity`,
  },
  {
    action: "staff.accessed",
    text: msg`Viewed something as Grasp staff`,
  },
  {
    action: "stephen.place.changed",
    text: msg`Changed who reaches Stephen in a place`,
  },
  {
    action: "stephen.reach.changed",
    text: msg`Turned Stephen on or off, or changed who may reach him`,
  },
  { action: "store.created", text: msg`Created a data store` },
  { action: "store.deleted", text: msg`Deleted a data store` },
  { action: "version.published", text: msg`Published a version` },
  { action: "version.rolled_back", text: msg`Went back to an earlier version` },
  { action: "version", text: msg`Changed a version` },
  // Connectors: an admin's own, a built-in's sign-in client, and the tools
  // a connector's server offers.
  {
    action: "connector.added",
    text: msg`Added a connector by its server's address`,
  },
  {
    action: "connector.removed",
    text: msg`Removed a connector, with every account connected to it`,
  },
  {
    action: "connector.checked",
    text: msg`Asked a server what adding it as a connector needs`,
  },
  {
    action: "connector.looked_up",
    text: msg`Looked for an app's MCP server by its website`,
  },
  {
    action: "connector.client_entered",
    text: msg`Entered the company's own sign-in client for a connector`,
  },
  {
    action: "connector.moved",
    text: msg`Moved a built-in connector to another server`,
  },
  {
    action: "connector.tools.changed",
    text: msg`A connector's server changed its tools`,
  },
  { action: "connector.tool.blocked", text: msg`Blocked a connector's tool` },
  {
    action: "connector.tool.unblocked",
    text: msg`Let a connector's blocked tool through again`,
  },
  {
    action: "connector.version.proposed",
    text: msg`Proposed a version of the company's own connector`,
  },
  {
    action: "connector.version.approved",
    text: msg`Approved a version of the company's own connector`,
  },
  {
    action: "connector.version.withdrawn",
    text: msg`Withdrew a version of the company's own connector`,
  },
  { action: "connector", text: msg`Changed a connector` },
  {
    action: "client_connector.created",
    text: msg`Created the company's own connector`,
  },
  {
    action: "client_connector.deleted",
    text: msg`Deleted the company's own connector`,
  },
  {
    action: "client_connector",
    text: msg`Changed the company's own connector`,
  },
  // Connections: what their tools may do, where Stephen reads, and held
  // actions decided.
  {
    action: "connection.tool.chosen",
    text: msg`Chose what a connection's tool may do in chats`,
  },
  {
    action: "connection.tools.added",
    text: msg`Allowed more tools of a connected app`,
  },
  {
    action: "connection.tools.removed",
    text: msg`Took tools away from a connected app`,
  },
  {
    action: "connection.tools",
    text: msg`Changed which tools a connected app allows`,
  },
  {
    action: "connection.class.changed",
    text: msg`Turned a kind of tool on or off, or changed for whom`,
  },
  {
    action: "connection.app_class.changed",
    text: msg`Narrowed a kind of tool for one app`,
  },
  {
    action: "connection.mailbox.pointed",
    text: msg`Pointed Stephen at a shared mailbox`,
  },
  {
    action: "connection.app.pointed",
    text: msg`Pointed Stephen at a company app`,
  },
  {
    action: "connection.account_changed",
    text: msg`A connection's account changed at its provider`,
  },
  {
    action: "connection.sync_places",
    text: msg`Chose which places of a shared connection sync into the Brain`,
  },
  {
    action: "connection.app_requested",
    text: msg`Asked for an app that isn't offered yet`,
  },
  {
    action: "connection.person_erased",
    text: msg`Erased an erased member's own connections`,
  },
  { action: "connection.action.confirmed", text: msg`Confirmed a held action` },
  { action: "connection.action.declined", text: msg`Declined a held action` },
  {
    action: "connection.action.expired",
    text: msg`A held action expired before anyone confirmed it`,
  },
  {
    action: "connection.action.confirm_refused",
    text: msg`Was refused confirming a held action`,
  },
  {
    action: "connection.action.decline_refused",
    text: msg`Was refused declining a held action`,
  },
  {
    action: "connection.call.resolved",
    text: msg`Said what became of a call of unknown outcome`,
  },
  {
    action: "connection.call.resolve_refused",
    text: msg`Was refused saying what became of a call of unknown outcome`,
  },
  {
    action: "connection.call.provenance",
    text: msg`Recorded what a connected tool's call read from`,
  },
  // Skills shared with the company, and retired.
  {
    action: "skill.share.requested",
    text: msg`Asked to share a skill with the company`,
  },
  {
    action: "skill.share.approved",
    text: msg`Approved sharing a skill with the company`,
  },
  {
    action: "skill.share.declined",
    text: msg`Declined sharing a skill with the company`,
  },
  {
    action: "skill.share.added",
    text: msg`Added a shared skill to the company's skills`,
  },
  {
    action: "skill.share.superseded",
    text: msg`A later decision replaced a skill's share`,
  },
  { action: "skill.share", text: msg`Decided on sharing a skill` },
  { action: "skill.retired", text: msg`Retired a company skill` },
  {
    action: "skill.retire_done",
    text: msg`Finished retiring a company skill`,
  },
  {
    action: "skill.retire_superseded",
    text: msg`A later decision replaced a skill's retirement`,
  },
  { action: "knowledge.skill", text: msg`Chose a skill for a task` },
  // Drafts of Apps and workflows.
  { action: "draft.saved", text: msg`Saved a draft` },
  { action: "draft.restored", text: msg`Restored a draft` },
  { action: "draft.discarded", text: msg`Discarded a draft` },
  { action: "draft", text: msg`Changed a draft` },
  // An App's data stores, and what a version's schema did to its records.
  { action: "store.reset", text: msg`Reset an App's data` },
  {
    action: "store.delete_refused",
    text: msg`Was refused deleting a data store`,
  },
  {
    action: "store.cascade_started",
    text: msg`Started deleting the records a deletion reached`,
  },
  {
    action: "store.cascade_batch",
    text: msg`Deleted a batch of the records a deletion reached`,
  },
  {
    action: "store.cascade_finished",
    text: msg`Finished deleting the records a deletion reached`,
  },
  {
    action: "store.cascade_failed",
    text: msg`Set aside deleting the records a deletion reached, as it kept failing`,
  },
  // The Brain: memories, what it is handed, and its questions.
  {
    action: "brain.memory.remembered",
    text: msg`Saved a memory in the Brain`,
  },
  {
    action: "brain.memory.forgotten",
    text: msg`Retired a memory in the Brain`,
  },
  { action: "brain.memory.erased", text: msg`Erased memories from the Brain` },
  { action: "brain.memory", text: msg`Changed a memory in the Brain` },
  {
    action: "brain.source.handed_over",
    text: msg`Handed something over to the Brain`,
  },
  {
    action: "brain.source.handover_refused",
    text: msg`The Brain refused something handed over to it`,
  },
  { action: "brain.source", text: msg`Changed what the Brain is given` },
  { action: "brain.records", text: msg`Changed the Brain's records` },
  {
    action: "brain.capture.kept",
    text: msg`Kept what an agent read through a connection in the Brain`,
  },
  {
    action: "brain.capture.skipped",
    text: msg`Didn't keep what an agent read through a connection, and recorded why`,
  },
  {
    action: "brain.capture.failed",
    text: msg`Keeping what an agent read through a connection failed`,
  },
  {
    action: "brain.capture",
    text: msg`Changed what the Brain kept from a connection`,
  },
  {
    action: "brain.sync",
    text: msg`Synced a connected system into the Brain`,
  },
  {
    action: "brain.gap.answered",
    text: msg`Answered one of the Brain's questions`,
  },
  {
    action: "brain.gap.closed",
    text: msg`Closed one of the Brain's questions`,
  },
  { action: "brain.gap", text: msg`Changed one of the Brain's questions` },
  {
    action: "brain.entity_match",
    text: msg`Decided whether two records are the same thing`,
  },
  {
    action: "brain.export.downloaded",
    text: msg`Downloaded the export of their own Brain`,
  },
  {
    action: "admin.brain.action.asked",
    text: msg`Asked for an action on the Brain's report`,
  },
  {
    action: "admin.brain.action.answered",
    text: msg`Carried out an action asked on the Brain's report, or failed to`,
  },
  { action: "admin.brain.action", text: msg`Acted on the Brain's report` },
  // Apps: made, changed, released, and what their code and data did.
  { action: "app.created", text: msg`Created an App` },
  { action: "app.committed", text: msg`Saved changes to an App` },
  { action: "app.updated", text: msg`Changed an App's settings` },
  { action: "app.removed", text: msg`Removed an App` },
  { action: "app.restored", text: msg`Restored an App` },
  { action: "app.preview.reset", text: msg`Reset an App's preview` },
  { action: "app.member.removed", text: msg`Removed a member from an App` },
  {
    action: "app.integration.added",
    text: msg`Added an integration to an App`,
  },
  {
    action: "app.integration.removed",
    text: msg`Removed an integration from an App`,
  },
  { action: "app.link_opened", text: msg`Opened a link from an App's page` },
  { action: "app.link_set", text: msg`Set a link of an App's own` },
  { action: "app.blueprint.marked", text: msg`Saved an App as a blueprint` },
  {
    action: "app.blueprint.unmarked",
    text: msg`Stopped offering an App as a blueprint`,
  },
  { action: "app.blueprint.updated", text: msg`Updated an App's blueprint` },
  { action: "app.release.sealed", text: msg`Sealed a release of an App` },
  { action: "app.release.held", text: msg`Held a release of an App` },
  {
    action: "app.release.hold_released",
    text: msg`Let a held release of an App go out`,
  },
  { action: "app.release.revoked", text: msg`Revoked a release of an App` },
  {
    action: "app.release.deleted",
    text: msg`Deleted an old release of an App`,
  },
  { action: "app.version.built", text: msg`Built a version of an App` },
  {
    action: "app.version.publish_failed",
    text: msg`Publishing a version of an App failed`,
  },
  {
    action: "app.version.unfinished",
    text: msg`Published a version of an App only in part`,
  },
  {
    action: "app.definition.exported",
    text: msg`Exported an App's definition`,
  },
  { action: "app.data.exported", text: msg`Exported a table of an App` },
  {
    action: "app.data.imported",
    text: msg`Imported rows into a table of an App`,
  },
  {
    action: "app.data.filled",
    text: msg`Filled in a field on an App's records`,
  },
  {
    action: "app.data.renamed",
    text: msg`Renamed a table or field of an App's data`,
  },
  {
    action: "app.data.kept",
    text: msg`Kept a table or field a new version of an App left out`,
  },
  {
    action: "app.data.migrated",
    text: msg`Rewrote an App's records with its version's migration`,
  },
  { action: "app.data.erased", text: msg`Erased an App's data` },
  {
    action: "app.use.refused",
    text: msg`Refused an App's code something its manifest doesn't allow`,
  },
  {
    action: "app.people.read",
    text: msg`An App read the organization's people`,
  },
  {
    action: "app.people.refused",
    text: msg`Refused an App reading the organization's people`,
  },
  {
    action: "app.notification.sent",
    text: msg`Sent a notification from an App`,
  },
  {
    action: "app.notification.refused",
    text: msg`Refused a notification from an App`,
  },
  {
    action: "app.notification.abandoned",
    text: msg`Gave up sending a notification from an App`,
  },
  {
    action: "app.notify_intent.unreadable",
    text: msg`Couldn't read a notification an App asked to send`,
  },
  {
    action: "app.resource_binding.approved",
    text: msg`Let an App reach a resource`,
  },
  {
    action: "app.resource_binding.revoked",
    text: msg`Took back an App's reach of a resource`,
  },
  // No longer recorded (the portable host was removed), but past records stay.
  { action: "app.token.issued", text: msg`Issued a token to an App` },
  { action: "app.portable.called", text: msg`Called an App outside Grasp` },
  // Chats, members and teams.
  { action: "chat.renamed", text: msg`Renamed a chat` },
  { action: "chat.archived", text: msg`Archived a chat` },
  { action: "chat.unarchived", text: msg`Brought back an archived chat` },
  { action: "chat.deleted", text: msg`Deleted a chat` },
  { action: "chat.answer_rated", text: msg`Rated an answer` },
  {
    action: "chat.plan_approved",
    text: msg`Approved a plan to change an app`,
  },
  {
    action: "chat.channel_turn_noted",
    text: msg`Noted a question asked in a chat app, to keep in its person's own Brain`,
  },
  { action: "member.name.updated", text: msg`Changed their name` },
  {
    action: "member.sessions.revoked",
    text: msg`Signed a member out of every device`,
  },
  { action: "team.updated", text: msg`Changed a team's details` },
  { action: "model.fallback", text: msg`Used a fallback model` },
  { action: "permission.denied", text: msg`Was refused a permission` },
  // Independent workflows: their settings, what they may reach, and their
  // runs' starts, events and files.
  { action: "workflow.created", text: msg`Created a workflow` },
  {
    action: "workflow.create_refused",
    text: msg`Was refused creating a workflow`,
  },
  { action: "workflow.title_set", text: msg`Renamed a workflow` },
  { action: "workflow.process_set", text: msg`Changed a workflow's process` },
  {
    action: "workflow.askable_changed",
    text: msg`Changed who may ask for a workflow`,
  },
  { action: "workflow.params.set", text: msg`Changed a workflow's parameters` },
  { action: "workflow.paused", text: msg`Paused a workflow` },
  { action: "workflow.resumed", text: msg`Resumed a workflow` },
  { action: "workflow.name.released", text: msg`Released a workflow's name` },
  {
    action: "workflow.name_release_refused",
    text: msg`Was refused releasing a workflow's name`,
  },
  {
    action: "workflow.contract.published",
    text: msg`Published a workflow's contract`,
  },
  { action: "workflow.deleted", text: msg`Deleted a workflow` },
  {
    action: "workflow.binding.approved",
    text: msg`Approved what a workflow may reach`,
  },
  {
    action: "workflow.binding.revoked",
    text: msg`Revoked what a workflow may reach`,
  },
  {
    action: "workflow.app_binding.bound",
    text: msg`Bound a workflow to an App`,
  },
  {
    action: "workflow.app_binding.removed",
    text: msg`Took a workflow off an App`,
  },
  {
    action: "workflow.call.checked",
    text: msg`Checked a run's call against its review`,
  },
  {
    action: "workflow.call.refused",
    text: msg`Refused a run's call its review doesn't show`,
  },
  {
    action: "workflow.start.held",
    text: msg`Held a run's start for someone to confirm`,
  },
  {
    action: "workflow.start.confirmed",
    text: msg`Confirmed a run's held start`,
  },
  { action: "workflow.start.declined", text: msg`Declined a run's held start` },
  {
    action: "workflow.start.withdrawn",
    text: msg`Withdrew a run's held start`,
  },
  { action: "workflow.start.admitted", text: msg`Started a run` },
  { action: "workflow.start.refused", text: msg`Refused to start a run` },
  {
    action: "workflow.version.built",
    text: msg`Built a version of a workflow`,
  },
  {
    action: "workflow.candidate.started",
    text: msg`Started a test run of a workflow`,
  },
  {
    action: "workflow.candidate.terminated",
    text: msg`Stopped a test run of a workflow`,
  },
  {
    action: "workflow.item_test.started",
    text: msg`Started testing a workflow on one item`,
  },
  { action: "workflow.file.downloaded", text: msg`Downloaded a run's file` },
  { action: "workflow.event.sent", text: msg`Sent a workflow an event` },
  {
    action: "workflow.event.refused",
    text: msg`Refused an event for a workflow`,
  },
  {
    action: "workflow.event.dropped",
    text: msg`Dropped an event for a workflow`,
  },
  {
    action: "workflow.send_event.refused",
    text: msg`Refused an event a run sent`,
  },
  {
    action: "workflow.send_event.abandoned",
    text: msg`Gave up sending an event a run sent`,
  },
  {
    action: "workflow.email.refused",
    text: msg`Didn't start a workflow from an email`,
  },
  {
    action: "workflow.email.dropped",
    text: msg`Dropped an email for a workflow`,
  },
  {
    action: "workflow.people.read",
    text: msg`Read the organization's people for a workflow's start form`,
  },
  {
    action: "workflow.state.written",
    text: msg`Wrote what a workflow keeps between its runs`,
  },
  {
    action: "workflow.state.reset",
    text: msg`Reset what a workflow keeps between its runs`,
  },
  // The organization's settings, the onboarding, files, the directory and
  // packages.
  {
    action: "org_settings.billing",
    text: msg`Changed the organization's billing settings`,
  },
  {
    action: "org_settings.own_agents",
    text: msg`Changed whether members may make their own agents`,
  },
  { action: "org_settings", text: msg`Changed an organization setting` },
  { action: "organization", text: msg`Changed the organization` },
  { action: "onboarding", text: msg`Changed the onboarding` },
  { action: "event_source", text: msg`Changed a webhook source` },
  { action: "file.published", text: msg`Published a file` },
  { action: "file.deleted", text: msg`Deleted a file` },
  {
    action: "directory.department_linked",
    text: msg`Linked a directory department to a team`,
  },
  { action: "directory.people_read", text: msg`Read the directory's people` },
  {
    action: "dependency.withdrawn",
    text: msg`Withdrew packages nothing uses any more`,
  },
  {
    action: "dependency.retired",
    text: msg`Retired an approval of packages a later one replaced`,
  },
  // No longer recorded (published templates were removed), but past records stay.
  { action: "resource.template.read", text: msg`Read a published template` },
  { action: "resource.template", text: msg`Published a template` },
];

/** `detail[key]`, where it is a whole number above 0. */
const countIn = (
  detail: AuditEvent["detail"],
  key: string
): number | undefined => {
  const value = detail[key];
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
};

/**
 * What an entry whose words depend on its detail did, in words, read as
 * it is shown: an attempt to connect that was refused or failed, and
 * connect's events left out of a poll, or dropped, by why and how many
 * (connect's events.ts). Undefined for any other: its
 * action's words say it (`actionWords`).
 */
export const detailWords = ({
  action,
  detail,
}: Pick<AuditEvent, "action" | "detail">): string | undefined => {
  if (action === "connection.connect") {
    return detail.outcome === "refused" || detail.outcome === "failed"
      ? t`Tried to connect an account, but it wasn't connected`
      : undefined;
  }
  if (action === "connection.events.read") {
    const dropped = countIn(detail, "dropped");
    return dropped === undefined
      ? undefined
      : plural(dropped, {
          one: "Read what changed at a connection, and left out # event that didn't fit the connection's connector",
          other:
            "Read what changed at a connection, and left out # events that didn't fit the connection's connector",
        });
  }
  if (action !== "connection.events.dropped") {
    return undefined;
  }
  const count = countIn(detail, "count");
  if (detail.reason === "not_declared" && count !== undefined) {
    return plural(count, {
      one: "Left out # event that didn't fit the connection's connector",
      other: "Left out # events that didn't fit the connection's connector",
    });
  }
  if (detail.reason === "disconnected" && count !== undefined) {
    return plural(count, {
      one: "Dropped # event of a connection disconnected before a workflow took it",
      other:
        "Dropped # events of a connection disconnected before a workflow took them",
    });
  }
  if (detail.reason === "expired" && count !== undefined) {
    return plural(count, {
      one: "Gave up handing # event to waiting runs a day after it came",
      other: "Gave up handing # events to waiting runs a day after they came",
    });
  }
  if (countIn(detail, "attempts") !== undefined) {
    return t`Dropped an event after delivering it kept failing`;
  }
  return undefined;
};

/**
 * What `action` did, in words: those of the longest action or prefix of
 * it that has words, or none for an action nothing here names, which the
 * page then shows as core recorded it.
 */
export const actionWords = (action: string): MessageDescriptor | undefined =>
  actionWordList
    .filter((entry) => actionHasPrefix(action, entry.action))
    .toSorted((one, other) => other.action.length - one.action.length)[0]?.text;

/** The details that decide an event's type, each way the type rules read them. */
const typeDeciders: readonly AuditEvent["detail"][] = [
  {},
  { sideEffect: true },
  { sideEffect: false },
  { access: "read" },
  { access: "write" },
];

/**
 * Whether the event filter's `action` finds more than the one event its
 * words name. Core finds an action and every action under it, so it does
 * when another action the trail has words for is under it, when its events
 * are of more than one type by what they recorded (`connection.call`, a
 * read or an action), or when the trail has no words of its own for it.
 */
export const isActionFamily = (action: string): boolean =>
  !actionWordList.some((entry) => entry.action === action) ||
  actionWordList.some(
    (entry) => entry.action !== action && actionHasPrefix(entry.action, action)
  ) ||
  new Set(typeDeciders.map((detail) => auditEventTypeOf({ action, detail })))
    .size > 1;
