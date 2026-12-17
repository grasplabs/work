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
//   a declared tool can't send a DELETE at all (manifest.ts). The one
//   exception is a read of payment records (`list_invoices`,
//   `isNeverTool`): it moves no money. It needs the same positive
//   evidence as any read, and more: no word in its name may be a verb for
//   acting on the record, its input names nobody it reaches, and no hint
//   or declaration says it changes anything. What falls short is refused.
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
 * What Grasp never does, as parts of words: a name holding one anywhere,
 * in any case and however its words are joined (`deletion`, `softDelete`,
 * `HTTPDelete`, `bulk_unshare`), is refused. Deleting; permissions and
 * sharing; forwarding, mail rules and hooks that send data out; settings;
 * payments. It errs towards refusing: a read named for one of them
 * (`list_mail_rules`) is refused too, and that costs less than a change
 * let through, but for a read of payment records (`isNeverTool`).
 * `access` and `owner` aren't one: they name reading as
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
  "collaborat",
  "invit",
  "permission",
  "revoc",
  "revok",
  "unshar",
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
 * `shared`, `payee` and `sharelink` are refused, but for the few words
 * in `otherWordStarts`.
 */
const neverStarts: readonly string[] = [
  "acl",
  "charge",
  "charging",
  "checkout",
  "clear",
  "drop",
  "empty",
  "eras",
  "grant",
  "hook",
  "paid",
  "pay",
  "reset",
  "role",
  "rule",
  "share",
  "sharing",
  "uninstall",
  "unlink",
  "unset",
];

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
const neverEnds: readonly string[] = [
  "acl",
  "charge",
  "grant",
  "hook",
  "pay",
  "role",
  "rule",
  "share",
];

/**
 * Words for a payment as a record, not for making one: a read named for
 * them (`list_invoices`) moves no money (`isNeverTool`). A word
 * that is also the verb for moving money is one only in its plural
 * (`list_refunds`, not `get_refund`), which no one names an act by.
 */
const recordWords: ReadonlySet<string> = new Set([
  "charges",
  "invoice",
  "invoices",
  "payable",
  "payables",
  "payment",
  "payments",
  "payout",
  "payouts",
  "purchases",
  "refunds",
  "subscription",
  "subscriptions",
  "transfers",
  "withdrawal",
  "withdrawals",
]);

/**
 * Words that say which record is meant only right before one of
 * `qualifiedWords` (`purchase_orders`, `paid_invoices`): elsewhere they
 * are what is done (`find_and_purchase`, `get_invoice_paid`).
 */
const qualifyingWords: ReadonlySet<string> = new Set(["paid", "purchase"]);

/** The records one of `qualifyingWords` may say more of. */
const qualifiedWords: ReadonlySet<string> = new Set([
  "bill",
  "bills",
  "invoice",
  "invoices",
  "order",
  "orders",
  "receipt",
  "receipts",
  "requisition",
  "requisitions",
]);

/**
 * Nouns that say which payment record or which part of one is meant where
 * a vendor runs its words together (`purchaseorderreceiptlines`), beside
 * those in `recordWords`, `qualifyingWords` and `qualifiedWords`.
 */
const recordPartWords: ReadonlySet<string> = new Set([
  "approval",
  "approvals",
  "line",
  "lines",
  "matching",
  "sales",
]);

/**
 * Words a verb is run together with beside a record's (`approveall`,
 * `sendnow`), which say how it is done.
 */
const joinedTails: ReadonlySet<string> = new Set(["all", "now"]);

/**
 * Verbs for acting on a payment record that `changeWords` leaves out, as
 * elsewhere they are nouns (`get_issue`, `list_run`) or make a tool one
 * the rules can't place, which is stricter than a change. Beside a payment
 * record one keeps a tool refused (`get_invoice_issue`).
 */
const recordVerbs: ReadonlySet<string> = new Set([
  "collect",
  "finalise",
  "finalize",
  "generate",
  "issue",
  "match",
  "process",
  "reconcile",
  "reimburse",
  "release",
  "remind",
  "remit",
  "run",
  "schedule",
  "settle",
  "sign",
]);

/**
 * Words that, right after `leave`, say it is the leave an employee takes
 * (`leave_balance`, `leave_requests`), not the verb (`leave_channel`).
 */
