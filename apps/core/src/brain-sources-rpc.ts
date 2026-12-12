import type { BrainStoreCursor } from "@grasp-os/shared/brain-memories";
import {
  brainSearchBudget,
  brainUploadFilePath,
} from "@grasp-os/shared/brain-sources";
import type {
  BrainConnectedSource,
  BrainLearned,
  BrainSearchMemory,
  BrainSearchPack,
  BrainSourceListed,
  BrainUploadMaker,
  BrainSourcePage,
  BrainSourceRef,
  BrainSourcesAfter,
  BrainSourcesApi,
  BrainSourceScope,
  BrainSourcesFilter,
  BrainSyncStatus,
  BrainOriginalFile,
  BrainSourceText,
  BrainSourceVersionPage,
  BrainSharedUploadPage,
  BrainSharedWithMePage,
  BrainSharedUploadsAfter,
  BrainUpload,
  BrainUploadFile,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";

import {
  cursorIn,
  cursorOut,
  entityOut,
  memoryOut,
} from "./brain-memories-rpc.ts";
import {
  listSourcesAs,
  listVersionsAs,
  readSourceVersionAs,
  readableConnectionsOf,
  recallAs,
  versionChangeAs,
} from "./brain-next.ts";
import type {
  ListedSource,
  RecalledMemory,
  SourceRef,
  SourcesFilter,
  StoredMemory,
} from "./brain-next.ts";
import { syncStatusOf } from "./brain-sync.ts";
import {
  brainUploadFileKey,
  brainUploadOf,
  deleteBrainUpload,
  sharedReadersOf,
  sharedUploadsFor,
  sharedWithMeFor,
  uploadToBrain,
  uploadVersionToBrain,
} from "./brain-uploads.ts";
import { connectionOwnersOf } from "./connections.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { keptOf } from "./shared-reads.ts";

// The Brain's sources over `/rpc` (`session.brainSources`), for anyone
// signed in who is a member: each call is the Brain's own as that person
// (brain-next.ts), which reads them with the teams core counts them in
// now and answers only from what they may read. Search is `recallAs`
// with a fixed budget, its pack of passages and memories handed on as it
// is, and shown whole (sources-page.tsx): the page ranks nothing of its
// own, and nothing the budget was spent on is left out. Nothing here is
// audited per read, as `recallAs` isn't: what a source is and who may
// read it are the Brain's, and brain-next.ts checks every source and
// version it is given with its own rules. Uploads
// are brain-uploads.ts's, which checks the file, who may act on an upload
// and its readers, and audits each.

/**
 * `source` as core's Brain takes it: its own rules check the producer and
 * the id (brain-next.ts), so a value the page shouldn't send is refused
 * there.
 */
const refOf = (source: unknown): SourceRef =>
  // SAFETY: brain-next.ts checks every source it is given against its
  // own schema before naming anything for the Brain.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  source as SourceRef;

/** The producers whose sources are everyone's in the company, in the shared store. */
const companyProducers: ReadonlySet<SourceRef["producer"]> = new Set([
  "kickoff",
  "roster",
  "opinion",
  "claim",
  "drawing",
]);

/** The connection a synced item's key is under: the first part of its ID. */
const syncedThrough = (id: string): string => id.slice(0, id.indexOf("/"));

/**
 * Who else `listed` answers for (`BrainSourceScope`): the reader alone
 * when their own store listed it; for the shared store, by its producer
 * (an upload by its readers, `uploads`), a synced item by its connection,
 * whose readers are its own system's. Merely `shared` where core can't
 * say who (an upload whose row is gone): never guessed as the company.
 */
const scopeOf = (
  { source, personal }: ListedSource,
  uploads: Awaited<ReturnType<typeof sharedReadersOf>>
): BrainSourceScope => {
  if (personal) {
    return { kind: "own" };
  }
  if (source.producer === "sync") {
    return { kind: "synced", connectionId: syncedThrough(source.id) };
  }
  if (source.producer === "upload") {
    const upload = uploads.get(source.id);
    if (upload === undefined) {
      return { kind: "shared" };
    }
    return upload.readers === "team" && upload.teamId !== null
      ? { kind: "team", teamId: upload.teamId, teamName: upload.teamName }
      : { kind: "company" };
  }
  return companyProducers.has(source.producer)
    ? { kind: "company" }
    : { kind: "shared" };
};

/**
 * Who made `listed`, for an upload: the reader when it is in their own
 * store or theirs in core's record, else its uploader by name while they
 * are an active member; nothing for any other source, or where core
 * can't say.
 */
const madeByOf = (
  { source, personal }: ListedSource,
  uploads: Awaited<ReturnType<typeof sharedReadersOf>>,
  reader: string
): BrainUploadMaker | undefined => {
  if (source.producer !== "upload") {
    return undefined;
  }
  if (personal) {
    return { kind: "you" };
  }
  const upload = uploads.get(source.id);
  if (upload === undefined) {
    return undefined;
  }
  if (upload.uploadedBy === reader) {
    return { kind: "you" };
  }
  return upload.uploaderName === null
    ? undefined
    : { kind: "member", name: upload.uploaderName };
};

const listedOf = (
  { source, version, addedAt, firstLine, versions, readAt }: ListedSource,
  scope: BrainSourceScope,
  madeBy: BrainUploadMaker | undefined
): BrainSourceListed => ({
  source,
  version,
  addedAt: addedAt.toISOString(),
  firstLine,
  scope,
  versions,
  ...(readAt === undefined ? {} : { readAt: readAt.toISOString() }),
  ...(madeBy === undefined ? {} : { madeBy }),
});

/**
 * `filter` as core's Brain takes it: brain-next.ts checks it strictly
 * (producers it lists, a store, a connection's ID), so a value the page
 * shouldn't send is refused there.
 */
const filterOf = (filter: unknown): SourcesFilter =>
  // SAFETY: brain-next.ts checks the filter against its own schema
  // before naming anything for the Brain.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  filter as SourcesFilter;

/**
 * The file version `version` of the upload `uploadId` came from, as core
 * keeps it (brain-uploads.ts): its address, name, type and size, read
 * from its metadata alone; undefined when none is kept. Asked only once
 * the Brain let the person read that version.
 */
const originalFileOf = async (
  env: Env,
  uploadId: string,
  version: number
): Promise<BrainOriginalFile | undefined> => {
  const kept = await env.FILES.head(brainUploadFileKey(uploadId, version));
  const fileName = kept?.customMetadata?.fileName;
  const mediaType = kept?.customMetadata?.mediaType;
  return kept === null || fileName === undefined || mediaType === undefined
    ? undefined
    : {
        url: brainUploadFilePath(uploadId, version),
        fileName,
        mediaType,
        bytes: kept.size,
      };
};

/** `memory` of a pack as the page shows it. */
const shownOf = ({
  store,
  memory,
  statement,
  quote,
  context,
  source,
  said,
  confirmed,
  contested,
  found,
}: RecalledMemory): BrainSearchMemory => ({
  store,
  id: memory,
  statement,
  quote,
  context,
  source,
  said,
  confirmed,
  contested,
  found,
});

export class BrainSourcesRpc extends CoreRpcTarget implements BrainSourcesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(
    after?: BrainSourcesAfter | null,
    filter?: BrainSourcesFilter
  ): Promise<BrainSourcePage> {
    return await withPerson(this.#check, async (person) => {
      // Where the page starts, as `list` answered it: brain-next.ts checks
      // it strictly (a time that is one, a source as its rules name one).
      const { sources, next } = await listSourcesAs(this.#env, person.userId, {
        // Null, as a client may send for none, is none.
        ...(after === undefined || after === null
          ? {}
          : {
              after: {
                addedAt: new Date(after.addedAt),
                source: refOf(after.source),
              },
            }),
        ...(filter === undefined ? {} : { filter: filterOf(filter) }),
      });
      // Only the shared uploads it lists: the Brain already said the
      // person may read each.
      const uploads = await sharedReadersOf(
        this.#env,
        sources.flatMap(({ source, personal }) =>
          source.producer === "upload" && !personal ? [source.id] : []
        )
      );
      return {
        sources: sources.map((listed) =>
          listedOf(
            listed,
            scopeOf(listed, uploads),
            madeByOf(listed, uploads, person.userId)
          )
        ),
        next:
          next === null
            ? null
            : { addedAt: next.addedAt.toISOString(), source: next.source },
      };
    });
  }

  async versions(
    source: BrainSourceRef,
    before?: number
  ): Promise<BrainSourceVersionPage> {
    return await withPerson(this.#check, async (person) => {
      const page = await listVersionsAs(this.#env, person.userId, {
        source: refOf(source),
        ...(before === undefined ? {} : { before }),
      });
      return {
        versions: page.versions.map(({ version, addedAt }) => ({
          version,
          addedAt: addedAt.toISOString(),
        })),
        before: page.before,
      };
    });
  }

  async read(
    source: BrainSourceRef,
    version: number
  ): Promise<BrainSourceText | null> {
    return await withPerson(this.#check, async (person) => {
      const read = await readSourceVersionAs(this.#env, person.userId, {
        source: refOf(source),
        version,
      });
      if (read === null) {
        return null;
      }
      // Only for one version the Brain just let them read: never a list's
      // worth of reads of the bucket.
      const originalFile =
        read.source.producer === "upload"
          ? await originalFileOf(this.#env, read.source.id, read.version)
          : undefined;
      return {
        source: read.source,
        version: read.version,
        addedAt: read.addedAt.toISOString(),
        text: read.text,
        ...(originalFile === undefined ? {} : { originalFile }),
      };
    });
  }

  async learned(
    source: BrainSourceRef,
    version: number,
    next?: BrainStoreCursor | null
  ): Promise<BrainLearned | null> {
    return await withPerson(this.#check, async (person) => {
      // Shown as the Memories page shows memories (brain-memories-rpc.ts):
      // whether it is their own word, never whose.
      const page = await versionChangeAs(this.#env, person.userId, {
        source: refOf(source),
        version,
        ...(next === undefined || next === null
          ? {}
          : { after: cursorIn(next) }),
      });
      if (page === null) {
        return null;
      }
      const shown = (memory: StoredMemory) => memoryOut(person.userId, memory);
      return {
        memories: page.memories.map(({ part, memory, rivals, moreRivals }) => ({
          part,
          memory: shown(memory),
          rivals: rivals.map(shown),
          moreRivals,
        })),
        entities: page.entities.map((entity) => ({
          ...entityOut(entity),
          firstSeen: entity.firstSeen,
        })),
        next: page.next === null ? null : cursorOut(page.next),
      };
    });
  }

  async search(question: string): Promise<BrainSearchPack> {
    return await withPerson(this.#check, async (person) => {
      const { items, memories, notFound, truncated } = await recallAs(
        this.#env,
        person.userId,
        {
          question,
          budget: { tokens: brainSearchBudget },
          // Their own Brain page: what is theirs alone is theirs to find.
          personal: true,
        }
      );
      return {
        items,
        memories: memories.map((memory) => shownOf(memory)),
        notFound,
        truncated,
      };
    });
  }

  async connections(): Promise<BrainConnectedSource[]> {
    return await withPerson(this.#check, async (person) => {
      // Only those the person's own reader holds now, as every read of
      // theirs: one outside its audience is as one that keeps nothing.
      const ids = await readableConnectionsOf(this.#env, person.userId);
      const kept = await keptOf(this.#env, ids);
      if (kept.length === 0) {
        return [];
      }
      const [owners, catalog] = await Promise.all([
        connectionOwnersOf(
          this.#env,
          kept.map(({ connectionId }) => connectionId)
        ),
        this.#env.CONNECT.catalog(),
      ]);
      const ownerOf = new Map(owners.map((owner) => [owner.id, owner]));
      const names = new Map(
        catalog.entries.map(({ source, id, name }) => [`${source}:${id}`, name])
      );
      return kept.flatMap(({ connectionId, records, lastReadAt }) => {
        const owner = ownerOf.get(connectionId);
        return owner === undefined
          ? []
          : [
              {
                connectionId,
                name:
                  names.get(`${owner.source}:${owner.provider}`) ??
                  owner.provider,
                account: owner.accountName,
                records,
                lastReadAt: lastReadAt.toISOString(),
              },
            ];
      });
    });
  }

  async syncStatus(): Promise<BrainSyncStatus[]> {
    return await withPerson(this.#check, async (person) => {
      // Their own connections, and the shared ones their own reader holds
      // now, as every read of theirs: never another person's own.
      const shared = await readableConnectionsOf(this.#env, person.userId);
      const rows = await syncStatusOf(this.#env, person.userId, shared);
      if (rows.length === 0) {
        return [];
      }
      const [owners, catalog] = await Promise.all([
        connectionOwnersOf(
          this.#env,
          rows.map(({ connectionId }) => connectionId)
        ),
        this.#env.CONNECT.catalog(),
      ]);
      const ownerOf = new Map(owners.map((owner) => [owner.id, owner]));
      const names = new Map(
        catalog.entries.map(({ source, id, name }) => [`${source}:${id}`, name])
      );
      return rows.flatMap((row) => {
        const owner = ownerOf.get(row.connectionId);
        // A connection connect no longer holds, or one disconnected, whose
        // sync goes with it: nothing to show.
        if (owner === undefined || owner.status === "disconnected") {
          return [];
        }
        // Their own must be theirs as connect has it too.
        if (row.own && owner.ownerUserId !== person.userId) {
          return [];
        }
        return [
          {
            connectionId: row.connectionId,
            name:
              names.get(`${owner.source}:${owner.provider}`) ?? owner.provider,
            account: owner.accountName,
            own: row.own,
            state: row.state,
            // Connect holds it as waiting to be connected again: what they
            // have to do, whatever the sync last said.
            attention:
              owner.status === "needs_reauth" ? "reconnect" : row.attention,
            items: row.items,
            syncedAt: row.syncedAt?.toISOString() ?? null,
          },
        ];
      });
    });
  }

  async upload(
    file: BrainUploadFile,
    readers: BrainUploadReaders,
    uploadId: string
  ): Promise<{ source: BrainSourceRef; version: number }> {
    return await withPerson(
      this.#check,
      async (person) =>
        await uploadToBrain(this.#env, person, file, readers, uploadId)
    );
  }

  async uploadVersion(
    uploadId: string,
    file: BrainUploadFile,
    versionId: string
  ): Promise<{ source: BrainSourceRef; version: number }> {
    return await withPerson(
      this.#check,
      async (person) =>
        await uploadVersionToBrain(this.#env, person, uploadId, file, versionId)
    );
  }

  async uploadOf(uploadId: string): Promise<BrainUpload | null> {
    return await withPerson(
      this.#check,
      async (person) => await brainUploadOf(this.#env, person, uploadId)
    );
  }

  async deleteUpload(uploadId: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await deleteBrainUpload(this.#env, person, uploadId);
    });
  }

  async sharedUploads(
    after?: BrainSharedUploadsAfter | null
  ): Promise<BrainSharedUploadPage> {
    return await withPerson(
      this.#check,
      async (person) => await sharedUploadsFor(this.#env, person, after)
    );
  }

  async sharedWithMe(
    after?: BrainSharedUploadsAfter | null
  ): Promise<BrainSharedWithMePage> {
    return await withPerson(
      this.#check,
      async (person) => await sharedWithMeFor(this.#env, person, after)
    );
  }
}
