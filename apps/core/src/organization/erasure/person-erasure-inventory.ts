// Where a person's data lives in core's databases, and what erasing them
// does to each place (GRA-903, GRA-1189; the inventory on GRA-903). Every
// table of every database is listed here, and every other store
// (`storesWithoutTables`), under one of:
//
// - `erased`: theirs alone, taken out by an erasure area (person-erasure.ts)
//   or by removing them first (`removal`, organization/members.ts); `via` names
//   the table whose rows take its rows with them (a cascade);
// - `company`: the company's own record of what they did or own, kept with
//   their ID and frozen name (Nick's D1, D3, D5);
// - `kept`: a record that must stay: security, accounting, or the erasure's
//   own, IDs only (D2);
// - `expires`: a person's data with no key that names them (an outside
//   system's event, say), so erasure can't find their rows: core deletes
//   every row on its own within a bounded window, and erasure relies on
//   that, with why; or one that ends so soon that erasure leaves it to
//   its end (`storesWithoutTables`);
// - `none`: no person in it, with why when a column's name suggests one.
//
// A person hides in columns of every name (a JSON event, a scope's key),
// so every table is listed, not only those whose columns name a person: a
// new table fails the test (erasure-classification.node.test.ts) until someone
// decides what erasing a person does to it. @grasp-os/shared/person-columns
// is a hint on top: a table whose columns name a person can't be `noPerson`
// without saying why.

/** The same three areas drive erasure and its status in the staff report. */
export const brainErasureAreas = {
  core: "brain",
  sources: "brain_sources",
  shared: "brain_shared",
} as const;

/** The erasure areas (person-erasure.ts), and removal before them. */
export const erasureAreas = [
  "removal",
  brainErasureAreas.shared,
  "identity",
  "channels",
  "connect",
  "teammates",
  "workspace",
  "apps",
  brainErasureAreas.core,
  "runs",
  "interview",
  brainErasureAreas.sources,
] as const;

/** An area of a person's erasure (person-erasure.ts): one of `erasureAreas` but removal. */
export type ErasureAreaName = Exclude<(typeof erasureAreas)[number], "removal">;

/** What erasing a person does to a table that names one. */
export type ErasureClass =
  | {
      readonly erased: (typeof erasureAreas)[number];
      readonly via?: string;
    }
  | { readonly company: string }
  | { readonly kept: string }
  | { readonly expires: string }
  | { readonly none: string };

/** A table that holds no person at all. */
export const noPerson = { none: "holds no person" } as const;

