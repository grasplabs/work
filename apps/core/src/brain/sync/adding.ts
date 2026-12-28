import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { fromBase64, sha256Hex } from "@grasp-os/shared/encoding";
import { errorName, log } from "@grasp-os/shared/log";
import type { SyncAbout, SyncItem } from "@grasp-os/shared/sync";
import { uploadTypes } from "@grasp-os/shared/uploads";
import type { UploadMediaType } from "@grasp-os/shared/uploads";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import { erasureBegan } from "../../auth/membership-sql.ts";
import { brainSyncItems } from "../../db/core/schema.ts";
import {
  ExtractorUnavailableError,
  localExtractor,
} from "../../files/extract.ts";
import { hasMailHistory, mailBodyMax } from "../../home/mail-text.ts";
import { addSource, sourceTextProblem } from "../index.ts";
import { inDomains } from "../source-readers.ts";
import {
  changeOf,
  counted,
  countedIn,
  heldAfter,
  itemWhere,
  markerOf,
  marksHomeDue,
  readerCalls,
} from "./applying.ts";
import type { Applying, PresentItem } from "./applying.ts";
import { SyncStoppedError, spend } from "./budget.ts";
import { keyOf, sourceRefOf, syncGroupOf } from "./keys.ts";
import { finishLeaving, leave, nextKey } from "./leaving.ts";
import { comparable, ownerOf } from "./placement.ts";
import type { Plan } from "./placement.ts";
import { audienced, disconnectedSql } from "./rows.ts";
import type { Item, Source } from "./rows.ts";

// A synced item added to the Brain: its text, its key and its version.

/** The extractor's types, by the type a connector names. */
const extractable: ReadonlySet<string> = new Set(Object.values(uploadTypes));

const isExtractable = (type: string): type is UploadMediaType =>
  extractable.has(type);

interface SourceText {
  text: string;
  /** UTF-16 units before adding any headers or the item's title. */
  contentLength: number;
}

/**
 * The text the Brain keeps of `item`: its title, then its text, or what
 * the extractor reads of its file; undefined when there is none the Brain
 * takes (no content, a type the extractor doesn't read, a file it can't
 * read, or a text the Brain refuses), which is counted as skipped.
 */
export const readItemText = async (
  { env, budget, source }: Applying,
  plan: Plan,
  item: Extract<SyncItem, { gone: false }>
): Promise<SourceText | undefined> => {
  const { content } = item;
  if (content === null) {
    return undefined;
  }
  let body: string;
  if (content.type === "text") {
    body = content.text;
  } else {
    const { contentType } = content;
    if (!isExtractable(contentType)) {
      return undefined;
    }
    spend(budget, 1);
    try {
      // Authorize reuse by the destination we actually write, never by
      // the document's own claims. With only one call left, start fresh.
      const extract = localExtractor(
        env,
        plan.store === "own" && source.personId !== null && budget.left > 0
          ? {
              personId: source.personId,
              connectionId: source.connectionId,
              beforeRetry: () => {
                spend(budget, 1);
              },
            }
          : "sync"
      );
      ({ markdown: body } = await extract({
        name: item.title,
        mediaType: contentType,
        bytes: fromBase64(content.base64),
      }));
    } catch (error) {
      // A transient loader or sandbox failure says nothing about the
      // file. Let Connect redeliver the page without committing its hash.
      if (error instanceof ExtractorUnavailableError) {
        // Preserve the tick's stop signal if the retry could not be charged.
        throw error.cause instanceof SyncStoppedError ? error.cause : error;
      }
      // The error's name only: a parser's message may quote the file.
      log.warn("brain.sync.unreadable", { errorName: errorName(error) });
      return undefined;
    }
  }
  // Preserve mail headers for search, outside the HTML body converted to
  // Markdown. The body boundary comes from extraction, never the headers.
  const headers =
    content.type === "file" &&
    item.kind === "mail" &&
    item.partOf === null &&
    content.headers !== undefined &&
    content.headers !== ""
      ? `${content.headers}\n\n`
      : "";
  const text = `${item.title}\n\n${headers}${body}`.toWellFormed();
  return sourceTextProblem(text) === undefined
    ? { text, contentLength: body.length }
    : undefined;
};

// Keep the entire conversation searchable. A quote anywhere in it
// disqualifies the whole message, even when the owner sent the reply.
const isOriginalMail = (
  item: PresentItem,
  about: Extract<SyncAbout, { thread: string }>,
  account: string
): boolean =>
  about.outbound === true &&
  about.sent === true &&
  about.inInbox === false &&
  about.viaService !== true &&
  !about.automated &&
  about.from === account &&
  item.content?.type === "text" &&
  about.bodyLength > 0 &&
  about.bodyLength <= mailBodyMax &&
  !hasMailHistory(item.content.text.slice(-about.bodyLength));

const attendeeEmail = z.email().max(254);

