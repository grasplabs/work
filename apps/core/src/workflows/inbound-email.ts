import { stampHeader, stampPattern } from "@grasp-os/runtime/connector";
import type { Address } from "@grasp-os/runtime/connector/mail-addresses";
import { fileErrors } from "@grasp-os/shared/app-files";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { auditEventSchema } from "@grasp-os/shared/audit";
import { sha256Hex, sha256HexOfBytes, toHex } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import {
  inboundRecipientOf,
  taggedAddress,
} from "@grasp-os/shared/inbound-mail";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  runFileLimits,
  runFileNamed,
  runFileNameSchema,
  runFileTextTypes,
} from "@grasp-os/shared/run-files";
import type { RunFileType } from "@grasp-os/shared/run-files";
import {
  coreStartKeyPrefix,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import { inputMappingSchema } from "@grasp-os/shared/workflow-triggers";
import {
  inboundEmailMaxBytes as maxMessageBytes,
  inboundEmailMaxListed as maxListed,
} from "@grasp-os/shared/workflows";
import type { InboundEmail } from "@grasp-os/shared/workflows";
import { and, eq, isNull, not } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Attachment, Email } from "postal-mime";
import { z } from "zod";

import {
  auditedBatch,
  outboxedEventWhere,
  outboxedWhere,
  storedEvent,
  uuidFromHash,
} from "../audit-outbox.ts";
import { triggerResources } from "../db/core/schema.ts";
import { mailInbox } from "../mail.ts";
import {
  authenticationOf,
  domainOf,
  envelopeVouched,
} from "./authentication-results.ts";
import type { Authentication } from "./authentication-results.ts";
import { inputOf as mappedInput, startOnce } from "./connector-triggers.ts";
import type { Outcome, Taker } from "./connector-triggers.ts";
import { runEngine } from "./engine.ts";
import { stagedAttachmentKey } from "./kept-email.ts";
import type { ReadMail } from "./mail-reading.ts";
import { stampedMessageRun } from "./mail-stamps.ts";
import type { StampedRun } from "./mail-stamps.ts";
import { runFileTypeShown } from "./office-files.ts";
import { heldRunOf } from "./resource-authority.ts";
import type { CallingRun } from "./resource-authority.ts";
import { admitRunEvent, eventIdOf, notStartedYet } from "./run-events.ts";
import { isRunFileText } from "./run-files.ts";
import {
  inboxAt,
  ingressTypeOf,
  replyLocalPattern,
  replyPrefix,
} from "./run-inboxes.ts";
import type { RunInbox } from "./run-inboxes.ts";
import { jsonBytes, maxInputBytes } from "./runs.ts";
import type { StartFiles } from "./start-files.ts";

