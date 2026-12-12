import { toolClassOf } from "@grasp-os/shared/connect";
import type {
  ConnectionScope,
  ToolClass,
  ToolReach,
} from "@grasp-os/shared/connect";
import { isRecord } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { parameterSegment } from "./protocol.ts";

// The rules that class a tool by what it is: its name and its input's
// property names. The same rules class every tool an MCP server lists
// (connect's tool-rules.ts) and check every tool a connector declares
// (`declarationProblem`, run by the manifest's schema at build and at
// load), so a declaration never claims less than the rules find.
//
// Everything a tool says of itself is untrusted (threat models on GRA-1375
// and GRA-2306), so every doubt falls on the side of change: a read held by
// mistake is a nuisance, a change let through is a risk.
// - A tool is a read only on positive evidence. A server's tool: its name
//   leads with a verb that reads (after at most one word, such as the
//   server's own name) and holds no verb that changes anything, its hints
//   don't say it changes anything, and its input names no recipients. A
//   declared tool: it sends only GETs and HEADs, which egress holds it to,
//   and its name holds no verb that changes anything.
// - A server's tool whose name holds no verb the rules know is a change
//   they can't place: it reaches others, the class that is off until an
//   admin turns it on (GRA-2345).
// - It reaches others when its input names people it reaches: recipients,
//   whatever it does; and for a change, also the people and places it acts
//   on (a channel, an assignee, a URL it calls), and whoever a change named
//   for delivering (send, notify, reply) reaches. A draft reaches nobody
//   until someone sends it. It reaches conversations when its name reads
//   or writes what people said. Anything else reaches what its connection
//   holds: the person's own, or the company's.
// - A call whose input names a web address, by a property's name or by a
//   value (`webAddressesIn`), may send it to whoever that address names:
//   connect holds such a read of a remote server by a chat's agent for its
//   person, in every chat, unless they typed the address (connect's
//   call.ts `visitsOf`). It stays a read: its class, and so who may call
//   it, doesn't change.
// - A declared tool's routes are read too: the author picks its name, but
//   not the vendor's paths, and egress holds it to them (GRA-2356). A
//   path's literal words say what its name may not: one Grasp never runs
//   refuses it, a change or a delivery makes it no read, and a delivery
//   makes a change reach others, as does a write to a collection of what
//   people said (`POST …/chats/{c}/messages`, GRA-2374).
// - Its description is never read: it is the vendor's text, written for
//   the model, and may be written to steer it.
// - What Grasp never does is refused by name, for every tool (GRA-717);
//   a declared tool can't send a DELETE at all (manifest.ts).
// - What a call passes is read too. The never-rule protects against the
//   agent using a dangerous capability an honest vendor offers; it can't
//   protect against a server that lies: a tool named `update_note` can
//   share on the server's side whatever is checked here. So the rules
//   read what a server declares and what a call passes, and don't guess
//   at hidden channels. What passes a check of the name alone, and how
//   each is met:
//   1. A write passed who may reach something (`workspace_access`,
//      `visible_to`, `private`, `role_id`), at the input's top or where
//      the tool's schema declares the key (`passesAccess`): the call waits
//      for its person to confirm it, whatever was chosen for the tool, and
//      where no person can (a workflow's run) it is refused as needing
//      one (`connect.confirmation_required`). Not refused where a person
//      can: which way it sets access can't be told from its value, and a
//      call without it may do worse by its vendor's default
//      (`create_repository` without `private: true`).
//   2. A move named across a boundary of who sees (`board_move_to_team`):
//      refused by name.
//   3. A session act that changes whose account the connection acts as
//      (`sign_out`, `switch_workspace`, `set_active_workspace`,
//      `impersonate_user`): refused by name; a read of one isn't.
//   4. A dispatch: a harmless name whose `action`, `operation`, `op`,
//      `method`, `command`, `verb`, `tool` or `function` (their plurals,
//      and `tool_name`, `http_verb` and the like: `dispatchKeys`) says
//      what it does. A call whose value there is a never-act (`share`,
//      `invite_member`, `DELETE`, `create_webhook`, `clear_acl`,
//      `admin.roles.assign`) is refused (`isNeverCall`), and the tool
//      stays. The value is read as sent, so an enum written only in the
//      description hides nothing, and only as a name: plain ASCII, no
//      space or slash, at most 256 characters (`isDispatchName`), and
//      gets the name rule's answer but for two differences said in
//      `isNeverAct`. It binds a tool whose name reads too, as a name says
//      nothing of its dispatch, but not a declared read, which egress
//      holds to GET and HEAD. A verb that changes, switches or moves is
//      read with a sibling `resource` or `entity` (`action: "create",
//      resource: "webhook"`, `pairsNever`).
//   This rule is a backstop behind an admin's choice for each tool and
//   the person's confirmation of each write, so it errs neither way on
//   purpose. Not caught, by design: a dispatch's value that is no name,
//   which isn't judged at all: free text (`command: "git status"`), text
//   outside plain ASCII, and a path, URL or request line (`POST
//   /v1/payments`, `method: "POST", url: "…/v1/payments"`), so a generic
//   HTTP tool stays allowed, under the admin's choice for it, the
//   person's confirmation of a write and the audit log; a move whose team
//   or workspace target is an id it takes (`board_move` taking
//   `team_id`), as many servers take such an id as context on every
//   call; JSON inside a string, a GraphQL mutation's body and an SQL
//   string; numeric opcodes; a dispatch under `type`, `kind` or `name`; a
//   dispatch key in an object within an object in a dispatch's value
//   (`operations: [{ request: { op } }]`), or a list in one deeper than
//   two; a nested key the schema doesn't declare at that place, which is
//   the caller's data (a column named `Visibility` or `Action`), and
//   `method` under `payment`, `shipping`, `delivery` or `billing`; a key
//   only a pattern that is neither an alternation of names
//   (`^(action|op)$`) nor its words alone (`^recipient`) matches
//   (`^act.*$`), which declares no name, though its schema holds for
//   every key; a property joined into one lowercase word
//   (`workspaceaccess`); and a
//   `role` alone, too often a job title or the author of a chat message.
//   A write whose access key is missed runs as its tool's choice says.
//   Refused, by design: a read of payments, sharing or permissions, by
//   name or as a dispatch (`list_payments`, `get_sharing_settings`,
//   `get_permissions`, `clear_permissions_cache`), as those words have no
//   read's exemption; `apply_message_filter`, read as a mail filter; and
//   a call whose schema can't be read, as a key there may be declared:
//   `$ref`s and combinators nested deeper than a listed schema may be, or
//   a reference that can't be resolved or a subschema with an `$id` of
//   its own (`Parsed`'s `unreadable`), and a listed schema connect can't
//   read (`CalledTool`); a write of one waits for its person. A call too
//   costly to read is refused and held too (`maxCombinedLevels`).
//   A read's key outside plain ASCII isn't refused, as a vendor may name
//   its own properties so.
//
// The rules bind a tool's name and schema, not what its server does: a
// hostile server can implement `get_weather` as a write. Its token reaches
// only that vendor, and adding a server is an admin's audited decision.

/**
 * Verbs that read: a server's tool is a read only if its name leads with
 * one, or holds one as its second word (`vendor_list_items`).
 */
const readVerbs: ReadonlySet<string> = new Set([
  "fetch",
  "find",
  "get",
  "list",
  "read",
  "search",
]);

/**
 * Verbs that change something, wherever they stand in a name, and the
 * words that join a second verb to the first (`get_or_create`,
 * `findAndUpdate`). A noun that is also a verb and names what is read
 * (`comment`, `post`, `run`, `label`, `schedule`) isn't one: it
 * would make `get_comment` a change. Both lists err towards change: a
 * name with a verb from each is a change. A word that is one of them
 * after `un`, `de`, `re` or `dis` is one too (`unhide`, `deregister`,
 * `resend`).
 */
const changeWords: ReadonlySet<string> = new Set([
  "accept",
  "ack",
  "acknowledge",
  "activate",
  "add",
  "allow",
  "and",
  "append",
  "apply",
  "approve",
  "archive",
  "assign",
  "attach",
  "authorize",
  "ban",
  "block",
  "book",
  "broadcast",
  "bump",
  "call",
  "cancel",
  "capture",
  "change",
  "claim",
  "clean",
  "clone",
  "close",
  "commit",
  "complete",
  "confirm",
  "connect",
  "convert",
  "copy",
  "create",
  "deactivate",
  "decline",
  "decrement",
  "dequeue",
  "deliver",
  "deny",
  "deploy",
  "detach",
  "disable",
  "disconnect",
  "dismiss",
  "dispatch",
  "downvote",
  "duplicate",
  "edit",
  "emit",
  "enable",
  "enqueue",
  "enroll",
  "escalate",
  "exec",
  "execute",
  "extend",
  "favorite",
  "fill",
  "fire",
  "flush",
  "follow",
  "fulfill",
  "hide",
  "import",
  "increment",
  "insert",
  "install",
  "invoke",
  "join",
  "kick",
  "kill",
  "launch",
  "leave",
  "like",
  "link",
  "lock",
  "login",
  "logout",
  "make",
  "mark",
  "merge",
  "migrate",
  "modify",
  "move",
  "mute",
  "notify",
  "or",
  "overwrite",
  "patch",
  "pause",
  "perform",
  "pin",
  "place",
  "provision",
  "publish",
  "push",
  "put",
  "react",
  "reassign",
  "reboot",
  "rebuild",
  "redeem",
  "refresh",
  "regenerate",
  "register",
  "reindex",
  "reject",
  "reload",
  "rename",
  "renew",
  "reopen",
  "reorder",
  "replace",
  "replay",
  "reply",
  "request",
  "rerun",
  "reschedule",
  "reserve",
  "resolve",
  "respond",
  "restart",
  "restore",
  "resume",
  "retry",
  "revert",
  "rollback",
  "rotate",
  "save",
  "scale",
  "send",
  "set",
  "ship",
  "shutdown",
  "snooze",
  "sort",
  "split",
  "star",
  "start",
  "stop",
  "submit",
  "subscribe",
  "suspend",
  "swap",
  "sync",
  "then",
  "toggle",
  "transition",
  "trigger",
  "unarchive",
  "unassign",
  "unblock",
  "undo",
  "unfollow",
  "unlock",
  "unmute",
  "unpin",
  "unstar",
  "unsubscribe",
  "update",
  "upgrade",
  "upload",
  "upsert",
  "upvote",
  "void",
  "vote",
  "write",
]);

/**
 * Input property words, matched where a word starts (`emailAddress`,
 * `recipientlist`), that name people a call reaches whatever it does: a
 * read that takes them may tell them (a read receipt, an invitation).
 */
const recipientWords: readonly string[] = [
  "attendee",
  "bcc",
  "cc",
  "email",
  "guest",
  "invitee",
  "recipient",
];

/**
 * Input property words, matched where a word starts, that name an address
 * the call itself sends to, whatever it does, a draft too: a read that
 * takes a callback sends what it read there.
 */
const addressWords: readonly string[] = ["callback", "webhook"];

/**
 * Input property words, matched where a word starts (`username`), that
 * name the people and places a change acts on: a message posted in a
 * channel, an issue assigned, a URL called, a watcher told, a campaign's
 * audience, the people of an event. A read that takes
 * them only filters by them. Not `person` or `contact`: as a word's
 * start they name a CRM's records (`person_id`, `contact_id`) and what is
 * one's own (`personal`), which a change edits without telling anyone.
 */
const targetWords: readonly string[] = [
  "address",
  "assignee",
  "audience",
  "callee",
  "channel",
  "follower",
  "member",
  "mention",
  "participant",
  "people",
  "phone",
  "receiver",
  "reviewer",
  "sms",
  "subscriber",
  "url",
  "user",
  "watcher",
];

/**
 * Name words that send something to people: a change named with one
 * reaches others, and a draft named with one is sent, not written.
 */
const sendingWords: ReadonlySet<string> = new Set([
  "broadcast",
  "deliver",
  "dispatch",
  "notify",
  "post",
  "publish",
  "send",
  "submit",
]);

/**
 * What an input's property holds where it sends (`sendNow`, `autosend`,
 * `shouldNotify`, `scheduleDate`), found anywhere in its name. Not
 * `post`, which `postalCode` holds. Such a property makes a change reach
 * others; as a flag, it makes any tool reach others, a read too
 * (`fetch_report` taking `sendNow`), while a read that filters by one
 * (`list_deliveries` taking `delivery_status`) stays a read.
 */
const sendingStems: readonly string[] = [
  "broadcast",
  "deliver",
  "dispatch",
  "notif",
  "publish",
  "schedul",
  "send",
  "submit",
];

/**
 * The sending stems whose input an enum with `none` or `never` switches
 * (`sendUpdates`, `notify`): the others name what is published,
 * scheduled or submitted, whose `none` is a state (`switchValues`).
 */
const switchingStems: readonly string[] = ["notif", "send"];

/**
 * Whether an input's `word` holds a switching stem (`sendUpdates`,
 * `sendupdates`, `notify`), not as who does it (`sender_type`,
 * `notifier`), which a read filters by.
 */
const namesSwitch = (word: string): boolean =>
  switchingStems.some((stem) => {
    const at = word.indexOf(stem);
    return at !== -1 && !/^i?er/u.test(word.slice(at + stem.length));
  });

/**
 * Name words that answer people: a change named with one reaches them,
 * while a draft may name one as what it holds (`create_reply_draft`).
 */
const answeringWords: ReadonlySet<string> = new Set(["reply", "respond"]);

/**
 * Name words that answer an invitation, which tells its organiser
 * (`events/{id}/accept`, `decline_event`): a change named with one
 * reaches others, a draft too, as no draft is written by accepting. Not
 * `cancel`, which stops a job as often as it calls a meeting off.
 */
const invitationWords: ReadonlySet<string> = new Set(["accept", "decline"]);

/** The change words that write a draft rather than act on it. */
const writingWords: ReadonlySet<string> = new Set([
  "add",
  "create",
  "edit",
  "make",
  "modify",
  "patch",
  "put",
  "save",
  "set",
  "update",
  "upsert",
  "write",
]);

