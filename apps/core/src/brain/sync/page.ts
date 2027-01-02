import { brainPagePartSchema } from "@grasp-os/shared/brain-sync";
import type { BrainPagePart } from "@grasp-os/shared/brain-sync";
import type { OutboxedConnectorEvent } from "@grasp-os/shared/connector-events";
import { syncItemSchema } from "@grasp-os/shared/sync";
import { connectorEventSchema } from "@grasp-os/shared/workflows";
import { z } from "zod";

import { feedOfType } from "./taken.ts";

// A page of a declared sync, as connect's outbox carries it in parts.

/** A record of a declared sync of Brain items: an item without its content. */
const brainRecordSchema = syncItemSchema.options[0]
  .omit({ content: true, gone: true })
  .strict();

/** A part of a page of a declared sync of Brain items (`brainPagePartSchema`), each record a Brain item's. */
const brainPageSchema = brainPagePartSchema.extend({
  records: z.array(brainRecordSchema),
});

/** A page of a declared sync's source, its parts as taken so far. */
export interface BrainPage {
  connectionId: string;
  type: string;
  feed: string;
  place: string;
  owner: string | null;
  /** Whether its parts named different owners, or some one and some none. */
  mixed: boolean;
  sequence: number;
  /** The source at connect that read it (`brainSyncSequences`). */
  source: string;
  parts: number;
  stream: BrainPagePart["stream"];
  more: boolean;
  /** Whether this listing authoritatively accounts for the whole place. */
  complete: boolean;
  listedAt: number | undefined;
  /** Each part's event's ID at connect, by its part. */
  events: Map<number, string>;
  /** When connect put the first of its parts in its outbox, on connect's clock. */
  createdAt: number;
  records: z.infer<typeof brainRecordSchema>[];
  deleted: string[];
  kept: string[];
}

/** What a run keeps of a page it applied that has more to come. */
export type ContinuingPage = Pick<
  BrainPage,
  "connectionId" | "type" | "owner" | "stream"
>;

/** The events `taken` carries, as pages, and the IDs of those core can't read. */
export const pagesOf = (
  taken: readonly OutboxedConnectorEvent[]
): { pages: BrainPage[]; unreadable: string[] } => {
  const pages = new Map<string, BrainPage>();
  const unreadable: string[] = [];
  for (const { id, event, createdAt } of taken) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(event);
    } catch {
      parsed = undefined;
    }
    const read = connectorEventSchema.safeParse(parsed);
    const payload = brainPageSchema.safeParse(read.data?.payload);
    const feed = read.success ? feedOfType(read.data.type) : undefined;
    if (!read.success || !payload.success || feed === undefined) {
      unreadable.push(id);
      continue;
    }
    const { connection, type, resource = "", owner } = read.data;
    const key = JSON.stringify([
      connection,
      type,
      resource,
      payload.data.sequence,
      payload.data.source,
    ]);
    const page: BrainPage = pages.get(key) ?? {
      connectionId: connection,
      type,
      feed,
      place: resource,
      owner,
      mixed: false,
      sequence: payload.data.sequence,
      source: payload.data.source,
      parts: payload.data.parts,
      stream: payload.data.stream,
      more: payload.data.more,
      complete: payload.data.complete,
      listedAt: payload.data.listedAt,
      events: new Map(),
      createdAt,
      records: [],
      deleted: [],
      kept: [],
    };
    // Every part names the page's one owner, or none does: a page whose
    // parts disagree is no one's, and is rejected unread.
    page.mixed ||= page.owner !== owner;
    page.createdAt = Math.min(page.createdAt, createdAt);
    if (!page.events.has(payload.data.part)) {
      page.events.set(payload.data.part, id);
      page.records.push(...payload.data.records);
      page.deleted.push(...payload.data.deleted);
      page.kept.push(...(payload.data.kept ?? []));
    }
    pages.set(key, page);
  }
  return { pages: [...pages.values()], unreadable };
};