// Mail to independent workflows' email triggers (trigger-resources.ts).
// The organization receives mail at one inbox (`mailInbox`), and each
// message by the tag its envelope recipient adds to it
// (@grasp-os/shared/inbound-mail): each trigger receives at the inbox
// with a tag of its own, `t-` and 128 random bits, never its ID or its
// name, as `acme+t-<token>@joingrasp.email`.
// The tag is looked up first, exactly as stored, among live, enabled
// email triggers, so mail nobody receives is never read: it bounces (a
// permanent failure). Only then is the message read and parsed: one too large, or
// that doesn't parse, bounces.
//
// A run gets the message parsed (`InboundEmail`, mapped into its input as
// a connector trigger maps its event), bounded to fit a run's input: at
// most 100 each of To and Cc, names, subject and file names cut,
// attachments listed, and as much plain text as fits (a message with
// only HTML, its text). Its `id` is the SHA-256 of its bytes. Who it is
// from and to is read by RFC 5322's grammar alone (mail-reading.ts), and
// a To or Cc header the grammar doesn't read names nobody. Its `from` is
// the message's one From mailbox; for a message without one (no From,
// several, a group, one the grammar doesn't read), the envelope sender
// when Email Routing's SPF check passed it (`envelopeVouched`), else no
// one: an empty name and address. Never a sender nothing vouches for in
// place of the From, as Email Routing takes mail on DKIM alone, whatever
// envelope sender it names.
//
// Anyone can send mail, and its headers say what its sender wrote: the
// message is untrusted data for the run, its From address included.
//
// Mail loops. A run can send mail (through a connection), and mail can
// start a run: a workflow that mails its own trigger's address, or two
// that mail each other, or an auto-reply answering a run's mail, would
// start runs without end. So a message that says it was sent
// automatically (`Auto-Submitted` other than `no`, RFC 3834), or that
// comes from the inbox itself, with any tag or none (its From or its
// envelope sender), which nothing sends from, starts nothing: it is
// accepted and dropped, never bounced, as a bounce is mail that can loop
// too, and the refusal is audited (`workflow.email.refused`). The inbox
// is the recipient's, as the message is handed over, so it needs no
// setting of its own, and can't be set wrong. A message from anyone else
// at the inbox's domain still starts runs, as a colleague's does where an
// install's inbox is on its company's own domain: people forward mail to
// their workflows.
// Each message then takes the steps a connector event does
// (connector-triggers.ts, `startOnce`): its start, its refusals and its
// drops once each, by the message. Threat model, and how each is closed:
//
// - Forged delivery: mail reaches here only from Email Routing or the
//   router-signed raw-mail ingress (mail-ingress.ts), and only mail to
//   the organization's own inbox: the router sorts by the inbox, and
//   both check it again here.
// - Mail to a trigger that is disabled, deleted or doesn't exist bounces,
//   as mail nobody receives does, before it is read. Its ID names no
//   address: knowing it mails nothing. Nothing on this path logs its
//   address or its ID.
// - Mail loops: mail sent automatically or from the inbox itself
//   is dropped, audited, as above. A run's own mail joins its
//   lineage by the stamp its message carries (`stampHeader`,
//   `stampedMessageRun`), one level deeper (`causeOf`), until the
//   lineage's limits refuse it; a stamp of a run no longer kept is
//   refused, audited with the run, never started as a new root. A
//   recorded stamp counts for at most a few messages at the address
//   (`maxClaimsPerSource`). Besides, a
//   trigger starts and refuses at most `triggeredRunsPerHour` messages an
//   hour, loop drops included, so mail can't write the audit log without
//   end; past that the delivery fails for now, for its sender to try again
//   later, and one held back a day is dropped, audited once.
// - An oversized or malicious attachment: the message bounces past
//   `maxMessageBytes`, and nothing of it is kept as a message
//   (`stored: null`). An attachment reaches the run only as a file of its
//   own (GRA-1363), copied in as the start is admitted, as an App's file
//   a page hands its run is (start-files.ts): only where the
//   workflow's input takes a file and its trigger maps the attachment's
//   `file` there; only one a run file may be, its type shown by its bytes
//   (never the label its sender gave it), its name one a run file may
//   have, and not inline; at most `runFileLimits.startFiles` of a
//   message, within the run's and the workflow's limits. Anyone with
//   the address can fill the workflow's run-file room (5 GiB), at most
//   `triggeredRunsPerHour` messages of 10 MiB an hour; past it a message
//   with a file to copy is refused for good and audited
//   (`file.workflow_quota`), never retried unheard. Its
//   reference in the message, `attachment-<index>`, names an attachment
//   of that message alone, and becomes the run file's own ID; the run
//   reads it only through its workflow's own files binding, and it goes
//   with the run's details. Each copy is audited with the run
//   (`workflow.email.attachment.sent`), never its name. While it is
//   copied it waits in R2 (`stagedAttachmentKey`), deleted once the
//   start is decided, else with its day's kept mail.
// - A sender writing an internal address: From is untrusted data for the
//   run, as above; only the envelope sender makes mail a run's own, with
//   a stamp core recorded (mail-stamps.ts), and only when Email Routing's
//   SPF check passed exactly that address (`envelopeVouched`). A stamp
//   copied from a run's mail by a sender whose own domain signs its mail
//   (taken on DKIM alone), under the run's sender as its envelope sender,
//   is mail like any other, a root.
// - A forged envelope sender standing in for the From: a message whose
//   From the grammar refuses, signed by its sender's own domain (which
//   Email Routing takes on DKIM alone), naming another's address as its
//   envelope sender (`MAIL FROM:<ceo@bank.test>`), gives its run no
//   sender at all: the envelope sender stands in only when the SPF result
//   Email Routing's own ARC set reports is a pass of exactly that address
//   (`envelopeVouched`), never its HELO's, another address's or domain's,
//   a pass after the one it reports, or a results header the message
//   carries itself. A run with no sender whose workflow takes its sender
//   as an email address refuses to start, audited.
// - A trigger acting on authority it lost: each message is a start as any
//   trigger's (workflow-starts.ts), acting for its creator, read again as
//   it is admitted: the trigger live and enabled, its creator still with
//   a role, its own `start` grant active. A refusal for good is audited
//   (`workflow.email.refused`) and the message dropped, never bounced. A
//   version published as the message arrived fails it for now, to be
//   started on the new one.
// - The same message delivered twice: its start is keyed by the trigger
//   and the message (its Message-ID, or bytes), so it is one run.
//
// A reply to a run's mail, to the run's reply address (the inbox tagged
// `r-<token>`, run-inboxes.ts), starts nothing: it is an
// event for that run (`receiveReply`), admitted as an App page's is
// (run-events.ts, `admitRunEvent`). Its address is looked up before any
// trigger's or App's, and before the message is read. Threat model, and
// how each is closed:
//
// - A guessed or stale token: an address no inbox has (never minted, gone
//   with its run's details, or one core's key no longer derives) is
//   rejected at SMTP time, as an address nobody receives at, so no bounce
//   goes out later. Nothing logs or audits the token, only its run.
// - A builder taking a run's replies with an email trigger at one: no
//   trigger's tag has a reply's shape (email-addresses.ts), and reply
//   addresses are looked up first.
// - A forged sender: the From header is data. The event's source and its
//   sender (its share of the run's inbox, `inbox:<alias>`) are minted
//   from the inbox, never from the message, so outsiders fill only that
//   binding's share, never an App page's. What Email Routing found of
//   SPF, DKIM and DMARC goes with it (authentication-results.ts: only
//   its own ARC set, on top, is read), for the workflow to check; core
//   refuses no reply on it. Its DMARC verdict only when `from`, as the
//   run gets it, is the message's one From mailbox at the domain DMARC
//   judged (`dmarcOfFrom`, by RFC 5322's grammar, never a mended
//   reading), so a pass always means `from`'s domain is verified.
// - A reply the run can't take: one to a run that ended, through a
//   binding whose approval went, one its contract refuses, past its
//   inbox's limits, or one that may loop (`loopOf`) is accepted and
//   dropped, never bounced (a bounce can loop), and audited
//   (`workflow.email.reply.dropped`) once per run, inbox and reason a
//   day, so a flood of replies can't fill the audit log; every drop is
//   logged with the message's hash alone. One to a run whose start isn't confirmed
//   yet fails for now, for Email Routing to try again.
// - The same reply delivered twice: its key is the message's
//   (`messageKeyOf`), so it is one event, however its bytes differ.
//   Each reply a run takes is audited with its run and binding
//   (`workflow.email.reply.received`) once, by its event, however often
//   and on whatever day it is delivered again, bounded by the run's inbox
//   limits.
// - An oversized reply: it bounces past `maxMessageBytes`, as any mail;
//   its data is fitted to an event's (`fitted`), its attachments listed,
//   never kept.