// Only privateFacts supplies evidence for the primary mail or event.
// Scheduling services can put an external guest's answers in a description
// even when the owner is both the creator and organizer.
const speakerOf = (
  { verifiedOwner }: Applying,
  item: PresentItem,
  about: SyncAbout | undefined
) => {
  const outside = { kind: "outside" } as const;
  const [reader] = item.readers ?? [];
  if (
    verifiedOwner === undefined ||
    about === undefined ||
    item.readers?.length !== 1 ||
    reader?.kind !== "account" ||
    comparable(reader.id) !== verifiedOwner.account
  ) {
    return outside;
  }
  const { account, personId, domains } = verifiedOwner;
  const own =
    "sent" in about
      ? isOriginalMail(item, about, account)
      : about.selfAuthored === true &&
        !about.pending &&
        about.attendees.every(
          ({ address }) =>
            address !== null &&
            attendeeEmail.safeParse(address).success &&
            inDomains(address, domains)
        );
  return own ? ({ kind: "person", personId } as const) : outside;
};

/**
 * Whether the Brain may keep what `source` reads now, as SQL, beside its
 * page's fence (which holds only while its place is listed or picked,
 * `writesOf`): for a place picked on a shared connection, an audience
 * chosen for the connection and no erasure of its records under way or
 * closed by a disconnect (`audienced`), as `claimSharedRead` checks it;
 * for a person's own, that their erasure hasn't begun. Nothing is kept
 * while the audience is nobody.
 */
const mayKeep = (source: Source): SQL =>
  source.personId === null
    ? audienced(source.connectionId)
    : sql`NOT ${erasureBegan(source.personId)}`;

/**
 * Names `item`'s key for `plan` before the Brain is given it, while the
 * run holds its source, no disconnect closed its connection and the Brain
 * may keep what it reads (`mayKeep`): the row as it is now, with the add
 * under way (`change` null).
 */
const claim = async (
  applying: Applying,
  row: Item | undefined,
  item: Extract<SyncItem, { gone: false }>,
  plan: Plan
): Promise<Item> => {
  const itemId = item.id;
  const { write, budget, source } = applying;
  const generation = row?.generation ?? 1;
  const key =
    row?.key ??
    (await keyOf(source.connectionId, source.feed, itemId, generation));
  spend(budget, 1);
  const [claimed] = await write
    .insert(
      brainSyncItems,
      {
        connectionId: source.connectionId,
        feed: source.feed,
        itemId,
        place: source.place,
        key,
        generation,
        store: plan.store,
        change: null,
        version: null,
        marker: null,
        partOf: item.partOf,
        listing: source.listing,
        leaving: null,
        leavingStore: null,
        savedAt: null,
      },
      sql`NOT ${disconnectedSql(source.connectionId)} AND ${mayKeep(source)}`
    )
    .onConflictDoUpdate({
      target: [
        brainSyncItems.connectionId,
        brainSyncItems.feed,
        brainSyncItems.itemId,
      ],
      set: {
        place: source.place,
        store: plan.store,
        change: null,
        partOf: item.partOf,
        listing: source.listing,
      },
      setWhere: sql`${brainSyncItems.generation} = ${generation}`,
    })
    .returning();
  if (claimed === undefined) {
    throw new SyncStoppedError("lost");
  }
  return claimed;
};

/**
 * `row` ready for `plan`'s claim: erased from the store it leaves, if it
 * crosses, and any erase a stopped run owed on it done, here before the
 * claim keeps the row (in this place, which may not be where the erase
 * was owed). An item another place took since the page was read stops
 * the page, to be read again from where that place left it.
 */
const clearedFor = async (
  applying: Applying,
  row: Item | undefined,
  plan: Plan
): Promise<Item | undefined> => {
  if (row === undefined) {
    return undefined;
  }
  if (row.store !== null && row.store !== plan.store) {
    const left = await leave(applying, row);
    if (left === undefined) {
      throw new SyncStoppedError("lost");
    }
    return left;
  }
  return await finishLeaving(applying, row);
};

/**
 * Whether `item`'s content is primary message/event content eligible for
 * personal Brain `about` facts: plain text, or an HTML mail body that
 * `readItemText` extracted into Markdown (such as Gmail's HTML messages from
 * `mime.ts`). Attachments have `partOf !== null` and are excluded by
 * `privateFacts`.
 */
const isPrivateFactContent = (item: PresentItem): boolean =>
  item.content?.type === "text" ||
  (item.kind === "mail" &&
    item.content?.type === "file" &&
    item.content.contentType === "text/html" &&
    item.content.headers !== undefined);

/**
 * Whether `item` is a primary message or event of a personal mail or
 * calendar sync, kept in its owner's own store: the only items with
 * facts. The kind comes from the declared feed, independently of what the
 * item says.
 */