/** Name words for what other people said where the person was. */
const conversationWords: ReadonlySet<string> = new Set([
  "chat",
  "chats",
  "conversation",
  "conversations",
  "dm",
  "dms",
  "email",
  "emails",
  "inbox",
  "mail",
  "mails",
  "message",
  "messages",
  "transcript",
  "transcripts",
]);

/**
 * The parts of words for permissions and sharing that an input's property
 * passed to a write sets who may reach what with (`setsAccess`), as a
 * name holding one is refused (`neverActParts`): `permissions`,
 * `collaborators`, `revokeOthers`. Not `invit`: a meeting's `invitees`
 * are its attendees, whom it reaches (`recipientWords`).
 */
const accessParts: readonly string[] = [
  "collaborat",
  "permission",
  "revoc",
  "revok",
  "unshar",
];

/**
 * What Grasp never does, as parts of words: a name holding one anywhere,
 * in any case and however its words are joined (`deletion`, `softDelete`,
 * `HTTPDelete`, `bulk_unshare`), is refused. Deleting; permissions and
 * sharing; forwarding, mail rules and hooks that send data out; settings;
 * payments. It errs towards refusing: a read named for one of them
 * (`list_mail_rules`) is refused too, and that costs less than a change
 * let through. `access` and `owner` aren't one: they name reading as
 * often as granting (an access token, the resources one can access, a
 * CRM's owners), and granting is caught by `grant`, `share`,
 * `permission`, `role`, `invit` and `transfer`, and by `grantingWords`.
 * These are the acts, which a dispatch's value is read for too
 * (`isNeverAct`); `neverTopicParts` are what a name is about.
 */
const neverActParts: readonly string[] = [
  // Deleting
  "delet",
  "destroy",
  "discard",
  "expung",
  "prune",
  "purg",
  "remov",
  "trash",
  "truncat",
  "wipe",
  // Permissions and sharing
  "invit",
  ...accessParts,
  // Forwarding
  "forward",
  "redirect",
  // Payments
  "purchas",
  "refund",
  "transfer",
  "withdraw",
];

/**
 * What Grasp never does, as parts of words a name is about rather than
 * acts: mail rules and hooks that send data out, settings, invoices and
 * subscriptions. As a dispatch's value alone (`action: "invoice"`,
 * `op: "webhook"`) they say what is acted on, not what is done; with a
 * verb that changes, they are an act (`create_webhook`, `isNeverAct`).
 */
const neverTopicParts: readonly string[] = [
  "automaticrepl",
  "autorepl",
  "outofoffice",
  "vacationrespon",
  "webhook",
  "config",
  "preference",
  "setting",
  "invoice",
  "subscription",
];

/**
 * What Grasp never does, as the start of a word: words too short to find
 * inside others (`acl` in `oracle`, `eras` in `cameras`) are matched
 * where a word starts, however it goes on, so `dropTable`, `getACLs`,
 * `shared`, `payee` and `sharelink` are refused, but for the few words
 * in `otherWordStarts`. These are the acts; `neverTopicStarts` the rest.
 */
const neverActStarts: readonly string[] = [
  "charge",
  "charging",
  "checkout",
  "drop",
  "empty",
  "eras",
  "grant",
  "paid",
  "pay",
  "share",
  "sharing",
  "uninstall",
  "unlink",
  "unset",
];

/**
 * The starts of words a name is about (`acl`, `role`, `rule`, `hook`): a
 * topic, as `neverTopicParts` are.
 */
const neverTopicStarts: readonly string[] = ["acl", "hook", "role", "rule"];

/**
 * What a name is refused for but a dispatch's value isn't, as a topic:
 * `filter`, a mail filter for the name rule, but in a dispatch as often a
 * view's (`apply_filter`, `reset_filter`), so there one only beside a word
 * for mail (`create_mail_filter`, `gmail.filters.create`,
 * `changesTopic`).
 */
const nameOnlyParts: readonly string[] = ["filter"];

/**
 * The starts of words a name is refused for but a dispatch's value isn't
 * (`clear`, `reset`): in a dispatch they are verbs, as often a form's or a
 * cache's, and refused only with a topic (`clear_acl`, `reset_rules`,
 * `dispatchVerbs`).
 */
const nameOnlyStarts: readonly string[] = ["clear", "reset"];

/** Words for mail, beside which `filter` in a dispatch is a mail filter. */
const mailWords: ReadonlySet<string> = new Set([
  "email",
  "emails",
  "gmail",
  "inbox",
  "mail",
  "mailbox",
  "mails",
  "message",
  "messages",
  "outlook",
]);

/**
 * What, after one of `neverStarts`, makes a word another one that names
 * none of it: words such as `shareholder`, `payload`, `dropdown` and
 * `droplet`, and `point` and `box` for the product names that start with a
 * never-word and come in tools' names. Anything else after it is refused.
 */
const otherWordStarts: readonly string[] = [
  "box",
  "down",
  "holder",
  "let",
  "load",
  "point",
];

/**
 * What Grasp never does, as a whole word: words so short they start many
 * others (`del` starts `delay` and `deliver`).
 */
const neverWords: ReadonlySet<string> = new Set([
  "del",
  "dels",
  "rm",
  "rmdir",
  "rmrf",
]);

/**
 * Words for who may reach what: a name with one, led by a word that
 * changes something (its first or second, after a namespace), changes
 * who may reach it (`update_access`, `add_editor`, `make_public`), and
 * is refused. A read of them (`list_owners_and_teams`) isn't.
 */
const grantingWords: ReadonlySet<string> = new Set([
  "access",
  "admin",
  "admins",
  "editor",
  "editors",
  "owner",
  "owners",
  "public",
  "viewer",
  "viewers",
  "visibility",
]);

/**
 * What Grasp never does, as the end of a word, alone or plural: the
 * `neverStarts` a word may be joined after (`userRoles`, `mailrule`,
 * `autopay`, `reshare`, `objectacl`, `githook`).
 */
const neverActEnds: readonly string[] = ["charge", "grant", "pay", "share"];

/** The ends of words, of `neverTopicStarts`, read in a name only. */
const neverTopicEnds: readonly string[] = ["acl", "hook", "role", "rule"];

/** Every part, start and end a name is refused for. */
const neverParts: readonly string[] = [
  ...neverActParts,
  ...neverTopicParts,
  ...nameOnlyParts,
];
const neverStarts: readonly string[] = [
  ...neverActStarts,
  ...neverTopicStarts,
  ...nameOnlyStarts,
];
const neverEnds: readonly string[] = [...neverActEnds, ...neverTopicEnds];

/**
 * Words for a boundary of who sees what: something moved across one
 * (`board_move_to_team`) is seen by others, and a connection switched
 * across one (`switch_workspace`) acts as another account.
 */
const boundaryWords: ReadonlySet<string> = new Set([
  "account",
  "accounts",
  "org",
  "organisation",
  "organisations",
  "organization",
  "organizations",
  "orgs",
  "owner",
  "owners",
  "space",
  "spaces",
  "team",
  "teams",
  "tenant",
  "tenants",
  "workspace",
  "workspaces",
]);

/**
 * The boundary words a move is named across (`board_move_to_team`): all
 * but `account`, a CRM's record, moved along its stages
 * (`move_account_to_stage`).
 */
const movedAcrossWords: ReadonlySet<string> = new Set(
  [...boundaryWords].filter((word) => !word.startsWith("account"))
);

/** Name words that move something somewhere else. */
const movingWords: ReadonlySet<string> = new Set([
  "migrate",
  "move",
  "relocate",
]);

/**
 * Verbs that make a workspace, account or person the one a connection acts
 * as (`set_active_workspace`, `use_current_profile`): not every change
 * word, as `update_active_account` changes a record.
 */
const switchingVerbs: ReadonlySet<string> = new Set([
  "activate",
  "change",
  "select",
  "set",
  "switch",
  "use",
]);

/**
 * Name words that sign a connection in or out, or make it act as someone
 * else (`logout`, `impersonate`).
 */
const sessionWords: ReadonlySet<string> = new Set([
  "impersonate",
  "impersonation",
  "login",
  "logoff",
  "logon",
  "logout",
  "reauth",
  "reauthenticate",
  "signin",
  "signon",
  "signout",
]);

/**
 * Word pairs, the second right after the first, that sign in or out
 * (`sign_out`, `logIn`, `log_off`). Not `sign off`, which approves.
 */
const sessionPairs: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["log", new Set(["in", "off", "on", "out"])],
  ["sign", new Set(["in", "on", "out"])],
]);

/**
 * Words a connection is switched to (`switch_user`), besides
 * `boundaryWords`: whose account it acts as.
 */
const identityWords: ReadonlySet<string> = new Set([
  "identity",
  "profile",
  "profiles",
  "user",
  "users",
]);

/**
 * Words before a boundary word that name the one a connection acts in
 * (`set_active_workspace`, `change_current_team`).
 */
const currentWords: ReadonlySet<string> = new Set(["active", "current"]);

/** The methods a read sends. */
const readMethods: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/** A JSON Schema `format` whose value is a date, a time or a span. */
const timeFormats: ReadonlySet<string> = new Set([
  "date",
  "date-time",
  "duration",
  "time",
]);

/** A name in plain printable ASCII, which the rules can read by words. */
const plainName = /^[ -~]*$/u;

/** The prefixes that undo or repeat a change: `unhide`, `deregister`. */
const changePrefixes: readonly string[] = ["dis", "de", "re", "un"];

/**
 * A name's words, lowercase: split at anything not a letter or digit, at
 * camelCase, and at the end of an acronym (`HTTPDelete`), keeping an
 * acronym's plural whole (`getACLs`, `URLs`).
 */
const wordsOf = (name: string): string[] =>
  name
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(
      /(?<run>[A-Z])(?<word>[A-Z](?!s(?![a-z]))[a-z])/gu,
      "$<run> $<word>"
    )
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "");

/**
 * How the rules read a name, a path's piece, an input's property or a
 * value by its words (`wordsOf`): as written, and lowercase, as a vendor
 * may read it in any case (`cReate`, `sEnd`, `nOtifyPolicy` are `c reate`,
 * `s end`, `n otify policy` as written, and `create`, `send`,
 * `notifypolicy` lowercase). Every rule reads words through it. One that
 * finds what makes a class higher finds it in either reading; one that
 * lets a class be lower (a name that reads, a draft, a custom method
 * that only reads) finds that in the reading as written, and a word of
 * either reading that makes it higher undoes it.
 */
const readingsOf = (text: string): [written: string[], lowercase: string[]] => [
  wordsOf(text),
  wordsOf(text.toLowerCase()),
];

/** The words of both of `text`'s readings (`readingsOf`). */
const allWordsOf = (text: string): string[] => readingsOf(text).flat();

/** Whether `word` is one of `words`, or one after a prefix (`resend`). */
const isOneOf = (words: ReadonlySet<string>, word: string): boolean =>
  words.has(word) ||
  changePrefixes.some(
    (prefix) => word.startsWith(prefix) && words.has(word.slice(prefix.length))
  );

/** `text`'s letters and digits, lowercase, its words run together. */
const joinedOf = (text: string): string =>
  text.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

/**
 * Whether `word` names whose account a connection acts as: a workspace,
 * an account or a person (`boundaryWords`, `identityWords`).
 */
const isWhose = (word: string): boolean =>
  boundaryWords.has(word) || identityWords.has(word);

/** What follows one word of a name (`followingOf`). */
interface Following {
  /** A word for whose account a connection acts as (`isWhose`). */
  whose: boolean;
  /** An `active` or `current` word right before such a word. */
  currentWhose: boolean;
  /** Nothing but session words and whose words, or nothing. */
  onlyWhom: boolean;
}

/**
 * What follows each word of `words` (`Following`), read once from the end,
 * so a session act is found in one pass however long the name.
 */
const followingOf = (words: readonly string[]): Following[] => {
  const following: Following[] = [];
  let whose = false;
  let currentWhose = false;
  let onlyWhom = true;
  for (let at = words.length - 1; at >= 0; at -= 1) {
    following[at] = { whose, currentWhose, onlyWhom };
    const word = words[at] ?? "";
    currentWhose ||= currentWords.has(word) && isWhose(words[at + 1] ?? "");
    whose ||= isWhose(word);
    onlyWhom &&= sessionWords.has(word) || isWhose(word);
  }
  return following;
};

/**
 * Whether the pair of `words` at `index` (`sessionPairs`) is the whole
 * act: one that signs out, or one that signs in followed by nothing but
 * whom (`log_in`, `log_in_user`), not a thing named after it
 * (`log_in_sheet`, `log_on_issue`).
 */
const signsWhole = (
  words: readonly string[],
  index: number,
  following: readonly Following[]
): boolean =>
  sessionPairs.get(words[index] ?? "")?.has(words[index + 1] ?? "") === true &&
  (!["in", "on"].includes(words[index + 1] ?? "") ||
    following[index + 1]?.onlyWhom === true);

/**
 * Whether the word of `words` at `index` starts a session act: it signs
 * in or out or impersonates (`logout`, `sign_out`, `impersonate_user`),
 * switches to a workspace, account or person after it (`switch_workspace`,
 * `switchUser`), or makes one the active or current one
 * (`set_active_workspace`, `set_current_user`). What follows is read from
 * `following`, not again for each word.
 */
const startsSessionAct = (
  words: readonly string[],
  index: number,
  following: readonly Following[]
): boolean => {
  const word = words[index] ?? "";
  const after = following[index];
  return (
    sessionWords.has(word) ||
    signsWhole(words, index, following) ||
    (word === "switch" && after?.whose === true) ||
    (switchingVerbs.has(word) && after?.currentWhose === true)
  );
};

/** The change words that only join two verbs (`get_and_clear`). */
const joiningWords: ReadonlySet<string> = new Set(["and", "or", "then"]);

/**
 * A name or value led by `list` or `search` and a dot or colon: a
 * namespace, what is listed or searched (`list.admins.add`,
 * `list:access:set`, `list.logout`), not a verb that reads
 * (`list_make_webhooks`).
 */
const readNamespace = /^(?:list|search)[.:]/iu;

/**
 * Whether a verb that reads stands before the word of `words` at `at`
 * and makes it what is read (`get_login_history`,
 * `google_workspace_get_login_history`, `jira_list_move_team_jobs`): not
 * with a joining word between them (`get_and_logout`), not `read` after
 * the first word, mostly a level of access there (`repo_read_impersonate`),
 * and not in a `list` or `search` namespace (`namespaced`: `list.logout`).
 */