/** Longest subject a run's input keeps, in characters. */
const maxSubjectLength = 1000;

/** Longest name, address, file name or type a run's input keeps. */
const maxFieldLength = 256;

const cut = (text: string, max = maxFieldLength): string => text.slice(0, max);

/** `address` as a run's input lists it: a name it has none of is empty. */
const mailboxIn = ({ name, address }: Address) => ({
  name: cut(name ?? ""),
  address: cut(address),
});

/** At most `maxListed` of `addresses`, as a run's input lists them. */
const mailboxes = (addresses: readonly Address[]) =>
  addresses.slice(0, maxListed).map(mailboxIn);

/** An attachment's content, as bytes. */
const bytesOf = (content: ArrayBuffer | Uint8Array | string): Uint8Array =>
  typeof content === "string"
    ? new TextEncoder().encode(content)
    : new Uint8Array(content);

/** The byte length of an attachment's content. */
const sizeOf = (content: ArrayBuffer | Uint8Array | string): number =>
  bytesOf(content).byteLength;

/** An attachment of a message a run file may be: what a start copies. */
interface AttachedFile {
  /** Its index among the message's attachments. */
  index: number;
  name: string;
  type: RunFileType;
  bytes: Uint8Array;
}

/** What an attachment's file is named in its message, before it is copied. */
const attachmentRef = (index: number): string => `attachment-${String(index)}`;

/** What an attachment with no name a run file may have is named. */
const unnamedAttachment = "attachment";

/** The attachment a run file may be, as one: its type by its bytes. */
const attachedFileOf = async (
  attachment: Attachment,
  index: number
): Promise<AttachedFile | undefined> => {
  if (attachment.disposition === "inline") {
    return undefined;
  }
  const bytes = bytesOf(attachment.content);
  const type = await runFileTypeShown(bytes, attachment.mimeType);
  if (
    type === undefined ||
    bytes.byteLength > runFileLimits.fileBytes ||
    (runFileTextTypes.has(type)
      ? !isRunFileText(bytes)
      : bytes.byteLength === 0)
  ) {
    return undefined;
  }
  const named = runFileNameSchema.safeParse(attachment.filename ?? "");
  return {
    index,
    type,
    bytes,
    name: runFileNamed(named.success ? named.data : unnamedAttachment, type),
  };
};

/**
 * The attachments of `parsed` its run may have as files (`attachedFileOf`):
 * the first `runFileLimits.startFiles` of those its input lists.
 */
const attachedFiles = async (parsed: Email): Promise<AttachedFile[]> => {
  const found: AttachedFile[] = [];
  for (const [index, attachment] of parsed.attachments
    .slice(0, maxListed)
    .entries()) {
    if (found.length >= runFileLimits.startFiles) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one at a time, few
    const file = await attachedFileOf(attachment, index);
    if (file !== undefined) {
      found.push(file);
    }
  }
  return found;
};

/**
 * How many bytes `input` is over a run's input, as UTF-8 JSON; 0 or less
 * fits.
 */
const overBy = (input: InboundEmail): number =>
  jsonBytes(input) - maxInputBytes;

/** Whether `code` is the first half of a character UTF-16 splits in two. */
const isHighSurrogate = (code: number): boolean =>
  code >= 0xd8_00 && code <= 0xdb_ff;

/**
 * The first `length` code units of `text`, less the first half of a
 * character split at the end, so no half is left on its own: JSON would
 * escape it, and it isn't text.
 */
