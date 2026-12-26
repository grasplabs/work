import { isRecord } from "@grasp-os/shared/json";
import type { SyncAbout, SyncContent } from "@grasp-os/shared/sync";
import {
  syncFactVersion,
  syncItemLimits,
  syncResponses,
} from "@grasp-os/shared/sync-limits";

import type { AnySchema } from "../common/value-schema.ts";
import { v } from "../common/values.ts";
import { maxEventDataBytes, utf8Bytes } from "./protocol.ts";

// A Brain item's record (GRA-2452) describes the item and who may read it.
// The Brain asks for content by ID (event.ts), and a page names deleted
// IDs separately. Only the release's connectors carry these records
// (manifest.ts): who may read an item is the connector's word, so no
// connector made from a URL, or written by a client, ever says it.
//
// The ways it can go wrong, which the tests start from:
//
// - A reader the connector makes up: a shape that isn't one of the four,
//   a field more, an ID past its bound. It is dropped alone, so an item
//   has fewer readers, never more: never the whole item, whose last
//   version the reader would then keep, with readers since taken away.
// - A list of readers that can't be read whole (not a list, or too large
//   for a record): `null`, which says the source's list couldn't be read,
//   never a guess.
// - Who changed it, or what it is part of, that doesn't fit: `null`.
// - A title past its bound: cut, on a character's boundary.
// - An ID, a version, a kind or a time that doesn't fit: the item can't be
//   told apart from another version of it, so it is left out, its ID named
//   as left out where it can be read (event.ts `pageOf`).

/** An account's, a group's or a domain's ID, as a reader names one. */
const readerId = v.string().min(1).max(syncItemLimits.idLength);

/**
 * Who may open an item, as the source lists it: one account (by its
 * verified address or its subject, as the connector's sign-in says:
 * `ownReader`), a group, everyone in an organisation or domain, as the
 * source would show it to them in its own search, or whoever has a link,
 * which counts for nobody. The connection's provider and tenant say whose.
 */
export const brainItemReader = v.union(
  v.object({ kind: v.literal("account"), id: readerId }),
  v.object({ kind: v.literal("group"), id: readerId }),
  v.object({ kind: v.literal("tenant"), id: readerId }),
  v.object({ kind: v.literal("link") })
);

/** An item's version, as a record names it and its content may. */
const versionSchema = v.string().min(1).max(syncItemLimits.versionLength);

/** An item's ID, as a sync's page names a record by it. */
const itemId = v.string().min(1).max(syncItemLimits.idLength);

/**
 * One item of the Brain's, as a sync of Brain items reads it
 * (`sync({ record: brainItem })`): a strict object, at most a record's
 * 16 KiB as JSON.
 */
export const brainItem = v.object({
  /** The vendor's stable ID of it in its source. */
  id: itemId,
  kind: v.enum(["mail", "file", "event"]),
  /** The vendor's version of it: each version is kept by it. */
  version: versionSchema,
  /** When it last changed, as the vendor says: RFC 3339, with its offset. */
  changedAt: v.string().datetime(),
  title: v.string().max(syncItemLimits.titleLength),
  /** Null when the source's list couldn't be read whole: never guessed. */
  readers: v.array(brainItemReader).nullable(),
  /** The account ID of who changed it last, if the vendor says. */
  changedBy: readerId.nullable(),
  /** For an attachment: the ID of the item it belongs to. */
  partOf: itemId.nullable(),
});

/** Whether `value` is one `schema` takes as it is. */
const fits = (schema: AnySchema, value: unknown): boolean => {
  const checked = schema["~standard"].validate(value);
  return !(checked instanceof Promise) && checked.issues === undefined;
};

/** `text` cut to at most `most` UTF-16 units, on a character's boundary. */
const cutText = (text: string, most: number): string => {
  let cut = "";
  for (const character of text) {
    if (cut.length + character.length > most) {
      break;
    }
    cut += character;
  }
  return cut;
};

/**
 * What a sync of Brain items read as one item, fitted to `brainItem` as
 * far as it can be without telling more than the vendor did (above):
 * readers that don't fit dropped, a list that isn't one or wouldn't fit
 * in a record `null`, who changed it and what it is part of `null` where
 * they don't fit, its title cut. Anything else is answered as it was,
 * for the sync's page to keep or leave out.
 */