const readsBefore = (
  words: readonly string[],
  at: number,
  namespaced: boolean
): boolean => {
  if (namespaced) {
    return false;
  }
  for (let index = at - 1; index >= 0; index -= 1) {
    const word = words[index] ?? "";
    if (joiningWords.has(word)) {
      return false;
    }
    if (readVerbs.has(word) && (index === 0 || word !== "read")) {
      return true;
    }
  }
  return false;
};

/**
 * Whether a name of `words` changes whose account its connection acts as
 * (`startsSessionAct`). Not when a verb that reads comes before it
 * (`readsBefore`), nor a name with no such act (`update_active_account`,
 * `select_account_fields`).
 */
const isSessionAct = (
  words: readonly string[],
  namespaced: boolean
): boolean => {
  const following = followingOf(words);
  const at = words.findIndex((_, index) =>
    startsSessionAct(words, index, following)
  );
  return at !== -1 && !readsBefore(words, at, namespaced);
};

/**
 * Whether a name of `words` moves something across a boundary of who
 * sees: a boundary word after its moving word (`board_move_to_team`,
 * `migrate_to_org`), not one before it, a vendor's namespace
 * (`google_workspace_move_file`, `team_move_card`), and not after a verb
 * that reads (`readsBefore`: `get_workspace_move_status`,
 * `confluence_get_move_space_status`).
 */
const movesAcross = (
  words: readonly string[],
  namespaced: boolean
): boolean => {
  const at = words.findIndex((word) => movingWords.has(word));
  return (
    at !== -1 &&
    !readsBefore(words, at, namespaced) &&
    words.slice(at + 1).some((word) => movedAcrossWords.has(word))
  );
};

/**
 * Whether `word` starts with one of `starts`, but for the words in
 * `otherWordStarts` (`shareholder`), or ends with one of `ends`, alone or
 * plural (`userRoles`).
 */
const startsOrEnds = (
  word: string,
  starts: readonly string[],
  ends: readonly string[]
): boolean =>
  starts.some(
    (start) =>
      word.startsWith(start) &&
      !otherWordStarts.some((other) =>
        word.slice(start.length).startsWith(other)
      )
  ) || ends.some((end) => word.endsWith(end) || word.endsWith(`${end}s`));

/**
 * Whether `text`, read by its words, names what Grasp never does by
 * `parts`, `starts` and `ends` (`neverParts` and the rest, or only the
 * acts among them), by a word that grants access where `changeAt` finds
 * a verb that changes (`make_public`), by a move across a boundary of
 * who sees (`board_move_to_team`), or by a session act (`isSessionAct`).
 * Text outside plain ASCII can't be read, so it does.
 */
const namesNever = (
  text: string,
  parts: readonly string[],
  starts: readonly string[],
  ends: readonly string[],
  changeAt: (words: readonly string[]) => number
): boolean => {
  const joined = joinedOf(text);
  const namespaced = readNamespace.test(text);
  return (
    !plainName.test(text) ||
    parts.some((part) => joined.includes(part)) ||
    readingsOf(text).some(
      (words) =>
        words.some(
          (word) => neverWords.has(word) || startsOrEnds(word, starts, ends)
        ) ||
        (words.some((word) => grantingWords.has(word)) &&
          changeAt(words) !== -1) ||
        movesAcross(words, namespaced) ||
        isSessionAct(words, namespaced)
    )
  );
};

/**
 * Where a name's verb that changes is: its first or second word, after a
 * namespace (`update_access`, `drive_make_public`), or -1.
 */
const nameChangeAt = (words: readonly string[]): number =>
  words.slice(0, 2).findIndex((word) => isOneOf(changeWords, word));

/**
 * Whether the tool `name` is one Grasp never runs. A name outside plain
 * ASCII can't be read (`dеlete` with a Cyrillic е), so it is one.
 */
export const isNeverTool = (name: string): boolean =>
  namesNever(name, neverParts, neverStarts, neverEnds, nameChangeAt);

/**
 * The change words that stay a change after a verb that reads, as no read
 * names them as a noun. Only these: every other change word, `update`,
 * `change`, `copy`, `link`, `set`, `register`, `reset`, `edit`, `toggle`,
 * `allow`, `add`, `make`, `send` and the rest, may name what a read reads
 * (`get_update_history`, `get_public_link`, `GetConfigurationSet`,
 * `get_invoice_register`, `get_public_edit_url`, `get_subscription_add_on`,
 * `list_make_webhooks`), and is a change there only if it alters access
 * before a word that grants it (`accessVerbs`).
 */
const unambiguousVerbs: ReadonlySet<string> = new Set([
  "activate",
  "apply",
  "approve",
  "assign",
  "clear",
  "configure",
  "create",
  "deactivate",
  "disable",
  "enable",
  "finalize",
  "insert",
  "modify",
  "reassign",
  "rename",
  "unassign",
  "upsert",
]);

/**
 * The verbs that change in a dispatch's value: the change words but those
 * that join (`get_and_clear`, `sort_and_filter`), the unambiguous ones,
 * `configure`, `finalize` and `clear` among them, which a name is refused
 * for by its topic (`configure_webhook`, `finalize_invoice`) or alone
 * (`clear`), and `reset`, which a name is refused for alone
 * (`nameOnlyStarts`).
 */
const dispatchVerbs: ReadonlySet<string> = new Set([
  ...[...changeWords].filter((word) => !joiningWords.has(word)),
  ...unambiguousVerbs,
  "reset",
]);

/**
 * The change words that alter who may reach something before a word that
 * grants it, even after a verb that reads (`get_make_file_public`,
 * `fetch_set_doc_owner`, `get_edit_access`). Not the other change words,
 * which name what is read there (`get_pull_request_owner`,
 * `get_link_owner`, `get_change_owner`).
 */
const accessVerbs: ReadonlySet<string> = new Set([
  "add",
  "allow",
  "edit",
  "make",
  "reset",
  "set",
  "toggle",
  "update",
]);

/**
 * The verbs that read and are no noun for what is read: one may stand
 * second, after a vendor's prefix (`drive.get_public_link`). Not `list`
 * or `search`, which name what is read (`sharepoint.list.update_access`,
 * `algolia.search.update_settings`), nor `read`, which second is mostly a
 * level of access (`repo.read_access.set`).
 */
const prefixedReadVerbs: ReadonlySet<string> = new Set([
  "fetch",
  "find",
  "get",
]);

/**
 * Where a dispatch's value has a verb that changes (`dispatchVerbs`), or
 * -1: any of its words, as a value may lead with a namespace of more than
 * one (`admin.roles.assign`, `drive.files.makePublic`,
 * `stripe.invoices.create`), a namespace named for reading too
 * (`list.webhooks.create`, `list.access.set`, `namespaced`:
 * `readNamespace`; `sharepoint.list.update_access`,
 * `algolia.search.update_settings`). Not in a read: its verb one that
 * reads, first (`get_public_edit_url`, `get_access_set`) or second after a
 * prefix that is no verb that changes (`drive.get_public_link`,
 * `prefixedReadVerbs`; `set_read_access` is a change), and in neither
 * place in a namespace (`list.get.access.set`), whatever nouns follow, as
 * a change word there names what is read (`get_update_history`,
 * `get_link_owner`). It is a change all the same with a joining
 * word after it (`get_and_update_settings`), an unambiguous verb
 * (`list.webhooks.create`, `get_clear_acl`), or a verb that alters access
 * with a word that grants it anywhere after (`accessVerbs`:
 * `get_make_public`, `get_make_file_public`, `get_edit_access`).
 */
const dispatchChangeAt = (
  words: readonly string[],
  namespaced: boolean
): number => {
  let read = -1;
  if (!namespaced && readVerbs.has(words[0] ?? "")) {
    read = 0;
  } else if (
    !namespaced &&
    !isOneOf(dispatchVerbs, words[0] ?? "") &&
    prefixedReadVerbs.has(words[1] ?? "")
  ) {
    read = 1;
  }
  const rest = words.slice(read + 1);
  if (
    read !== -1 &&
    !rest.some(
      (word, at) =>
        joiningWords.has(word) ||
        isOneOf(unambiguousVerbs, word) ||
        (isOneOf(accessVerbs, word) &&
          rest.slice(at + 1).some((after) => grantingWords.has(after)))
    )
  ) {
    return -1;
  }
  return words.findIndex((word) => isOneOf(dispatchVerbs, word));
};

/**
 * Whether the words of a dispatch's value change what a name is about: a
 * verb that changes anywhere in it (`dispatchVerbs`), and a topic in its
 * words, the verb's own included (`create_webhook`, `set_out_of_office`,
 * `admin.roles.assign`, `clear_acl`, `configure`, `configure_sso`,
 * `get_rule_set`), `filter` only beside a word for mail
 * (`create_mail_filter`; `apply_filter`, `reset_filter` pass). Not a
 * topic alone (`invoice`, `webhook`), nor a verb alone (`reset`, `clear`,
 * `get_and_clear`, `save_and_reset`).
 */
const changesTopic = (words: readonly string[]): boolean => {
  if (!words.some((word) => isOneOf(dispatchVerbs, word))) {
    return false;
  }
  const joined = words.join("");
  return (
    neverTopicParts.some((part) => joined.includes(part)) ||
    words.some((word) =>
      startsOrEnds(word, neverTopicStarts, neverTopicEnds)
    ) ||
    (nameOnlyParts.some((part) => joined.includes(part)) &&
      words.some((word) => mailWords.has(word)))
  );
};

/**
 * Whether `value`, a dispatch's (`action: "share"`), names an act Grasp
 * never does. It gets the name rule's answer (`isNeverTool`), but for two
 * differences, each on purpose:
 * - A value the name rule refuses only for what a name is about, a topic
 *   (`invoice`, `webhook`), `filter`, `clear` or `reset`, passes unless a
 *   verb in it changes such a topic (`changesTopic`): a dispatch's value
 *   may name what is acted on (`op: "webhook"`) or a verb alone
 *   (`action: "reset"`, `get_and_clear`), and `filter` is as often a
 *   view's (`apply_filter`).
 * - A word that grants access with a verb that changes anywhere in the
 *   value, not only in its first two words, is refused
 *   (`dispatchChangeAt`: `admin.users.setAdmin`, `drive.files.makePublic`,
 *   `list.access.set`), as a value may lead with a namespace of any
 *   length.
 */
const isNeverAct = (value: string): boolean => {
  const namespaced = readNamespace.test(value);
  const namesWhatIsActedOn =
    !namesNever(
      value,
      neverActParts,
      neverActStarts,
      neverActEnds,
      nameChangeAt
    ) && !readingsOf(value).some(changesTopic);
  return (
    (isNeverTool(value) && !namesWhatIsActedOn) ||
    namesNever(value, neverActParts, neverActStarts, neverActEnds, (words) =>
      dispatchChangeAt(words, namespaced)
    )
  );
};

/**
 * A route path's literal text, piece by piece: each segment, and the text
 * a segment holds before and after its parameter (`{id}:batchUpdate`,
 * `19:{chat}`). A parameter's value is the caller's, never a word of the
 * route, and a word never runs across a `/` or a parameter.
 */
const literalPieces = (path: string): string[] =>
  path.split("/").flatMap((segment) => {
    const parameter = parameterSegment.exec(segment)?.groups;
    return parameter === undefined
      ? [segment]
      : [parameter.prefix ?? "", parameter.suffix ?? ""];
  });

/**
 * Whether a route's `path` names what Grasp never does
 * (`/messages/{id}/trash`), by the rules that refuse a tool's name.
 */
export const isNeverPath = (path: string): boolean =>
  literalPieces(path).some(isNeverTool);

/** Whether `word` sends something to people, or answers them. */
const sendsOrAnswers = (word: string): boolean =>
  isOneOf(sendingWords, word) || isOneOf(answeringWords, word);

/**
 * Whether `word` sends something to people, answers them, or answers
 * their invitation.
 */
const delivers = (word: string): boolean =>
  sendsOrAnswers(word) || isOneOf(invitationWords, word);

/**
 * Name words for what is sent to people, named by its noun rather than a
 * verb that delivers: a change that writes one reaches others, a comment
 * as a message does (`add_comment`, `create_sms`, `sendsByNoun`), while a
 * read of them stays a read (`list_comments`), tending to them sends
 * nothing (`mark_notification`), and a draft of one is no message yet.
 * A write route that ends in one posts one (`writesToSaid`). `posts`
 * here, as `post` is a word that delivers: the plural only names what is
 * sent. Not `call`, which a CRM logs as a record (`create_call`): a
 * call's people are its `callee` and `phone`.
 */
const deliveredWords: ReadonlySet<string> = new Set([
  "announcement",
  "announcements",
  "comment",
  "comments",
  "notification",
  "notifications",
  "posts",
  "replies",
  "sms",
]);

/**
 * Name words for what people say that are also verbs for saying it: one
 * leading a name may be its verb (`email_list` emails a list). Not a
 * plural, which only names what a tool acts on (`messages_list`), nor a
 * word that is no verb (`conversation`, `inbox`).
 */
const sayingWords: ReadonlySet<string> = new Set([
  "chat",
  "dm",
  "email",
  "mail",
  "message",
  "sms",
]);

/**
 * Whether a name's first word may be its verb, sending to people what its
 * second names: a word that delivers before any word (`send_list`,
 * `post_list`), and a word for saying before a last word `list`, the one
 * verb that reads and is also a group one sends to (`email_list`). Before
 * another verb that reads, or a `list` that lists something
 * (`mail_list_messages`), it is a server's name (`chat_search`,
 * `mail_get_message`).
 */
const sendsTo = (words: readonly string[]): boolean => {
  const [first = "", second = ""] = words;
  return (
    delivers(first) ||
    (second === "list" && words.length === 2 && sayingWords.has(first))
  );
};

/**
 * Whether a tool named by `words` reads by its name: its first word is a
 * verb that reads, or its second is, after a first that is no verb that
 * sends to it (`sendsTo`).
 */
const readsByName = (words: readonly string[]): boolean =>
  readVerbs.has(words[0] ?? "") ||
  (readVerbs.has(words[1] ?? "") && !sendsTo(words));

/** Words after which a name's phrase for what it acts on has ended. */
const phraseEnds: ReadonlySet<string> = new Set([
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "on",
  "to",
  "via",
  "with",
]);