const leaveRecordWords: ReadonlySet<string> = new Set([
  "balance",
  "balances",
  "days",
  "entitlement",
  "entitlements",
  "record",
  "records",
  "requests",
  "type",
  "types",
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
 * The input properties a server may dispatch on, as `isDispatchKey` reads
 * a property's name: a harmless tool that does what its `action` names
 * (`manage({ action: "delete_user_permission" })`).
 */
const dispatchKeys: ReadonlySet<string> = new Set([
  "action",
  "command",
  "function",
  "method",
  "op",
  "operation",
  "tool",
  "verb",
]);

/**
 * Whether a server may dispatch on the input property `name`: one of
 * `dispatchKeys`, lowercase and without `_` or `-`.
 */
export const isDispatchKey = (name: string): boolean =>
  dispatchKeys.has(name.toLowerCase().replaceAll(/[_-]/gu, ""));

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
 * Whether the word at `index` of `words` is the leave an employee takes,
 * not the verb: before a word for what is kept of it (`leave_requests`),
 * before a verb that reads (`leave.list`), or after one, ending the phrase
 * (`list_leave`). Any other may leave something (`list_leave_channel`).
 */
const isLeaveRecord = (words: readonly string[], index: number): boolean => {
  const next = words[index + 1];
  return (
    words[index] === "leave" &&
    (next === undefined || phraseEnds.has(next)
      ? readVerbs.has(words[index - 1] ?? "")
      : readVerbs.has(next) || leaveRecordWords.has(next))
  );
};

/** Whether one of `words` changes something (`changeWords`). */
const changesBy = (words: readonly string[]): boolean =>
  words.some(
    (word, index) => isOneOf(changeWords, word) && !isLeaveRecord(words, index)
  );

/**
 * Whether a route's `path` changes something by its literal words. A whole
 * segment `leave` is the verb (`/channels/{c}/leave`), but for a tool
 * `onLeave`, named for the leave an employee takes: there it is the
 * collection (`/v1/leave`), unless it follows a parameter.
 */
const pathChanges = (path: string, onLeave: boolean): boolean =>
  path.split("/").some((segment, index, segments) => {
    const collection =
      onLeave &&
      segment.toLowerCase() === "leave" &&
      !parameterSegment.test(segments[index - 1] ?? "");
    return (
      !collection &&
      literalPieces(segment).some((piece) => readingsOf(piece).some(changesBy))
    );
  });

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

/** More letters than any word the rules know, after a prefix too. */
const longestWord = 20;

/**
 * The words `word` is wholly made of, run together, each one `isKnown`
 * (`purchaseorderlines` is `purchase`, `order`, `lines`), or undefined
 * where it isn't. Each place in it is read once, so a name's length bounds
 * the work, however many ways it splits.
 */
const splitInto = (
  word: string,
  isKnown: (part: string) => boolean
): readonly string[] | undefined => {
  // Where the last word of a split that ends at each place starts.
  const starts = new Map<number, number>();
  for (let end = 1; end <= word.length; end += 1) {
    for (
      let start = Math.max(0, end - longestWord);
      start < end && !starts.has(end);
      start += 1
    ) {
      if (
        (start === 0 || starts.has(start)) &&
        isKnown(word.slice(start, end))
      ) {
        starts.set(end, start);
      }
    }
  }
  const parts: string[] = [];
  let end = word.length;
  for (
    let start = starts.get(end);
    start !== undefined;
    start = starts.get(end)
  ) {
    parts.push(word.slice(start, end));
    end = start;
  }
  return end === 0 && parts.length > 0 ? parts.toReversed() : undefined;
};

/** Whether `word` is a noun a payment record's name is made of. */
const isRecordNoun = (word: string): boolean =>
  [recordWords, qualifyingWords, qualifiedWords, recordPartWords].some(
    (nouns) => nouns.has(word)
  );

/**
 * Whether `word` acts on a payment record: it changes something or
 * delivers, is a verb for what is done with one (`recordVerbs`), or a word
 * for saying, which may be its verb (`get_invoice_email`).
 */
const isActingWord = (word: string): boolean =>
  isOneOf(changeWords, word) ||
  delivers(word) ||
  isOneOf(recordVerbs, word) ||
  sayingWords.has(word);

/**
 * The words of `word` where it runs a verb that acts together with others
 * the rules know (`approvelines`, `markpaid`, `sendnow`), or none.
 */
const actingRun = (word: string): readonly string[] => {
  const parts =
    splitInto(word, isRecordNoun) === undefined
      ? splitInto(
          word,
          (part) =>
            isRecordNoun(part) ||
            isActingWord(part) ||
            readVerbs.has(part) ||
            joinedTails.has(part)
        )
      : undefined;
  return parts?.some(isActingWord) === true ? parts : [];
};

/** Whether `word` runs a verb together with a payment record. */
const runsActOnRecord = (word: string): boolean =>
  actingRun(word).some((part) => recordWords.has(part));

/**
 * Whether one of `text`'s words acts on a payment record, in either
 * reading: by itself (`isActingWord`), or run together with others
 * (`actingRun`).
 */
const actsOnRecord = (text: string): boolean =>
  allWordsOf(text).some(
    (word) => isActingWord(word) || actingRun(word).length > 0
  );

/**
 * Whether `name` holds a word for what Grasp never does, a read of it
 * included, or a verb run together with a payment record
 * (`approvepayment`). A name outside plain ASCII can't be read (`dеlete` with a
 * Cyrillic е), so it does.
 */
const namesNever = (name: string): boolean => {
  const joined = joinedOf(name);
  return (
    !plainName.test(name) ||
    neverParts.some((part) => joined.includes(part)) ||
    readingsOf(name).some(
      (words) =>
        words.some(
          (word) =>
            neverWords.has(word) ||
            neverStarts.some(
              (start) =>
                word.startsWith(start) &&
                !otherWordStarts.some((other) =>
                  word.slice(start.length).startsWith(other)
                )
            ) ||
            neverEnds.some(
              (end) => word.endsWith(end) || word.endsWith(`${end}s`)
            ) ||
            runsActOnRecord(word)
        ) ||
        (words.some((word) => grantingWords.has(word)) &&
          words.slice(0, 2).some((word) => isOneOf(changeWords, word)))
    )
  );
};

/**
 * Whether the word at `index` of `words` names a payment record by itself:
 * one of `recordWords`, or of `qualifyingWords` before what it qualifies.
 */
const isPlainRecordAt = (words: readonly string[], index: number): boolean => {
  const word = words[index] ?? "";
  return (
    recordWords.has(word) ||
    (qualifyingWords.has(word) && qualifiedWords.has(words[index + 1] ?? ""))
  );
};

/**
 * Whether the word at `index` of `words` names a payment record, by itself
 * or run together of nouns alone (`salesinvoices`, `purchaseorderlines`),
 * as it would with a separator between them. One that holds anything else
 * (`payinvoices`, `invoicesend`) names none, and nor does one whose
 * `purchase` or `paid` qualifies nothing (`purchaselines`).
 */
const isRecordAt = (words: readonly string[], index: number): boolean => {
  const parts = splitInto(words[index] ?? "", isRecordNoun) ?? [];
  return (
    isPlainRecordAt(words, index) ||
    (parts.some((_, at) => isPlainRecordAt(parts, at)) &&
      parts.every(
        (part, at) => !qualifyingWords.has(part) || isPlainRecordAt(parts, at)
      ))
  );
};

/**
 * `text` without the words that name a payment record, the rest as it was
 * written, so what is left is read as any name is (`readingsOf`).
 */
const withoutRecords = (text: string): string => {
  const words = wordsOf(text);
  const lowercase = text.toLowerCase();
  let rest = "";
  let from = 0;
  for (const [index, word] of words.entries()) {
    const at = lowercase.indexOf(word, from);
    const end = at + word.length;
    rest += text.slice(from, isRecordAt(words, index) ? at : end);
    from = end;
  }
  return rest + text.slice(from);
};

/**
 * Whether the dotted `name` reads a payment record or the leave an
 * employee takes, as a connector names its tools: its last part leads with
 * a verb that reads, and a part before it names the record
 * (`sales_invoices.list`, `purchase_orders.get`, `leave_requests.list`),
 * however many words say which. Only with the dot: in
 * `sales_invoices_list` the first word may be the verb.
 */
const readsRecordByPart = (name: string): boolean => {
  const dot = name.lastIndexOf(".");
  const family = wordsOf(name.slice(0, Math.max(dot, 0)));
  const action = wordsOf(name.slice(dot + 1));
  const words = [...family, ...action];
  return (
    readVerbs.has(action[0] ?? "") &&
    family.some(
      (_, index) => isRecordAt(family, index) || isLeaveRecord(words, index)
    )
  );
};

/**
 * Whether the tool `name` reads by its name: by its first words
 * (`readsByName`), or as a connector names a read of records
 * (`readsRecordByPart`), but for `invoice_list`, which may invoice a list
 * as `email_list` emails one.
 */
const nameReads = (name: string): boolean => {
  const words = wordsOf(name);
  return (
    words.join(" ") !== "invoice list" &&
    (readsByName(words) || readsRecordByPart(name))
  );
};

/**
 * Whether the tool `name` is one Grasp never runs: it names what Grasp
 * never does (`namesNever`), but for a payment record it only reads
 * (`list_invoices`, `purchase_orders.get`). Only a name that reads and
 * holds no word for acting on the record is such a read, and only while
 * nothing else says the tool changes something: `readOnly` is false where
 * its class, its declaration or its route's method does.
 */
export const isNeverTool = (name: string, readOnly = true): boolean =>
  namesNever(name) &&
  !(
    readOnly &&
    nameReads(name) &&
    !actsOnRecord(name) &&
    !namesNever(withoutRecords(name))
  );

/**
 * Whether a route's `path` names what Grasp never does
 * (`/messages/{id}/trash`), by the rules that refuse a tool's name. A path
 * has no verb that reads: for a tool that is `readOnly`, which sends only
 * GET and HEAD, it may name a payment record (`/customers/{c}/invoices`),
 * unless a word in it acts on the record (`/invoices/{id}/send`).
 */
export const isNeverPath = (path: string, readOnly: boolean): boolean => {
  const pieces = literalPieces(path);
  const never = pieces.filter(namesNever);
  return (
    never.length > 0 &&
    !(
      readOnly &&
      !pieces.some(actsOnRecord) &&
      !never.some((piece) => namesNever(withoutRecords(piece)))
    )
  );
};

/**
 * One plain name: printable ASCII but for whitespace, `/` and `\`, 1 to
 * 256 characters. Free text, a path or a URL is no name, and is left to
 * the tool.
 */
const oneName = /^[!-.0-[\]-~]{1,256}$/u;

/** Whether `value` is a JSON array (`Array.isArray` says only `any[]`). */
export const isJsonArray = (
  value: Json | undefined
): value is readonly Json[] => Array.isArray(value);

/**
 * The names a call's `input` dispatches to: the values of its top-level
 * dispatch properties (`dispatchKeys`), and the items of one that is a
 * list, that are one plain name (`oneName`), trimmed. Nothing else is
 * read: no other property, nothing nested and no schema, so its cost is
 * the input's top-level properties and their lists' items, within the size
 * a call's input may have. An input that isn't an object dispatches
 * nothing.
 */
const dispatchedNames = (input: Json): string[] =>
  isRecord(input)
    ? Object.entries(input)
        .filter(([name]) => isDispatchKey(name))
        .flatMap(([, value]): readonly (Json | undefined)[] =>
          isJsonArray(value) ? value : [value]
        )
        .flatMap((item) => (typeof item === "string" ? [item.trim()] : []))
        .filter((text) => oneName.test(text))
    : [];

/**
 * Whether a call of `tool` with `input` dispatches to what Grasp never
 * does: a name it dispatches to (`dispatchedNames`) is one `isNeverTool`
 * refuses as a tool's. Where the tool or one of those names is a payment
 * record's, which may only be read, so is any of them that acts on it
 * (`get_invoices({ action: "approve" })`, `run({ tool: "list_invoices",
 * action: "approve" })`). A dispatch the server reads from anywhere else
 * is not caught here.
 */
export const isNeverDispatch = (tool: string, input: Json): boolean => {
  const names = dispatchedNames(input);
  return (
    names.some((name) => isNeverTool(name)) ||
    ([tool, ...names].some(namesNever) && names.some(actsOnRecord))
  );
};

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
export const topProperties = (root: Json): Property[] => {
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
export const offeredValues = (schema: Json | undefined, root: Json): Json[] => {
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
 * release: an MCP server's or a URL connection's tool has no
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
  const onLeave = words.some((_, index) => isLeaveRecord(words, index));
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
    reads: nameReads(name),
    changes:
      readings.some(changesBy) ||
      pieces.some((piece) => pieceDelivers(piece)) ||
      routes.some(({ path }) => pathChanges(path, onLeave)),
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
  const found = findingsOf(name, inputSchema, []);
  const hintedChange =
    annotations.readOnlyHint === false || annotations.destructiveHint === true;
  const readOnly =
    found.reads && !found.changes && !found.recipients && !hintedChange;
  if (isNeverTool(name, readOnly)) {
    return "never";
  }
  // A change its name doesn't say, known from nothing or only from a hint,
  // is one the rules don't recognise: it may reach anyone.
  if (!found.changes && (!found.reads || hintedChange)) {
    return "reach-others";
  }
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
  if (isNeverTool(name, readOnly)) {
    return "Grasp never runs it";
  }
  if (routes.some(({ path }) => isNeverPath(path, readOnly))) {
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