export const fitBrainItem = (raw: unknown): unknown => {
  if (!isRecord(raw)) {
    return raw;
  }
  const { id, kind, version, changedAt, title, readers, changedBy, partOf } =
    raw;
  const fitted = {
    id,
    kind,
    version,
    changedAt,
    title:
      typeof title === "string"
        ? cutText(title, syncItemLimits.titleLength)
        : title,
    // Every index, a hole too, as a page's records are read.
    readers: Array.isArray(readers)
      ? Array.from(readers, (reader: unknown) => reader).filter((reader) =>
          fits(brainItemReader, reader)
        )
      : null,
    changedBy: fits(readerId, changedBy) ? changedBy : null,
    partOf: fits(itemId, partOf) ? partOf : null,
  };
  return utf8Bytes(JSON.stringify(fitted)) > maxEventDataBytes
    ? { ...fitted, readers: null }
    : fitted;
};

/**
 * The content of one item a sync of Brain items listed: its text, or a
 * file's bytes for core's extractor; null when none is readable. With the
 * version of the item it is of (`version`, as its records name versions),
 * the Brain keeps it only for that version: a connector whose items'
 * readers can change after its page was read says it, so content that
 * ran ahead of the readers its page gave is never kept under them. An
 * item that changed while it was read is `moved`, with none: its
 * `version` then the one it changed to, where the connector knows it. So
 * the Brain never takes it for an item none of whose content is readable
 * at a version, and reads it again or waits for its newer version.
 */
export interface BrainContent {
  id: string;
  content: SyncContent | null;
  /** Only from the same message or event read as the content. */
  about?: SyncAbout;
  version?: string;
  moved?: true;
  /** Access lost. Remove any copy and retry even an unchanged record. */
  unavailable?: true;
}

/** Changes to the text or facts trigger one fresh read on the next relist. */
export const brainContentVersion = (version: string): string =>
  version === "" ? "" : `${syncFactVersion}:${version}`;

/** Never cut a link or an address into another one. */
const whole = (
  value: string | null | undefined,
  limit: number
): string | null =>
  value !== null &&
  value !== undefined &&
  value.length > 0 &&
  value.length <= limit
    ? value
    : null;

const mailbox = (address: string | null | undefined): string | null =>
  whole(address?.toLowerCase(), syncItemLimits.idLength);

type EventFacts = Extract<SyncAbout, { pending: boolean }>;

interface CalendarPerson {
  name?: string | null | undefined;
  address?: string | null | undefined;
}

const calendarPerson = (
  person: CalendarPerson
): NonNullable<EventFacts["organizer"]> => ({
  name: whole(person.name, syncItemLimits.titleLength),
  address: mailbox(person.address),
});

const responseOf = (
  response: string | null | undefined
): EventFacts["myResponse"] => {
  if (response === null || response === undefined) {
    return null;
  }
  switch (response) {
    case "organizer":
    case "accepted":
    case "declined": {
      return response;
    }
    case "tentative":
    case "tentativelyAccepted": {
      return "tentative";
    }
    case "needsAction":
    case "notResponded": {
      return "pending";
    }
    default: {
      return null;
    }
  }
};

// Apply the same limit before a connector budgets its read and when the
// runtime checks the answer. Excess facts must never cost us the body.
const fitFactBytes = <T extends SyncAbout>(about: T): T | undefined => {
  // Keep the meeting even if long names fill the facts budget. Trim the
  // attendee list at whole entries, including the comma between entries.
  let bytes = utf8Bytes(JSON.stringify(about));
  if ("attendees" in about) {
    while (bytes > syncItemLimits.aboutBytes && about.attendees.length) {
      // A discarded guest could be external. Never attribute a partial list.
      if (about.selfAuthored === true) {
        about.selfAuthored = false;
        // JSON false is one byte longer than true.
        bytes += 1;
      }
      bytes -= utf8Bytes(JSON.stringify(about.attendees.pop()));
      if (about.attendees.length > 0) {
        bytes -= 1;
      }
    }
  }
  return bytes <= syncItemLimits.aboutBytes ? about : undefined;
};

