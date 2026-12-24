import type { Address } from "@grasp-os/runtime/connector/mail-addresses";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import { readAtMost } from "@grasp-os/shared/http";
import { inboundRecipientOf } from "@grasp-os/shared/inbound-mail";
import { inboundEmailMaxBytes as maxMessageBytes } from "@grasp-os/shared/workflows";
import type { Email } from "postal-mime";

import { domainOf } from "./authentication-results.ts";
import type { Authentication } from "./authentication-results.ts";
import type { ReadMail } from "./mail-reading.ts";
import { maxInputBytes } from "./runs.ts";

// What everything that receives mail on the organization's inbox does with a
// message, whoever it is for: a run or a trigger (inbound-email.ts), or a
// Soul (forwarded-email.ts). How it is read, what makes it one message,
// whether it may loop, and which From its DMARC verdict is of.

/** Longest name, address, file name or type a run's input keeps. */
export const maxFieldLength = 256;

/** An attachment's content, as bytes. */
export const bytesOf = (
  content: ArrayBuffer | Uint8Array | string
): Uint8Array =>
  typeof content === "string"
    ? new TextEncoder().encode(content)
    : new Uint8Array(content);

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
export const textOfHtml = (full: string): string => {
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
export const dmarcOfFrom = (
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

/** Why a message may loop, and so starts nothing (inbound-email.ts says how mail loops). */
export type LoopReason = "auto_submitted" | "own_inbox";

/**
 * Why `read`, sent to `to` by the envelope sender `from`, may be part of
 * a mail loop: it says it was sent automatically (an `Auto-Submitted`
 * header whose value isn't `no`), or it comes from the inbox it is sent
 * to, with any tag or none (its envelope sender or its one From mailbox),
 * which nothing sends from. None for mail a person sent, from the same
 * domain or another.
 */
export const loopOf = (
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
 * `attached`: a message attached to it stays one (`readMail`).
 */
export const readMessage = async (
  message: InboundMessage,
  attached = false
): Promise<ReadMessage | undefined> => {
  const raw = await readAtMost(message.raw, maxMessageBytes);
  if (raw === undefined) {
    message.setReject("The message is too large.");
    return undefined;
  }
  // Loaded at the first message, not as core starts (GRA-1349).
  const { readMail } = await import("./mail-reading.ts");
  const read = await readMail(raw, attached);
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
export const messageKeyOf = async (
  parsed: Email,
  id: string
): Promise<string> => {
  const { messageId } = parsed;
  return messageId !== undefined && messageId.includes("@")
    ? await sha256Hex(messageId)
    : id;
};
