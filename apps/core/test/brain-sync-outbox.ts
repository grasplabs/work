import { brainSourcesSchema } from "@grasp-os/shared/connect";
import type {
  BrainSyncPlaces,
  OutboxedConnectorEvent,
} from "@grasp-os/shared/connect";
import type { SyncAbout, SyncContent } from "@grasp-os/shared/sync";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { connectWith } from "./brain-sync-libraries-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { connectMicrosoft, later, pollMs, syncOn } from "./brain-sync-world.ts";
import { unique } from "./sign-in.ts";

export interface PageOf {
  connectionId: string;
  /** The sync's type and read action: the calendar's, else. */
  sync?: { type: string; action: string };
  place?: string;
  sequence: number;
  source: string;
  stream?: "listing" | "changes" | "deletions";
  complete?: boolean;
  /** Whether its source has another page, read once this one is settled. */
  more?: boolean;
}

/** A part of a page of connect's source of a calendar, as an event of its outbox. */
export const pageEvent = (
  of: PageOf,
  part: { part?: number; parts?: number; owner: string | null },
  records: unknown[],
  deleted: string[] = []
): OutboxedConnectorEvent => ({
  id: crypto.randomUUID(),
  event: JSON.stringify({
    id: `${unique()}.${part.part ?? 1}`,
    connection: of.connectionId,
    owner: part.owner,
    // A whole connection's source names no resource, as connect writes it.
    ...(of.place === undefined ? {} : { resource: of.place }),
    action: of.sync?.action ?? "me.calendarView.list",
    type: of.sync?.type ?? "microsoft-365/calendar",
    payload: {
      sequence: of.sequence,
      part: part.part ?? 1,
      parts: part.parts ?? 1,
      records,
      deleted,
      stream: of.stream ?? "changes",
      more: of.more ?? false,
      complete: of.complete ?? false,
      source: of.source,
    },
  }),
  createdAt: Date.parse("2026-11-10T09:00:00Z"),
  triggered: false,
});

/** A page's records, each read for its ID and version alone. */
const offeredSchema = z.object({
  payload: z.object({ records: z.array(z.unknown()) }),
});
const offeredRecordSchema = z.object({ id: z.string(), version: z.string() });

const ackSchema = z.object({
  done: z.array(z.string()),
  failed: z.array(z.string()),
  rejected: z.array(z.string()),
});

/**
 * Connect's outbox of the Brain's pages, as core reads it: what is
 * offered is taken at every run until core settles it done or rejected,
 * as connect hands a failed one again; each event's text read by its ID.
 */