/** Normalise Google's and Graph's calendar facts before formatting any text. */
export const eventAbout = (event: {
  at: number;
  end: number;
  title: string;
  bodyLength: number;
  html: boolean;
  allDay: boolean;
  pending: boolean;
  myResponse: string | null;
  selfAuthored?: boolean;
  organizer: CalendarPerson | null;
  attendees: (CalendarPerson & { response: string | null | undefined })[];
  location: string | null | undefined;
  joinUrl: string | null | undefined;
  eventUrl: string | null | undefined;
}): EventFacts | undefined => {
  const start = new Date(event.at);
  const end = new Date(event.end);
  if (!Number.isFinite(start.getTime())) {
    return undefined;
  }
  return fitFactBytes({
    at: start.toISOString(),
    end: end > start ? end.toISOString() : null,
    title: cutText(event.title, syncItemLimits.titleLength),
    bodyLength: event.bodyLength,
    html: event.html,
    allDay: event.allDay,
    pending: event.pending,
    myResponse: responseOf(event.myResponse),
    ...(event.selfAuthored === undefined
      ? {}
      : {
          selfAuthored:
            event.selfAuthored &&
            event.attendees.length <= syncItemLimits.attendees,
        }),
    organizer:
      event.organizer === null ? null : calendarPerson(event.organizer),
    attendees: event.attendees
      .slice(0, syncItemLimits.attendees)
      .map((person) => ({
        ...calendarPerson(person),
        response: responseOf(person.response),
      })),
    location: whole(event.location, syncItemLimits.titleLength),
    joinUrl: whole(event.joinUrl, syncItemLimits.linkLength),
    eventUrl: whole(event.eventUrl, syncItemLimits.linkLength),
  });
};

// Shared by support desks and automated senders. Delivery through one
// of these services alone says nothing about who composed a message.
const serviceHeaders = new Set([
  "x-ses-outgoing",
  "x-sg-eid",
  "x-mailgun-sid",
  "x-postmark-message-id",
]);

/** A message's own headers are hints, never proof of its owner. */
export const mailAbout = (
  message: {
    at: number;
    title: string;
    thread: string;
    sent: boolean | null;
    outbound?: boolean;
    inInbox: boolean | null;
    category: Extract<SyncAbout, { thread: string }>["category"];
    from: string | null;
    fromName: string | null;
    link: string | null;
    bodyLength: number;
    to: string[];
  },
  headers: readonly { name: string; value: string }[]
): BrainContent["about"] => {
  const date = new Date(message.at);
  if (!Number.isFinite(date.getTime())) {
    return undefined;
  }
  const facts = {
    at: date.toISOString(),
    title: cutText(message.title, syncItemLimits.titleLength),
    thread:
      message.thread.length <= syncItemLimits.idLength ? message.thread : "",
    sent: message.sent,
    inInbox: message.inInbox,
    category: message.category,
    from: mailbox(message.from),
    fromName: whole(message.fromName, syncItemLimits.titleLength),
    link: whole(message.link, syncItemLimits.linkLength),
    bodyLength: message.bodyLength,
    to:
      message.to.length > syncItemLimits.toAddresses
        ? []
        : message.to
            .map((email) => email.toLowerCase())
            .filter(
              (email) =>
                email.length > 0 && email.length <= syncItemLimits.idLength
            ),
    ...(headers.some(({ name }) => serviceHeaders.has(name.toLowerCase()))
      ? { viaService: true }
      : {}),
    automated: headers.some(({ name, value }) => {
      switch (name.toLowerCase()) {
        case "return-path": {
          if (
            /^<?(?:srs[01][=+-]|bounces\+srs=|[^@]+\+caf_=)/iu.test(
              value.trim()
            )
          ) {
            return false;
          }
          return /^(?:<>|<?(?:[^@]*[._+-])?(?:bounces?|verp)(?:[._+=-]|@)|<?[^@+=]+[+=][^@=]+=[^@]+@)/iu.test(
            value.trim()
          );
        }
        case "x-auto-response-suppress": {
          return value
            .split(",")
            .some((part) =>
              /^(?:all|autoreply|dr|ndr|rn|nrn|oof)$/iu.test(part.trim())
            );
        }
        case "feedback-id":
        case "x-mc-user":
        case "x-campaign-id":
        case "list-id":
        case "list-unsubscribe": {
          return true;
        }
        case "precedence": {
          return /^(?:bulk|list|junk)$/iu.test(value.trim());
        }
        case "auto-submitted": {
          return value.split(";")[0]?.trim().toLowerCase() !== "no";
        }
        default: {
          return false;
        }
      }
    }),
  };
  return fitFactBytes(
    message.outbound === true && !facts.automated && facts.viaService !== true
      ? { ...facts, outbound: true }
      : facts
  );
};