const cutWhole = (text: string, length: number): string => {
  const head = text.slice(0, Math.max(0, length));
  return isHighSurrogate(head.codePointAt(head.length - 1) ?? 0)
    ? head.slice(0, -1)
    : head;
};

/**
 * The longest start of `input`'s text, cut on a character's edge, with
 * which it fits a run's input; none if not even no text does. Found by
 * halving: a longer start never takes fewer bytes, and how many bytes a
 * character takes as JSON (one to six) can't be told from its length.
 */
const fittingText = (input: InboundEmail): string => {
  let fits = 0;
  let over = input.text.length;
  while (fits < over) {
    const length = Math.ceil((fits + over) / 2);
    if (overBy({ ...input, text: cutWhole(input.text, length) }) <= 0) {
      fits = length;
    } else {
      over = length - 1;
    }
  }
  return cutWhole(input.text, fits);
};

/**
 * `input` made to fit a run's input (or an event's data, which is as
 * large), whatever else it carries: its text cut first, to the longest
 * start that fits (`fittingText`), then, should the rest still not fit,
 * Cc, To and attachments dropped from the end, in that order.
 */
const fitted = <T extends InboundEmail>(input: T): T => {
  if (overBy(input) <= 0) {
    return input;
  }
  const text = fittingText(input);
  const cutText = {
    ...input,
    text,
    truncated: text.length < input.text.length,
  };
  const lists = ["cc", "to", "attachments"] as const;
  const fitting = { ...cutText, cc: [...cutText.cc], to: [...cutText.to] };
  const attachments = [...cutText.attachments];
  const current = (): T => ({ ...fitting, attachments });
  for (const list of lists) {
    const items = list === "attachments" ? attachments : fitting[list];
    while (overBy(current()) > 0 && items.length > 0) {
      items.pop();
    }
  }
  if (overBy(current()) > 0) {
    throw new Error("A message's input doesn't fit with nothing left to cut");
  }
  return current();
};

/**
 * The most of a message's HTML read for its text, in characters: more
 * than a run's input could hold of what's left once the tags are gone, as
 * each character takes at least a byte.
 */
const maxHtmlLength = 4 * maxInputBytes;

/** Tags whose content isn't text. */
const skippedTags = new Set(["script", "style"]);

/** Tags whose end ends a line of text (`<br>` at its start). */
const lineEndTags = new Set(["p", "div", "li", "tr", "h1", "h2", "h3", "h4"]);

const tagStart = /^(?:[!?]|\/?[a-z])/u;
const tagName = /^\/?(?<name>[a-z][a-z0-9]*)/u;
const entities = /&(?<name>amp|lt|gt|quot|#39|nbsp);/gu;
const entityText: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: " ",
};

/**
 * The plain text of a message that has only HTML, of at most
 * `maxHtmlLength` of it: its tags dropped (a line end where a paragraph,
 * line or item ends), scripts and styles with their content, and the
 * common entities decoded. A `<` that starts no tag is text, and so is
 * the rest after a tag that never closes; only a script or style that
 * never ends ends the text. One pass, each character looked at a bounded
 * number of times, whatever the HTML.
 */
const textOfHtml = (full: string): string => {
  const html = full.slice(0, maxHtmlLength);
  const lower = html.toLowerCase();
  const parts: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      parts.push(html.slice(at));
      break;
    }
    parts.push(html.slice(at, open));
    // A tag starts with a name (`<p`, `</p`), or is a comment or
    // declaration (`<!`, `<?`); any other `<`, as in `5 < 10`, is text.
    const head = lower.slice(open + 1, open + 16);
    if (!tagStart.test(head)) {
      parts.push("<");
      at = open + 1;
      continue;
    }
    const name = tagName.exec(head)?.groups?.name ?? "";
    const close = html.indexOf(">", open);
    if (close === -1) {
      // No `>` in the rest: no tag in it either. It's text, but for a
      // script or style that never starts its content.
      if (!skippedTags.has(name)) {
        parts.push(html.slice(open));
      }
      break;
    }
    const ending = lower[open + 1] === "/";
    at = close + 1;
    if (!ending && skippedTags.has(name)) {
      const end = lower.indexOf(`</${name}`, at);
      const endClose = end === -1 ? -1 : html.indexOf(">", end);
      if (endClose === -1) {
        break;
      }
      at = endClose + 1;
    } else if (ending ? lineEndTags.has(name) : name === "br") {
      parts.push("\n");
    }
  }
  return parts
    .join("")
    .replaceAll(entities, (_, name: string) => entityText[name] ?? "")
    .trim();
};

/**
 * `authentication`, its DMARC verdict kept only when the run's `from` is
 * the message's one From mailbox (`ReadMail`'s `from`, by RFC 5322's
 * grammar, never a mended reading), whole, with one `@`, at the domain
 * DMARC judged, both read as A-labels by one rule (`domainOf`), so a
 * lookalike form never stands in for the domain. Otherwise which From
 * Email Routing judged, or which domain `from` names, the run can't tell,
 * and DMARC itself names no one domain for it (RFC 7489 6.6.1): several
 * From headers or mailboxes, a group, none the grammar reads (the run then
 * gets the envelope sender, or no one), an address cut to fit, a domain
 * the rule reads as none, another domain. One `@`, though a
 * quoted local part may hold one (`"boss@bank.test"@evil.test`): a run
 * reading `from` up to its first `@` would take the wrong domain.
 */