/** Every table of core's and the Brain's databases, by `<database>.<table>`. */
export const erasureInventory: Readonly<Record<string, ErasureClass>> = {
  // Core's database.
  "core.teammates": {
    company: "clear departing roles, retire inbox tag only on deletion",
  },
  "core.teammate_drafts": { erased: "teammates" },
  "core.teammate_erasures": {
    kept: "keyed exclusion, sparse participation and cleanup proof only",
  },
  "teammate.meta": { none: "ID and counters only" },
  "teammate.threads": {
    company:
      "scrub employee mail routes and native IDs, purge outside contacts",
  },
  "teammate.messages": {
    company:
      "retain business mail, scrub From, actor and route data and remove private inputs",
  },
  // What was written, and the pins it rests on (who said a memory among
  // them), goes with the owner it was written for, erased or gone
  // (teammates/teammate.ts, `cleanup`). Where what it rests on is erased, it
  // goes as soon as someone opens the draft, which asks the Brain for that
  // evidence again each time; until then nobody reads it (`#erased`).
  "teammate.drafts": { erased: "teammates" },
  "teammate.playbook_versions": { company: "remove author reference" },
  // What people had a Soul keep about one person goes with either of them.
  "teammate.facts": { erased: "teammates" },
  "teammate.erasure_cleanup": { kept: "keyed replay exclusions and progress" },
  "teammate.addressed_threads": { erased: "teammates" },
  "teammate.audit_outbox": { kept: "identifier-only events awaiting delivery" },
  "core.users": { erased: "identity" },
  "core.sessions": { erased: "identity" },
  "core.accounts": { erased: "identity" },
  // The token the Brain knows each account on a copied reader list by
  // (brain/source-readers.ts, GRA-1761), under a keyed hash of the account, so
  // no row holds an address or an object ID: the rows a person claimed by
  // reading as themselves, and those nobody claimed of the accounts core
  // keeps of them, go with their accounts. An outsider's stay, the
  // company's record of who its documents were shared with, naming nobody
  // readable.
  "core.personal_accounts": { erased: "identity" },
  "core.personal_ai_settings": { erased: "identity" },
  "core.source_reader_tokens": { erased: "identity" },
  // The groups copied reader lists name (brain/source-readers.ts, GRA-1761): a
  // provider's group IDs, which name no person.
  "core.source_reader_groups": noPerson,
  // Every address a person's sign-ins proved, for their erasure alone
  // (brain/source-readers.ts): forgotten with their accounts.
  "core.sign_in_addresses": { erased: "identity" },
  "core.members": { erased: "removal" },
  "core.person_erasures": {
    kept: "the erasure's own record, by ID, with the name they had; a guest has none, and their address is never kept",
  },
  "core.person_erasure_areas": { kept: "the erasure's own record, by ID" },
  "core.erased_subjects": {
    kept: "keeps someone erased out, as keyed hashes of their sign-in subjects",
  },
  "core.channel_accounts": { erased: "channels" },
  // The links they used go. One sent to their account they didn't use
  // (replaced, expired) keeps the platform's name for them and a keyed
  // hash of their address, never the address, until the sweep deletes it
  // a day after it stopped working (channels/accounts.ts).
  "core.channel_links": { erased: "channels" },
  "core.channel_conversations": { erased: "channels" },
  // Which object holds each of their chat app conversations
  // (channels/threads.ts): each object is erased first, then the rows.
  "core.channel_threads": { erased: "channels" },
  "core.chat_workflow_offers": { erased: "channels" },
  // A shared chat's audience is the company's, but the rows of the chats
  // in their own workspace go with it, and those of their chat app
  // conversations with the channels area.
  "core.chat_audiences": { erased: "workspace" },
  "core.invitations": { erased: "channels" },
  "core.teams": { none: "member_count is a count" },
  "core.team_members": { erased: "removal" },
  "core.staff_list_synced": { none: "a version number, no person" },
  "core.retired_team_ids": {
    none: "team ids never to be made again, no person",
  },
  // Everyone the directory listed at its last daily read, by the
  // provider's ID of them (directory/people.ts, GRA-2056): a person's rows
  // go with their accounts, and the keyed hash of each ID that stays
  // keeps the read from writing them again.
  "core.directory_people": { erased: "identity" },
  // Which members' team each department of the directory fills
  // (directory/teams.ts): a department and a team, no person.
  "core.directory_departments": {
    none: "a department's name and a team's id, no person",
  },
  // The memberships the directory's read made, by the membership's own
  // key: each goes with its membership, which removal deletes.
  "core.directory_memberships": {
    erased: "removal",
    via: "team_members",
  },
  // What an admin pinned of a member's teams: deleted with their removal,
  // and again by the erasure's channels step.
  "core.team_pins": { erased: "removal" },
  // The directory's groups admins mapped to teams (directory/groups.ts):
  // a group and a team, no person; who mapped it is in the audit log.
  "core.directory_group_teams": {
    none: "a directory group's id and name and a team's id, no person",
  },
  // The members of each mapped group, by the provider's ID of them: each
  // row goes with the person's `directory_people` row, which erasure
  // deletes.
  "core.directory_group_members": {
    erased: "identity",
    via: "directory_people",
  },
  // Where the daily read stands: a connection, a tenant and counts.
  "core.directory_reads": {
    none: "a connection, its tenant and counts, no person",
  },
  "core.sso_providers": { none: "stays empty: providers come from config" },
  "core.permissions": { company: "grants they asked for or gave" },
  "core.apps": { company: "Apps they own or changed" },
  "core.app_connectors": { company: "connectors they added" },
  "core.access_revocations": { kept: "revocations still to tell a host" },
  "core.app_members": { company: "who has a role in an App" },
  "core.blueprints": { company: "blueprints they marked" },
  // A version's picture (apps/pictures.ts) is the company's, as its code is:
  // a screenshot of what the preview showed, which can hold people's names.
  // It is kept as company content, like the App's data shown in it, until
  // the App is removed.
  "core.app_versions": { company: "versions they wrote or published" },
  // An App draft's seals (apps/drafts/seals.ts) are derived from it: its code
  // sealed, kept in R2 rather than a table, the company's as the draft is.
  // They go with the App (its preview's discard, apps/removal.ts) and 30
  // to 31 days after they were last read (the build cache's daily sweep);
  // an organisation's deletion deletes its bucket.
  // An App's, a workflow's or a client connector's draft in its own
  // object (apps/drafts/store.ts), the company's; erased with its subject,
  // never with a person.
  "draftStore.draft": {
    company: "drafts of Apps, workflows and connectors they wrote",
  },
  "draftStore.checkpoints": {
    company: "drafts of Apps, workflows and connectors they wrote",
  },
  "draftStore.blobs": {
    company: "drafts of Apps, workflows and connectors they wrote",
  },
  "draftStore.base": noPerson,
  "draftStore.base_files": { company: "a published version's files" },
  "draftStore.audit_outbox": {
    kept: "audit events on their way to the log (D2)",
  },
  // What an App's gate made of its draft, in the App's object
  // (apps/drafts/gate.ts): erased with the App, never with a person.
  "draftStore.build_records": {
    company: "drafts of Apps and workflows they wrote",
  },
  "draftStore.gate_results": {
    company: "drafts of Apps and workflows they wrote",
  },
  "core.action_invocations": { company: "actions run for them, as runs are" },
  "core.app_test_runs": { company: "test runs, deleted once they end" },
  "core.app_test_decisions": {
    company: "a test run's decisions, deleted with their run",
  },
  "core.binding_approvals": { company: "bindings they approved" },
  "core.run_lineage_attempts": { kept: "accounting of a run's attempts" },
  // Spend is recorded by ID: a person's usage is keyed by their user ID,
  // never their name or address.
  "core.model_usage": { kept: "accounting, by ID" },
  // Each request on Grasp's AI: its cost and the provider's own ID of it.
  // Only its usage row, by the same ID, says whose it was.
  "core.grasp_ai_requests": { kept: "accounting, by the request's ID" },
  "core.grasp_ai_months": { none: "an organization's monthly sums" },
  // A turn's times and counts, by its chat's ref, whose workspace is its
  // person's by ID (`person:<id>`), as a usage row names them: no name or
  // words, swept with the usage rows (models/usage.ts).
  "core.chat_turns": { kept: "accounting of a chat's turns, by ID" },
  "core.provider_health": noPerson,
  "core.run_inboxes": noPerson,
  "core.resource_run_mail_calls": {
    company: "mail an independent workflow's run sent (D3)",
  },
  "core.workflow_decisions": { company: "decisions they answered (D3)" },
  "core.workflow_decision_recipients": { company: "who a decision asked" },
  "core.workflow_decision_confirmations": { erased: "runs" },
  "core.dependency_requests": { company: "package requests and decisions" },
  "core.hidden_connectors": { company: "connectors an admin hid" },
  "core.tool_class_settings": { company: "settings an admin changed" },
  "core.shared_mailbox_pointers": { company: "settings an admin changed" },
  "core.connection_brain_audiences": { company: "settings an admin changed" },
  // What agents read through a shared connection, kept for its audience,
  // names no one; who asked to erase it, an admin's act on the company's.
  "core.connection_brain_reads": noPerson,
  // What Grasp proposes for a team's routine, and which an admin
  // dismissed, by routine and evidence (opportunities/opportunities.ts): ids, a
  // form, step numbers and systems, never who. Who dismissed is in the audit
  // log.
  "core.opportunity_proposals": noPerson,
  // The aggregate estimate and linked workflow version name no person.
  // Deleting the interview proposal also deletes this link by cascade.
  "core.opportunity_workflows": noPerson,
  // What admins reported of a linked run: useful and minutes, never who
  // (the audit log keeps that). Removed with its link or its run.
  "core.opportunity_run_assessments": noPerson,
  "core.opportunity_dismissals": noPerson,
  "core.connection_brain_erasures": { company: "erasures an admin asked for" },
  // Sync (brain/sync/): a source names its connection's person and their
  // own account (`account`), deleted by the connect area (and by each
  // disconnect's drain). Its items name keys, the provider's IDs, the
  // Brain's versions and their place, never a reader; the connect area
  // deletes the rows of what their own store held, which is erased whole,
  // and the last page applied at each of their places, with their
  // sources, so no row of what was theirs alone outlives them. Rows of
  // what their connections put in the shared store go with each
  // disconnect's drain, which erases those keys by them. A disconnect's
  // record names who disconnected only until the erasure it owed ends,
  // its event written.
  "core.brain_sync_sources": { erased: "connect" },
  "core.brain_sync_items": { erased: "connect" },
  // The places an admin picked on a shared connection (no person), and the
  // places a person's own account lists (a mailbox's folders), kept as
  // theirs (`person_id`) and deleted by it, with their sources.
  "core.brain_sync_picks": { erased: "connect" },
  "core.forgotten_captures": { erased: "connect" },
  "core.brain_sync_sequences": { erased: "connect" },
  "core.brain_sync_disconnects": {
    company: "disconnects and the erasures they owed, by IDs",
  },
  "core.stephen_reach": { company: "settings an admin changed" },
  "core.stephen_places": { company: "settings an admin changed" },
  // Their own agents (`owner_id`), with those agents' documents. The
  // company's agents, and what an admin gave them, stay the company's.
  "core.agents": { erased: "workspace" },
  "core.agent_documents": { erased: "workspace" },
  // Their own agents' apps; a company agent's, which a person set, stay.
  "core.agent_apps": { erased: "workspace" },
  "core.agent_reach": { company: "settings an admin changed" },
  "core.agent_wakes": { erased: "workspace" },
  "core.agent_tool_classes": { company: "settings an admin changed" },
  "core.connector_requests": { company: "connectors they asked Grasp for" },
  // Who else asked for an app after the first to ask: the same record as
  // the request's own `requested_by`, kept as it is.
  "core.connector_request_askers": {
    company: "connectors they asked Grasp for",
  },
  // Their asks to share a skill (a waiting one holds their text) are
  // deleted; on asks they decided as an admin, `decided_by` is cleared,
  // and the decision stays.
  "core.skill_shares": { erased: "brain" },
  // Admins' decisions on the company's and the teams' skills, with the
  // text each decided: the company's, and what the Brain follows, so they
  // stay. Who decided (`decided_by`) is cleared when that admin is erased.
  // Their audience (`audience`) names the company or a team, never a person.
  "core.skill_decisions": {
    company:
      "decisions on the company's and the teams' skills, unnamed once their decider is erased",
  },
  // The names of the skills they deleted for good: theirs alone.
  "core.skill_deletions": { erased: "brain" },
  "core.notifications": { erased: "channels" },
  // What a person set aside of their Home feed (home/set-aside.ts), by item ID.
  "core.home_item_state": { erased: "channels" },
  // Queue of people whose personal mail/calendar changed and are due for a
  // debounced background Home brief refresh (home/auto-refresh.ts), by user ID
  // alone.
  "core.home_brief_due": { erased: "channels" },
  // What they asked Stephen.
  "core.stephen_requests": { erased: "channels" },
  "core.stephen_request_cards": { erased: "channels" },
  "core.agent_held_starts": { erased: "workspace" },
  // A source is a pin (chat/assistant/history-access.ts): a memory's pin names
  // other people by ID, its writer and the person whose word it is. Their
  // erasure removes neither; the IDs stay, as the company's records keep
  // an erased person's ID (D3).
  "core.run_chat_sources": {
    company:
      "what a run's chat had read, with the run; its pins keep other people's IDs after their erasure (D3). Their own pins go with their erasure, whatever the run's age, each run left an erased pin of no one that keeps it refused (GRA-1996)",
  },
  "core.org_settings": {
    none: "the organization's billing and Pulse settings",
  },
  "core.run_brain_versions": {
    company:
      "which Brain versions a run recalled, identifiers only, as runs are (D3)",
  },
  "core.kept_run_evidence": noPerson,
  "core.brain_default_reads": {
    none: "which App or workflow read the Brain by default: its subject is one of those, by id, never a person",
  },
  "core.brain_outside_reads": {
    none: "which App or workflow the Brain handed what it kept of a connection: its subject is one of those, by id, never a person",
  },
  "core.run_state_writers": {
    none: "which runs a run started from the kept state of: its writer is a run, by id, never a person",
  },
  "core.run_brain_memories": {
    company:
      "which Brain memories a run's entity reads rested on, identifiers only, no person's, as runs are (D3)",
  },
  // An App's webhooks (apps/webhooks.ts): the company's settings, naming
  // the builder who added each and the admin who approved its URL, as
  // other settings name who changed them.
  "core.app_webhooks": {
    company: "webhooks builders added, and the admins who approved them",
  },
  // A delivery of a form names who sent it, and carries what they sent
  // until it settles: theirs go, waiting or not, with none queued after.
  // Those of a publish or a version made current name nobody.
  "core.app_webhook_deliveries": { erased: "apps" },
  // Which forms were told, by a hash of who sent each with the rest
  // (apps/webhook-queue.ts), so none is told twice; forgotten once no
  // repeat can come. Erasing one would tell a repeat again.
  "core.app_form_submissions": {
    kept: "which forms were told, as hashes, forgotten once no repeat can come",
  },
  "core.data_stores": { company: "stores they created" },
  "core.workflow_resources": { company: "workflows they own" },
  // A client connector: who made it and who deleted it, the company's
  // record as its audit events are; its draft is its object's, the
  // draft store's below.
  "core.client_connectors": { company: "connectors they built" },
  "core.workflow_resource_versions": { company: "versions they wrote" },
  "core.workflow_resource_members": { company: "who has a role in a workflow" },
  "core.trigger_resources": { company: "triggers they own" },
  "core.event_sources": { company: "event sources an admin created" },
  // What a source accepted, for its admins to see (workflows/source-
  // deliveries.ts): company data from an outside system, which may name
  // people under no key of ours, as a kept event may, so it isn't one
  // person's to erase and goes on the clock: its payload within a day,
  // its row (a time and a type by then) within seven.
  "core.event_source_deliveries": {
    expires:
      "an outside system's events, which may name people; the payload deleted within 24 hours, its row within 7 days",
  },
  "core.event_source_counts": {
    none: "counts of deliveries by source, outcome and hour",
  },
  "core.event_waits": { none: "runs' waits, by run and hash" },
  // An outside system's events, an event source's or a connection's, may
  // name people anywhere in their data, under no key of ours: each is
  // deleted within a day (workflows/event-waits.ts), with its source, and
  // once its connection is disconnected (clock/audit-drains.ts). A personal
  // connection's events are its owner's (their mail, their files): their
  // data isn't here but in the owner's own Workspace object
  // (`workspace.kept_event_payloads`); here only each one's ID, type,
  // read action, the run that sent it if any, its owner (`owner_id`), and
  // its data's hash and its values' hashes (`kept_event_keys`) keyed by
  // the owner's own key, which only their object holds. These also go
  // with the act that ends the last approval its owner consented to, and
  // their erasure deletes them by `owner_id` before its `connect` area is
  // complete. True of both kinds: each is gone within a day.
  "core.kept_events": {
    expires:
      "outside events for waits, deleted within 24 hours; a personal connection's, which name their owner, also with their erasure",
  },
  "core.kept_event_keys": {
    expires:
      "hashes of a kept event's values (a personal connection's keyed by its owner's key); deleted with it, within 24 hours",
  },
  "core.kept_event_takes": {
    none: "which run took an outside event; deleted with it, or within 24 hours when it wasn't kept",
  },
  "core.event_wait_refusals": {
    none: "which run's wait refused an outside event; deleted with it, or within 24 hours when it wasn't kept",
  },
  "core.stopped_connections": {
    none: "the IDs of disconnected connections, so nothing of theirs is kept again",
  },
  "core.trigger_schedules": noPerson,
  "core.trigger_hour_slots": noPerson,
  "core.workflow_start_receipts": { company: "runs started for them (D3)" },
  "core.workflow_resource_runs": { company: "runs for them (D3)" },
  "core.workflow_run_files": { company: "files of runs (D3)" },
  "core.workflow_resource_run_controls": { company: "controls of runs (D3)" },
  "core.workflow_catalog_contracts": { company: "contracts they published" },
  "core.workflow_resource_params": { company: "parameters they set" },
  "core.app_workflow_bindings": { company: "bindings they made" },
  "core.workflow_candidate_runs": { company: "candidate runs (D3)" },
  "core.brain_gap_states": { company: "who answered a gap, by ID" },
  "core.brain_uploads": {
    company:
      "who uploaded which file into the Brain for a team or everyone, by ID and the file's name; their uploads for themselves alone, by ID with no name, go with brain_sources once the Brain erased them; a file's text is the Brain's",
  },
  "core.verifications": {
    kept: "a sign-in's state for its minutes, by a random identifier; a guest's codes sent, by their ID; a guest's outstanding code, by their address, deleted with their removal and erasure",
  },
  "core.audit_outbox": { kept: "audit events on their way to the log (D2)" },
  "core.audit_outbox_rejected": { kept: "audit events the log refused (D2)" },
  // What core has still to hand over to the Brain, by a source's kind
  // and id, until its hand-over ends. A chat turn's id names its person
  // (`<person>/<chat>/<answer>`); a run's names nobody. Their erasure ends
  // their open ones as erased once the Brain erased what was theirs
  // (person-erasure.ts, brain/source-producers.ts `endHandOversOf`), also one whose
  // item the queue parked for good.
  "core.brain_hand_overs": { erased: "brain_sources" },
  // Whose run results the Brain holds by workflow, and when each was taken
  // out of use as they lost it (brain/run-sources.ts): IDs and a count, as
  // the runs themselves are the company's.
  "core.brain_run_sources": {
    company: "whose run results it took out of use, by workflow (D3)",
  },
  // A person's own Brain store's health, keyed by the SHA-256 of their ID:
  // removed once the Brain's erasure erased their store (brain/index.ts
  // `erasePerson`).
  "core.brain_own_stores": { erased: "brain_sources" },
  "core.brain_records": {
    company:
      "agreed facts and their shared source keys, independent of who added them; a gap's answer names who gave it",
  },
  "core.run_mail_stamp_claims": { company: "mail a run sent (D3), hashed" },
  "core.workflow_run_file_chunks": { company: "files of runs (D3)" },
  "core.app_default_stores": noPerson,
  // Which App each App's address is (apps/pages/addresses.ts): a host, an App
  // and what the address runs. Nobody's.
  "core.app_addresses": noPerson,
  // The one-time codes, keys and seals a frame opens an App's address
  // with (apps/pages/frame-codes.ts): each a person's grant, by their ID and
  // session, for a minute at most, swept after. Erasing them deletes theirs at
  // once rather than wait out the minute.
  "core.app_frame_codes": { erased: "apps" },
  "core.app_test_fixtures": noPerson,
  "core.channel_signals": noPerson,
  "core.onboarding_gate": noPerson,
  "core.organizations": noPerson,
  "core.platform_versions": noPerson,
  "core.run_lineage_accounts": noPerson,
  "core.run_lineage_children": noPerson,
  "core.run_lineages": noPerson,
  "core.sealed_artifact_refs": noPerson,
  "core.sealed_artifacts": noPerson,
  "core.release_manifests": noPerson,
  "core.release_pins": noPerson,
  "core.resource_bindings": noPerson,
  "core.app_release_stores": noPerson,
  // An approved graph's pinned types-only part: public packages, no person.
  "core.package_types": noPerson,
  "core.workflow_resource_run_control_keys": noPerson,
  "core.workflow_resource_run_terminations": noPerson,
  "core.workflow_run_wakes": noPerson,
  "core.admin_commands": noPerson,
  "core.brain_team_group_saves": noPerson,
  "core.brain_team_groups": noPerson,
  "core.stephen_request_questions": {
    none: "Grasp's own wording, without names or details",
  },
  "core.stephen_request_topics": {
    none: "Grasp's own wording, without names or details",
  },
  "core.workflow_ai_waits": noPerson,
  // A key may hold what its run read of a person's card: read only while
  // what that run read holds (workflows/state.ts, GRA-1996), so withheld
  // for good once their erasure took it.
  "core.workflow_state": {
    company:
      "what a workflow keeps between its runs, as their outputs (D3); the keys set by runs their chats started, and by runs that started from those, go with their erasure (GRA-1996)",
  },
  "core.workflow_state_writes": noPerson,
  "core.workflow_state_snapshots": {
    company: "what a workflow kept between its runs, as its runs froze it (D3)",
  },
  "core.workflow_item_tests": {
    company: "a workflow's test runs, by whom they ran as (D3)",
  },
  "core.workflow_resource_lifecycles": {
    company: "who paused a workflow (D3)",
  },
  "core.workflow_resource_processes": {
    company: "who set the business process a workflow belongs to (D3)",
  },
  "core.connector_trigger_holds": {
    none: "a trigger's held events, by their keys",
  },
  // Their workspace: the object is theirs alone, emptied whole. So is each
  // chat's `ChatSession` object (chat/session.ts): the chat's transcript as
  // pi-durable keeps it in tables of its own (`pi_`, no schema of ours),
  // and the chat's own tables (`chat.`, db/chat/schema.ts), whose files'
  // bytes are under the chat's prefix in `FILES`. The workspace area
  // erases every one of its chats' (`erasePerson`). Each chat app
  // conversation's `ChannelConversation` object (channels/conversation.ts)
  // keeps the same tables, and the channels area erases every one of
  // theirs (`eraseFor`).
  "chat.files": { erased: "workspace" },
  // What the chat keeps of its answers beside pi's entries (thinking time,
  // the person's reaction): gone with the object's `deleteAll`.
  "chat.answers": { erased: "workspace" },
  "chat.held_app_calls": { erased: "workspace" },
  "chat.sources": { erased: "workspace" },
  "chat.run_sources": { erased: "workspace" },
  "chat.code_runs": { erased: "workspace" },
  // The one write the chat waits on, at most one row: IDs only, never what
  // the write would do. It names the action as connect holds it, and the
  // turn, the code step and the run that held it; the action itself, its
  // input and what became of it are connect's. Erasing the chat's object
  // leaves the action as it is (chat/harness.ts `abort` with `decline`
  // false): a deleted chat's is declined in connect before
  // (chat/assistant/conversation.ts `deleteOutside`), and an erased person's
  // goes with connect's own erasure of them (`erasePersonal`).
  "chat.pending_write": { erased: "workspace" },
  "chat.tool_events": { erased: "workspace" },
  "chat.work": { erased: "workspace" },
  // What the chat is about and its mode, its latest plan with the person's
  // word on it, and what was made in it.
  "chat.binding": { erased: "workspace" },
  "chat.app_plan": { erased: "workspace" },
  "chat.made": { erased: "workspace" },
  // Its audit events until delivered: the chat's erasure delivers them first.
  "chat.audit_outbox": { erased: "workspace" },
  "workspace.chats": { erased: "workspace" },
  // The names of their search index's rows: chat and message IDs only.
  "workspace.chat_search_rows": { erased: "workspace" },
  // The IDs of their deleted chats, kept so none is taken again: in their
  // own object alone, erased with it.
  "workspace.deleted_chats": { erased: "workspace" },
  // A chat being deleted, with who asked, as connect knows them: goes
  // with the chat, or with the whole object.
  "workspace.chat_deletes": { erased: "workspace" },
  "workspace.audit_outbox": { erased: "workspace" },
  "workspace.chat_request_keys": { erased: "workspace" },
  // What their personal connections reported that their runs may wait
  // for: the payloads alone, by the IDs core's `kept_events` keeps them
  // under, each within a day; erased with their workspace.
  "workspace.kept_event_payloads": { erased: "workspace" },
  // What they chose for their Home: topics in their own words and the
  // connections it may read, theirs alone, erased with their workspace.
  "workspace.home_preferences": { erased: "workspace" },
  // Their Home brief: what the model made of what synced for them, theirs
  // alone, erased with their workspace.
  "workspace.home_briefs": { erased: "workspace" },
  "workspace.home_sources": { erased: "workspace" },
  // Per-thread triage cache for their Home brief: theirs alone, erased with
  // their workspace.
  "workspace.home_brief_threads": { erased: "workspace" },
  // What was prepared for its cards, and what their Home spent on models a
  // day: theirs alone, erased with their workspace.
  "workspace.home_cards": { erased: "workspace" },
  "workspace.home_spend": { erased: "workspace" },
  // What they ask their Souls at set times, in their own words
  // (chat/routines.ts): theirs alone, erased with their workspace.
  "workspace.routines": { erased: "workspace" },
  // The onboarding: their interview, by its own deletion.
  // The company's roster (D5): their entry stays, without their address.
  "onboarding.people": { erased: "interview" },
  "onboarding.links": { erased: "interview" },
  "onboarding.interviews": { erased: "interview" },
  "onboarding.participations": { erased: "interview" },
  "onboarding.readbacks": { erased: "interview" },
  "onboarding.approvals": { erased: "interview" },
  "onboarding.interview_states": { erased: "interview" },
  // How their interview did its job, in fixed words: goes with it.
  "onboarding.interview_reviews": { erased: "interview" },
  // What the alarm still owes, with its tries: a team's, a piece of work's
  // or a source's, and someone's review and referral, by their ID
  // (`review:<person>`, `refer:<person>`), which go with their interview.
  "onboarding.draw_failures": { erased: "interview" },
  "onboarding.counted": { kept: "who was counted in the admin's numbers" },
  "onboarding.asked_about": { erased: "interview" },
  "onboarding.brain_sent": { erased: "interview" },
  "onboarding.opinion_candidates": { erased: "interview" },
  "onboarding.opinion_backers": { erased: "interview" },
  // A hash over people's lines and ids, no person named: dropped whenever
  // what it was taken over loses one (`OnboardingOpinions.forget`).
  "onboarding.opinion_inputs": { erased: "interview" },
  "onboarding.opinion_people": { erased: "interview" },
  // An interview's (`link:<person>`) go with it; an admin's
  // (`admin:<user>`), hashes of what the voice said for them, go with
  // the interview area too (person-erasure.ts).
  "onboarding.spoken_keys": { erased: "interview" },
  // What the Brain holds of their interview, until its erasure there
  // returned.
  "onboarding.brain_interviews": { erased: "interview" },
  // The roster's and the onboarding's own: who did what, by ID (D5).
  "onboarding.teams": { company: "the company's roster: a team's lead (D5)" },
  "onboarding.team_co_leads": {
    company: "the company's roster: who else leads a team (D5)",
  },
  "onboarding.works": { company: "the company's roster: who does what (D5)" },
  "onboarding.mail_outbox": { erased: "interview" },
  "onboarding.events": { kept: "the onboarding's log, IDs only" },
  "onboarding.counted_works": { company: "who counted a work (D5)" },
  "onboarding.documents": { company: "documents the admin shared" },
  "onboarding.kickoff": { company: "the kickoff, as staff brought it in" },
  "onboarding.voice_use": { kept: "today's voice seconds, gone tomorrow" },
  "onboarding.voice_conversations": {
    kept: "today's conversations' seconds and ElevenLabs IDs, gone tomorrow",
  },
  "onboarding.audit_outbox": {
    kept: "audit events on their way to the log (D2)",
  },
  // #invalidateTeamChecks clears the team's claim digest and #forgetDrawings
  // deletes the drawings with their own verification digests.
  "onboarding.brain_teams": { erased: "interview" },
  "onboarding.drawn_works": { erased: "interview" },
  "onboarding.brain_claims": {
    company: "how a team works, as its people shared it, names out",
  },
  "onboarding.brain_drawings": {
    company: "a team's work as its people shared it, names out",
  },
  "onboarding.brain_opinions": {
    company: "what five or more across the company say, no team, names out",
  },
  "onboarding.forget_lines": noPerson,
  "onboarding.onboarding": noPerson,
  "onboarding.team_counts": noPerson,
  "onboarding.usage": noPerson,
  "onboarding.referrals": { erased: "interview" },
  // An entry's addresses kept under the account its link belonged to when
  // it left the list: an erasure moves them into `erased_addresses`.
  "onboarding.left_addresses": { erased: "interview" },
  "onboarding.erased_addresses": {
    kept: "keeps someone erased off the staff list, as keyed hashes of their addresses, by ID, and whether their erasure found an entry by one",
  },
  "onboarding.more_voices": {
    none: "work to hear more about; who asked is in the logs",
  },
  // Each App's store.
  "dataStore.sdk_store": { none: "who deleted the store, a process" },
  "dataStore.sdk_records": { company: "the App's records they own (D1)" },
  "dataStore.sdk_mutation_receipts": { company: "writes of the App's records" },
  "dataStore.sdk_files": { company: "the App's files they own" },
  "dataStore.sdk_file_delete_keys": { company: "the App's files they own" },
  // A store's change history (data-stores/changes.ts): the values of changes
  // made for or by them go with their erasure (`forgetPerson`); who acted,
  // when and which fields changed stay, the company's record of its
  // records' writes.
  "dataStore.sdk_record_changes": { erased: "apps" },
  // An import's rows waiting to land (data-stores/host.ts, `stageImport`):
  // theirs go with their erasure, and every one an hour after it was staged.
  "dataStore.sdk_import_rows": { erased: "apps" },
  // A migration's output, staged while its publish runs (data-stores/host.ts,
  // `stageMigration`): the App's records as they will be, gone as the
  // schema applies or the next migration begins.
  "dataStore.sdk_migration_rows": {
    company: "the App's records, as a migration rewrites them",
  },
  "dataStore.sdk_cascade_jobs": { company: "writes of the App's records" },
  "dataStore.sdk_cascade_members": noPerson,
  "dataStore.sdk_file_chunks": noPerson,
  "dataStore.sdk_file_refs": noPerson,
  "dataStore.sdk_record_refs": noPerson,
  // The resource, version and schema whose rules the store owes.
  // Record IDs and the number each has in the search indexes. The indexes
  // themselves (`sdk_fts_*`, data-stores/search.ts) are no Drizzle tables: they
  // hold a copy of `sdk_records`' text fields, kept in step by triggers
  // with secure-delete, so erasing or changing a record erases its text
  // there in the same write.
  "dataStore.sdk_search_docs": noPerson,
  "dataStore.sdk_tables": noPerson,
  // A form's values (app.form_sent) wait here only to reach the App's
  // webhooks: cleared once handed over, and with their sender's erasure
  // (`forgetPerson`), so what stays is the company's.
  "dataStore.sdk_change_outbox": {
    company: "writes of the App's records; a form's values go once handed over",
  },
  "dataStore.sdk_file_events": { company: "the App's files they own" },
  "dataStore.sdk_file_writes": { company: "the App's files they own" },
  // The audit log: IDs only, never rewritten, archived for 7 years (D2).
  "auditLog.events": { kept: "the audit log (D2)" },
  "auditLog.archives": noPerson,
  // Who was active in which week, for the admin's summary counts.
  "auditLog.active_weeks": { erased: "identity" },
  // The Brain's shared store (@grasp-os/brain): what a team, the
  // company, an App's users or a staff-list team may read, or nobody.
  // Erasing a member removes what the Brain derived about them and what is
  // in their own word, and keeps the company's documents, even where their
  // text names them (decided 16 November, GRA-1747): `brain_shared`
  // (brain/index.ts `erasePersonShared`; the Brain's people.ts). What one
  // person alone may read is never here (the store refuses it,
  // store.ts `#mayKeep`): it is in their own store, the same tables, which
  // their erasure deletes whole (`brain_sources`, brain/index.ts
  // `erasePerson`), its record in R2 read before the store answers
  // anything, so a restore brings nothing back; so a person's own store
  // needs no entry here. The word indexes (migrations, not in the schema)
  // hold the words of these passages and memories, and go with them.
  // A set copied from where a document lives names each reader's account
  // by a random token core keeps in its place (brain/source-readers.ts,
  // `core.source_reader_tokens`, GRA-1761), never by an address or an
  // object ID: an erased person's token goes with their accounts, and the
  // sets name one nobody holds again.
  "brainStore.reader_sets": {
    company: "who a document is shared with, by token, where it lives",
  },
  "brainStore.reader_set_members": {
    company: "who a document is shared with, by token, where it lives",
  },
  "brainStore.files": noPerson,
  "brainStore.source_versions": {
    company: "documents a team or more may read, even where they name them",
  },
  "brainStore.current_versions": { company: "the current version of each" },
  "brainStore.removed_sources": {
    company: "documents taken out of use, kept as history",
  },
  "brainStore.source_changes": {
    company: "the change keys of each add, as its producer named them",
  },
  "brainStore.source_subjects": {
    kept: "SHA-256 of each source's key, as the erasure ledger names it",
  },
  "brainStore.known_groups": {
    kept: "SHA-256 of each key named a group, so an erased group stays closed",
  },
  "brainStore.chunks": { company: "passages of those documents" },
  "brainStore.chunk_days": {
    company: "the days passages of those documents mention",
  },
  "brainStore.chunk_blocks": noPerson,
  "brainStore.vector_models": noPerson,
  "brainStore.vector_blocks": { company: "vector codes of those passages" },
  "brainStore.vector_codes": { company: "vector codes of those passages" },
  "brainStore.vector_tail_work": noPerson,
  "brainStore.vector_removed": noPerson,
  "brainStore.embedding_state": noPerson,
  "brainStore.unembeddable": noPerson,
  "brainStore.work_items": {
    company:
      "work on those documents; a drawing names whose word a version is, by ID, and leaves out what is in an erased person's",
  },
  "brainStore.work_model_bucket": noPerson,
  "brainStore.word_index": noPerson,
  "brainStore.erasures": {
    kept: "the erasure ledger's record: SHA-256 of a source's key, a writer's lineage or an erased person's id (D2)",
  },
  "brainStore.erasing_versions": { kept: "erasures under way, by row" },
  "brainStore.person_erasure_subjects": {
    kept: "what a person's erasure closed: their address by SHA-256, closed for good, and their card by its id",
  },
  // SHA-256 of the identifiers of the person cards a restore's export
  // gives: a person's erasure deletes the rows of theirs, after taking the
  // cards by them (people.ts `applyPerson`); the rest go once the restore
  // is done, or, given up, with each card the store holds (forget.ts).
  "brainStore.restore_cards": { erased: "brain_shared" },
  "brainStore.person_erasure_memories": {
    kept: "the memories a person's erasure hides until the tick deletes them, by row",
  },
  "brainStore.exports": {
    company:
      "exports an admin asked for; one started before a member's erasure is stale",
  },
  "brainStore.export_parts": noPerson,
  "brainStore.export_sources": {
    company: "the versions each export holds, by SHA-256 of a source's key",
  },
  "brainStore.export_sweep": noPerson,
  "brainStore.restores": noPerson,
  // The person entity that is them alone (by the address they signed in
  // with), the memories about it or in their word, and the names those
  // gave; on anyone else's entity (a team, a project, a shared desk) their
  // address alone.
  "brainStore.entities": { erased: "brain_shared" },
  "brainStore.memory_vector_codes": { erased: "brain_shared" },
  "brainStore.memory_vector_blocks": { erased: "brain_shared" },
  "brainStore.memories": { erased: "brain_shared" },
  "brainStore.entity_names": { erased: "brain_shared" },
  // Their confirmations stand, their id replaced (`erasedConfirmer`).
  "brainStore.memory_confirmations": { erased: "brain_shared" },
  "brainStore.memory_confirmed_over": noPerson,
  // Which memory replaces which, by row: deleted with either memory.
  "brainStore.memory_replacements": noPerson,
  "brainStore.memory_extractions": {
    company: "marks of the versions fully drawn from",
  },
  // Which prompt versions (hashes) and models drew memories: no content.
  "brainStore.extractors": noPerson,
  "brainStore.memory_changes": {
    kept: "SHA-256 of change keys and ids, so an erased add is never made again",
  },
  "brainStore.memory_erase_failures": noPerson,
  "brainStore.memory_stamps": noPerson,
  "brainStore.memory_outs": noPerson,
  "brainStore.memory_ins": noPerson,
  "brainStore.memory_judging": noPerson,
  "brainStore.memory_judging_places": noPerson,
  // The steps people took, as their teams' events (GRA-1763): each with a
  // keyed tag of who took it in that team, by which a person's erasure
  // deletes theirs (brain/index.ts `erasePersonShared`); the rest go after 90
  // days (`eventsKeptMs`).
  "brainStore.events": { erased: "brain_shared" },
  // A late drain cannot write under a closed tag. Person-and-team MACs
  // expire after 90 days. Retired team IDs (`group:*`) stay closed for good.
  "brainStore.closed_event_tags": {
    kept: "blocks late writes: opaque person tags for 90 days and retired team IDs, which identify no person",
  },
  "brainStore.person_erasure_events": {
    kept: "an erasure's own working record: the tags of the events a person's erasure took, opaque without core's key, deleted once its ledger entry holds them",
  },
  "brainStore.event_key": {
    none: "an id of core's key the events are made under, never a person",
  },
  "brainStore.proposal_sources": {
    none: "the sources a person's skill proposals name (skill-proposals.ts): only in their own store, erased whole; the shared store holds none",
  },
  "brainStore.skill_cards": {
    company:
      "shared skill metadata follows the current source, personal cards are erased with their store",
  },
  "brainStore.skill_proposals": {
    none: "drafts and declines of a person's own skills (skill-proposals.ts): only in their own store, erased whole; the shared store holds none",
  },
  "brainStore.own_entity": {
    none: "a person's own store's entity for its person (own-entity.ts): the shared store holds none, and their own store is erased whole",
  },
};