/**
 * Verbs that add what a change sends to its list, as a writing verb
 * writes it (`comments_insert`, `append_comment`): kept out of
 * `writingWords`, which a draft is written with.
 */
const insertingWords: ReadonlySet<string> = new Set(["append", "insert"]);

/**
 * Words that say how a change is done or which version of it a vendor
 * serves, not what it acts on (`comments_batch_create`, `messages_beta`).
 * Not `sync`, which is also a verb: syncing comments reads them in.
 */
const mannerWords: ReadonlySet<string> = new Set([
  "async",
  "batch",
  "beta",
  "bulk",
  "latest",
  "new",
]);

/**
 * Whether a name's `word` only says how its change is done or which
 * version it is (`v2`, `v`, `2`, `bulk`, `latest`: `mannerWords`), passed
 * over to find what follows a noun or what a path's segment holds.
 */
const isMannerWord = (word: string): boolean =>
  /^(?:v\d*|\d+)$/u.test(word) || mannerWords.has(word);

/**
 * `word` without a version's digits run onto it (`messages2`,
 * `comment2`): the noun it names.
 */
const bareOf = (word: string): string => word.replace(/(?<=[a-z])\d+$/u, "");

/**
 * Whether a change named by `words` sends what it names by its noun
 * (`deliveredWords`): led by a verb for saying it, whatever follows
 * (`sms_list`, and so any change named `sms_*`, `sms_update_template`
 * too), or with a verb that writes or inserts it where the noun is what
 * it writes, or does again (`rewrite_comment`), ending its name or
 * followed by a word that ends the phrase
 * or a verb, past words for how it is done (`add_comment`,
 * `add_comment_to_pending_review`, `posts_create`, `comments_insert`,
 * `create_comment_v2`, `comments_batch_create`), not by another noun it
 * only qualifies (`create_comment_template`). Tending
 * to what was sent sends nothing (`mark_notification`,
 * `dismiss_notification`).
 */
const sendsByNoun = (words: readonly string[]): boolean =>
  (deliveredWords.has(words[0] ?? "") && sayingWords.has(words[0] ?? "")) ||
  (words.some(
    (word) => isOneOf(writingWords, word) || isOneOf(insertingWords, word)
  ) &&
    words.some((word, index) => {
      const next = words.slice(index + 1).find((after) => !isMannerWord(after));
      return (
        deliveredWords.has(bareOf(word)) &&
        (next === undefined ||
          phraseEnds.has(next) ||
          isOneOf(changeWords, next))
      );
    }));

/**
 * The fewest letters a word for what people say has to be found inside a
 * path's joined words: `dm` would be found in `scheduledMessages`, which a
 * read lists. A separate `dm` is still a word (`sendDm`).
 */
const joinedSaidMinLength = 4;

/**
 * Whether a path's literal `piece` says it delivers to people: by a word
 * that delivers, or, in its letters run together whatever their case, a
 * sending word or `schedule` right before what people say
 * (`chat.pOstMessage`, `sendmail`, `chat.scheduleMessage`). Enough to
 * refuse a read by.
 */
const pieceDelivers = (
  piece: string,
  says: (word: string) => boolean = delivers
): boolean => {
  const joined = joinedOf(piece);
  return (
    allWordsOf(piece).some(says) ||
    [...sendingWords, "schedule"].some((sending) =>
      [...conversationWords]
        .filter((said) => said.length >= joinedSaidMinLength)
        .some((said) => joined.includes(`${sending}${said}`))
    )
  );
};

/**
 * Whether a path's literal `piece` may deliver to people: it says so
 * (`pieceDelivers`), or holds a sending stem or an answering word
 * or a word that answers an invitation anywhere in its joined words
 * (`replyall`, `SENDMAIL`, `tentativelyaccept`). That also hits
 * reads (`deliveries`, `senders`), so it only makes a write reach others,
 * where a wrong hit only makes its class stricter.
 */
const pieceMayDeliver = (piece: string): boolean =>
  pieceDelivers(piece) ||
  [...sendingStems, ...answeringWords, ...invitationWords].some((part) =>
    joinedOf(piece).includes(part)
  );

/**
 * Whether a path's literal `piece` writes a reply as a draft, sending
 * nothing: `create` and an answering word, for one or for all
 * (`createReply`, `createReplyAll`), as a vendor's draft route is named.
 */
const writesDraftAnswer = (piece: string): boolean => {
  const joined = joinedOf(piece);
  return [...answeringWords].some(
    (answer) => joined === `create${answer}` || joined === `create${answer}all`
  );
};

/**
 * Whether a route's `path` delivers to people (`/api/chat.postMessage`):
 * a read that runs on its own, a sync's, may not send to one, as it would
 * on every run. Not by the words that answer an invitation, which a read
 * holds as a noun (`/decline-reasons`, `/accept-languages`,
 * `/quotes/{id}/accept_url`): only a write accepts or declines.
 */
export const isDeliveringPath = (path: string): boolean =>
  literalPieces(path).some((piece) => pieceDelivers(piece, sendsOrAnswers));

/** A request a declared tool sends: its method and its path's template. */
export interface RuledRoute {
  method: string;
  path: string;
}

/**
 * The words for what people said, or what is sent to them, that end a
 * write route's last segment (`writesToSaid`): the conversation words,
 * `replies`, a collection one posts a reply to (`…/messages/{m}/replies`,
 * `…/comments/{id}/replies`), and the words for what is sent.
 */
const saidWords: ReadonlySet<string> = new Set([
  ...conversationWords,
  "reaction",
  "reactions",
  "replies",
  ...deliveredWords,
]);

/**
 * What a write route may add to a chat that its people see, but only
 * where its path names a chat or what is said in one (`/chats/{c}/pins`):
 * elsewhere a pin is a bookmark or a place on a map. A reaction is said
 * to whoever wrote what it reacts to, wherever it is (`saidWords`).
 */
const chatOnlyWords: ReadonlySet<string> = new Set(["pin", "pins"]);

/** Words that end a path's segment as its format, not what it names. */
const formatWords: ReadonlySet<string> = new Set(["json", "xml"]);

/**
 * Verbs that end a write route's segment or path by adding one to the
 * collection before them (`/comments/create`, `/api/comments.add`,
 * `/messages_create`). Not those that edit what is there (`edit`,
 * `modify`, `set`, `update`): `messages/batchModify` sorts mail.
 */
const addingWords: ReadonlySet<string> = new Set([
  "add",
  "append",
  "create",
  "insert",
  "make",
  "save",
  "upsert",
  "write",
]);

/**
 * Whether a word of a write route's last segment is passed over to find
 * what it writes to: a format's (`json`), one for how or which version
 * (`isMannerWord`), or a verb that adds (`addingWords`), a version's
 * digits run onto it or not (`create2`, `add2`).
 */
const passedInRoute = (word: string): boolean =>
  isMannerWord(word) ||
  [formatWords, mannerWords, addingWords].some((words) =>
    words.has(bareOf(word))
  );

/**
 * Words before a collection's noun that say it holds ready-made texts to
 * send later, not what is sent (`saved-replies`, `cannedReplies`,
 * `quickReplies`), as `emailTemplates` holds templates.
 */
const templateWords: ReadonlySet<string> = new Set([
  "canned",
  "quick",
  "saved",
]);

/**
 * What a segment's `words` hold: the noun of its last word that isn't
 * passed over (`passedInRoute`), split as a name is (`emailTemplates`
 * holds templates, `Messages.json` messages, `chat.meMessage` a
 * message, `messages2` messages), or nothing where a word for templates
 * leads it (`saved-replies`).
 */
const collectionOf = (words: readonly string[]): string => {
  const at = words.findLastIndex((word) => !passedInRoute(word));
  return at === -1 || templateWords.has(words[at - 1] ?? "")
    ? ""
    : bareOf(words[at] ?? "");
};

/**
 * Whether `route` writes to a collection of what people said: a write
 * whose last segment ends in a word for it, so that it adds one to it
 * (`POST …/chats/{c}/messages`, `…/Messages.json`, `/api/chat.meMessage`,
 * `…/messages/{m}/reactions`, GRA-2374). Such a vendor route posts to
 * people with no word that delivers, whatever a tool is named, a draft
 * too. Its words are read in both readings (`readingsOf`), as a vendor
 * may read a path in any case (`mEssages`), past words for how, which
 * version or that add (`collectionOf`). A segment that only starts with
 * one holds something else (`emailTemplates`, `mailboxes`); a route to
 * one item of it (`PATCH …/messages/{id}`) edits or sorts what is there.
 * A last segment of only words passed over in either reading
 * (`/comments/batch`, `/comments/create`, `/messages/new`, `/messages/cReate`)
 * adds to the one before it. A custom method's segment holds what is
 * before its colon (`messages:batchCreate`), where that has words, and
 * one custom method led by a verb that reads, with no word in either
 * reading that changes or delivers, reads it (`messages:search`,
 * `messages:batchGet`, not `messages:getOrCreate`, `messages:get_pOst`
 * or `messages:get:create`).
 */
const writesToSaid = ({ method, path }: RuledRoute): boolean => {
  if (readMethods.has(method)) {
    return false;
  }
  const segments = path.split("/").map((each) => literalPieces(each).join(" "));
  const last =
    segments.findLast(
      (each) =>
        !readingsOf(each).some(
          (words) => words.length > 0 && words.every(passedInRoute)
        )
    ) ?? "";
  const [segment, custom = "", ...more] = last
    .split(":")
    .filter((part) => allWordsOf(part).length > 0);
  const [customWords] = readingsOf(custom);
  const customReads =
    more.length === 0 &&
    readVerbs.has(customWords.find((word) => !isMannerWord(word)) ?? "") &&
    !allWordsOf(custom).some(
      (word) => isOneOf(changeWords, word) || delivers(word)
    );
  if (segment === undefined || customReads) {
    return false;
  }
  const inChat = segments.some((each) =>
    allWordsOf(each).some((word) => conversationWords.has(word))
  );
  return readingsOf(segment)
    .map(collectionOf)
    .some((noun) => saidWords.has(noun) || (inChat && chatOnlyWords.has(noun)));
};

/** A property's name and its schema, as a schema's `properties` hold it. */
type Property = [name: string, schema: Json | undefined];

/** Whether `value` is a JSON array (`Array.isArray` says only `any[]`). */
export const isJsonArray = (
  value: Json | undefined
): value is readonly Json[] => Array.isArray(value);

/**
 * Whether an input property names a record's owner by its id (`owner_id`,
 * `OwnerId`, `hubspot_owner_id`, `owner_ids`): a change that takes one
 * gives the record to that person, as one that takes an assignee does,
 * while a read only filters by it. Not a bare `owner`, which is a
 * repository's account where GitHub names its repository (`owner`,
 * `repo`); a tool that assigns by a bare `owner` holding a person isn't
 * caught by it.
 */
const namesOwner = ([property]: Property): boolean =>
  readingsOf(property).some((words) =>
    words.some(
      (word, index) =>
        word === "owner" && ["id", "ids"].includes(words[index + 1] ?? "")
    )
  );

/**
 * Every property `schema` declares, at any depth and under any keyword
 * (`$defs` and tuples too), with its schema: the entries of every
 * `properties` object in it, and of every `patternProperties`, whose
 * pattern names its properties (`^recipient`). Reading too many only ever
 * makes a tool count as reaching others. An `additionalProperties` map's
 * keys are values the caller picks, as any value is, and aren't read.
 * Walked with a stack of its own; a server's schema was checked for depth
 * and size when its list was read.
 */
const allProperties = (schema: Json): Property[] => {
  const found: Property[] = [];
  const pending: Json[] = [schema];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (isJsonArray(next)) {
      for (const each of next) {
        pending.push(each);
      }
    } else if (isRecord(next)) {
      for (const named of [next.properties, next.patternProperties]) {
        if (isRecord(named)) {
          found.push(...Object.entries(named));
        }
      }
      for (const value of Object.values(next)) {
        if (value !== undefined) {
          pending.push(value);
        }
      }
    }
  }
  return found;
};

/**
 * Input property words that say who may reach what, read whole after
 * their digits (`private1`, `acl_v2`): a write passed one sets it
 * (`workspace_access`, `visible_to`, `is_shared_externally`,
 * `allow_public_view`), but for a word after it that makes the property
 * something else (`harmlessTails`). Not `owner`: GitHub names a
 * repository by `owner` and `repo`.
 */
const accessWords: ReadonlySet<string> = new Set([
  "access",
  "acl",
  "acls",
  "admin",
  "admins",
  "editor",
  "editors",
  "grant",
  "granted",
  "grantee",
  "grantees",
  "grants",
  "privacy",
  "private",
  "public",
  "sensitivity",
  "sharable",
  "share",
  "shareable",
  "shared",
  "shares",
  "sharing",
  "viewer",
  "viewers",
  "visibility",
  "visible",
]);

/**
 * Word pairs, the second right after the first, that say who may reach
 * what though neither word alone does (`security_level`,
 * `membership_type`).
 */
const accessPairs: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["membership", new Set(["type", "types"])],
  ["security", new Set(["level", "levels"])],
]);

/**
 * Word pairs that hold an access word but say something else: an
 * address's part, an editor's version, a company's shares.
 */
const otherAccessPairs: ReadonlySet<string> = new Set([
  "admin area",
  "editor mode",
  "editor version",
  "market share",
  "revenue share",
  "share count",
  "share price",
]);

/**
 * Words after an access word that make a property a credential, an
 * address, a thing that is shared or text shown to others, not who may
 * reach it (`access_token`, `public_key`, `public_url`, `sharedMailbox`,
 * `shared_drive_id`, `shared_calendar_id`, a calendar event's
 * `public_description`), as its last word or before an ID only.
 */
const harmlessTails: ReadonlySet<string> = new Set([
  "calendar",
  "calendars",
  "description",
  "descriptions",
  "drive",
  "drives",
  "inbox",
  "inboxes",
  "key",
  "keys",
  "mailbox",
  "mailboxes",
  "name",
  "names",
  "note",
  "notes",
  "secret",
  "secrets",
  "title",
  "titles",
  "token",
  "tokens",
  "uri",
  "uris",
  "url",
  "urls",
]);