export const outbox = (texts: Record<string, string>) => {
  const facts = new Map<string, SyncAbout>();
  const files = new Map<string, Extract<SyncContent, { type: "file" }>>();
  const offered = new Map<string, OutboxedConnectorEvent>();
  const acks: z.infer<typeof ackSchema> = {
    done: [],
    failed: [],
    rejected: [],
  };
  const named: string[][] = [];
  let contentReads = 0;
  let failAck = false;
  let beforeTake: (() => Promise<void>) | undefined;
  let listed: BrainSyncPlaces[] | undefined;
  let picked: BrainSyncPlaces[] | undefined;
  let afterAnswer: (() => Promise<void>) | undefined;
  let afterListing: (() => Promise<void>) | undefined;
  /** The version the pages offered name `id` at: what connect's read answers it read. */
  const versionOf = (id: string): string | undefined =>
    [...offered.values()]
      .flatMap(
        ({ event }) =>
          offeredSchema.safeParse(JSON.parse(event)).data?.payload.records ?? []
      )
      .flatMap((record) => offeredRecordSchema.safeParse(record).data ?? [])
      .findLast((record) => record.id === id)?.version;
  const given = connectWith({
    personalConnections: async (request) => {
      const page = await env.CONNECT.personalConnections(request);
      const meanwhile = afterListing;
      afterListing = undefined;
      await meanwhile?.();
      return page;
    },
    takeBrainPages: async () => {
      const meanwhile = beforeTake;
      beforeTake = undefined;
      await meanwhile?.();
      return [...offered.values()];
    },
    ackBrainPages: async (request) => {
      if (failAck) {
        failAck = false;
        await Promise.reject(new Error("The run died before its ack"));
      }
      const ack = ackSchema.parse(request);
      acks.done.push(...ack.done);
      acks.failed.push(...ack.failed);
      acks.rejected.push(...ack.rejected);
      for (const id of [...ack.done, ...ack.rejected]) {
        offered.delete(id);
      }
      // Connect holds none of these: it settles nothing.
      await env.CONNECT.ackBrainPages(request);
    },
    readSyncContent: async (request) => {
      contentReads += 1;
      const { ids } = z.object({ ids: z.array(z.string()) }).parse(request);
      return await Promise.resolve({
        contents: ids.flatMap((id) => {
          const text = texts[id];
          const version = versionOf(id);
          return text === undefined
            ? []
            : [
                {
                  id,
                  content: files.get(id) ?? { type: "text", text },
                  about: facts.get(id),
                  ...(version === undefined ? {} : { version }),
                },
              ];
        }),
        notHeld: [],
      });
    },
    syncBrainSources: async (request) => {
      named.push(
        z.object({ connections: z.array(z.string()) }).parse(request)
          .connections
      );
      // This outbox supplies the pages, so no provider polls are needed.
      const held = await env.CONNECT.syncBrainSources({
        ...brainSourcesSchema.parse(request),
        syncs: [],
      });
      const meanwhile = afterAnswer;
      afterAnswer = undefined;
      await meanwhile?.();
      return {
        ...held,
        ...(listed === undefined ? {} : { listed }),
        ...(picked === undefined ? {} : { picks: picked }),
      };
    },
  });
  return {
    given,
    facts,
    files,
    texts,
    acks,
    named,
    offer: (...events: OutboxedConnectorEvent[]) => {
      for (const event of events) {
        offered.set(event.id, event);
      }
    },
    contentReads: () => contentReads,
    /** Runs `meanwhile` at the next take, before core applies what it took. */
    beforeNextTake: (meanwhile: () => Promise<void>) => {
      beforeTake = meanwhile;
    },
    /** The next ack fails, as a run that dies after its batch and before its ack. */
    failNextAck: () => {
      failAck = true;
    },
    /** Connect answers `places` as the places its accounts list from the next run on. */
    lists: (places: BrainSyncPlaces[]) => {
      listed = places;
    },
    /** Connect answers `places` as the places an admin picked from the next run on. */
    picks: (places: BrainSyncPlaces[]) => {
      picked = places;
    },
    /** Runs `meanwhile` once connect answered the next run's call, before core follows the answer. */
    afterNextAnswer: (meanwhile: () => Promise<void>) => {
      afterAnswer = meanwhile;
    },
    /** Runs `meanwhile` once connect listed the people's own connections, before core writes what it listed. */
    afterNextListing: (meanwhile: () => Promise<void>) => {
      afterListing = meanwhile;
    },
  };
};

type Outbox = ReturnType<typeof outbox>;

/** One run of the sync, as core's clock runs it a poll after the last. */
export const run = async (box: Outbox): Promise<void> => {
  later(pollMs);
  await syncOn(box.given);
};

/** OneDrive pages in the Brain's outbox. The connection and its owner are real. */
export const oneDrivePages = async (owner: Person, box = outbox({})) => {
  const { connectionId } = await connectMicrosoft(owner, "Files.Read.All");
  const source = crypto.randomUUID();
  let sequence = 0;
  const offer = (
    files: readonly {
      id: string;
      text: string;
      version?: string;
      readers?: unknown;
    }[],
    deleted: string[] = [],
    { listing = false, more = false } = {}
  ) => {
    sequence += 1;
    const records = files.map(({ id, text, version, readers }) => {
      box.texts[id] = text;
      return {
        id,
        kind: "file",
        version: version ?? "v1",
        changedAt: "2026-11-12T09:00:00.000Z",
        title: id,
        readers: readers ?? null,
        changedBy: null,
        partOf: null,
      };
    });
    const page = pageEvent(
      {
        connectionId,
        sequence,
        source,
        sync: {
          type: "microsoft-365/drive",
          action: "me.drive.items.content.download",
        },
        stream: listing ? "listing" : "changes",
        complete: listing,
        more,
      },
      { owner: owner.userId },
      records,
      deleted
    );
    box.offer(page);
    return page;
  };
  return { connectionId, box, offer };
};
