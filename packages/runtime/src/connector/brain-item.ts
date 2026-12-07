import { isRecord } from "@grasp-os/shared/json";
import type { SyncContent } from "@grasp-os/shared/sync";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";

import type { AnySchema } from "../common/value-schema.ts";
import type { Infer } from "../common/value-types.ts";
import { v } from "../common/values.ts";
import { maxEventDataBytes, maxEventIdLength, utf8Bytes } from "./protocol.ts";
import type { JsonObject } from "./server.ts";

// The Brain's record type (GRA-2452): what one item a sync of Brain items
// keeps is, whichever system it comes from. Today's `SyncItem` of the
// native syncs (shared/sync.ts) without its content, which the Brain asks
// for by ID (`content` of a sync, event.ts), and without `gone`, which a
// page says by its deleted IDs. Only the release's connectors carry it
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

/** An item's ID, as a sync's page names a record by it. */
const itemId = v.string().min(1).max(maxEventIdLength);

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
  version: v.string().min(1).max(syncItemLimits.versionLength),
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
 * file's bytes for core's extractor; null when none is readable.
 */
export interface BrainContent {
  id: string;
  content: SyncContent | null;
}

const textContent = v.object({ type: v.literal("text"), text: v.string() });

const fileContent = v.object({
  type: v.literal("file"),
  contentType: v.string().min(1).max(syncItemLimits.contentTypeLength),
  base64: v.string(),
});

/** Base64 with its padding, as shared/sync.ts `syncContentSchema` reads it. */
const base64Text =
  /^(?:[0-9a-zA-Z+/]{4})*(?:[0-9a-zA-Z+/]{2}==|[0-9a-zA-Z+/]{3}=)?$/u;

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
    base64Text.test(raw.base64)
  ) {
    return {
      type: "file",
      contentType: String(raw.contentType),
      base64: raw.base64,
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
    const size = utf8Bytes(JSON.stringify(content));
    if (size <= left) {
      left -= size;
      kept.push({ id, content });
    } else if (kept.length === 0) {
      // Answered with none, which takes its own bytes of what's left.
      left -= utf8Bytes(JSON.stringify(null));
      kept.push({ id, content: null });
    } else {
      break;
    }
  }
  return kept;
};

/**
 * What a sync's `details` answer of one record of its page (event.ts
 * `DetailsDeclaration`): who may read it now, in place of the readers the
 * page gave (left as the page gave them where it says none), and the items
 * part of it, each `partOf` it with an ID under its own (`${id}/…`). A
 * vendor that refused this record (a 403 or 404) is `refused`: its
 * readers `null`, and no items of it kept.
 */
export interface BrainDetails {
  id: string;
  readers?: Infer<typeof brainItemReader>[] | null;
  children?: Infer<typeof brainItem>[];
  refused?: true;
}

/** The readers of one details answer, as `fitBrainItem` fits a record's. */
const readersIn = (raw: unknown): unknown[] | null =>
  Array.isArray(raw)
    ? Array.from(raw, (reader: unknown) => reader).filter((reader) =>
        fits(brainItemReader, reader)
      )
    : null;

/**
 * What a sync's `details` answered for the page's record IDs `ids`, fitted
 * to what may leave its isolate: only the IDs asked for, each once, in the
 * order answered; readers fitted as a record's are (a reader that doesn't
 * fit dropped alone, a list that isn't one `null`), or `null` for one
 * refused; and only the items of each that are one (`brainItem`), part of
 * it, with an ID under its own, none of one refused. An ID it didn't
 * answer is left out: connect refuses the page for it, never takes silence
 * for readers unknown. Undefined for an answer that isn't a list.
 */
export const fitDetails = (
  ids: readonly string[],
  answer: unknown
): JsonObject[] | undefined => {
  if (!Array.isArray(answer)) {
    return undefined;
  }
  const asked = new Set(ids);
  const kept: JsonObject[] = [];
  for (const each of Array.from(answer, (entry: unknown) => entry)) {
    const id = isRecord(each) ? each.id : undefined;
    if (!isRecord(each) || typeof id !== "string" || !asked.has(id)) {
      continue;
    }
    asked.delete(id);
    if (each.refused === true) {
      kept.push({ id, readers: null, children: [] });
      continue;
    }
    const children = Array.isArray(each.children)
      ? Array.from(each.children, (child: unknown) => fitBrainItem(child))
      : [];
    kept.push({
      id,
      ...(Object.hasOwn(each, "readers")
        ? { readers: readersIn(each.readers) }
        : {}),
      children: children.filter(
        (child): child is JsonObject =>
          fits(brainItem, child) &&
          isRecord(child) &&
          child.partOf === id &&
          typeof child.id === "string" &&
          child.id.startsWith(`${id}/`)
      ),
    });
  }
  return kept;
};