const dmarcOfFrom = (
  from: Address | null,
  authentication: Authentication
): Authentication => {
  const address = from?.address ?? "";
  const domain = domainOf(address);
  const ofFrom =
    address.length <= maxFieldLength &&
    address.indexOf("@") === address.lastIndexOf("@") &&
    domain !== null &&
    domain === authentication.dmarc?.domain;
  return ofFrom ? authentication : { ...authentication, dmarc: null };
};

/** The sender of a message with no From mailbox and no envelope sender vouched for. */
const noSender: Address = { name: null, address: "" };

/**
 * A message read as its run's input, before it is made to fit
 * (`fitted`): from its one From mailbox, else from its envelope sender
 * `envelopeFrom` when Email Routing's SPF check passed it, else from no
 * one (see above); each attachment of `files` with its reference
 * (`attachmentRef`).
 */
const messageOf = (
  id: string,
  stored: string | null,
  envelopeFrom: string,
  { parsed, from, to, cc }: ReadMail,
  files: readonly AttachedFile[] = []
): InboundEmail => {
  const referenced = new Set(files.map(({ index }) => index));
  const date = parsed.date === undefined ? null : new Date(parsed.date);
  return {
    id,
    stored,
    from: mailboxIn(
      from ??
        (envelopeVouched(parsed.headers, envelopeFrom)
          ? { name: null, address: envelopeFrom }
          : noSender)
    ),
    to: mailboxes(to),
    cc: mailboxes(cc),
    subject: cut(parsed.subject ?? "", maxSubjectLength),
    date:
      date === null || Number.isNaN(date.getTime()) ? null : date.toISOString(),
    text: parsed.text ?? textOfHtml(parsed.html ?? ""),
    truncated: false,
    attachments: parsed.attachments
      .slice(0, maxListed)
      .map(({ filename, mimeType, content }, index) => ({
        filename: filename === null ? null : cut(filename),
        mimeType: cut(mimeType),
        size: sizeOf(content),
        ...(referenced.has(index)
          ? { file: { id: attachmentRef(index) } }
          : {}),
      })),
  };
};

/** A parsed message as its run's input (`messageOf`), made to fit. */
const inputOf = (...message: Parameters<typeof messageOf>): InboundEmail =>
  fitted(messageOf(...message));

/** Why a message may loop, and so starts nothing (see above). */
type LoopReason = "auto_submitted" | "own_inbox";

/**
 * Why `read`, sent to `to` by the envelope sender `from`, may be part of
 * a mail loop: it says it was sent automatically (an `Auto-Submitted`
 * header whose value isn't `no`), or it comes from the inbox it is sent
 * to, with any tag or none (its envelope sender or its one From mailbox),
 * which nothing sends from. None for mail a person sent, from the same
 * domain or another.
 */
const loopOf = (
  to: string,
  from: string,
  { parsed, from: fromHeader }: ReadMail
): LoopReason | undefined => {
  const submitted = parsed.headers.find(
    ({ key }) => key.toLowerCase() === "auto-submitted"
  );
  const kind = submitted?.value.split(";", 1)[0]?.trim().toLowerCase();
  if (kind !== undefined && kind !== "no") {
    return "auto_submitted";
  }
  const own = inboundRecipientOf(to)?.inbox;
  const senders = [from, fromHeader?.address];
  return own !== undefined &&
    senders.some(
      (sender) =>
        sender !== undefined && inboundRecipientOf(sender)?.inbox === own
    )
    ? "own_inbox"
    : undefined;
};

/**
 * A message as core takes it: from Email Routing's `email` handler, or
 * from the raw-mail ingress (src/mail-ingress.ts), which answers what this
 * rejects it with.
 */
export type InboundMessage = Pick<
  ForwardableEmailMessage,
  "from" | "to" | "raw" | "setReject"
>;

/** A message read and parsed, once someone receives it. */
interface ReadMessage {
  raw: Uint8Array;
  read: ReadMail;
  /** The SHA-256 of its bytes. */
  id: string;
}

/**
 * `message` read and parsed; none, rejected, when too large or unreadable.
 */
const readMessage = async (
  message: InboundMessage
): Promise<ReadMessage | undefined> => {
  const raw = await readAtMost(message.raw, maxMessageBytes);
  if (raw === undefined) {
    message.setReject("The message is too large.");
    return undefined;
  }
  // Loaded at the first message, not as core starts (GRA-1349).
  const { readMail } = await import("./mail-reading.ts");
  const read = await readMail(raw);
  if (read === undefined) {
    message.setReject("The message can't be read.");
    return undefined;
  }
  const id = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)));
  return { raw, read, id };
};