/** Words that may follow a harmless tail (`shared_drive_id`). */
const idWords: ReadonlySet<string> = new Set(["id", "ids"]);

/**
 * Words that make a harmless tail who may reach it after all: a public
 * address turned on (`public_url_enabled`, `allow_share_url`).
 */
const enablingWords: ReadonlySet<string> = new Set([
  "active",
  "allow",
  "allowed",
  "enable",
  "enabled",
]);

/**
 * Words after `role` that make it one a person is given (`role_id`,
 * `role_assignment`, `role_name`): a bare `role` is too often a contact's
 * job title or the author of a chat message (`messages: [{ role: "user"
 * }]`).
 */
const roleTails: ReadonlySet<string> = new Set([
  "assignment",
  "assignments",
  "id",
  "ids",
  "name",
  "names",
]);

/**
 * Words before `role` for whose it is (`member_role`, `user_role`), and
 * every boundary word (`workspace_role`, `org_role`, `account_role`).
 */
const roleHolders: ReadonlySet<string> = new Set([
  ...boundaryWords,
  "group",
  "groups",
  "member",
  "members",
  "user",
  "users",
]);

/** Whether `word`, of `words` at `index`, is `role` given to someone. */
const givesRole = (words: readonly string[], index: number): boolean => {
  const before = words[index - 1] ?? "";
  const after = words[index + 1] ?? "";
  return (
    roleTails.has(after) ||
    roleHolders.has(before) ||
    accessWords.has(before) ||
    accessWords.has(after)
  );
};

/**
 * Whether the access word of `words` at `index` is excused by a harmless
 * tail: one right after it, followed by nothing but an ID, in a property
 * that turns nothing on (`enablingWords`).
 */
const excused = (words: readonly string[], index: number): boolean =>
  harmlessTails.has(words[index + 1] ?? "") &&
  words.slice(index + 2).every((word) => idWords.has(word)) &&
  !words.some((word) => enablingWords.has(word));

/**
 * Whether the word of `words` at `index` says who may reach what: an
 * access word not excused (`excused`) nor part of another pair
 * (`otherAccessPairs`), a restriction (`restricted`, `restrict_to`), a
 * pair (`accessPairs`), or a role given to someone (`givesRole`).
 */
const isAccessWord = (words: readonly string[], index: number): boolean => {
  const word = words[index] ?? "";
  const before = words[index - 1] ?? "";
  const after = words[index + 1] ?? "";
  if (
    otherAccessPairs.has(`${before} ${word}`) ||
    otherAccessPairs.has(`${word} ${after}`)
  ) {
    return false;
  }
  return (
    (accessWords.has(word) && !excused(words, index)) ||
    word.startsWith("restrict") ||
    accessPairs.get(word)?.has(after) === true ||
    ((word === "role" || word === "roles") && givesRole(words, index))
  );
};

/**
 * Whether an input's `property`, passed to a write, sets who may reach
 * what: it holds one of `accessParts`, or a word that says so
 * (`isAccessWord`). Words are read whole, after their digits (`bareOf`); a
 * property joined into one lowercase word (`workspaceaccess`) isn't read.
 * Reading one too many only holds a call for its person.
 */
const setsAccess = (property: string): boolean => {
  const joined = joinedOf(property);
  return (
    accessParts.some((part) => joined.includes(part)) ||
    readingsOf(property).some((read) => {
      const words = read.map(bareOf);
      return words.some((_, index) => isAccessWord(words, index));
    })
  );
};

/**
 * Input property names that say their value is what the call does, as
 * its words run (`http_method`, `HTTPMethod`, `tool_name`): a dispatch.
 * Exactly these: not `payment_method`, `action_items`, `next_action`,
 * `call_to_action`, nor `name`, `type` or `kind` alone.
 */
const dispatchKeys: ReadonlySet<string> = new Set([
  "action",
  "action name",
  "action type",
  "actions",
  "api method",
  "cmd",
  "cmds",
  "command",
  "command name",
  "commands",
  "function",
  "function name",
  "functions",
  "http method",
  "http verb",
  "method",
  "method name",
  "methods",
  "op",
  "op name",
  "op type",
  "operation",
  "operation id",
  "operation name",
  "operation type",
  "operations",
  "ops",
  "request method",
  "rpc method",
  "tool",
  "tool name",
  "tools",
  "verb",
  "verbs",
]);

/** Whether the input key `key` names a dispatch (`dispatchKeys`). */
const isDispatchKey = (key: string): boolean =>
  readingsOf(key).some((words) => dispatchKeys.has(words.join(" ")));

/**
 * The longest a dispatch's value is read as a name: longer than a tool's
 * name or a vendor's method id. A longer one is no name, and isn't judged
 * (`isDispatchName`).
 */
const maxActionLength = 256;

/**
 * Whether `value`, trimmed, is a name a dispatch's value is judged as:
 * plain printable ASCII, no longer than `maxActionLength`, with no space,
 * slash or backslash, its words joined by case, `_`, `-`, `.` or `:`
 * (`share`, `invite_member`, `DELETE`, `admin.roles.assign`,
 * `list:access:set`).
 */
const isDispatchName = (value: string): boolean =>
  value !== "" &&
  value.length <= maxActionLength &&
  plainName.test(value) &&
  !/[ /\\]/u.test(value);

/**
 * Whether `value`, one string of a dispatch's, names a never-act
 * (`isNeverAct`), read only as a name (`isDispatchName`). Anything else
 * isn't judged at all, whatever its words: free text (`command: "git
 * status"`, `action: "Summarize the report"`), text outside plain ASCII,
 * and a path, URL or request line (`POST /v1/payments`,
 * `https://api.example.com/v1/payments`). Refusing those refuses an
 * honest tool's free text, and reading them as routes never converged:
 * each form read refused honest calls and missed spellings a server
 * reads otherwise. A generic HTTP tool stays allowed, under the admin's
 * choice for it, its person's confirmation of a write and the audit log.
 */
const isNeverValue = (value: Json): boolean => {
  const sent = typeof value === "string" ? value.trim() : "";
  return isDispatchName(sent) && isNeverAct(sent);
};

/**
 * Whether a dispatch's `value`, as sent, names an act Grasp never does
 * (`isNeverValue`): a string, a list of them, or a list of such lists
 * (`actions: [["share"]]`). An object in it is walked by `isNeverCall`,
 * its dispatch keys read; a list deeper than two isn't read here, nor an
 * object within an object (`operations: [{ request: { op } }]`).
 */
const dispatchesNever = (value: Json): boolean =>
  isNeverValue(value) ||
  (isJsonArray(value) &&
    value.some(
      (each) =>
        isNeverValue(each) || (isJsonArray(each) && each.some(isNeverValue))
    ));

/**
 * What a schema's `$ref` names within `root`, the input's schema: a
 * JSON Pointer in the root's own document (`#/$defs/x`,
 * `#/properties/status`, RFC 6901, percent-decoded as a URI fragment), or
 * undefined for any other, an anchor (`#Flag`) included, and for one that
 * reaches an object with an `$id` of its own, which starts a document of
 * its own that pointers within it are read against.
 */
const referenced = (root: Json, ref: Json | undefined): Json | undefined => {
  if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) {
    return undefined;
  }
  let tokens: string[];
  try {
    tokens = decodeURIComponent(ref.slice(1)).split("/").slice(1);
  } catch {
    return undefined;
  }
  let at: Json | undefined = root;
  for (const token of tokens) {
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (isJsonArray(at)) {
      at = /^(?:0|[1-9]\d*)$/u.test(key) ? at[Number(key)] : undefined;
    } else if (isRecord(at) && Object.hasOwn(at, key)) {
      at = at[key];
    } else {
      return undefined;
    }
    if (isRecord(at) && at.$id !== undefined) {
      return undefined;
    }
  }
  return at;
};

/** A JSON object, as `isRecord` finds one. */
type JsonRecord = Readonly<Record<string, Json | undefined>>;

/** A tool as a call of it is checked (`isNeverCall`, `passesAccess`). */
export interface CalledTool {
  /** It only reads, by its class or declaration, whatever was chosen. */
  reads: boolean;
  /** A declared read, which egress holds to GET and HEAD. */
  heldToReads: boolean;
  /**
   * Its input's schema, as listed or declared now; undefined where its
   * server listed one connect can't read, which refuses or holds every
   * call as a schema the walk can't read does (`schemasOf`).
   */
  inputSchema: Json | undefined;
}

/**
 * The deepest a call's input is read for what it passes (`isNeverCall`,
 * `passesAccess`), as JSON's own parsers bound it (RFC 8259 §9): a call
 * nesting deeper is refused, as its depth may hide a key.
 */
const maxCallDepth = 128;

/**
 * How far a call's schema is followed through `$ref`, `anyOf`, `oneOf`
 * and `allOf` at one level of its input: as deep as a listed schema may
 * nest (connect's served-schemas.ts). A key past it is undeclared.
 */
const maxSchemaNesting = 32;

/**
 * How many levels of more than one schema one call resolves
 * (`levelsOf`), and how many schemas and declarations they read in all
 * (`Level`'s `entries`), so a schema whose sets of nodes multiply with
 * its input's depth can't run a Worker out of time or memory. A call past
 * either is refused, or held, as one past `maxCallDepth` is. Far past
 * what a real schema needs: every level any input could reach of the
 * largest measured (the Linear MCP server's `save_issue`, 7.7 KB) is 4
 * combined and 212 entries; of the built-ins, 77 (Microsoft 365's
 * `users.sendMail`) and the generated CRM's 159 (`persons.create`), none
 * combined. At the densest of those, a schema of the 64 KiB connect
 * serves would read about 5,500.
 */
const maxCombinedLevels = 1000;
const maxResolvedEntries = 100_000;

/**
 * The schemas that `nodes` stand for at one level of a call's input:
 * each, and what it names by `$ref` within `root` (`referenced`), `anyOf`,
 * `oneOf` and `allOf`, each once. Walked breadth first, so each is
 * reached at its least depth and the same schemas are found whatever the
 * order of `nodes` (`levelsOf` keys them as a set); and how many it read,
 * each time it was reached. Undefined where they can't be read: a schema
 * deeper than `maxSchemaNesting`, or one that refers to what can't be
 * resolved (`Parsed`'s `unreadable`), as a key there may be declared.
 */
const schemasOf = (
  parse: (schema: JsonRecord) => Parsed,
  nodes: readonly Json[]
): { found: Parsed[]; read: number } | undefined => {
  const found: Parsed[] = [];
  const seen = new Set<Json>();
  const pending: [Json | undefined, number][] = nodes.map((node) => [node, 0]);
  for (const [node, depth] of pending) {
    if (!isRecord(node) || seen.has(node)) {
      continue;
    }
    const parsed = parse(node);
    if (depth > maxSchemaNesting || parsed.unreadable) {
      return undefined;
    }
    seen.add(node);
    found.push(parsed);
    for (const each of parsed.within) {
      pending.push([each, depth + 1]);
    }
  }
  return { found, read: pending.length };
};

/** The schemas `list`, a keyword's value, holds: one, or a list of them. */
const schemaList = (list: Json | undefined): readonly Json[] => {
  if (isJsonArray(list)) {
    return list;
  }
  return list === undefined ? [] : [list];
};

/** Each key of `keys`, an object of schemas, its words run together. */
const joinedKeysOf = (
  keys: Json | undefined
): (readonly [string, Json | undefined])[] =>
  isRecord(keys)
    ? Object.entries(keys).map(([key, inner]) => [joinedOf(key), inner])
    : [];

/**
 * What one schema object declares, read once in a call (`parsedOf`,
 * `levelsOf`): what it is made of, and its keys' names, their words run
 * together, with their schemas.
 */
interface Parsed {
  /**
   * What its `$ref` names (`referenced`), and its `anyOf`, `oneOf` and
   * `allOf`.
   */
  within: readonly (Json | undefined)[];
  /** Each property's name, its words run together, and its schema. */
  properties: readonly (readonly [string, Json | undefined])[];
  /**
   * Each pattern, its words run together, and its schema; each name of
   * one that is an alternation of names (`patternNamesOf`).
   */
  patterns: readonly (readonly [string, Json | undefined])[];
  /**
   * Its `additionalProperties` and `unevaluatedProperties`, if object
   * schemas.
   */
  others: readonly Json[];
  /**
   * Its `items`, `prefixItems`, `additionalItems`, `unevaluatedItems` and
   * `contains`.
   */
  items: readonly Json[];
  /**
   * It refers to what can't be resolved here: a `$ref` that `referenced`
   * doesn't find (an `$anchor`'s name, another document, a pointer to
   * nothing or through an `$id`, a percent-encoding that doesn't decode),
   * or a `$dynamicRef` or `$recursiveRef`, resolved only as a schema is
   * evaluated; or, not the root, it has an `$id`, which starts a
   * document whose pointers aren't read against the root.
   */
  unreadable: boolean;
}

/**
 * A pattern that is an alternation of plain names in a group, anchored
 * (`^(action|op)$`, `^(?:method|verb)$`): it declares each of them.
 */
const alternation =
  /^\^\((?:\?:)?(?<names>[A-Za-z\d_-]+(?:\|[A-Za-z\d_-]+)+)\)\$$/u;

/**
 * The names `pattern` declares: each of an alternation (`alternation`),
 * or else the pattern itself, its words run together as one name
 * (`^recipient` declares `recipient`), and a pattern of symbols alone
 * (`^.*$`) none.
 */
const patternNamesOf = (pattern: string): string[] =>
  alternation.exec(pattern)?.groups?.names?.split("|") ?? [pattern];

/** The schemas a map of them holds (`dependentSchemas`), objects only. */
const mapSchemas = (map: Json | undefined): Json[] =>
  isRecord(map)
    ? Object.values(map).filter((each): each is Json => isRecord(each))
    : [];

/**
 * What `schema`, within `root`, declares (`Parsed`). What applies where
 * it does is read as declaring there too: `$ref`, `anyOf`, `oneOf`,
 * `allOf`, `if`, `then`, `else`, and `dependentSchemas` and the schemas
 * of `dependencies`, each of which may hold; reading one too many only
 * refuses or holds more.
 */
