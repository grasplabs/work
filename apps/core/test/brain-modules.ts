/**
 * Core callers of the Brain, through src/brain/index.ts,
 * each with the surface of the Brain's permission harness that probes
 * what it hands on (`brainSurfaces`, brain-surfaces/index.ts). The lint
 * config (the root vite.config.ts) lets these callers reach
 * the Brain, so no module reaches the Brain without its probes,
 * and the harness fails when one names a surface it doesn't have. Plain
 * data, without imports: the lint config reads it outside workerd.
 *
 * A module whose exports are a way into the Brain of their own names its
 * own surface. One that only runs core's members, and hands on nothing
 * they return beyond what their probes already hold, names `core`.
 * Nothing checks that claim: a module mapped to an existing surface has
 * its own exports probed by no one, so its reviewer checks that it hands
 * on nothing new.
 */
export const brainModules = {
  "apps/core/src/skills/instruction-files.ts": "instructions",
  // The skills' rules (GRA-1826): its own surface, each export probed.
  "apps/core/src/brain/skill-selection.ts": "skills",
  // Runs core's workBrain and expireEvents on the clock, and hands nothing
  // of them on.
  "apps/core/src/clock/clock.ts": "core",
  // Keeps the tool calls connect audited as events with core's
  // recordEvents, which answers nothing.
  "apps/core/src/brain/call-events.ts": "core",
  // Only the company evidence and pin states probed by companyEvidenceAs
  // and companyEvidenceStatesAs.
  "apps/core/src/home/company-evidence.ts": "core",
  // The company's skill a teammate's draft follows, at the company's reach
  // alone, as core's listSkillsAs and readSkillAs answer it, whose probes
  // hold what they return: for the owner's model call, and for whoever
  // checks the draft, each read as themselves.
  "apps/core/src/teammates/skill.ts": "core",
  // An admin's opportunities: the routines seen in activity, as core's
  // observedRoutinesOf answers them (its probe holds what it returns),
  // with their systems by catalog name, and nothing more of the Brain.
  "apps/core/src/opportunities/opportunities.ts": "core",
  // Answers the staff with core's brainStaffReport, actOnBrainForStaff and
  // brainErasureForStaff, through their schemas.
  "apps/core/src/brain/report-routes.ts": "core",
  // The Brain's Sources page, for people: its own surface, each method
  // probed as the signed-in person.
  "apps/core/src/brain/sources-rpc.ts": "sources",
  // Answers an admin's request with core's export and restore functions,
  // and a person's for their own export, whose probes hold what they
  // return, as they return it.
  "apps/core/src/brain/export-routes.ts": "core",
  // Erases the sources of runs past their retention and a deleted chat's
  // turns (its group) with core's eraseSource, and a disconnected
  // connection's captures (its group) with core's eraseOwnGroup, whose
  // count of them it answers (`eraseCaptures`) for their erasure's audit
  // event (connections/captures/erasures.ts), and nothing else; names a chat's
  // and its turns' sources, and a connection's captures' group.
  "apps/core/src/brain/origins.ts": "core",
  // Asks core's isBrainRestoring whether an erasure of a shared connection's
  // reads only waits, and nothing of the Brain itself.
  "apps/core/src/connections/captures/shared-reads.ts": "core",
  // Adds and erases passages from D1 with core's addSource and eraseSource.
  // Reports only whether the clock has another batch to process.
  "apps/core/src/brain/record-projection.ts": "core",
  // Core's producers for the Brain's hand-overs and their relay: puts keys
  // on the queue with core's queueHandOvers, and reads the sources it
  // hands over from core's own records; answers nothing of the Brain.
  "apps/core/src/brain/source-producers.ts": "core",
  // Erases what an erased person alone may read with core's erasePerson,
  // and answers nothing of it.
  "apps/core/src/organization/erasure/person-erasure.ts": "core",
  // Uploads straight into the Brain, reached only through the Sources
  // page's methods (brain/sources-rpc.ts), whose probes call each of them;
  // and who uploaded what, from core's own records, read only by recall's
  // `whoKnowsFor`, whose probe holds what it hands on.
  "apps/core/src/brain/uploads.ts": "sources",
  // Forgets one of a person's own captures with core's eraseSource, once
  // core's ownCaptureKeyState says their own store holds it and core's
  // record of the forget is written: reached only through the Sources
  // page's methods (brain/sources-rpc.ts), whose probes call each of them,
  // the clock and a person's erasure; it answers nothing of the Brain.
  "apps/core/src/connections/captures/forgetting.ts": "sources",
  // Native sync's run (GRA-1758): adds what a connected system holds with
  // core's addSource, changes its readers with changeSourceReaders and
  // erases it with eraseSource and eraseOwnGroup, on the clock and the
  // disconnect drain, and hands nothing of the Brain on.
  "apps/core/src/brain/sync/adding.ts": "core",
  "apps/core/src/brain/sync/applying.ts": "core",
  "apps/core/src/brain/sync/disconnects.ts": "core",
  "apps/core/src/brain/sync/dropped-places.ts": "core",
  "apps/core/src/brain/sync/items.ts": "core",
  "apps/core/src/brain/sync/keys.ts": "core",
  "apps/core/src/brain/sync/leaving.ts": "core",
  "apps/core/src/brain/sync/placement.ts": "core",
  // A person's Home brief: reads what their chosen connections' syncs
  // kept with core's ownSyncedReaderAs, whose probe holds what it
  // returns, and hands it on only to the model call made for them and the
  // brief kept in their own Workspace object.
  "apps/core/src/home/brief.ts": "core",
  // Prepares the mail cards of that brief: reads each card's own message,
  // those before it and mails the person sent with core's
  // ownSyncedReaderAs, as the brief does, and what the company knows of it
  // through home/company-evidence.ts, for the same person's model call and
  // Workspace object alone.
  "apps/core/src/home/drafts.ts": "core",
  // Opens the mail one of those cards answers: the version the card cites,
  // read with core's ownSyncedReaderAs and answered to the same person
  // alone, its own words only, with sign-in codes left out.
  "apps/core/src/home/mail-read.ts": "core",
  // Tries a new teammate on mails its person answered themselves: reads
  // those, and each again as it is written, with core's ownSyncedReaderAs
  // as the brief does, for the same person's model calls and page alone.
  "apps/core/src/teammates/trial.ts": "core",
  // Tells the writer of a teammate's reply the last mails its person had with
  // whom it goes to: reads them with core's ownSyncedReaderAs as the brief
  // does, only where that person alone may read the reply.
  "apps/core/src/teammates/last-mails.ts": "core",
  // Meeting cards show a subset of recallAs's company-visible fact
  // statements, verbatim, only to the person whose calendar listed them.
  "apps/core/src/home/meeting-prep.ts": "core",
  // Adds what a chat's agent read through a connection with core's
  // addSource, for the chat's person alone, and hands nothing on.
  "apps/core/src/connections/captures/capture.ts": "core",
  // Writing and sharing skills (GRA-1754): its own surface, each export
  // probed as the signed-in person.
  "apps/core/src/skills/shares.ts": "shares",
  // Skills proposed from a person's own runs (GRA-1756): asks their own
  // store to draft one with core's proposeOwnSkill, lists theirs with
  // ownSkillProposalsAs and settles one with settleOwnSkillProposal, whose
  // probes hold what they answer; adds one with core's addOwnSkill; hands
  // on beside them only what core's own records say of the person's own
  // runs.
  "apps/core/src/skills/proposals.ts": "core",
  // Code's recall: an App's action, a workflow's step and a chat's code;
  // and who knows about a topic, for a chat's code.
  "apps/core/src/brain/code-recall.ts": "recall",
  // Checks with core's readableVersionsAs that a run may still read what
  // it recalled, and hands on only a refusal.
  "apps/core/src/workflows/resource-reads.ts": "core",
  // Gives the Brain each interview (readable by its person) and each
  // team claim enough people back (readable by that staff-list team), as
  // sources, with core's addSource and eraseSource, and answers nothing of
  // them.
  "apps/core/src/onboarding/brain-bridge.ts": "core",
  // The onboarding's object as the Worker runs it: takes team claims that
  // stop standing out of use with core's removeSharedSources, and hands
  // nothing of the Brain on.
  "apps/core/src/onboarding/object.ts": "core",
  // The chat gets one pack of passages and memories under the reader's
  // access. What the planner resolves only ever becomes a search for
  // that same person's question. Beside them, in the person's own chat
  // alone, the names of the connections their agent may use (GRA-1873):
  // its grants, nothing of the Brain's, probed in turn-recall.test.ts.
  "apps/core/src/chat/assistant/turn-recall.ts": "core",
  // Only profileAs's bounded text in a personal prompt (turn-profile.test.ts).
  "apps/core/src/chat/turn.ts": "core",
  // A chat's one search of the Brain (GRA-2203), which the recall before
  // a question and the model's own search (`searchBrain`) both make: hands
  // the model what core's recallOwnedAs gave the chat's own person, read
  // as the turn reads, as data, and nothing more; probed in
  // turn-recall.test.ts and agent-brain.test.ts.
  "apps/core/src/brain/search.ts": "core",
  // Checks what a chat once handed over with core's readableVersionsAs and
  // readableMemoriesAs, and hands on only which of those it may still
  // send, never what they say.
  "apps/core/src/chat/assistant/history-access.ts": "core",
  // Remembers, forgets and corrects for a person, and reads entities for
  // them: its own surface, each export probed as the person.
  "apps/core/src/brain/memory-actions.ts": "memories",
  // Checks the chats behind a repeated request for the Memories page alone.
  "apps/core/src/chat/workspace.ts": "memoriesRpc",
  // The chat's undo and the Brain's Memories page, for people: its own
  // surface, each method probed as the signed-in person.
  "apps/core/src/brain/memories-rpc.ts": "memoriesRpc",
  // The chat's tool that saves what a person says: reads core's
  // memoryChoices, and hands on nothing it returns beyond what
  // brain/memory-actions.ts's probes hold.
  "apps/core/src/chat/assistant/remember.ts": "core",
  // Erases what an App's code remembered, with core's eraseWriter, as its
  // store is deleted or its data reset (GRA-1883), and hands on only the
  // count it answers, in that erasure's audit event.
  "apps/core/src/brain/app-erasure.ts": "core",
  // Reads only the App writer's erasure stamp, never exposed to its code.
  "apps/core/src/apps/functions/functions.ts": "core",
  // An App's code remembering and forgetting (GRA-1883): its own
  // surface, each export probed through real Apps that remember.
  "apps/core/src/brain/app-write-gate.ts": "appWrites",
  // Core's subclass of the store: its alarm's host, from core's
  // alarmHostOf, given to the store inside its own object; it adds no
  // method, so the store's probes are its own.
  "apps/core/src/brain/store.ts": "store",
} as const satisfies Readonly<Record<string, string>>;