/**
 * What makes `parsed` (of bytes hashing to `id`) one message: the SHA-256
 * of its Message-ID, or `id` when it has none that names one message:
 * `<>` or `x` would make every message that carries it the same one.
 */
const messageKeyOf = async (parsed: Email, id: string): Promise<string> => {
  const { messageId } = parsed;
  return messageId !== undefined && messageId.includes("@")
    ? await sha256Hex(messageId)
    : id;
};

/** The stamp `parsed` carries (`stampHeader`), if it carries one. */
const stampOf = (parsed: Email): string | undefined => {
  const name = stampHeader.toLowerCase();
  return parsed.headers
    .filter(({ key }) => key.toLowerCase() === name)
    .map(({ value }) => value.trim())
    .find((value) => stampPattern.test(value));
};

/** The live, enabled email trigger at `address`, if there is one. */
const emailTakerAt = async (
  env: Env,
  address: string
): Promise<Taker | undefined> =>
  await drizzle(env.DB)
    .select({
      id: triggerResources.id,
      principal: triggerResources.principalBinding,
      workflowId: triggerResources.workflowResourceId,
      inputMapping: triggerResources.inputMapping,
    })
    .from(triggerResources)
    .where(
      and(
        eq(triggerResources.emailAddress, address),
        eq(triggerResources.kind, "email"),
        eq(triggerResources.enabled, true),
        isNull(triggerResources.deletedAt)
      )
    )
    .get();

/**
 * The attachments `files` of message `id` that `taker`'s start may hand
 * its run, each read only by its reference in this message; and what
 * deletes what waited in R2 for the copy, once the start is decided.
 */
const messageFiles = (
  env: Env,
  taker: Taker,
  id: string,
  files: readonly AttachedFile[]
): { files: StartFiles; done: () => Promise<void> } => {
  const byRef = new Map(files.map((file) => [attachmentRef(file.index), file]));
  const staged = new Map<string, string>();
  return {
    files: {
      read: async (fileId) => {
        const file = byRef.get(fileId);
        if (file === undefined) {
          throw fileErrors.create("file.not_found");
        }
        const sha256 = await sha256HexOfBytes(file.bytes);
        let key = staged.get(fileId);
        if (key === undefined) {
          key = stagedAttachmentKey(taker.id, id, file.index);
          await env.FILES.put(key, file.bytes, { sha256 });
          staged.set(fileId, key);
        }
        return {
          id: fileId,
          name: file.name,
          type: file.type,
          size: file.bytes.byteLength,
          chunks: [{ key, sha256 }],
        };
      },
      // A statement of the admitting batch, never run on its own: the
      // copy and its run, never the attachment's name.
      sent: (file, runId, workflowId, admitted) =>
        outboxedWhere(
          drizzle(env.DB),
          {
            actor: { type: "system" },
            action: "workflow.email.attachment.sent",
            target: { type: "trigger", id: taker.id },
            detail: {
              message: id,
              attachment: file.id,
              workflow: workflowId,
              run: runId,
              type: file.type,
              size: file.size,
            },
          },
          admitted
        ),
    },
    done: async () => {
      if (staged.size === 0) {
        return;
      }
      try {
        await env.FILES.delete([...staged.values()]);
      } catch (error) {
        // Its start is decided either way: what R2 kept goes with its
        // day's kept mail.
        log.warn("workflow.email_staged_left", {
          message: id,
          ...errorFields(error),
        });
      }
    },
  };
};

/**
 * Takes a message to `taker`, the email trigger at `address` (the
 * organization's inbox with the trigger's tag, in lower case): starts its
 * run, the message mapped into its
 * input, acting for its creator; bounces it, drops it (audited), or fails
 * it for now, as the threat model above says. Logs the message's hash
 * alone: never the address or the trigger.
 */
const receiveForTrigger = async (
  message: InboundMessage,
  env: Env,
  address: string,
  taker: Taker
): Promise<void> => {
  const received = await readMessage(message);
  if (received === undefined) {
    return;
  }
  const { read, id } = received;
  const { parsed } = read;
  const messageKey = await messageKeyOf(parsed, id);
  // Mail that may loop is refused for good, as a start refused is.
  const loop = loopOf(message.to, message.from, read);
  // A run's own mail: a run's stamp, only to this address from one of the
  // run's senders, as Email Routing's SPF check passed it. Mail refused as
  // a loop claims no place of a stamp.
  const stamped: StampedRun | undefined =
    loop === undefined
      ? await stampedMessageRun(env, {
          stamp: stampOf(parsed),
          address,
          envelopeFrom: message.from,
          headers: parsed.headers,
          messageKey,
        })
      : undefined;
  const same =
    stamped === undefined
      ? messageKey
      : await sha256Hex(`stamp:${stamped.runId}:${messageKey}`);
  const mapping = inputMappingSchema.parse(
    JSON.parse(taker.inputMapping ?? "{}")
  );
  const attached = await attachedFiles(parsed);
  const handed = messageFiles(env, taker, id, attached);
  let outcome: Outcome;
  try {
    outcome = await startOnce(env, taker, {
      same,
      key: `${coreStartKeyPrefix}email:${taker.id}:${same}`,
      admission: `email:${same}:${taker.id}`,
      input: mappedInput(
        mapping,
        inputOf(id, null, message.from, read, attached)
      ),
      files: handed.files,
      stamped,
      noted: { message: id },
      audited: {
        refused: "workflow.email.refused",
        dropped: "workflow.email.dropped",
        detail: { message: id },
      },
      logged: { type: "email", message: id },
      ...(loop === undefined ? {} : { refusedAs: loop }),
    });
  } finally {
    await handed.done();
  }
  if (outcome === "unavailable") {
    // Disabled or deleted as it arrived: no such address. (A version
    // published as it arrived, it is tried again, on that one: `retry`.)
    message.setReject("No such address.");
    return;
  }
  if (outcome === "retry") {
    throw new Error(`Message ${id} didn't start its trigger's run yet`);
  }
};