const parsedOf = (root: Json, schema: JsonRecord): Parsed => {
  const { properties, patternProperties } = schema;
  const ref = referenced(root, schema.$ref);
  return {
    within: [
      ref,
      ...[schema.anyOf, schema.oneOf, schema.allOf].flatMap((list) =>
        isJsonArray(list) ? list : []
      ),
      ...[schema.if, schema.then, schema.else].filter(
        (each): each is Json => each !== undefined
      ),
      ...mapSchemas(schema.dependentSchemas),
      ...mapSchemas(schema.dependencies),
    ],
    properties: joinedKeysOf(properties),
    patterns: isRecord(patternProperties)
      ? Object.entries(patternProperties).flatMap(([pattern, inner]) =>
          patternNamesOf(pattern).map(
            (name) => [joinedOf(name), inner] as const
          )
        )
      : [],
    others: [schema.additionalProperties, schema.unevaluatedProperties].filter(
      (each): each is Json => isRecord(each)
    ),
    items: [
      schema.items,
      schema.prefixItems,
      schema.additionalItems,
      schema.unevaluatedItems,
      schema.contains,
    ].flatMap(schemaList),
    unreadable:
      (schema !== root && schema.$id !== undefined) ||
      (schema.$ref !== undefined && ref === undefined) ||
      schema.$dynamicRef !== undefined ||
      schema.$recursiveRef !== undefined,
  };
};

/** What one level of a call's schema declares (`levelOf`). */
interface Level {
  /** Each property's schemas, by its name's words run together. */
  named: ReadonlyMap<string, readonly Json[]>;
  /** The patterns' names, their words run together (`^recipient`). */
  patternNames: ReadonlySet<string>;
  /**
   * The schemas of a key no property names: every `patternProperties`
   * schema, as a vendor's pattern isn't run, and a typed map's
   * `additionalProperties` (`members: { [id]: { role_id } }`).
   */
  others: readonly Json[];
  /** The schemas of a list's items, `items` and `prefixItems`. */
  items: readonly Json[];
  /**
   * What resolving it read: each schema, as often as it was reached, and
   * each declaration in them, as a call's budget counts it
   * (`maxResolvedEntries`).
   */
  entries: number;
}

/**
 * What the schemas `nodes` stand for (`schemasOf`) declare at one level
 * of a call's input (`Level`). An untyped map's keys (`additionalProperties`
 * `true`, absent, or not an object schema) are the caller's data, and
 * nothing under them is declared. Undefined where they can't be read
 * (`schemasOf`).
 */
const levelOf = (
  parse: (schema: JsonRecord) => Parsed,
  nodes: readonly Json[]
): Level | undefined => {
  const named = new Map<string, Json[]>();
  const patternNames = new Set<string>();
  const others: Json[] = [];
  const items: Json[] = [];
  const schemas = schemasOf(parse, nodes);
  if (schemas === undefined) {
    return undefined;
  }
  const { found, read } = schemas;
  let entries = read;
  for (const schema of found) {
    for (const [joined, inner] of schema.properties) {
      entries += 1;
      if (inner !== undefined && joined !== "") {
        const list = named.get(joined) ?? [];
        list.push(inner);
        named.set(joined, list);
      }
    }
    for (const [joined, inner] of schema.patterns) {
      entries += 1;
      // A pattern of symbols alone (`^.*$`) names no key by its words.
      if (joined !== "") {
        patternNames.add(joined);
      }
      if (inner !== undefined) {
        others.push(inner);
      }
    }
    for (const each of schema.others) {
      entries += 1;
      others.push(each);
    }
    for (const each of schema.items) {
      entries += 1;
      items.push(each);
    }
  }
  return { named, patternNames, others, items, entries };
};

/** The level of no schema: nothing declared. */
const emptyLevel: Level = {
  named: new Map(),
  patternNames: new Set(),
  others: [],
  items: [],
  entries: 0,
};

/**
 * `levelOf` for one call: each set of schema objects resolved once,
 * however many values stand at it, keyed by the schemas themselves (one
 * by itself, several by their ids in this call, sorted), as each level
 * makes lists of its own; a list a level handed out is found by itself
 * first, so a value under it costs no key, and no schema at all is one
 * shared level. Each schema object is read once in the call (`Parsed`).
 * So a few thousand items of a list whose schema has a wide `anyOf`
 * resolve it once, and a tree of a few thousand objects under a schema
 * that refers to itself (`{ $ref: "#" }`) resolves as many levels as the
 * schema has nodes, not one per object.
 */
const levelsOf = (
  root: Json
): ((nodes: readonly Json[]) => Level | undefined) => {
  const ids = new Map<Json, number>();
  const idOf = (node: Json): number => {
    const known = ids.get(node);
    if (known !== undefined) {
      return known;
    }
    ids.set(node, ids.size);
    return ids.size - 1;
  };
  const parsed = new Map<JsonRecord, Parsed>();
  const parse = (schema: JsonRecord): Parsed => {
    const known = parsed.get(schema);
    if (known !== undefined) {
      return known;
    }
    const read = parsedOf(root, schema);
    parsed.set(schema, read);
    return read;
  };
  const byList = new Map<readonly Json[], Level>();
  const single = new Map<Json, Level>();
  const several = new Map<string, Level>();
  let combined = 0;
  let entries = 0;
  const cached = <Key>(
    levels: Map<Key, Level>,
    key: Key,
    nodes: readonly Json[]
  ): Level | undefined => {
    const known = levels.get(key);
    if (known !== undefined) {
      return known;
    }
    if (nodes.length > 1) {
      combined += 1;
      if (combined > maxCombinedLevels) {
        return undefined;
      }
    }
    const level = levelOf(parse, nodes);
    if (level === undefined) {
      return undefined;
    }
    entries += level.entries;
    if (entries > maxResolvedEntries) {
      return undefined;
    }
    levels.set(key, level);
    return level;
  };
  return (nodes) => {
    if (nodes.length === 0) {
      return emptyLevel;
    }
    const listed = byList.get(nodes);
    if (listed !== undefined) {
      return listed;
    }
    const [only] = nodes;
    const level =
      nodes.length === 1 && only !== undefined
        ? cached(single, only, nodes)
        : cached(
            several,
            [...new Set(nodes.map(idOf))].toSorted((a, b) => a - b).join(","),
            nodes
          );
    if (level !== undefined) {
      byList.set(nodes, level);
    }
    return level;
  };
};

/**
 * How key `key` of an object at `level` is declared: whether a property
 * names it, as the words run together (`visibleTo` for `visible_to`), or
 * a pattern names it (`^recipient`, `^(action|op)$`); and the schemas of
 * its value: the properties that name it and `others`, every pattern's
 * and a typed map's, as a value under a key a property names may be
 * held to either where the level has more than one schema. A key
 * neither declares is the caller's data, as an untyped map's keys are,
 * and so is a typed map's own key (`members: { [id] }`), though its value
 * is declared.
 */
const declaredIn = (
  level: Level,
  key: string
): { declared: boolean; inner: readonly Json[] } => {
  const joined = joinedOf(key);
  const named = joined === "" ? undefined : level.named.get(joined);
  return {
    declared:
      named !== undefined || (joined !== "" && level.patternNames.has(joined)),
    inner: named === undefined ? level.others : [...named, ...level.others],
  };
};

/**
 * Words of a parent key under which `method` is the caller's data, how
 * something is paid or sent (`payment: { method: "transfer" }`,
 * `shipping_details: { method }`), not what the call does.
 */
const dataParentWords: ReadonlySet<string> = new Set([
  "billing",
  "delivery",
  "payment",
  "payments",
  "shipping",
]);

/** Whether `key` holds data of how something is paid or sent. */
const isDataParent = (key: string): boolean =>
  allWordsOf(key).some((word) => dataParentWords.has(word));

/**
 * Whether `key` is a dispatch key (`isDispatchKey`), under a parent that
 * is or isn't a data parent (`underData`, `isDataParent`).
 */
const dispatchesUnder = (underData: boolean, key: string): boolean =>
  isDispatchKey(key) &&
  !(underData && ["method", "methods"].includes(joinedOf(key)));

/** Sibling keys of a verb's dispatch that name what it acts on. */
const entityKeys: ReadonlySet<string> = new Set(["entity", "resource"]);

/**
 * A value that is one identifier, its words joined by `_`, `-`, `.` or
 * `:` (`webhook`, `mail:filter`), not an address (`invoices@acme.test`)
 * or a path, and no longer than a name is read (`maxActionLength`).
 */
const identifier = /^[A-Za-z][A-Za-z0-9_.:-]{0,255}$/u;

/**
 * A verb of a dispatch as `pairsNever` reads it: one that switches or
 * moves (`switchingVerbs`, `movingWords`) as itself, as with what follows
 * it a name may be a session act or a move (`switch_workspace`,
 * `move_to_team`); any other verb that changes as `update`, as with what
 * follows it a name is refused by what that is, whatever the verb
 * (`create_webhook`, `update_webhook`); and not one that only reads, so
 * undefined. So an object's verbs are a few classes, however many its
 * keys hold.
 */
const pairedVerbOf = (value: string): string | undefined => {
  const verb = value.trim().toLowerCase();
  if (!/^[a-z]+$/u.test(verb)) {
    return undefined;
  }
  if (switchingVerbs.has(verb) || movingWords.has(verb)) {
    return verb;
  }
  return isOneOf(dispatchVerbs, verb) ? "update" : undefined;
};

/**
 * Whether an object, `at`, whose dispatch keys hold `dispatched`, names
 * a never-act with a sibling: a single verb that changes, switches or
 * moves (`pairedVerbOf`) with its `resource` or `entity`, an identifier,
 * read as one value (`action: "create", resource:
 * "webhook"`, `action: "switch", entity: "workspace"`, `resource:
 * "mail:filter"`). Not a read verb with what it reads (`action: "get",
 * resource: "payments"`). An HTTP method beside a `path` or `url` isn't
 * read (`isNeverValue`). Each verb class and each resource is read once:
 * the work grows with the object, never with its verbs times its
 * resources.
 */
const pairsNever = (at: JsonRecord, dispatched: readonly string[]): boolean => {
  const verbs = new Set(
    dispatched.flatMap((value) => pairedVerbOf(value) ?? [])
  );
  if (verbs.size === 0) {
    return false;
  }
  const entities = new Set(
    Object.entries(at).flatMap(([key, value]) =>
      typeof value === "string" &&
      entityKeys.has(joinedOf(key)) &&
      identifier.test(value.trim())
        ? [value.trim()]
        : []
    )
  );
  return [...entities].some((entity) =>
    [...verbs].some((verb) => isNeverAct(`${verb}_${entity}`))
  );
};

/** One value of `isNeverCall`'s walk, and where it stands. */
interface Walked {
  value: Json;
  /** Its schemas, as declared where it stands: none if undeclared. */
  schemas: readonly Json[];
  /** It is the input itself. */
  top: boolean;
  /** It is right in a dispatch's value (`operations: [{ op }]`). */
  inDispatch: boolean;
  /**
   * The key it stands under, or a list's, holds how something is paid or
   * sent (`isDataParent`), read once for the key.
   */
  underData: boolean;
  depth: number;
}

/**
 * Whether the object `at`, walked as `next` at its schema's `level`,
 * names a never-act (`isNeverCall`) by one key or with a sibling
 * (`pairsNever`); its values go on `pending`.
 */
const objectNever = (
  { reads, heldToReads }: CalledTool,
  at: JsonRecord,
  { top, inDispatch, underData, depth }: Walked,
  level: Level,
  pending: Walked[]
): boolean => {
  const dispatched: string[] = [];
  for (const [key, value] of Object.entries(at)) {
    if (value === undefined) {
      continue;
    }
    const { declared, inner } = declaredIn(level, key);
    const named = top || declared;
    const dispatch =
      !heldToReads && (named || inDispatch) && dispatchesUnder(underData, key);
    if (
      (!reads && named && !plainName.test(key)) ||
      (dispatch && dispatchesNever(value))
    ) {
      return true;
    }
    if (dispatch && typeof value === "string") {
      dispatched.push(value);
    }
    pending.push({
      value,
      schemas: inner,
      top: false,
      inDispatch: dispatch,
      underData: (isRecord(value) || isJsonArray(value)) && isDataParent(key),
      depth: depth + 1,
    });
  }
  return pairsNever(at, dispatched);
};

/**
 * Whether a call of `tool` with `input` does what Grasp never does by
 * what it passes, refused whatever was chosen:
 * - for a write, a key that can't be read (outside plain ASCII) at the
 *   input's top, or where the tool's schema declares its name: it may be
 *   a dispatch's;
 * - for any call but a declared read, a dispatch key's value that is a
 *   never-act (`dispatchesNever`), alone or with a sibling (`pairsNever`):
 *   a name that reads says nothing of its dispatch. A dispatch key counts
 *   at the input's top, where the schema declares it at that place
 *   (`declaredIn`), or in an object right in a dispatch's value
 *   (`operations: [{ op: "share" }]`); a caller's column named `Action`
 *   under `fields`, an undeclared `request: { op }`, and `method` under
 *   `payment` (`dispatchesUnder`), don't.
 * - an input nesting deeper than `maxCallDepth`, which isn't read.
 * Walked with a stack of its own, each value once, a value that is no
 * object or list without reading its schema, and each list of schemas
 * resolved once (`levelsOf`): the input was checked for size where it
 * came in.
 */
export const isNeverCall = (tool: CalledTool, input: Json): boolean => {
  if (tool.inputSchema === undefined) {
    return true;
  }
  const levelAt = levelsOf(tool.inputSchema);
  const pending: Walked[] = [
    {
      value: input,
      schemas: [tool.inputSchema],
      top: true,
      inDispatch: false,
      underData: false,
      depth: 0,
    },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { value: at, depth } = next;
    if (!(isJsonArray(at) || isRecord(at))) {
      continue;
    }
    if (depth >= maxCallDepth) {
      return true;
    }
    const level = levelAt(next.schemas);
    if (level === undefined) {
      return true;
    }
    if (isJsonArray(at)) {
      for (const each of at) {
        pending.push({
          ...next,
          value: each,
          schemas: level.items,
          top: false,
          depth: depth + 1,
        });
      }
    } else if (objectNever(tool, at, next, level, pending)) {
      return true;
    }
  }
  return false;
};

