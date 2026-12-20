import type { BrainStoreCursor } from "@grasp-os/shared/brain-memories";
import { brainSearchBudget } from "@grasp-os/shared/brain-sources";
import type {
  BrainConnectedSource,
  BrainLearned,
  BrainSearchMemory,
  BrainSearchPack,
  BrainSharedUploadPage,
  BrainSharedUploadsAfter,
  BrainSourceListed,
  BrainSourcePage,
  BrainSourceRef,
  BrainSourceText,
  BrainSourceVersionPage,
  BrainSourcesAfter,
  BrainSourcesApi,
  BrainUpload,
  BrainUploadFile,
  BrainUploadReaders,
  RunBookmark,
} from "@grasp-os/shared/brain-sources";

import { allowCapture, forgetCapture } from "../capture-forgetting.ts";
import { connectionOwnersOf } from "../connection-owners.ts";
import { CoreRpcTarget } from "../rpc-target.ts";
import { withPerson } from "../session-check.ts";
import type { SessionCheck } from "../session-check.ts";
import { keptOf } from "../shared-reads.ts";
import { cursorIn, cursorOut, entityOut, memoryOut } from "./memories-rpc.ts";
import { versionChangeAs } from "./memory-listing.ts";
import type { StoredMemory } from "./memory-listing.ts";
import type { RecalledMemory } from "./recall-contract.ts";
import { recallAs } from "./recall.ts";
import type { SourceRef } from "./source-keys.ts";
import {
  listSourcesAs,
  listVersionsAs,
  readSourceVersionAs,
  readableConnectionsOf,
  runBookmarkAs,
} from "./source-listing.ts";
import type { ListedSource } from "./source-listing.ts";
import { resultForBookmark } from "./source-producers.ts";
import {
  brainUploadOf,
  deleteBrainUpload,
  sharedUploadsFor,
  uploadToBrain,
  uploadVersionToBrain,
} from "./uploads.ts";

// The Brain's sources over `/rpc` (`session.brainSources`), for anyone
// signed in who is a member: each call is the Brain's own as that person
// (source-listing.ts), which reads them with the teams core counts them in
// now and answers only from what they may read. Search is `recallAs`
// with a fixed budget, its pack of passages and memories handed on as it
// is, and shown whole (sources-page.tsx): the page ranks nothing of its
// own, and nothing the budget was spent on is left out. Nothing here is
// audited per read, as `recallAs` isn't: what a source is and who may
// read it are the Brain's, and source-listing.ts checks every source and
// version it is given with its own rules. Uploads
// are brain/uploads.ts's, which checks the file, who may act on an upload
// and its readers, and audits each; forgetting one of their own captures,
// and letting its item be kept again, capture-forgetting.ts's, which
// checks the connection is theirs and audits each.

/**
 * `source` as core's Brain takes it: its own rules check the producer and
 * the id (source-keys.ts), so a value the page shouldn't send is refused
 * there.
 */
const refOf = (source: unknown): SourceRef =>
  // SAFETY: source-listing.ts checks every source it is given against its
  // own schema before naming anything for the Brain.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  source as SourceRef;

const listedOf = ({
  source,
  version,
  addedAt,
  firstLine,
  personal,
  versions,
  readAt,
}: ListedSource): BrainSourceListed => ({
  source,
  version,
  addedAt: addedAt.toISOString(),
  firstLine,
  personal,
  versions,
  ...(readAt === undefined ? {} : { readAt: readAt.toISOString() }),
});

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

  async runBookmark(
    runId: string,
    saved?: boolean
  ): Promise<RunBookmark | null> {
    return await withPerson(
      this.#check,
      async (person) =>
        await runBookmarkAs(
          this.#env,
          person.userId,
          resultForBookmark,
          runId,
          saved
        )
    );
  }

  async list(
    after?: BrainSourcesAfter | null,
    savedOnly = false
  ): Promise<BrainSourcePage> {
    return await withPerson(this.#check, async (person) => {
      // Where the page starts, as `list` answered it: source-listing.ts checks
      // it strictly (a time that is one, a source as its rules name one).
      const { sources, next } = await listSourcesAs(
        this.#env,
        person.userId,
        // Null, as a client may send for none, is none.
        after === undefined || after === null
          ? { savedOnly }
          : {
              savedOnly,
              after: {
                addedAt: new Date(after.addedAt),
                source: refOf(after.source),
              },
            }
      );
      return {
        sources: sources.map(listedOf),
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
      return read === null
        ? null
        : {
            source: read.source,
            version: read.version,
            addedAt: read.addedAt.toISOString(),
            text: read.text,
          };
    });
  }

  async learned(
    source: BrainSourceRef,
    version: number,
    next?: BrainStoreCursor | null
  ): Promise<BrainLearned | null> {
    return await withPerson(this.#check, async (person) => {
      // Shown as the Memories page shows memories (brain/memories-rpc.ts):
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
        items: items.map(({ evidenceWeek: _week, ...item }) => item),
        memories: memories
          .filter((memory) => memory.supersededBy === undefined)
          .map(shownOf),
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

  async forgetCapture(source: BrainSourceRef): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await forgetCapture(this.#env, person.userId, source);
    });
  }

  async allowCapture(source: BrainSourceRef): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await allowCapture(this.#env, person.userId, source);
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
}