/**
 * Audits `action` about a reply to `inbox`'s run, with `detail`, at `at`,
 * once: the event's ID is derived from all it holds, so the same event
 * however often, which the outbox and the log each keep once (as
 * `auditDownload` in app-file-route.ts).
 */
const auditReplyOnce = async (
  env: Env,
  inbox: RunInbox,
  action: string,
  detail: Readonly<Record<string, string>>,
  at: Date
): Promise<void> => {
  const held = {
    workflow: inbox.workflowId,
    binding: inbox.binding,
    ...detail,
  };
  const event = auditEventSchema.parse({
    id: uuidFromHash(
      await sha256Hex(`${action}:${inbox.runId}:${canonicalJson(held)}`)
    ),
    at: at.toISOString(),
    source: "core",
    actor: { type: "system" },
    action,
    target: { type: "workflow_run", id: inbox.runId },
    detail: held,
  });
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    outboxedEventWhere(db, event, not(storedEvent(event.id))),
  ]);
};

/** Why a reply to a run's inbox is dropped (`receiveReply`). */
type ReplyDrop =
  | LoopReason
  | "run_ended"
  | "event_denied"
  | "event_invalid"
  | "event_refused";

/** The drop a refusal of `admitRunEvent` is, by its code. */
const replyDrops: Readonly<Record<string, ReplyDrop>> = {
  "workflow.run_ended": "run_ended",
  // A run whose row is gone took its inbox with it: never reached here
  // but in a race with retention, as an ended run's.
  "workflow.run_unavailable": "run_ended",
  "workflow.event_denied": "event_denied",
  "workflow.event_invalid": "event_invalid",
  "workflow.event_refused": "event_refused",
};

const refusalReasonSchema = z.object({
  details: z.object({ reason: z.string() }),
});

/**
 * Records that a reply to `inbox`'s run (the message hashing to
 * `message`) was dropped, and why: audited once per run, inbox and reason
 * a day (the event's ID is derived from them, and it holds nothing else,
 * so the same event however often that day), and logged each time with
 * the message's hash alone. A reply's sender can drop as many as they
 * like; the audit log takes at most one of each a day.
 */
const replyDropped = async (
  env: Env,
  inbox: RunInbox,
  reason: ReplyDrop,
  message: string
): Promise<void> => {
  log.warn("workflow.email_reply_dropped", {
    run: inbox.runId,
    reason,
    message,
  });
  // Its day is part of it, and its time that day: one a day.
  const day = new Date().toISOString().slice(0, 10);
  await auditReplyOnce(
    env,
    inbox,
    "workflow.email.reply.dropped",
    { reason, day },
    new Date(`${day}T00:00:00.000Z`)
  );
};

/**
 * Records that `inbox`'s run has the reply that is its event `eventId`,
 * once however often it is delivered, on whatever day: the audit event's
 * ID is derived from the run's event's, and its time is when the run's
 * inbox accepted it, so a delivery tried again after the run took it,
 * its audit lost, records it then, and otherwise the same event again.
 * Its time is now only for a run whose inbox is gone already.
 */
const replyReceived = async (
  env: Env,
  inbox: RunInbox,
  eventId: string
): Promise<void> => {
  // A reply's key is its event's ID (`admitRunEvent`).
  const taken = await runEngine(env).eventOf(inbox.runId, eventId);
  await auditReplyOnce(
    env,
    inbox,
    "workflow.email.reply.received",
    { event: eventId },
    new Date(taken?.acceptedAt ?? Date.now())
  );
};

/**
 * Takes a reply to a run's mail, sent to its inbox's address
 * (tagged `r-<token>`, run-inboxes.ts): admits it to the run as its
 * binding's contract's email type, its data the message as an email
 * trigger's run gets it with what SPF, DKIM and DMARC found
 * (`emailReplyData`), keyed by the message (`messageKeyOf`), so a
 * redelivery is the same event. A token no inbox has is rejected, as mail
 * to an address nobody receives at, before the message is read. A reply
 * the run can't take (it ended, its binding's approval went, its inbox is
 * full, or it may loop) is accepted and dropped, audited
 * (`replyDropped`), never bounced; one to a run whose start isn't
 * confirmed yet fails for now, for Email Routing to try again.
 */