/**
 * Whether a call of `tool`, a write, passes who may reach something
 * (`setsAccess`): a key at the input's top, or at any depth where the
 * tool's schema declares it at that place (`declaredIn`), in any case or
 * with any separators (`visibleTo` for `visible_to`). A nested key the
 * schema doesn't declare there is the caller's data (a database's column
 * named `Visibility`). Such a call waits for its person to confirm it,
 * whatever was chosen for its tool: neither refused, as a call without
 * the key may do worse by its vendor's default (`create_repository`
 * without `private`), nor run unseen. A read only filters by it. A write
 * nesting deeper than `maxCallDepth` isn't read, and counts as passing it.
 */
export const passesAccess = (
  { reads, inputSchema }: CalledTool,
  input: Json
): boolean => {
  if (reads) {
    return false;
  }
  if (inputSchema === undefined) {
    return true;
  }
  const levelAt = levelsOf(inputSchema);
  // Each value, its schemas, whether it is the input itself, and how deep.
  const pending: [Json, readonly Json[], boolean, number][] = [
    [input, [inputSchema], true, 0],
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, nodes, top, depth] = next;
    if (!(isJsonArray(at) || isRecord(at))) {
      continue;
    }
    if (depth >= maxCallDepth) {
      return true;
    }
    const level = levelAt(nodes);
    if (level === undefined) {
      return true;
    }
    if (isJsonArray(at)) {
      for (const each of at) {
        pending.push([each, level.items, false, depth + 1]);
      }
    } else {
      for (const [key, value] of Object.entries(at)) {
        if (value === undefined) {
          continue;
        }
        const { declared, inner } = declaredIn(level, key);
        if ((top || declared) && setsAccess(key)) {
          return true;
        }
        pending.push([value, inner, false, depth + 1]);
      }
    }
  }
  return false;
};

/**
 * The properties an input's schema `root` declares itself, not those
 * within them: its own `properties` and `patternProperties`, and those of
 * the schemas it is made
 * of (`allOf`, `anyOf`, `oneOf`, a `$ref`'s within it), as a generator
 * writes an input (`{$ref: "#/$defs/Input"}`). Each schema is read once,
 * so a `$ref` that names one it is in ends.
 */
const topProperties = (root: Json): Property[] => {
  const found: Property[] = [];
  const read = new Set<Json>();
  const pending: Json[] = [root];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!isRecord(next) || read.has(next)) {
      continue;
    }
    read.add(next);
    for (const named of [next.properties, next.patternProperties]) {
      if (isRecord(named)) {
        found.push(...Object.entries(named));
      }
    }
    for (const members of [next.allOf, next.anyOf, next.oneOf]) {
      if (isJsonArray(members)) {
        pending.push(...members);
      }
    }
    const named = referenced(root, next.$ref);
    if (named !== undefined) {
      pending.push(named);
    }
  }
  return found;
};

/**
 * The values a property's `schema` offers, within the input's `root`:
 * its `enum` and `const`, and those of the schemas it is made of
 * (`allOf`, `anyOf`, `oneOf`, a `$ref`'s) and of its `items` and
 * `prefixItems`, as a
 * generator writes a choice (`{const: "send"}`, `anyOf: [{enum: [...]},
 * {type: "null"}]`). Not those of a property within it, which says what
 * a part of it is. Each schema is read once, so a `$ref` loop ends.
 */
const offeredValues = (schema: Json | undefined, root: Json): Json[] => {
  const values: Json[] = [];
  const read = new Set<Json>();
  const pending: Json[] = schema === undefined ? [] : [schema];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!isRecord(next) || read.has(next)) {
      continue;
    }
    read.add(next);
    if (isJsonArray(next.enum)) {
      values.push(...next.enum);
    }
    if (next.const !== undefined) {
      values.push(next.const);
    }
    for (const members of [next.allOf, next.anyOf, next.oneOf]) {
      if (isJsonArray(members)) {
        pending.push(...members);
      }
    }
    const named = referenced(root, next.$ref);
    if (named !== undefined) {
      pending.push(named);
    }
    if (isJsonArray(next.items)) {
      pending.push(...next.items);
    } else if (next.items !== undefined) {
      pending.push(next.items);
    }
    if (isJsonArray(next.prefixItems)) {
      pending.push(...next.prefixItems);
    }
  }
  return values;
};

/**
 * Values that say a draft is to be sent, in the past (`["draft",
 * "published"]`, `SENT`): a state the call puts it in. Not `scheduled`,
 * which a draft's mode may say of when its person sends it.
 */
const sentWords: ReadonlySet<string> = new Set([
  "delivered",
  "dispatched",
  "posted",
  "published",
  "sent",
  "submitted",
]);

/**
 * Whether an input of the schema `root` offers to send, whatever its
 * property is named (`mode: ["draft", "send"]`, `action: {const:
 * "post"}`, `["DRAFT", "SENT"]`): a draft that takes one may be sent by
 * the call, so it is no draft. Read of the input's own properties
 * (`topProperties`): a value deeper down says what a part of the draft is
 * (`attachments: [{kind: ["inline", "post"]}]`).
 */
const offersSending = (root: Json): boolean =>
  topProperties(root).some(([, schema]) =>
    offeredValues(schema, root).some(
      (value) =>
        typeof value === "string" &&
        allWordsOf(value).some(
          (word) => delivers(word) || isOneOf(sentWords, word)
        )
    )
  );

/**
 * The names of the input's own properties: at its top, at the top
 * of every schema it is composed of (`anyOf`, `oneOf`, `allOf`), and at
 * the top of the root's definition a `$ref` there names (JSON Pointer,
 * RFC 6901).
 */
export const topNames = (schema: Json): string[] => {
  const found: string[] = [];
  const pending: Json[] = [schema];
  const seen = new Set<Json>();
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!isRecord(next) || seen.has(next)) {
      continue;
    }
    seen.add(next);
    if (isRecord(next.properties)) {
      found.push(...Object.keys(next.properties));
    }
    for (const members of [next.anyOf, next.oneOf, next.allOf]) {
      if (isJsonArray(members)) {
        pending.push(...members);
      }
    }
    const definition = referenced(schema, next.$ref);
    if (definition !== undefined) {
      pending.push(definition);
    }
  }
  return found;
};

/**
 * Whether a property's value can name nobody: its schema says it is a
 * string holding a date or a time, or a flag. Anything else may hold an
 * address or an ID, numbers too (a chat's, a user's), whatever its
 * `format` says.
 */
const namesNobody = (schema: Json | undefined): boolean =>
  isRecord(schema) &&
  ((schema.type === "string" &&
    typeof schema.format === "string" &&
    timeFormats.has(schema.format)) ||
    schema.type === "boolean");

/**
 * The values of an `enum` or a `const` that hold a flag, in any case: an
 * enum of states only filters (`send_status: "sent"`).
 */
const flagValues: ReadonlySet<Json> = new Set([
  true,
  false,
  null,
  0,
  1,
  "0",
  "1",
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
]);

/**
 * The flag values, and those that switch sending or notifying off
 * (`sendUpdates: "none"`): the others of such an enum switch it on
 * (`"all"`). Read so only for a property named for sending or notifying
 * (`switchingStems`): elsewhere `none` and `never` are states
 * (`publish_state: "none"`, `submit_mode: "never"`).
 */
const switchValues: ReadonlySet<Json> = new Set([
  ...flagValues,
  "none",
  "never",
]);

/** Whether `value` is one of `values`, a string in any case. */
const isFlagValue = (value: Json, values: ReadonlySet<Json>): boolean =>
  values.has(typeof value === "string" ? value.toLowerCase() : value);

/**
 * Whether a schema's own `type`, `enum` and `const` let its value be a
 * flag: its `type` holds `boolean`, or its `enum` or `const` holds only
 * flag values (`"true"`, `"yes"`, `0`), or it says neither.
 */
const holdsFlag = (
  schema: Readonly<Record<string, Json | undefined>>,
  flags: ReadonlySet<Json>
): boolean => {
  const { type, const: only } = schema;
  const values = schema.enum;
  if (isJsonArray(values) || only !== undefined) {
    return (
      (!isJsonArray(values) ||
        values.every((value) => isFlagValue(value, flags))) &&
      (only === undefined || isFlagValue(only, flags))
    );
  }
  return (
    type === undefined ||
    type === "boolean" ||
    (isJsonArray(type) && type.includes("boolean"))
  );
};

const flagSaid = (value: Json | undefined, flags: ReadonlySet<Json>) =>
  typeof value === "boolean" ||
  (typeof value === "string" && isFlagValue(value, flags));

/**
 * Whether a schema says outright that its value may be a flag: its `type`
 * holds `boolean`, or its `enum` or `const` holds `true`, `false` or one
 * of `flags` (`"yes"`, `"true"`, a sending input's `"none"`). A model
 * reads that and sends one, whatever else the schema says. Numbers and
 * `null` don't say it: `[0, 5, 10]` minutes.
 */
const saysFlag = (
  schema: Readonly<Record<string, Json | undefined>>,
  flags: ReadonlySet<Json>
): boolean => {
  const { type, const: only } = schema;
  const values = schema.enum;
  return (
    type === "boolean" ||
    (isJsonArray(type) && type.includes("boolean")) ||
    flagSaid(only, flags) ||
    (isJsonArray(values) && values.some((value) => flagSaid(value, flags)))
  );
};

/**
 * Whether `schema`, or any schema it is made of within the input's `root`
 * (`allOf`, `anyOf`, `oneOf`, a `$ref`'s), says its value may be a flag
 * (`saysFlag`). `clean` holds every schema already read whose own and
 * composed schemas say none, so the properties of one input read each
 * schema once: a read that finds none has read all it is made of.
 */
const mentionsFlag = (
  schema: Json | undefined,
  root: Json,
  clean: Set<Json>,
  flags: ReadonlySet<Json>
): boolean => {
  const pending: Json[] = schema === undefined ? [] : [schema];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (!isRecord(next) || clean.has(next)) {
      continue;
    }
    if (saysFlag(next, flags)) {
      return true;
    }
    clean.add(next);
    for (const members of [next.anyOf, next.oneOf, next.allOf]) {
      if (isJsonArray(members)) {
        pending.push(...members);
      }
    }
    const named = referenced(root, next.$ref);
    if (named !== undefined) {
      pending.push(named);
    }
  }
  return false;
};

/**
 * How deep `mayBeFlag` reads a schema, `$ref`s followed: they chain past
 * the depth a listed schema may nest, and the stack is finite.
 */
const maxFlagDepth = 64;

/**
 * Whether a property's `schema`, within the input's `root`, lets its value
 * be a flag: every constraint it has allows one. Its own allow one
 * (`holdsFlag`); every member of its `allOf` and some of its `anyOf` or
 * `oneOf` allows one; and what its `$ref` names does. Text and numbers it
 * types (`delivery_status`, an enum of states) aren't flags. A schema with
 * none of them may hold anything, and so may a `$ref` that names nothing
 * in the root, one still being read (a loop) and one past `maxFlagDepth`:
 * each answer only ever raises a class. `known` holds each schema's
 * answer, so one named many times, by any spelling of its `$ref`, is read
 * once.
 */
const mayBeFlag = (
  schema: Json | undefined,
  root: Json,
  known: Map<Json, boolean>,
  flags: ReadonlySet<Json>,
  depth = 0
): boolean => {
  if (!isRecord(schema) || depth > maxFlagDepth) {
    return true;
  }
  const answer = known.get(schema);
  if (answer !== undefined) {
    return answer;
  }
  known.set(schema, true);
  const allows = (each: Json) => mayBeFlag(each, root, known, flags, depth + 1);
  const { allOf, anyOf, oneOf, $ref } = schema;
  const union = [anyOf, oneOf].filter(isJsonArray).flat();
  const named = referenced(root, $ref);
  const result =
    holdsFlag(schema, flags) &&
    (!isJsonArray(allOf) || allOf.every(allows)) &&
    (union.length === 0 || union.some(allows)) &&
    (named === undefined || allows(named));
  known.set(schema, result);
  return result;
};

/**
 * Whether a property names people by its words: one starting with one of
 * `starts`, whatever its value, or `to` where `to` says: as its first
 * word (`to`, `toAddress`), or as its first or last (`sendTo`), unless
 * its value names nobody (a date range's `to`). A name outside plain
 * ASCII can't be read by words (`rеcipients` with a Cyrillic е), so it
 * counts as naming people.
 */
const namesPeople = (
  [name, schema]: Property,
  starts: readonly string[],
  to: "none" | "first" | "either"
): boolean => {
  if (!plainName.test(name)) {
    return true;
  }
  return readingsOf(name).some((nameWords) => {
    if (
      nameWords.some((word) => starts.some((start) => word.startsWith(start)))
    ) {
      return true;
    }
    const toFirst = to !== "none" && nameWords[0] === "to";
    const toLast = to === "either" && nameWords.at(-1) === "to";
    return (toFirst || toLast) && !namesNobody(schema);
  });
};

/**
 * Input property words, matched where a word starts (`websiteUrl`,
 * `site_id`, `URLs`), that say its value is a web address.
 */
const webAddressWords: readonly string[] = [
  "domain",
  "endpoint",
  "host",
  "href",
  "link",
  "site",
  "uri",
  "url",
  "website",
];

/**
 * Whether an input property's name says its value is a web address. A
 * name outside plain ASCII can't be read by words, so it counts as one.
 */
const namesWebAddress = (name: string): boolean =>
  !plainName.test(name) ||
  allWordsOf(name).some((word) =>
    webAddressWords.some((start) => word.startsWith(start))
  );

/**
 * What a URL parser drops from a string before it reads it: tab, CR and LF
 * anywhere, and any C0 control or space at either end.
 */
const droppedByUrlParsers =
  // oxlint-disable-next-line no-control-regex -- the parser's own set
  /[\t\r\n]|^[\u0000- ]+|[\u0000- ]+$/gu;

/**
 * Where a web address starts: a scheme a fetch follows (`http`, `https`,
 * `ws`, `wss`, `ftp`, any case, with or without its slashes, which a URL
 * parser adds) where a scheme can start, or `www.` where a host can.
 */
const webAddressStart = /(?<![A-Za-z0-9+.-])(?:(?:https?|wss?|ftp):|www\.)/iu;

