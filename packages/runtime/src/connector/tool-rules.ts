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
// - What Grasp never does is refused by what a tool takes too, as a
//   vendor's server hides the same acts behind names that say nothing.
//   The ways one passes a check of the name alone, each refused here:
//   1. A write that takes who may reach something: `update_list` taking
//      `workspace_access`, writes taking `visible_to`, `shared`,
//      `permissions`, `access_level`, `acl` (`setsAccess`, read by
//      `takesNever` in a server's schema, and in a call's own arguments).
//      A server's tool that takes one is refused whole: what its server
//      does with any argument is unknown, and may change. A declared
//      tool's call that passes one is refused (`isNeverCall`), and the
//      tool stays: its code is reviewed with its connector, which egress
//      holds to its routes, and a spec's writes take such a property
//      beside everything else (a CRM's `visible_to` on every create).
//   2. A move across a boundary of who sees: `board_move_to_team` by its
//      name, `board_move` by a target its input names (`team_id`,
//      `workspace`): `isNeverTool` and `takesNever`.
//   3. A session act that changes whose account the connection acts as:
//      `sign_out`, `login`, `switch_workspace` (`isSessionAct`).
//   4. A dispatch: one tool whose input names what it does
//      (`action: ["get", "share", "invite"]`), under a harmless name. It
//      stays offered, and each call whose dispatch value is a never-act is
//      refused (`isNeverCall`): refusing the whole tool would lose most of
//      such a server, and the value is checked as sent, so an enum written
//      only in the description, or none at all, hides nothing.
//   And the ways a check of what it takes can be fooled, each closed: a
//   property nested in another, in `anyOf`, `oneOf`, `allOf`, `$defs`,
//   tuples or `patternProperties` (`allProperties` reads them all); a
//   schema that declares nothing and takes any property
//   (`additionalProperties`): the call's own top-level arguments are read
//   (`isNeverCall`), as a map's keys deeper in are values the caller picks
//   (a column named `Owner`), as they are for the schema; any case and
//   separator (`readingsOf`, `joinedOf`); a name outside plain ASCII,
//   which can't be read (`plainName`); and a server that changes a tool's
//   schema after an admin allowed it: its class is computed from the list
//   as it is now, never stored (connect's tool-rules.ts), and a call
//   checked as another class isn't sent. A read only filters by what it
//   takes (`list_items` taking `visibility`), so the property rules bind
//   writes alone; a dispatch value binds every call, a read's too, as a
//   name that reads says nothing of what its dispatch does.
//   Not caught: a plain update that moves something across a boundary by
//   a property (`update_issue` taking `team_id`), or into a folder that is
//   shared, and a dispatch under a property not named for one (`kind`).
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
 * The parts of `neverParts` for permissions and sharing that an input's
 * property may hold, found anywhere in it as there (`permissions`,
 * `collaborators`, `revokeOthers`). Not `invit`: a meeting's `invitees`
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
 */
const neverParts: readonly string[] = [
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
  // Forwarding, mail rules and hooks
  "automaticrepl",
  "autorepl",
  "filter",
  "forward",
  "outofoffice",
  "redirect",
  "vacationrespon",
  "webhook",
  // Settings
  "config",
  "preference",
  "setting",
  // Payments
  "invoice",
  "purchas",
  "refund",
  "subscription",
  "transfer",
  "withdraw",
];

/**
 * What Grasp never does, as the start of a word: words too short to find
 * inside others (`acl` in `oracle`, `eras` in `cameras`) are matched
 * where a word starts, however it goes on, so `dropTable`, `getACLs`,
 * `shared`, `payee` and `sharelink` are refused (with `accessStarts`), but
 * for the few words in `otherWordStarts`.
 */
const neverStarts: readonly string[] = [
  "charge",
  "charging",
  "checkout",
  "clear",
  "drop",
  "empty",
  "eras",
  "hook",
  "paid",
  "pay",
  "reset",
  "rule",
  "uninstall",
  "unlink",
  "unset",
];