const instant = v.string().datetime().max(64);
const common = {
  at: instant,
  title: v.string(),
  bodyLength: v.number().integer().min(0),
};
const link = v.string().max(syncItemLimits.linkLength).nullable();
const person = v.object({
  name: v.string().max(syncItemLimits.titleLength).nullable(),
  address: readerId.nullable(),
});
const response = v.enum(syncResponses).nullable();
const facts = v.union(
  v.object({
    ...common,
    thread: v.string().max(syncItemLimits.idLength),
    sent: v.boolean().nullable(),
    inInbox: v.boolean().nullable(),
    category: v
      .enum(["primary", "promotions", "updates", "forums", "social"])
      .nullable(),
    to: v.array(readerId).max(syncItemLimits.toAddresses),
    automated: v.boolean(),
    viaService: v.boolean().optional(),
    outbound: v.boolean().optional(),
    from: readerId.nullable(),
    fromName: v.string().max(syncItemLimits.titleLength).nullable(),
    link,
  }),
  v.object({
    ...common,
    pending: v.boolean(),
    end: instant.nullable(),
    allDay: v.boolean(),
    organizer: person.nullable(),
    attendees: v
      .array(person.extend({ response }))
      .max(syncItemLimits.attendees),
    myResponse: response,
    selfAuthored: v.boolean().optional(),
    location: v.string().max(syncItemLimits.titleLength).nullable(),
    joinUrl: link,
    eventUrl: link,
    html: v.boolean(),
  })
);

/** Space for the length of the extracted body in place of the initial zero. */
const extractedLengthBytes = 8;

/** A body is an intact suffix, never a guess at a header delimiter. */
export const hasBody = (
  content: SyncContent | null,
  about: SyncAbout
): boolean => {
  if (content?.type === "text") {
    const start = content.text.length - about.bodyLength;
    return (
      start === 0 ||
      (start > 0 && (content.text.codePointAt(start - 1) ?? 0) <= 0xff_ff)
    );
  }
  return (
    content?.contentType === "text/html" &&
    content.headers !== undefined &&
    "thread" in about &&
    about.bodyLength === 0 &&
    utf8Bytes(JSON.stringify(about)) + extractedLengthBytes <=
      syncItemLimits.aboutBytes
  );
};

const aboutOf = (
  raw: unknown,
  content: SyncContent | null
): SyncAbout | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  const read = facts["~standard"].validate(raw);
  if (read instanceof Promise || read.issues !== undefined) {
    return undefined;
  }
  const { value } = read;
  const date = new Date(value.at);
  // A leap second fits RFC 3339 but has no JavaScript timestamp.
  if (!Number.isFinite(date.getTime())) {
    return undefined;
  }
  const end =
    "pending" in value && value.end !== null ? new Date(value.end) : null;
  if (end !== null && !Number.isFinite(end.getTime())) {
    return undefined;
  }
  const at = date.toISOString();
  const title = cutText(value.title, syncItemLimits.titleLength);
  const about =
    "pending" in value
      ? {
          ...value,
          at,
          end: end !== null && end > date ? end.toISOString() : null,
          title,
          organizer:
            value.organizer === null ? null : calendarPerson(value.organizer),
          attendees: value.attendees.map((attendee) => ({
            ...attendee,
            address: mailbox(attendee.address),
          })),
        }
      : {
          ...value,
          at,
          title,
          from: value.from?.toLowerCase() ?? null,
          to: value.to.map((address) => address.toLowerCase()),
        };
  // Lowercasing can expand an address and UTC can cross a four-digit year.
  if (!fits(facts, about) || !hasBody(content, about)) {
    return undefined;
  }
  // HTML mail already reserved space for its extracted length in hasBody.
  if (content?.type === "file") {
    return about;
  }
  return fitFactBytes(about);
};