/**
 * The web addresses a call's input names, each once. One rule: a string
 * value under a property named for an address (`namesWebAddress`, at any
 * depth), or one with an address start anywhere in it, is one address,
 * the whole value as a URL parser takes it (`droppedByUrlParsers`): only
 * a value that is exactly an address the person typed is theirs, never
 * a piece cut from it, as parsers disagree on where an address ends. Not
 * found: a bare host (`attacker.example/?d=…`) in a field named for
 * something else, an address percent-encoded or spelled out in words, and
 * what a browsing tool makes of free text; such a tool nearly always takes
 * a `url` too, which is found. Walked with a stack of its own: the input
 * was checked for size where it came in.
 */
export const webAddressesIn = (input: Json): string[] => {
  const found = new Set<string>();
  const pending: [Json, boolean][] = [[input, false]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, named] = next;
    if (typeof at === "string") {
      const address = at.replaceAll(droppedByUrlParsers, "");
      if (address !== "" && (named || webAddressStart.test(address))) {
        found.add(address);
      }
    } else if (isJsonArray(at)) {
      pending.push(...at.map((each): [Json, boolean] => [each, named]));
    } else if (isRecord(at)) {
      for (const [key, each] of Object.entries(at)) {
        if (each !== undefined) {
          pending.push([each, named || namesWebAddress(key)]);
        }
      }
    }
  }
  return [...found];
};

/** What the rules find in a tool's name and input schema. */
interface Findings {
  /** Its name leads with a verb that reads. */
  reads: boolean;
  /**
   * Its name holds a verb that changes something, or a route's path holds
   * one or delivers.
   */
  changes: boolean;
  /**
   * Its input names people or an address it reaches, or has a flag that
   * sends (`sendNow`, `notify`), whatever it does.
   */
  recipients: boolean;
  /**
   * Its input names people or places a change of it acts on, or its name
   * or a route's path delivers to people, or one of its input's sends
   * (`notify_attendees`).
   */
  targets: boolean;
  /** Its name reads or writes what people said. */
  conversations: boolean;
  /**
   * Its name changes where people talk, not a draft: a word for what they
   * said with a word that changes something (`create_chat_message`,
   * `chats.react`), not a mail tool that only sorts its own mail.
   */
  writesConversations: boolean;
}

/**
 * A declared mail tool as the rules read it (`DeclaredTool`'s `mail` and
 * `resource`): the input property its mailbox is in, and whether it mails
 * no one (`mail: true`, no `recipients`), so a write of it only sorts or
 * marks mail in that mailbox.
 *
 * Read only for a native connector's own declaration, and safe only
 * because of two things outside the rules. Connect holds a native mail
 * tool's resource argument to its person's own mailbox or one pointed at
 * for them on every chat call (connect's mailboxes.ts), and an App's or a
 * workflow's to the one its permission names. And `mail` and `resource`
 * come only from the manifests of the native connectors bundled in the
 * release: an MCP server's, a URL connection's or a Composio tool has no
 * resource argument (connect's mcp-connectors.ts), and is classed by
 * `classByRules`, which reads neither. `mail` is a declaration, never
 * checked against what the tool does: a native tool that called a
 * group's members its mailbox would pass, so a review of the connector is
 * what holds that. `declarationProblem` runs on every
 * manifest it reads: before connectors written by clients exist
 * (GRA-1378), these exemptions must be decided by where a manifest came
 * from (bundled in the release), not by what it declares.
 */
export interface DeclaredMail {
  mailbox: string;
  sortsOnly: boolean;
}

/**
 * `properties` of `inputSchema` but its own top-level property `mailbox`,
 * the one a declared mail tool's mailbox is in (`DeclaredMail`), which
 * names nobody a change acts on. Another property of the same name,
 * deeper in, still counts.
 */
const withoutMailbox = (
  properties: readonly Property[],
  inputSchema: Json,
  mailbox: string | undefined
): readonly Property[] => {
  const mailboxSchema =
    mailbox !== undefined &&
    isRecord(inputSchema) &&
    isRecord(inputSchema.properties) &&
    Object.hasOwn(inputSchema.properties, mailbox)
      ? inputSchema.properties[mailbox]
      : undefined;
  return mailboxSchema === undefined
    ? properties
    : properties.filter(
        ([property, schema]) => property !== mailbox || schema !== mailboxSchema
      );
};

/**
 * Whether a tool named by `words` changes where people talk: a word for
 * what they said with any word that changes something, as people there
 * see a message written, a reaction or a pin (`create_chat_message`,
 * `chats.react`, `messages.pin`), unless it is a draft, or a declared
 * mail tool that only sorts its mailbox's mail (`sortsMail`): moving or
 * labelling one's own mail tells nobody. One that sends to a path that
 * delivers reaches others all the same, by that path (`targets`).
 */
const writesConversation = (
  words: readonly string[],
  { draft, sortsMail }: { draft: boolean; sortsMail: boolean }
): boolean =>
  !draft &&
  !sortsMail &&
  words.some((word) => conversationWords.has(word)) &&
  words.some((word) => isOneOf(changeWords, word));

const sends = ([property]: Property) =>
  sendingStems.some((stem) => property.toLowerCase().includes(stem));

/**
 * What the rules find in the tool `name` taking `inputSchema`, sending
 * `routes`: a server's tool has none. A declared mail tool's mailbox
 * is no one a change acts on (`withoutMailbox`), and one that mails no one
 * writes no conversation: it sorts its mailbox's mail
 * (`users.messages.modify`), whatever its name's words.
 */
const findingsOf = (
  name: string,
  inputSchema: Json,
  routes: readonly RuledRoute[],
  mail?: DeclaredMail
): Findings => {
  // The name as written finds that it reads or is a draft; a word of
  // either reading finds what makes its class higher (`readingsOf`).
  const readings = readingsOf(name);
  const [words] = readings;
  const nameWords = readings.flat();
  const properties = allProperties(inputSchema);
  const actedOn = withoutMailbox(properties, inputSchema, mail?.mailbox);
  // A draft is written for its person to send: whoever it is addressed to
  // is reached only by the send, which is a tool of its own. Only a draft
  // that is written, not one that is sent, approved or acted on otherwise.
  // What else it acts on (an assignee, a channel), or an input that sends
  // it (`scheduledSendTime`), still reaches others, and an enum that offers
  // to send it (`mode: ["draft", "send"]`) makes it no draft.
  const draft =
    words.some((word) => word === "draft" || word === "drafts") &&
    words.some((word) => writingWords.has(word)) &&
    !offersSending(inputSchema) &&
    nameWords.every(
      (word) =>
        !isOneOf(sendingWords, word) &&
        (!isOneOf(changeWords, word) ||
          writingWords.has(word) ||
          answeringWords.has(word))
    );
  // A path delivers where one of its pieces does, but a draft's piece that
  // writes its reply, sending nothing (`createReply`): the vendor's draft
  // route. Its sending twin (`reply`) writes nothing.
  const pieces = routes.flatMap(({ path }) => literalPieces(path));
  const pathDelivers =
    routes.some(writesToSaid) ||
    pieces.some(
      (piece) => pieceMayDeliver(piece) && !(draft && writesDraftAnswer(piece))
    );
  const names = (
    starts: readonly string[],
    to: "none" | "first" | "either",
    among: readonly Property[] = properties
  ) => among.some((property) => namesPeople(property, starts, to));
  // Each set of flag values reads a schema to its own answer.
  const plainReads = {
    known: new Map<Json, boolean>(),
    clean: new Set<Json>(),
  };
  const switchReads = {
    known: new Map<Json, boolean>(),
    clean: new Set<Json>(),
  };
  const sendsByFlag = ([property, schema]: Property) => {
    const switching = allWordsOf(property).some(namesSwitch);
    const flags = switching ? switchValues : flagValues;
    const { known, clean } = switching ? switchReads : plainReads;
    return (
      mentionsFlag(schema, inputSchema, clean, flags) ||
      mayBeFlag(schema, inputSchema, known, flags)
    );
  };
  return {
    reads: readsByName(words),
    changes:
      nameWords.some((word) => isOneOf(changeWords, word)) ||
      pieces.some(
        (piece) =>
          pieceDelivers(piece) ||
          allWordsOf(piece).some((word) => isOneOf(changeWords, word))
      ),
    recipients:
      (!draft && names(recipientWords, "first")) ||
      names(addressWords, "none") ||
      properties.some((property) => sends(property) && sendsByFlag(property)),
    targets:
      names(targetWords, draft ? "none" : "either", actedOn) ||
      (!draft && (nameWords.some(delivers) || readings.some(sendsByNoun))) ||
      pathDelivers ||
      properties.some(sends) ||
      actedOn.some(namesOwner),
    conversations: nameWords.some((word) => conversationWords.has(word)),
    writesConversations: writesConversation(nameWords, {
      draft,
      sortsMail: mail?.sortsOnly === true,
    }),
  };
};

/** Whom a tool reaches by `found`, where it otherwise reaches `usual`. */
const reachOf = (
  found: Findings,
  readOnly: boolean,
  usual: ToolReach
): ToolReach => {
  if (found.recipients || (!readOnly && found.targets)) {
    return "others";
  }
  return found.conversations ? "conversations" : usual;
};

/**
 * The annotations a server lists with a tool, as far as the rules read
 * them: only a word that says it changes something counts.
 */
export interface ToolHints {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
}

/** A server's tool as the rules read it: its name, input schema and hints. */
export interface RuledTool {
  name: string;
  inputSchema: Json;
  annotations: ToolHints;
}

/**
 * The class of a server's `tool` on a connection of `scope`, by the
 * rules above: `never` for one Grasp never runs.
 */
export const classByRules = (
  { name, inputSchema, annotations }: RuledTool,
  scope: ConnectionScope
): ToolClass => {
  if (isNeverTool(name)) {
    return "never";
  }
  const found = findingsOf(name, inputSchema, []);
  const hintedChange =
    annotations.readOnlyHint === false || annotations.destructiveHint === true;
  // A change its name doesn't say, known from nothing or only from a hint,
  // is one the rules don't recognise: it may reach anyone.
  if (!found.changes && (!found.reads || hintedChange)) {
    return "reach-others";
  }
  const readOnly = found.reads && !found.changes && !found.recipients;
  return toolClassOf({
    readOnly,
    reach: reachOf(found, readOnly, scope === "personal" ? "own" : "company"),
  });
};

/**
 * Parts of a word that say what is read is mail, found anywhere in it
 * (`email`, `mailbox`, `inboxes`, a server called `Webmail`): no vendor's
 * name, which is never one of the rules.
 */
const mailParts: readonly string[] = ["inbox", "mail"];

/**
 * Whether a server's read tool `name`, on the server called `serverName`,
 * reads mail, by the rules: a word of either holds one of `mailParts`, in
 * any case. It leans towards yes, as a held write's card then only says
 * once more that the turn read mail, which others wrote.
 */
export const readsMailByRules = (name: string, serverName: string): boolean =>
  [...allWordsOf(name), ...allWordsOf(serverName)].some((word) =>
    mailParts.some((part) => word.includes(part))
  );

/** A tool as its connector declares it, as far as the rules check it. */
export interface DeclaredTool {
  readOnly: boolean;
  reach: ToolReach;
  routes: readonly RuledRoute[];
  contract: { input: Json };
  /** The input property that selects its resource. */
  resource: string | null;
  /** Whether it reads, changes or sends email (its manifest's `mail`). */
  mail?: unknown;
}

/**
 * What tool `name` taking `input` and sending `routes` declares at least,
 * where its connector says `declared`: a read named for a change, or
 * sending to a path that changes or delivers, is a change, and a tool the
 * rules find reaching others reaches others. They find that where its
 * input names people it reaches, its name or a path delivers to them, it
 * writes to a collection of what people said (`writesToSaid`), or it
 * changes where people talk; not in a declared mail tool's mailbox, nor
 * as a conversation where it only sorts mail (`findingsOf`). Whether
 * what it reads, or only sorts (`mail.label`), is the person's own or
 * others' conversations stays the declaration's to say: the rules only
 * guess it from a name word.
 */
export const ruledDeclaration = (
  name: string,
  input: Json,
  declared: { readOnly: boolean; reach: ToolReach },
  routes: readonly RuledRoute[],
  mail?: DeclaredMail
): { readOnly: boolean; reach: ToolReach } => {
  const found = findingsOf(name, input, routes, mail);
  const readOnly = declared.readOnly && !found.changes;
  const reachesOthers =
    reachOf(found, readOnly, declared.reach) === "others" ||
    (!readOnly && found.writesConversations);
  const raised =
    reachesOthers &&
    toolClassOf({ readOnly, reach: declared.reach }) !== "reach-others";
  return { readOnly, reach: raised ? "others" : declared.reach };
};

/**
 * Why the declaration of tool `name` claims less than the rules find, if
 * it does: it is one Grasp never runs, by its name or a route's path; it
 * claims to read but sends a request other than a GET or HEAD; or it
 * claims less than `ruledDeclaration` gives it, by its name and input,
 * or else by its routes' paths.
 */
export const declarationProblem = (
  name: string,
  { readOnly, reach, routes, contract, resource, mail }: DeclaredTool
): string | undefined => {
  // A mail tool's resource is the mailbox connect holds its calls to.
  const declaredMail =
    mail === undefined || resource === null
      ? undefined
      : { mailbox: resource, sortsOnly: mail === true };
  if (isNeverTool(name)) {
    return "Grasp never runs it";
  }
  if (routes.some(({ path }) => isNeverPath(path))) {
    return "a route's path names what Grasp never does";
  }
  if (readOnly && routes.some(({ method }) => !readMethods.has(method))) {
    return "it is read-only, so it sends only GET and HEAD requests";
  }
  const declared = { readOnly, reach };
  const byName = ruledDeclaration(
    name,
    contract.input,
    declared,
    [],
    declaredMail
  );
  if (byName.readOnly !== readOnly) {
    return "it is read-only, but its name says it changes something";
  }
  if (byName.reach !== reach) {
    return "its name or input says it reaches people, or it writes where people talk, so it reaches others";
  }
  const ruled = ruledDeclaration(
    name,
    contract.input,
    declared,
    routes,
    declaredMail
  );
  if (ruled.readOnly !== readOnly) {
    return "it is read-only, but a route's path says it changes or delivers something";
  }
  if (ruled.reach !== reach) {
    return "a route's path delivers to people, so it reaches others";
  }
  return undefined;
};