const isOwnPrimary = (
  applying: Applying,
  item: PresentItem,
  plan: Plan
): boolean =>
  plan.store === "own" &&
  applying.routes === "owner" &&
  item.partOf === null &&
  item.kind === applying.kind;

const privateFacts = (
  applying: Applying,
  item: PresentItem,
  plan: Plan,
  { text, contentLength }: SourceText
): SyncAbout | undefined => {
  if (
    !isOwnPrimary(applying, item, plan) ||
    !isPrivateFactContent(item) ||
    item.about === undefined ||
    item.kind !== ("pending" in item.about ? "event" : "mail")
  ) {
    return undefined;
  }
  if (item.content?.type === "file") {
    return { ...item.about, bodyLength: contentLength };
  }
  const { bodyLength } = item.about;
  return bodyLength <= contentLength &&
    text.slice(text.length - bodyLength).isWellFormed()
    ? item.about
    : undefined;
};

/**
 * Adds `item`'s `text` to the Brain as `plan` says, after naming its key
 * (`claim`), unless its row has that change already: erased first from
 * the store it leaves, if it crosses.
 */
export const add = async (
  applying: Applying,
  given: Item | undefined,
  item: PresentItem,
  plan: Plan,
  content: SourceText
): Promise<void> => {
  const { env, db, write, budget, source, readAt } = applying;
  const { text } = content;
  const about = privateFacts(applying, item, plan, content);
  const change = await changeOf([
    "version",
    item.version,
    plan.readersKey,
    await sha256Hex(text),
    // Facts can return to an earlier state (archive, then move back to
    // inbox). Only a retry of the same page should reuse that change key.
    ...(about === undefined
      ? []
      : [applying.sequence, await sha256Hex(JSON.stringify(about))]),
  ]);
  if (given?.store === plan.store && given.change === change) {
    return;
  }
  const claimed = await claim(
    applying,
    await clearedFor(applying, given, plan),
    item,
    plan
  );
  // An item's own store's add asks the shared store about its key before
  // and after (brain/stores.ts `keptIn`); every add reads the time zone, and
  // a shared one resolves its readers.
  spend(budget, plan.store === "own" ? 4 : 2 + readerCalls(plan.readers));
  let version: number;
  let newer: true | undefined;
  try {
    ({ version, newer } = await addSource(env, {
      source: sourceRefOf(claimed.key),
      change,
      text,
      title: item.title.toWellFormed(),
      readers:
        plan.store === "own"
          ? { kind: "owner", personId: ownerOf(source) }
          : plan.readers,
      said: {
        by: speakerOf(applying, item, about),
        at: new Date(item.changedAt),
        // A listing brings what was there before, "old documents and
        // archives"; later pages what changed since, "recent documents"
        // (the Brain's own classes).
        priority: applying.priority,
      },
      ...(plan.store === "own"
        ? {
            group: syncGroupOf(source.connectionId),
            ...(about === undefined ? {} : { about }),
          }
        : {}),
      readAt,
    }));
  } catch (error) {
    if (brainSourceErrors.codeOf(error) !== "brain.source_erased") {
      throw error;
    }
    // A key this source named, erased all the same: its next key, until
    // one was never erased. An item whose row an erase forgot (a place
    // un-picked or no longer listed, an admin's "Erase what the Brain
    // kept") starts again at its first key, so it steps past each key it
    // held before; each step is charged, so the budget bounds a run. A
    // disconnect that closed the connection refuses the next key's claim,
    // and so does a person's erasure, which disconnects.
    await add(applying, await nextKey(applying, claimed), item, plan, content);
    return;
  }
  // The Brain holds a version of the key read later than this run read
  // the page, and wrote nothing: another run took the source since. The
  // claim cleared the row's change, so a later run reads the page again
  // and adds it.
  if (newer === true) {
    throw new SyncStoppedError("lost");
  }
  spend(budget, 1);
  const recorded = write
    .update(
      brainSyncItems,
      { change, version, marker: await markerOf(item) },
      sql`${itemWhere(applying, item.id)} AND ${brainSyncItems.generation} = ${claimed.generation}`
    )
    .returning({ key: brainSyncItems.key });
  // Counted once, by the Brain's answer, the same on a repeat: a key's
  // first version is the item added, a version the row didn't know yet
  // changed it; the current one again (its readers given this page
  // already) nothing.
  if (version === claimed.version) {
    // Private facts change without another version of the text, and with
    // no count for the page's commit to mark Home by: marked here, with
    // the row that records them. Facts read no more (a message whose
    // provider left out its time) clear those stored before: as much a
    // change.
    const [held] = await db.batch([
      recorded,
      ...(isOwnPrimary(applying, item, plan)
        ? marksHomeDue(applying, Date.now())
        : []),
    ]);
    heldAfter(held);
    return;
  }
  const counter =
    claimed.version === null && version === 1 ? "added" : "changed";
  const [, stored] = await db.batch([recorded, counted(applying, counter)]);
  countedIn(applying, counter, stored);
};