/**
 * The starts of words that name who may reach what, refused in a name as
 * `neverStarts` are (`sharelink`, `getACLs`). An input's property reads
 * them as whole words (`accessForms`).
 */
const accessStarts: readonly string[] = [
  "acl",
  "grant",
  "role",
  "share",
  "sharing",
];

/**
 * The words of `accessStarts` and `accessEnds` that, whole, make an
 * input's property set who may reach what (`acl`, `roles`, `shared`,
 * `sharing`, `grantees`). As the start of a longer word they name a thing
 * that is shared (`sharedMailbox`, `shared_drive_id`), not who may reach
 * it.
 */
const accessForms: ReadonlySet<string> = new Set([
  "acl",
  "acls",
  "grant",
  "granted",
  "grantee",
  "grantees",
  "grants",
  "role",
  "roles",
  "sharable",
  "share",
  "shareable",
  "shared",
  "shares",
  "sharing",
]);

/**
 * What may follow a word of `accessForms` in an input's property, besides
 * `accessTails`: `shared_flag`, `role_id`, `role_name`, `share_link`.
 * Followed by any other word, it names a kind of thing (`shared_drive`,
 * `shared_mailbox`).
 */
const formTails: ReadonlySet<string> = new Set([
  "flag",
  "flags",
  "id",
  "link",
  "links",
  "name",
]);

/**
 * What, after one of `neverStarts` or `accessStarts`, makes a word another one that names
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
 * Words, besides `grantingWords`, that as an input's property of a write
 * set who sees it (`private: true`, `visible_to`, `privacy_level`).
 */
const visibilityWords: ReadonlySet<string> = new Set([
  "privacy",
  "private",
  "visible",
]);

/**
 * The granting words that, as an input's property, name who someone is
 * rather than who may reach what: a repository's account where GitHub
 * names its repository (`owner`, `repo`). A record's owner by its id is a
 * person a change reaches (`namesOwner`).
 */
const ownerWords: ReadonlySet<string> = new Set(["owner", "owners"]);

/**
 * The words that may follow a granting or visibility word in an input's
 * property that sets who may reach what: its level or kind
 * (`access_level`, `privacy_type`), to whom (`visible_to`), or the people
 * it grants it to (`editor_ids`, `viewerEmails`). Followed by any other,
 * the word only describes what the property holds (`access_token`,
 * `public_key`, `public_url`, `admin_area_level_1`, an address's part,
 * `details_visible_flag`, whether a form shows a field).
 */
const accessTails: ReadonlySet<string> = new Set([
  "emails",
  "for",
  "groups",
  "ids",
  "level",
  "levels",
  "list",
  "members",
  "mode",
  "policy",
  "rights",
  "scope",
  "setting",
  "settings",
  "to",
  "type",
  "users",
  "with",
]);

/**
 * What Grasp never does, as the end of a word, alone or plural: the
 * `neverStarts` and `accessStarts` a word may be joined after
 * (`userRoles`, `mailrule`, `autopay`, `reshare`, `objectacl`, `githook`).
 */
const neverEnds: readonly string[] = ["charge", "hook", "pay", "rule"];

/**
 * The ends of words that name who may reach what, refused in a name as
 * `neverEnds` are, and setting it as an input's property (`userRoles`).
 */
const accessEnds: readonly string[] = ["acl", "grant", "role", "share"];

/**
 * Words for a boundary of who sees what: something moved across one
 * (`board_move_to_team`, a move taking `workspace_id`) is seen by others,
 * and a connection switched across one (`switch_workspace`) acts as
 * another account.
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

/** Name words that move something somewhere else. */
const movingWords: ReadonlySet<string> = new Set([
  "migrate",
  "move",
  "relocate",
]);

/**
 * Name words for signing a connection in or out, whole: a name with one
 * changes whose account the connection acts as, or ends it (`sign_out`).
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
 * Word pairs, the second right after the first, for signing in or out
 * (`sign_out`, `logIn`, `log_off`). Not `sign off`, which approves.
 */