/**
 * What core keeps outside those tables: each Durable Object class with no
 * schema of ours, as `object.<class>`, and each prefix of its buckets, as
 * `<binding>/<prefix>`. The test holds the classes and the buckets to
 * wrangler.jsonc; a new prefix is listed here by whoever adds it.
 */
export const storesWithoutTables: Readonly<Record<string, ErasureClass>> = {
  "object.App": {
    company:
      "the App's error log, as its pages reported it, and by ID who ran its actions (one whose end was never told stays) and who removed it",
  },
  "object.Builtins": noPerson,
  "object.Clock": noPerson,
  "object.WorkflowClock": noPerson,
  "object.Embedder": noPerson,
  // The engine deletes a run's own record 30 days after it ended
  // (`runRetentionDays`, workflows/retention.ts).
  "object.WorkflowRuns": { company: "what a run read and made (D3)" },
  // `core.action_invocations` names each one's person, but erasure leaves
  // it to its own end. The answer goes 15 minutes after the action ended
  // (`streamRetentionMs`). What is left goes a day later
  // (`streamTombstoneMs`): who started it, a hash of the input and, where
  // the App's webhooks couldn't be told of a form, what the form held.
  "object.ActionInvocation": {
    expires: "an action's answer and who started it, for about a day",
  },
  // The Chat SDK's keys, by the platform's own IDs, and core's, some by
  // the person's: erasure leaves both to their end. Teams' adapter ties
  // someone's Teams ID to their Entra object ID for 30 days after they
  // last wrote (`CACHE_TTL_MS`) and keeps their name and address for an
  // hour; Slack's keeps names, pictures and who wrote in a thread for 8
  // days, never an address (channels/slack.ts). Core's keep a question
  // that waits for an account and what the directory says of its asker for
  // an hour, and that something was seen, offered, told or pressed for 30
  // days at most (channels/webhook.ts, connect-own.ts, reach.ts,
  // card-press.ts).
  // Every key core or an adapter sets has a lifetime: one without would
  // stay for good, so it must not hold a person. Core follows no thread
  // (`subscribe`), which has none.
  "object.ChatState": {
    expires: "what the chat apps' adapters and core remember, 30 days at most",
  },
  "FILES/apps/": { company: "each App's code and its picture" },
  "FILES/app-files/": { company: "the App's files they own" },
  "FILES/artifacts/": { company: "what a release or a draft was built to" },
  "FILES/blueprints/": noPerson,
  // Builds, by hashes: swept 30 days after they were last used
  // (apps/versions/builds.ts, apps/pages/frame/staging.ts), or gone with the
  // preview that holds them.
  "FILES/build-cache/": { company: "what a build made of an App's code" },
  "FILES/page-frames/": { company: "what a build made of an App's pages" },
  "FILES/page-modules/": { company: "what a build made of an App's pages" },
  "FILES/kit-files/": noPerson,
  "FILES/package-files/": noPerson,
  "FILES/chat-files/": { erased: "workspace" },
  // An email's attachments until the run it starts has them: kept by day,
  // and deleted a day later (workflows/kept-email.ts).
  "FILES/inbound-email/": {
    expires: "attachments of mail that starts a run, for two days at most",
  },
  "FILES/organization/logo/": noPerson,
  "FILES/run-files/": { company: "files of runs (D3)" },
  // Their interview's lines, found by the keys their interview keeps
  // (`onboarding.spoken_keys`); any other line goes after 30 days
  // (`spokenKeepMs`).
  "FILES/spoken-lines/": { erased: "interview" },
  "AUDIT_ARCHIVE/": {
    kept: "the audit log past its retention, for seven years (`archiveRetentionDays`)",
  },
  "BRAIN_OBJECTS/sources/": { company: "the company's own documents" },
  // From before the Brain's migration 0039: written no more, emptied by the
  // store itself, and gone from here with `oldVectorsPrefix`.
  "BRAIN_OBJECTS/vectors/": { company: "vectors of the company's documents" },
  "BRAIN_OBJECTS/exports/": {
    company:
      "exports an admin asked for; one started before a member's erasure is deleted",
  },
  "BRAIN_OBJECTS/erasures/": {
    kept: "the Brain's record of what was erased, by hash, so a restore brings none back",
  },
  // Each person's own store's files, under a hash of their ID; the record
  // that the store was erased stays there, and holds a reason and a time.
  "BRAIN_OBJECTS/people/": { erased: "brain_sources" },
  "MODEL_FILES/": noPerson,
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
  "brainStore.erasures": ["subject"],
  "brainStore.export_sources": ["subject"],
  "brainStore.known_groups": ["subject"],
  "brainStore.memories": ["speaker", "subject", "writer", "writer_subject"],
  "brainStore.memory_confirmations": ["person"],
  "brainStore.memory_extractions": ["subject"],
  "brainStore.person_erasure_subjects": ["subject"],
  "brainStore.restore_cards": ["subject"],
  "brainStore.reader_set_members": ["principal"],
  "brainStore.removed_sources": ["subject"],
  "brainStore.source_subjects": ["group_subject", "subject"],
  "core.access_revocations": ["user_ids"],
  "auditLog.active_weeks": ["user_id"],
  "core.accounts": ["user_id", "verified_email", "verified_email_at"],
  "core.personal_accounts": ["user_id"],
  "core.source_reader_tokens": ["person"],
  "core.sign_in_addresses": ["user_id"],
  "core.action_invocations": ["person_id"],
  "core.agent_held_starts": ["person_id"],
  "core.agents": ["changed_by", "made_by", "owner_id"],
  "core.agent_documents": ["added_by"],
  "core.agent_apps": ["changed_by"],
  "core.agent_reach": ["changed_by"],
  "core.agent_wakes": ["changed_by", "made_by", "person_id"],
  "core.agent_tool_classes": ["changed_by"],
  "core.app_connectors": ["added_by"],
  "core.app_frame_codes": ["user_id"],
  "core.app_members": ["added_by", "member_id", "member_type"],
  "core.connector_request_askers": ["user_id"],
  "core.connector_requests": ["requested_by"],
  "core.run_state_writers": ["writer_run_id"],
  "core.skill_shares": ["decided_by", "requested_by"],
  "core.skill_decisions": ["decided_by"],
  "core.skill_deletions": ["person_id"],
  "core.app_test_decisions": ["decided_by", "recipients"],
  "core.app_test_runs": ["deciders", "principal"],
  "core.app_versions": ["author_id"],
  "core.app_webhook_deliveries": ["person_id"],
  "core.app_webhooks": ["approved_by", "created_by"],
  "core.app_workflow_bindings": ["bound_by", "removed_by"],
  // `draft_made_live_by`: who made its live version live, the company's
  // record as its publish's audit event is.
  "core.apps": ["archived_by", "draft_made_live_by", "owner_id", "removed_by"],
  "core.blueprints": ["marked_by"],
  // An App or a workflow, never a person (`brain_default_reads` above).
  "core.brain_default_reads": ["subject_id", "subject_type"],
  // An App or a workflow, never a person (`brain_outside_reads` above).
  "core.brain_outside_reads": ["subject_id", "subject_type"],
  "core.brain_gap_states": ["answered_by"],
  "core.brain_run_sources": ["person_id"],
  "core.brain_uploads": ["uploaded_by"],
  "core.data_stores": ["closing_owner", "owner_id"],
  "core.channel_accounts": ["platform_user_id", "user_id"],
  "core.client_connectors": ["created_by", "deleted_by"],
  "core.channel_conversations": ["user_id"],
  "core.channel_threads": ["user_id"],
  "core.channel_links": ["email_hash", "platform_user_id", "used_by"],
  "core.chat_audiences": ["members"],
  "core.chat_workflow_offers": ["user_id"],
  "core.connection_brain_audiences": ["changed_by"],
  "core.connection_brain_erasures": ["actor"],
  "core.brain_sync_picks": ["person_id"],
  "core.forgotten_captures": ["person_id"],
  "core.brain_sync_sources": ["person_id"],
  "core.brain_sync_disconnects": ["actor"],
  "core.dependency_requests": [
    "decided_by",
    "requested_by",
    "subject_id",
    "subject_type",
  ],
  "core.erased_subjects": ["subject_hash", "user_id"],
  "core.event_sources": ["created_by"],
  "core.hidden_connectors": ["hidden_by"],
  "core.home_brief_due": ["user_id"],
  "core.home_item_state": ["user_id"],
  "core.invitations": ["email", "inviter_id"],
  "core.kept_events": ["owner_id"],
  // The row goes with the removal erasure needs first.
  "core.members": ["user_id"],
  "core.notifications": ["person_id"],
  "core.permissions": [
    "granted_by",
    "requested_by",
    "revoked_by",
    "subject_id",
    "subject_type",
  ],
  "core.person_erasure_areas": ["user_id"],
  "core.personal_ai_settings": ["user_id"],
  "core.person_erasures": [
    "email_hash",
    "email_key_version",
    "requested_by",
    "user_id",
  ],
  "core.resource_run_mail_calls": ["recipients", "senders"],
  "core.run_chat_sources": ["person_id"],
  // `impersonated_by`: Better Auth's admin plugin's, never set here.
  "core.sessions": ["impersonated_by", "user_agent", "user_id"],
  "core.shared_mailbox_pointers": ["changed_by"],
  "core.sso_providers": ["user_id"],
  "core.stephen_places": ["changed_by"],
  "core.stephen_reach": ["changed_by"],
  "core.stephen_requests": ["person_id"],
  "core.team_members": ["user_id"],
  // The member a row is tied to; `account_id` names the person too, by
  // the provider's ID, and goes with them as well (directory/ties.ts).
  "core.directory_people": ["user_id"],
  "core.team_pins": ["user_id"],
  "core.teams": ["member_count"],
  "core.tool_class_settings": ["changed_by"],
  "core.trigger_resources": ["email_address", "owner_id", "principal_binding"],
  "core.teammates": ["owner_id"],
  "teammate.threads": ["person_id", "subject"],
  "teammate.messages": ["person_id"],
  "teammate.drafts": ["copied_by", "decided_by"],
  "teammate.playbook_versions": ["updated_by"],
  "teammate.facts": ["person_id"],
  "teammate.addressed_threads": ["person_id"],
  "core.users": ["email", "email_verified"],
  "core.binding_approvals": [
    "approved_by",
    "revoked_by",
    "owner_consented_by",
    // When the owner consented: a time, naming them only beside
    // `owner_consented_by`.
    "owner_consented_at",
    // The App or workflow approved for, never a person.
    "subject_id",
    "subject_type",
  ],
  "core.workflow_candidate_runs": ["principal_id"],
  "core.workflow_catalog_contracts": ["published_by"],
  "core.workflow_decision_confirmations": ["user_id"],
  "core.workflow_decision_recipients": ["deciders"],
  "core.workflow_decisions": ["decided_by", "deciders"],
  "core.workflow_item_tests": ["principal_id"],
  "core.model_usage": ["person_id"],
  "core.workflow_resource_lifecycles": ["paused_by"],
  "core.workflow_resource_members": ["added_by", "member_id", "member_type"],
  "core.workflow_resource_params": ["set_by"],
  "core.workflow_resource_processes": ["set_by"],
  "core.workflow_resource_run_controls": ["principal_id"],
  "core.workflow_resource_runs": ["principal_id"],
  "core.workflow_resource_versions": ["author_id"],
  // `draft_made_live_by`: as `core.apps`'.
  "core.workflow_resources": [
    "draft_made_live_by",
    "name_released_by",
    "owner_id",
  ],
  "core.workflow_run_files": ["opened_by"],
  "core.workflow_start_receipts": ["principal_id"],
  "dataStore.sdk_cascade_jobs": ["actor", "principal"],
  "dataStore.sdk_file_delete_keys": ["owner_id"],
  "dataStore.sdk_files": ["owner_id"],
  "dataStore.sdk_mutation_receipts": ["principal"],
  "dataStore.sdk_import_rows": ["principal"],
  "dataStore.sdk_record_changes": ["actor", "principal"],
  "dataStore.sdk_records": ["owner_id"],
  "dataStore.sdk_store": ["deleted_by"],
  "draftStore.checkpoints": ["person_id"],
  "draftStore.draft": ["updated_by"],
  "onboarding.approvals": ["person"],
  "onboarding.asked_about": ["person"],
  "onboarding.brain_interviews": ["person", "user_id"],
  "onboarding.brain_sent": ["person"],
  "onboarding.opinion_candidates": ["person"],
  "onboarding.opinion_backers": ["person"],
  "onboarding.opinion_people": ["person"],
  "onboarding.counted": ["person"],
  "onboarding.interview_states": ["person"],
  "onboarding.interview_reviews": ["person"],
  "onboarding.interviews": ["person"],
  "onboarding.links": ["person", "sent_to_email", "user_id"],
  "onboarding.participations": ["person"],
  "onboarding.erased_addresses": ["user_id"],
  "onboarding.left_addresses": ["user_id"],
  "onboarding.people": ["email"],
  "onboarding.readbacks": ["person"],
  "onboarding.referrals": ["person"],
  "onboarding.team_co_leads": ["person"],
  "workspace.chat_deletes": ["actor", "person"],
  // Its subject is an App or a workflow, never a person.
  "workspace.chats": ["person_id", "subject_id", "subject_kind"],
  // The claim of the run that made the kept brief: a random ID
  // (home/rpc.ts), never a person. The brief itself is its person's alone,
  // in their own object, and goes with it (`workspace` above).
  "workspace.home_briefs": ["made_by"],
  "chat.held_app_calls": ["person_id"],
  // An App or a workflow, never a person.
  "chat.binding": ["subject_id", "subject_kind"],
  "chat.made": ["subject_id", "subject_kind"],
  "chat.work": ["subject_id", "subject_kind"],
};