/** Each entry is weighed alone, with any facts in the same budget. */
export const contentBytes = (
  content: BrainContent["content"],
  about?: SyncAbout
): number =>
  utf8Bytes(JSON.stringify(content)) +
  (about === undefined ? 0 : utf8Bytes(JSON.stringify(about)));

/**
 * What a file of `size` bytes takes at most as content without `headers`
 * (`contentBytes`): its base64, and a kilobyte for its keys and its type.
 */
export const fileContentBytes = (size: number): number =>
  Math.ceil(size / 3) * 4 + 1024;

const textContent = v.object({ type: v.literal("text"), text: v.string() });

const fileContent = v.object({
  type: v.literal("file"),
  contentType: v.string().min(1).max(syncItemLimits.contentTypeLength),
  base64: v.string(),
  headers: v.string().optional(),
});

/**
 * Whether `text` is base64 with its padding, as shared/sync.ts
 * `syncContentSchema` reads it. The length is checked apart: a pattern that
 * repeats a group of four overflows the regex engine's stack on a file of
 * a few megabytes, and throws.
 */
const isBase64 = (text: string): boolean =>
  text.length % 4 === 0 && /^[0-9a-zA-Z+/]*={0,2}$/u.test(text);

/**
 * `raw` as one content of shared/sync.ts `syncContentSchema`, which
 * connect reads it with again: checked here without Zod, which a
 * connector's isolate never loads. Null for anything else.
 */
const contentIn = (raw: unknown): SyncContent | null => {
  if (fits(textContent, raw) && isRecord(raw)) {
    return { type: "text", text: String(raw.text) };
  }
  if (
    fits(fileContent, raw) &&
    isRecord(raw) &&
    typeof raw.base64 === "string" &&
    isBase64(raw.base64) &&
    (raw.headers === undefined || raw.contentType === "text/html")
  ) {
    return {
      type: "file",
      contentType: String(raw.contentType),
      base64: raw.base64,
      ...(typeof raw.headers === "string" ? { headers: raw.headers } : {}),
    };
  }
  return null;
};

/**
 * What a sync's `content` answered for `ids`, fitted to what may leave its
 * isolate: only the IDs asked for, each once, in the order answered; a
 * content that isn't one, null; and their content together at most
 * `maxBytes` as JSON, the first that alone takes more answered with none
 * (`null`), the rest past the bound left out, for the Brain to ask again.
 */
export const fitContents = (
  ids: readonly string[],
  answer: unknown,
  maxBytes: number
): BrainContent[] | undefined => {
  if (!Array.isArray(answer)) {
    return undefined;
  }
  const asked = new Set(ids);
  const kept: BrainContent[] = [];
  let left = maxBytes;
  for (const each of Array.from(answer, (entry: unknown) => entry)) {
    const id = isRecord(each) ? each.id : undefined;
    if (typeof id !== "string" || !asked.has(id)) {
      continue;
    }
    asked.delete(id);
    const content = contentIn(isRecord(each) ? each.content : undefined);
    // A version that isn't one is dropped: the Brain then keeps the
    // content for no version it can't match.
    const version =
      isRecord(each) && fits(versionSchema, each.version)
        ? { version: String(each.version) }
        : {};
    const moved: Pick<BrainContent, "moved"> =
      isRecord(each) && each.moved === true ? { moved: true } : {};
    const about = isRecord(each) ? aboutOf(each.about, content) : undefined;
    const size = contentBytes(content, about);
    if (size <= left) {
      left -= size;
      kept.push({
        id,
        content,
        ...(about === undefined ? {} : { about }),
        ...version,
        ...moved,
        ...(isRecord(each) && each.unavailable === true
          ? { unavailable: true }
          : {}),
      });
    } else if (kept.length === 0) {
      // Answered with none, which takes its own bytes of what's left: at
      // the version it was read at, or moved, as the connector said.
      left -= utf8Bytes(JSON.stringify(null));
      kept.push({ id, content: null, ...version, ...moved });
    } else {
      break;
    }
  }
  return kept;
};