const sessionPairs: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["log", new Set(["in", "off", "on", "out"])],
  ["sign", new Set(["in", "on", "out"])],
]);

/**
 * Name words that pick which account, workspace or person a connection
 * acts as, with a word for one of them (`switch_workspace`,
 * `select_team`, `use_account`, `switch_user`).
 */
const switchingWords: ReadonlySet<string> = new Set([
  "select",
  "switch",
  "use",
]);

/**
 * Words a connection is switched to, besides `boundaryWords`: whose
 * account it acts as.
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

/**
 * Input property words that say its value is what the call does: a
 * dispatch (`action`, `operation`, `http_method`, `command`). Its value
 * is read as a tool's name (`isNeverCall`).
 */
const dispatchWords: ReadonlySet<string> = new Set([
  "action",
  "actions",
  "cmd",
  "command",
  "commands",
  "method",
  "op",
  "operation",
  "operations",
  "ops",
  "verb",
]);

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
 * Whether `word` starts with one of `starts`, but for the words of
 * `otherWordStarts` (`shareholder`), or ends with one of `ends`, alone or
 * plural.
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
 * Whether a name of `words` signs its connection in or out, or switches
 * whose account, workspace or team it acts as (`sign_out`, `logIn`,
 * `switch_workspace`, `select_team`, `set_active_workspace`).
 */
const isSessionAct = (words: readonly string[]): boolean =>
  words.some(
    (word, index) =>
      sessionWords.has(word) ||
      sessionPairs.get(word)?.has(words[index + 1] ?? "") === true ||
      (currentWords.has(word) && boundaryWords.has(words[index + 1] ?? ""))
  ) ||
  (words.some((word) => switchingWords.has(word)) &&
    words.some((word) => boundaryWords.has(word) || identityWords.has(word)));

/** Whether a name of `words` moves something (`move_board`, `migrate`). */
const moves = (words: readonly string[]): boolean =>
  words.some((word) => movingWords.has(word));

/** Whether `words` name a boundary of who sees what (`team_id`). */
const namesBoundary = (words: readonly string[]): boolean =>
  words.some((word) => boundaryWords.has(word));

/**
 * Whether the tool `name` is one Grasp never runs, by its name alone. A
 * name outside plain ASCII can't be read (`dеlete` with a Cyrillic е), so
 * it is one. A move named across a boundary of who sees
 * (`board_move_to_team`) and a session act (`isSessionAct`) are too.
 */
export const isNeverTool = (name: string): boolean => {
  const joined = joinedOf(name);
  return (
    !plainName.test(name) ||
    neverParts.some((part) => joined.includes(part)) ||
    readingsOf(name).some(
      (words) =>
        words.some(
          (word) =>
            neverWords.has(word) ||
            startsOrEnds(
              word,
              [...neverStarts, ...accessStarts],
              [...neverEnds, ...accessEnds]
            )
        ) ||
        (words.some((word) => grantingWords.has(word)) &&
          words.slice(0, 2).some((word) => isOneOf(changeWords, word))) ||
        (moves(words) && namesBoundary(words)) ||
        isSessionAct(words)
    )
  );
};

/**
 * Whether an input's property `word` names who may reach what: one of
 * `accessForms`, or a word ending with one of `accessEnds` (`userroles`,
 * `objectacl`).
 */
const isAccessForm = (word: string): boolean =>
  accessForms.has(word) ||
  accessEnds.some((end) => word.endsWith(end) || word.endsWith(`${end}s`));

/**
 * Whether an input's `property`, of a write, sets who may reach what: its
 * words hold one of `accessParts`, or one of its words names it
 * (`isAccessForm`) last or before a tail (`acl`, `role_id`, `shared_flag`,
 * `userRoles`), or is a granting or visibility word, but an owner
 * (`ownerWords`), last or before one of `accessTails` (`workspace_access`, `access_level`,
 * `visible_to`, `is_public`, `private`, `editor_ids`). A name outside
 * plain ASCII can't be read, so it does.
 */
