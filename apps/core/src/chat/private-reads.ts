import { agentErrors } from "@grasp-os/shared/agent";
import { delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";

import { conversation } from "../platform/durable-objects.ts";
import { chatAuthority } from "./assistant/scope.ts";
import type { AgentScope } from "./assistant/scope.ts";

// A chat that gave its model or code something restricted is marked
// for good (GRA-1843), so the person reviews what will be sent to others
// before it goes (`mustConfirmForOthers`). Writes to their own space
// continue as before. Live permission revocation and erasure still
// withhold past results (`readableSources` + `withhold`) and refuse
// held writes or workflow steps whose underlying sources can no longer
// be read.
//
// What marks a chat is what it handed over that the person may not have
// in mind, never where it is, nor what they wrote or brought in
// themselves:
// - the recall before a question, when what it hands over differs from
//   what the shared store alone would hand over because of the person's
//   own store, where everything only they may read is kept: a passage or
//   a memory of it, or only which words it says were not found or that
//   it was cut short (chat/assistant/turn-recall.ts, brain/index.ts
//   `recallOwnedAs`). Even a fact in the person's profile marks the chat when
//   search returns it;
// - a team or personal skill, even just its selected card
//   (chat/assistant/skills.ts);
// - a version or memory the whole company cannot read, including
//   what a search, a code recall, an uploader or an entity name rests
//   on (brain/search.ts), and answers from Apps with Brain team grants
//   anywhere in their provenance (chat/assistant/apps.ts);
// - an answer read through the person's own personal connection (their
//   mailbox, their drive: chat/assistant/connections.ts), or through a shared
//   one whose audience isn't everyone (one team, or nobody: GRA-2322), a
//   call's or a confirmed held call's;
// - an App's answer, when the App may read through such a connection
//   (apps/provenance.ts `sourcesOf`), as connect lets it for the person
//   the chat acts for (chat/assistant/apps.ts);
// - another chat of the person's that is marked, when it asks this one for
//   a part of its work or answers it (ask-soul.ts).
// Rows of an App's table only the person may read (an `owner` table, a
// read row rule) don't mark yet: GRA-1932.
// Their own instruction file and their own agent's instructions and
// documents mark nothing:
// like their typed message, they are theirs, and nobody else can write
// into them. So an App's answer that steers the agent can still have it
// copy one of them into App data unasked (a gap the issue names).
//
// GRA-1745 gives the personal prompt's self-profile the same treatment
// as their own instruction file. Only facts and preferences on their
// own entity in their own store qualify, with them as both writer and
// internal speaker, never a relation or a source. The same gap applies
// to entries auto-saved by `remember`: the person may not realize a
// detail was saved or expect it to be copied into an App. Web search
// still checks the original statements (`readMatches` in
// chat/assistant/web.ts). All personal recalls still call `markPrivateRead`,
// even for those facts.
//
// The mark is set, and audited once (`chat.private_read`), before what
// marks it is handed over: nothing that holds it runs unmarked. It lasts
// for good, the strictest option there is: the model's own replies quote
// what it read, and its summaries carry it, for as long as the chat goes
// on. A new chat starts unmarked.
//
// `mustConfirmForOthers` is the one rule, read fresh on every call that
// would write for others; the mark holds no read. It holds too, for good,
// once the chat read what may carry instructions the person never gave
// (chat/assistant/chat-code-runs.ts `readUntrusted`): what a run handed over
// from outside (anything its result names in its `readFrom`, a connection's
// answer, shared or not, or its words an App's answer or the Brain carried), a
// file attached to the chat, which is often one someone sent them, or an
// upload the Brain keeps. Not what an App's answer copied from such an
// upload: it names the App alone, a gap web search has too. A chat that used only the
// company's own data (its Apps' own tables, its written skills and
// memories, the person's words) isn't held, but for
// a turn a routine asked (`AgentScope.unattended`), which is held whatever
// it read, as nobody is there to see it. Which writes those are:
// - A write to an App (`tools.appsCall`, a mutation or an action): its
//   data is read by the App's members, and it may start a workflow that
//   runs on its own. Held in the chat for its person
//   (chat/held/app-calls.ts) while the rule holds, in Grasp's own chat or
//   on the card of the person's direct message in a chat app
//   (channels/held.ts); refused in a chat app's thread others share.
// - A connection's side effects (mail, posts, invites, files) and a
//   workflow's starts are held for the person from every chat already
//   (connect's calls/call.ts, core's chat/held/starts.ts). Its reads aren't,
//   marked or not: one goes only to the connection's vendor, who already sees
//   what it answers, unless its input names a web address the person didn't
//   type, which is held in every chat (connect's calls/call.ts `visitsOf`).
// - A query of an App (`tools.appsCall`, a query) runs at once: what it is
//   asked with can reach the App's error log (a thrown error that quotes
//   it, as a page reports it: apps/error-log.ts), which its builders and
//   their agents read: allowed and audited (GRA-1928). A read of a
//   connection the App makes for it in its own context isn't held for
//   being asked from a marked chat: GRA-2220.
// - Building an App or a workflow writes a draft its builders read, and
//   asking for an App's npm packages (`tools.buildResolveDependencies`)
//   keeps a `purpose` they read: GRA-1918.

/** What handed restricted content to a chat. */
export type PrivateRead = "recall" | "connection" | "soul";

/** The chat a scope names, as its own object keeps it. */
type ChatScope = Pick<
  AgentScope,
  "workspaceId" | "chatId" | "agentId" | "personId"
>;

/** The audit entry of the chat of `scope` marked by `read`. */
export const privateReadEntry = (
  scope: ChatScope,
  read: PrivateRead
): AuditEntry => ({
  actor: delegateActorOf(chatAuthority(scope)),
  action: "chat.private_read",
  target: { type: "chat", id: scope.chatId },
  detail: { workspace: scope.workspaceId, read },
});

/**
 * Marks the chat of `scope`, for good, as having handed over something
 * restricted (`read`), audited in the same write the first
 * time. Throws `agent.chat_not_found` for a chat its own object doesn't
 * have: there is nowhere to keep the mark, so nothing may be handed over.
 */
export const markPrivateRead = async (
  env: Env,
  scope: ChatScope,
  read: PrivateRead
): Promise<void> => {
  const marked = await conversation(env, scope).markPrivateRead(
    privateReadEntry(scope, read)
  );
  if (marked === undefined) {
    throw agentErrors.create("agent.chat_not_found");
  }
};

/**
 * Whether the chat of `scope` handed over restricted content, which a
 * held write warns of (connections/held-actions/pending-actions.ts). Read
 * fresh, from the chat's own object. A chat that can't be found answers as
 * marked.
 */
export const isPrivateRead = async (
  env: Env,
  scope: Pick<AgentScope, "workspaceId" | "chatId">
): Promise<boolean> =>
  (await conversation(env, scope).isPrivateRead()) !== false;

/**
 * Whether what the turn of `scope` writes where others read waits for its
 * person to confirm it: always while they aren't there (`unattended`), and
 * once its chat handed over restricted content or what someone else may have
 * written (`readUntrusted`), for good. Read fresh, from the chat's own
 * object. A chat that can't be found answers as marked, so nothing is let
 * through for want of it.
 */
export const mustConfirmForOthers = async (
  env: Env,
  scope: Pick<AgentScope, "workspaceId" | "chatId" | "unattended">
): Promise<boolean> =>
  scope.unattended === true ||
  (await conversation(env, scope).mustConfirmForOthers()) !== false;