const receiveReply = async (
  message: InboundMessage,
  env: Env,
  token: string
): Promise<void> => {
  const inbox = await inboxAt(env, token);
  if (inbox === undefined) {
    message.setReject("No such address.");
    return;
  }
  const received = await readMessage(message);
  if (received === undefined) {
    return;
  }
  const { read, id } = received;
  const { parsed } = read;
  const loop = loopOf(message.to, message.from, read);
  if (loop !== undefined) {
    await replyDropped(env, inbox, loop, id);
    return;
  }
  // The run's frozen bindings, ended or not: a reply its run took before
  // it ended, delivered again, is still the event it took
  // (`admitRunEvent`), never dropped as if it were lost.
  let run: CallingRun | undefined;
  try {
    run = await heldRunOf(env, inbox.runId);
  } catch (error) {
    // A run an earlier release started (resource-authority.ts
    // `frozenBindingsOf`): no reply reaches it again, as one that ended.
    if (versionErrors.codeOf(error) !== "version.outdated") {
      throw error;
    }
  }
  if (run === undefined) {
    await replyDropped(env, inbox, "run_ended", id);
    return;
  }
  const binding = run.bindings.get(inbox.binding);
  const ingress =
    binding?.kind === "event" ? await ingressTypeOf(env, binding) : undefined;
  if (ingress?.ingress !== "email") {
    await replyDropped(env, inbox, "event_invalid", id);
    return;
  }
  const input = messageOf(id, null, message.from, read);
  const delivery = {
    workflowId: inbox.workflowId,
    runId: inbox.runId,
    binding: inbox.binding,
    type: ingress.type,
    data: fitted({
      ...input,
      authentication: dmarcOfFrom(
        read.from,
        authenticationOf(parsed.headers, read.from?.address)
      ),
    }),
    key: await messageKeyOf(parsed, id),
    // Minted from the inbox, never from the message: its From is data.
    source: `urn:grasp:run:${inbox.runId}:inbox:${inbox.binding}:email`,
    sender: `inbox:${inbox.binding}`,
  };
  let admitted: { id: string };
  try {
    admitted = await admitRunEvent(env, delivery);
  } catch (error) {
    const code = workflowResourceErrors.codeOf(error);
    if (code === "workflow.event_conflict") {
      // The same message (its Message-ID) delivered again with other
      // bytes, or what other servers found of it: the run has it already,
      // as the event its key names.
      log.warn("workflow.email_reply_redelivered", {
        run: inbox.runId,
        message: id,
      });
      await replyReceived(env, inbox, await eventIdOf(delivery));
      return;
    }
    if (
      code === "workflow.event_refused" &&
      refusalReasonSchema.safeParse(error).data?.details.reason ===
        notStartedYet
    ) {
      throw new Error(`Message ${id} reached a run that hasn't started yet`, {
        cause: error,
      });
    }
    const drop = code === undefined ? undefined : replyDrops[code];
    if (drop === undefined) {
      throw error;
    }
    await replyDropped(env, inbox, drop, id);
    return;
  }
  await replyReceived(env, inbox, admitted.id);
};

/**
 * Takes a message delivered to the organization's inbox (`mailInbox`) by
 * the tag its recipient carries (@grasp-os/shared/inbound-mail): a reply
 * to a run's mail to the run (`receiveReply`); anything else to the email
 * trigger the tag names (`receiveForTrigger`). It bounces when it isn't
 * for the inbox, carries no tag, or nothing receives mail at its tag. A
 * message that may loop (`loopOf`) is dropped, and its refusal audited.
 */
export const receiveEmail = async (
  message: InboundMessage,
  env: Env
): Promise<void> => {
  // Single-domain Teammate managed email (`<handle>.<org>-<4digits>@graspmail.com`)
  // is routed first so autonomous Teammates receive replies without touching
  // workflow trigger addresses.
  const { receiveTeammateEmail } = await import("../teammates/inbound-mail.ts");
  const teammate = await receiveTeammateEmail(message, env);
  if (teammate.handled) {
    return;
  }
  // Who receives it first: mail nobody receives is never read.
  const recipient = inboundRecipientOf(message.to);
  const inbox = mailInbox(env);
  const tag =
    inbox !== undefined && recipient?.inbox === inbox ? recipient.tag : null;
  // A run's reply address first: no trigger's tag has its shape
  // (email-addresses.ts).
  if (tag !== null && replyLocalPattern.test(tag)) {
    await receiveReply(message, env, tag.slice(replyPrefix.length));
    return;
  }
  const taker = tag === null ? undefined : await emailTakerAt(env, tag);
  if (inbox !== undefined && tag !== null && taker !== undefined) {
    await receiveForTrigger(message, env, taggedAddress(inbox, tag), taker);
    return;
  }
  message.setReject("No such address.");
};