const setsAccess = (property: string): boolean => {
  const joined = joinedOf(property);
  return (
    !plainName.test(property) ||
    accessParts.some((part) => joined.includes(part)) ||
    readingsOf(property).some((words) =>
      words.some((word, index) => {
        const next = words[index + 1];
        return (
          (isAccessForm(word) &&
            (next === undefined ||
              accessTails.has(next) ||
              formTails.has(next))) ||
          (((grantingWords.has(word) && !ownerWords.has(word)) ||
            visibilityWords.has(word)) &&
            (next === undefined || accessTails.has(next)))
        );
      })
    )
  );
};

/**
 * Whether the tool `name`, taking input properties named `properties`,
 * does what Grasp never does by what it takes: as a write (not `reads`),
 * it sets who may reach something (`setsAccess`); or it moves something
 * to a target across a boundary of who sees (`board_move` taking
 * `workspace_id`). A read only filters by them (`list_items` taking
 * `visibility`).
 */
const takesNever = (
  name: string,
  properties: readonly string[],
  reads: boolean
): boolean =>
  (!reads && properties.some(setsAccess)) ||
  (readingsOf(name).some(moves) &&
    properties.some((property) => readingsOf(property).some(namesBoundary)));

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
 * Whether `value`, a dispatch's (`action`, `operation`, `method`), names
 * what Grasp never does, read as a tool's name is (`isNeverTool`): text,
 * or a list of it.
 */
const dispatchesNever = (value: Json): boolean =>
  typeof value === "string"
    ? isNeverTool(value)
    : isJsonArray(value) && value.some(dispatchesNever);

/**
 * Whether a call of the tool `name`, as a read (`reads`) or not, with
 * `input`, does what Grasp never does by what it passes: its own
 * top-level arguments, which its schema may not declare
 * (`additionalProperties`), set who may reach something or move it across
 * a boundary (`takesNever`); or a value under a dispatch's property, at
 * any depth (`action: "share"`, `operation: "set_permissions"`,
 * `method: "DELETE"`), names a never-act, a read's too. Keys deeper in
 * aren't read as properties: a map's keys there are values the caller
 * picks (a database's column named `Owner`). Walked with a stack of its
 * own: the input was checked for size where it came in.
 */
export const isNeverCall = (
  name: string,
  reads: boolean,
  input: Json
): boolean => {
  if (isRecord(input) && takesNever(name, Object.keys(input), reads)) {
    return true;
  }
  const pending: [Json, boolean][] = [[input, false]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [at, dispatch] = next;
    if (dispatch && dispatchesNever(at)) {
      return true;
    }
    if (isJsonArray(at)) {
      pending.push(...at.map((each): [Json, boolean] => [each, dispatch]));
    } else if (isRecord(at)) {
      for (const [key, each] of Object.entries(at)) {
        if (each !== undefined) {
          pending.push([
            each,
            dispatch || allWordsOf(key).some((word) => dispatchWords.has(word)),
          ]);
        }
      }
    }
  }
  return false;
};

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
      pending.push(...next);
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

/** The names of every property `schema` declares (`allProperties`). */
const propertyNamesOf = (schema: Json): string[] =>
  allProperties(schema).map(([property]) => property);

/**
 * What a schema's `$ref` names within `root`, the input's schema: a
 * JSON Pointer in the root's own document (`#/$defs/x`,
 * `#/properties/status`, RFC 6901, percent-decoded as a URI fragment), or
 * undefined for any other, an anchor (`#Flag`) included.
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
  }
  return at;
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
  // A read only filters by what it takes, on positive evidence alone.
  if (
    takesNever(
      name,
      propertyNamesOf(inputSchema),
      found.reads && !found.changes && !hintedChange
    )
  ) {
    return "never";
  }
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
