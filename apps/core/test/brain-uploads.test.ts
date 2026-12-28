import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import { brainExportsPath } from "@grasp-os/shared/brain-exports";
import type {
  BrainSharedUploadsAfter,
  BrainSourceRef,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { uploadMaxBytes } from "@grasp-os/shared/uploads";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { organizationId } from "../src/auth/membership-sql.ts";
import {
  addSource,
  eraseSource,
  recallAs,
  removeSource,
  workBrain,
} from "../src/brain/index.ts";
import { uploadSource } from "../src/brain/origins.ts";
import {
  completeOwedRemovals,
  deleteBrainUpload,
  uploadVersionToBrain,
} from "../src/brain/uploads.ts";
import {
  auditOutboxRejected,
  brainUploads,
  members,
  teamMembers,
  teams,
} from "../src/db/core/schema.ts";
import { inJurisdiction, workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { returnedOf, says, toolResults } from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { loseBrainReply } from "./brain-lost-reply.ts";
import { copyOfStore, restoreStore } from "./brain-store-copy.ts";
import { textOf } from "./brain-surfaces/probe.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { answeringProvider, fakeProvider } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";
import { loggedNowAndLater } from "./owed-erasures.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { callAuth, routed, signedInApi } from "./sign-in.ts";
import { conversationTurn } from "./teams-webhook.ts";

// Files uploaded straight into the Brain on Brain › Sources (GRA-1824),
// through core's RPC (`session.brainSources`), from the threat model on
// the issue: who may read an upload is only its uploader, a team they are
// in, or everyone, as they choose, and never more; leaving a team hides
// its uploads from the next question on; an upload someone may not read
// answers exactly as one that doesn't exist, whatever they ask of it; a
// new version is its uploader's alone and keeps its readers; a delete
// erases it for good before core forgets it (its uploader's for one theirs
// alone, an admin's for a shared one), or, its uploader's of one they
// shared, removes it, its history kept and read by no one (GRA-1877), so a
// failed erasure leaves it to delete again
// and an add after the erasure is refused; the audit log names IDs, never
// the file's name or words; without consent no model reads an upload's words, only the
// local extractor and the Brain's own index. Checks read what the person
// reads (a version, a search), which hold whichever store keeps what only
// they may read.

const idp = mockIdp();

/** Signing people in and reading files can be slow on CI. */
const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

/**
 * When the paging test's upload `index` was made: later than any made
 * through core, so they are the newest, four at each moment.
 */
const moment = (index: number): Date =>
  new Date(4_100_000_000_000 - Math.floor(index / 4) * 1000);

/** A word no other test's uploads hold, without a digit. */
const word = (): string =>
  `w${crypto
    .randomUUID()
    .replaceAll(/[^a-f]/gu, "")
    .slice(0, 10)}`;

/** WebVTT captions saying `text`: a file the extractor reads. */
const captions = (text: string): Uint8Array =>
  new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${text}\n`
  );

/** A file named `name` that says `text`. */
const fileOf = (text: string, name = `Notes ${word()}.vtt`) => ({
  name,
  bytes: captions(text),
});

/** An upload and model answers with both dated and undated facts. */
const travelPolicy = async () => {
  const name = word();
  const policy = `${name} requires approval for travel.`;
  const start = `The policy at ${name} starts on 2030-04-15.`;
  const renewal = `${name} renews next Friday.`;
  const provider = await answeringProvider((requests) => ({
    text: JSON.stringify(
      JSON.stringify(requests.at(-1)?.body).includes("You check statements")
        ? { supported: [0, 1, 2] }
        : {
            entities: [{ key: "c", kind: "customer", names: [name] }],
            memories: [
              {
                about: "c",
                type: "fact",
                statement: policy,
                quote: policy,
              },
              {
                about: "c",
                type: "fact",
                date: { kind: "date", date: "2030-04-15" },
                statement: start,
                quote: start,
              },
              {
                about: "c",
                type: "fact",
                attribute: "renewal_date",
                date: { kind: "phrase", phrase: "next Friday" },
                statement: renewal,
                quote: renewal,
              },
            ],
          }
    ),
    inputTokens: 50,
    outputTokens: 20,
  }));
  const file = fileOf(`${policy} ${start} ${renewal}`);
  return { name, policy, start, renewal, file, provider };
};

const me: BrainUploadReaders = { kind: "me" };
const everyone: BrainUploadReaders = { kind: "everyone" };
const teamReaders = (teamId: string): BrainUploadReaders => ({
  kind: "team",
  teamId,
});

const teamOf = async (...people: Person[]): Promise<string> => {
  const teamId = crypto.randomUUID();
  const db = drizzle(env.DB);
  await db.insert(teams).values({
    id: teamId,
    name: `Team ${teamId}`,
    organizationId,
    createdAt: new Date(),
  });
  for (const { userId } of people) {
    // oxlint-disable-next-line no-await-in-loop -- one member at a time
    await db.insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId,
      userId,
      createdAt: new Date(),
    });
  }
  return teamId;
};

const leave = async (teamId: string, { userId }: Person): Promise<void> => {
  await drizzle(env.DB)
    .delete(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
};

/**
 * What `person` finds searching for `asked` by its words or exactly: each
 * passage's source id. Hits by meaning alone are left out: recall adds
 * the nearest readable passages by meaning, whatever they hold.
 */
const found = async (person: Person, asked: string): Promise<string[]> => {
  const { items } = await person.api.brainSources.search(asked);
  return items.flatMap(({ source, found: how }) =>
    how === "meaning" ? [] : [source.id]
  );
};

/** The text of `version` of `source` as `person` reads it: null if not. */
const readAs = async (
  person: Person,
  source: BrainSourceRef,
  version = 1
): Promise<string | null> => {
  const read = await person.api.brainSources.read(source, version);
  return read?.text ?? null;
};

/** What `call` answered, or the code it was refused with. */
const outcome = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    return { value: await call() };
  } catch (error) {
    const code: unknown =
      typeof error === "object" && error !== null && "code" in error
        ? error.code
        : String(error);
    return { refused: code };
  }
};

/** Every way `person` can ask of the upload `uploadId`, each one's answer. */
const askedOf = async (person: Person, uploadId: string) => ({
  info: await person.api.brainSources.uploadOf(uploadId),
  version: await outcome(
    async () =>
      await person.api.brainSources.uploadVersion(
        uploadId,
        fileOf("Again"),
        crypto.randomUUID()
      )
  ),
  deleted: await outcome(async () => {
    await person.api.brainSources.deleteUpload(uploadId);
  }),
});

/** Each audit event of the upload `uploadId`, by action, in order. */
const eventsOf = async (uploadId: string) => {
  const events = await allEvents();
  return events.filter(({ target }) => target?.id === uploadId);
};

/** The actions of the audit events of the upload `uploadId`, in order. */
const actionsOf = async (uploadId: string): Promise<string[]> => {
  const events = await eventsOf(uploadId);
  return events.map(({ action }) => action);
};

/** The store that holds what more than one person may read. */
const sharedStore = () => env.BRAIN_STORE.getByName("brain");

/** That store, through the Brain's contract. */
const sharedBrain = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** How many events the drain has set aside as rejected (a conflict, say). */
const rejectedCount = async (): Promise<number> => {
  const rows = await drizzle(env.DB).select().from(auditOutboxRejected);
  return rows.length;
};

/** The rows core keeps of the upload `uploadId`. */
const rowsWith = async (uploadId: string) =>
  await drizzle(env.DB)
    .select()
    .from(brainUploads)
    .where(eq(brainUploads.id, uploadId));

/** Keep R2 unavailable through both the write and the receipt retry. */
const failBothBucketPuts = async (): Promise<void> => {
  await runInDurableObject(sharedStore(), (instance) => {
    const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The store has no env");
    }
    const bucket = env.BRAIN_OBJECTS;
    let failures = 0;
    Reflect.set(objectIn(instance), "env", {
      ...objectEnv,
      BRAIN_OBJECTS: {
        get: async (key: string) => await bucket.get(key),
        list: async (options: R2ListOptions) => await bucket.list(options),
        delete: async (keys: string | string[]) => {
          await bucket.delete(keys);
        },
        put: async () => {
          failures += 1;
          if (failures === 2) {
            Reflect.set(objectIn(instance), "env", objectEnv);
          }
          await Promise.resolve();
          throw new Error("R2 failed, by the test");
        },
      },
    });
  });
};

/**
 * `env` whose database runs `before` once, right before the first
 * statement whose SQL `matches` runs, alone or in a batch: a step of
 * someone else's landing between two of a call's own, every time.
 */
const interleaved = (matches: RegExp, before: () => Promise<void>): Env => {
  const real = env.DB;
  const originals = new WeakMap<object, D1PreparedStatement>();
  const marked = new WeakSet<object>();
  let ran = false;
  const beforeOnce = async (): Promise<void> => {
    if (!ran) {
      ran = true;
      await before();
    }
  };
  const wrap = (
    statement: D1PreparedStatement,
    isMarked: boolean
  ): D1PreparedStatement => {
    const runs = new Set(["run", "all", "raw", "first"]);
    const proxy = new Proxy(statement, {
      get: (target, property) => {
        if (property === "bind") {
          return (...values: unknown[]) =>
            wrap(target.bind(...values), isMarked);
        }
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        if (isMarked && runs.has(String(property))) {
          return async (...args: unknown[]): Promise<unknown> => {
            await beforeOnce();
            return await Reflect.apply(value, target, args);
          };
        }
        return (...args: unknown[]): unknown =>
          Reflect.apply(value, target, args);
      },
    });
    originals.set(proxy, statement);
    if (isMarked) {
      marked.add(proxy);
    }
    return proxy;
  };
  const database = new Proxy(real, {
    get: (target, property) => {
      if (property === "prepare") {
        return (query: string) =>
          wrap(target.prepare(query), matches.test(query));
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (statements.some((statement) => marked.has(statement))) {
            await beforeOnce();
          }
          return await target.batch(
            statements.map((statement) => originals.get(statement) ?? statement)
          );
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { ...env, DB: database };
};

/** The statement that marks an upload removed (brain/uploads.ts `removeUpload`). */
const marking = /^update "brain_uploads" set [^(]*"removed_at" = /iu;

/** The batch that completes a removal (brain/uploads.ts `completeRemoval`). */
const completing = /^update "brain_uploads" set "removal_owed"/iu;

/** The batch that forgets an erased upload's row (brain/uploads.ts `forgetErased`). */
const forgetting = /^delete from "brain_uploads"/iu;

/** The batch that records an upload's new version (brain/uploads.ts `addVersion`). */
const recordingVersion = /^update "brain_uploads" set [^(]*"version" = /iu;

/** Each event of the upload `uploadId` by action and who, with a removal's time and a delete's detail. */
const ledgerOf = async (uploadId: string) => {
  const events = await eventsOf(uploadId);
  return events.map(({ action, actor, at, detail }) => ({
    action,
    by: actor.type === "person" ? actor.userId : actor.type,
    ...(action === "brain.upload.removed" ? { at } : {}),
    ...(action === "brain.upload.deleted" ? { detail } : {}),
  }));
};

/**
 * A team's upload, shared by its uploader with a team-mate, for a removal
 * that is held part-way: what the tests of an owed removal remove.
 */
const sharedToRemove = async () => {
  const [uploader, mate] = await Promise.all([
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
  ]);
  const teamId = await teamOf(uploader, mate);
  const minutes = word();
  const { source } = await uploader.api.brainSources.upload(
    fileOf(`Board minutes ${minutes}`, "Board.vtt"),
    teamReaders(teamId),
    crypto.randomUUID()
  );
  return { uploader, mate, teamId, minutes, source };
};

/** The trigger that fails core's record of a completed removal, once set. */
const heldCompletion = "brain_uploads_test_holds_completion";

/** What core and the Brain say of an upload whose removal is owed or done. */
const removalOf = async ({
  mate,
  minutes,
  source,
}: Awaited<ReturnType<typeof sharedToRemove>>) => {
  const [row] = await rowsWith(source.id);
  const events = await eventsOf(source.id);
  return {
    row:
      row === undefined
        ? undefined
        : {
            removed: row.removedAt !== null,
            owed: row.removalOwed,
            name: row.name,
          },
    mateFinds: await found(mate, minutes),
    mateSees: await mate.api.brainSources.uploadOf(source.id),
    removed: events
      .filter(({ action }) => action === "brain.upload.removed")
      .map(({ at }) => at === row?.removedAt?.toISOString()),
    failed: events.filter(({ action }) => action.endsWith("_failed")).length,
  };
};

const store = async (statement: string) => {
  await runInDurableObject(sharedStore(), (_store, state) => {
    state.storage.sql.exec(statement);
  });
};

describe("uploading a file straight into the Brain", () => {
  it("finds a later passage by the uploaded file name", slow, async () => {
    const uploader = await signedInApi(idp, "user");
    const name = word();
    const { source } = await uploader.api.brainSources.upload(
      {
        name: `${name}.txt`,
        bytes: new TextEncoder().encode("Delivery by rail. ".repeat(90)),
      },
      me,
      crypto.randomUUID()
    );
    const { items } = await uploader.api.brainSources.search(name);
    expect(items).toContainEqual(
      expect.objectContaining({ source, position: 1, found: "words" })
    );
  });

  it(
    "keeps an upload for only me to its uploader: nobody else, an admin included, reads, finds or acts on it",
    slow,
    async () => {
      const [uploader, other, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const secret = word();
      const { source, version } = await uploader.api.brainSources.upload(
        fileOf(`Salary review ${secret}`, "Salary.vtt"),
        me,
        crypto.randomUUID()
      );
      const missing = crypto.randomUUID();

      expect({
        version,
        own: {
          found: await found(uploader, secret),
          read: await readAs(uploader, source),
          info: await uploader.api.brainSources.uploadOf(source.id),
        },
        other: {
          found: await found(other, secret),
          read: await readAs(other, source),
          asked: await askedOf(other, source.id),
        },
        admin: {
          found: await found(admin, secret),
          read: await readAs(admin, source),
          asked: await askedOf(admin, source.id),
        },
      }).toStrictEqual({
        version: 1,
        own: {
          found: [source.id],
          read: `Salary.vtt\n\n## 0:00\n\n(0:00) Salary review ${secret}`,
          info: {
            source,
            readers: me,
            mayAddVersion: true,
            deletes: "erase",
          },
        },
        other: {
          found: [],
          read: null,
          asked: await askedOf(other, missing),
        },
        admin: {
          found: [],
          read: null,
          asked: await askedOf(admin, missing),
        },
      });
    }
  );

  it(
    "keeps an upload for only me in its uploader's own store, lists it among their sources, and deletes it from there",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const { source } = await uploader.api.brainSources.upload(
        fileOf("A note to myself"),
        me,
        crypto.randomUUID()
      );
      const key = `upload:${source.id}`;
      const namespace = inJurisdiction(env, env.BRAIN_STORE);
      const kept = {
        shared: await brainOf(namespace).keyState(key),
        own: await personalBrainOf(namespace, uploader.userId).keyState(key),
      };
      const listedIds = async (): Promise<string[]> => {
        const { sources } = await uploader.api.brainSources.list();
        return sources.flatMap((each) =>
          each.source.id === source.id
            ? [`${each.source.id} ${each.personal}`]
            : []
        );
      };
      const listed = await listedIds();
      await uploader.api.brainSources.uploadVersion(
        source.id,
        fileOf("Another note", "Diary.vtt"),
        crypto.randomUUID()
      );
      // Its name is theirs alone too: kept in their own store, never here.
      const [row] = await rowsWith(source.id);
      // From the list, as the page deletes it: by the source it lists.
      const { sources } = await uploader.api.brainSources.list();
      const fromList = sources.find((each) => each.source.id === source.id);
      await uploader.api.brainSources.deleteUpload(fromList?.source.id ?? "");

      expect({
        kept,
        listed,
        nameInCore: row?.name,
        afterDelete: await listedIds(),
        ownAfter: await personalBrainOf(namespace, uploader.userId).keyState(
          key
        ),
      }).toStrictEqual({
        kept: { shared: "free", own: "held" },
        listed: [`${source.id} true`],
        nameInCore: null,
        afterDelete: [],
        ownAfter: "erased",
      });
    }
  );

  it(
    "refuses a file with no text, such as a scan without a text layer, and keeps nothing of it",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const response = await env.ASSETS.fetch(
        "https://assets/uploads/scan.pdf"
      );
      const scan = new Uint8Array(await response.arrayBuffer());

      expect({
        refused: await outcome(
          async () =>
            await uploader.api.brainSources.upload(
              { name: "Scan.pdf", bytes: scan },
              me,
              crypto.randomUUID()
            )
        ),
        kept: await drizzle(env.DB)
          .select()
          .from(brainUploads)
          .where(eq(brainUploads.uploadedBy, uploader.userId)),
      }).toStrictEqual({
        refused: { refused: "upload.no_text" },
        kept: [],
      });
    }
  );

  it(
    "lets a team's members find a team's upload, and stops once they leave the team, from the next question on, its uploader too, who can then neither reach nor remove it",
    slow,
    async () => {
      const [uploader, mate, stayer, outsider] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const teamId = await teamOf(uploader, mate, stayer);
      const minutes = word();
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Board minutes ${minutes}`),
        teamReaders(teamId),
        crypto.randomUUID()
      );
      const asMember = {
        found: await found(mate, minutes),
        info: await mate.api.brainSources.uploadOf(source.id),
      };
      const uploaderBefore = await uploader.api.brainSources.uploadOf(
        source.id
      );
      const outsiderFound = await found(outsider, minutes);
      await leave(teamId, mate);
      await leave(teamId, uploader);
      const missing = crypto.randomUUID();
      // Every way they could ask of it, a delete among them, as of an
      // upload nobody made: it takes nothing from the team.
      const uploaderAfter = await askedOf(uploader, source.id);
      const [row] = await rowsWith(source.id);

      expect({
        asMember,
        uploaderBefore: uploaderBefore?.deletes,
        outsider: outsiderFound,
        afterLeaving: {
          found: await found(mate, minutes),
          read: await readAs(mate, source),
          info: await mate.api.brainSources.uploadOf(source.id),
        },
        uploaderAfter,
        uploaderFinds: await found(uploader, minutes),
        stayerFinds: await found(stayer, minutes),
        removed: row?.removedAt ?? null,
      }).toStrictEqual({
        asMember: {
          found: [source.id],
          info: {
            source,
            readers: teamReaders(teamId),
            mayAddVersion: false,
            deletes: null,
          },
        },
        uploaderBefore: "remove",
        outsider: [],
        afterLeaving: { found: [], read: null, info: null },
        uploaderAfter: await askedOf(uploader, missing),
        uploaderFinds: [],
        stayerFinds: [source.id],
        removed: null,
      });
    }
  );

  it(
    "refuses readers that aren't the uploader's to choose, before anything is kept",
    slow,
    async () => {
      const [uploader, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const othersTeam = await teamOf(other);
      const leaked = word();
      const upload = async (readers: unknown) =>
        await outcome(
          async () =>
            await uploader.api.brainSources.upload(
              fileOf(`Planted ${leaked}`),
              // SAFETY: what a client outside TypeScript could send.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
              readers as BrainUploadReaders,
              crypto.randomUUID()
            )
        );
      const refused = { refused: "brain.upload_readers" };

      expect({
        othersTeam: await upload(teamReaders(othersTeam)),
        noTeam: await upload(teamReaders(crypto.randomUUID())),
        aPerson: await upload({ kind: "owner", personId: other.userId }),
        nobody: await upload({ kind: "none" }),
        foundByOther: await found(other, leaked),
        foundByUploader: await found(uploader, leaked),
        kept: await drizzle(env.DB)
          .select()
          .from(brainUploads)
          .where(eq(brainUploads.uploadedBy, uploader.userId)),
      }).toStrictEqual({
        othersTeam: refused,
        noTeam: refused,
        aPerson: refused,
        nobody: refused,
        foundByOther: [],
        foundByUploader: [],
        kept: [],
      });
    }
  );

  it(
    "refuses a file too large or not what its name says, and one without text",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const upload = async (file: { name: string; bytes: Uint8Array }) =>
        await outcome(
          async () =>
            await uploader.api.brainSources.upload(
              file,
              me,
              crypto.randomUUID()
            )
        );

      expect({
        tooLarge: await upload({
          name: "big.vtt",
          bytes: new Uint8Array(uploadMaxBytes + 1).fill(0x41),
        }),
        notCaptions: await upload({
          name: "notes.vtt",
          bytes: new TextEncoder().encode("Just text"),
        }),
        noType: await upload({ name: "notes.jpg", bytes: captions("Hello") }),
        noText: await upload({
          name: "empty.vtt",
          bytes: new TextEncoder().encode("WEBVTT\n"),
        }),
      }).toStrictEqual({
        tooLarge: { refused: "upload.too_large" },
        notCaptions: { refused: "upload.unsupported" },
        noType: { refused: "upload.unsupported" },
        noText: { refused: "upload.no_text" },
      });
    }
  );

  it(
    "adds the uploader's next version for the same readers, keeps the one before as history, and lets nobody else add one",
    slow,
    async () => {
      const [uploader, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const [first, second] = [word(), word()];
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Handbook ${first}`, "Handbook.vtt"),
        everyone,
        crypto.randomUUID()
      );
      const next = await uploader.api.brainSources.uploadVersion(
        source.id,
        fileOf(`Handbook ${second}`, "Handbook 2.vtt"),
        crypto.randomUUID()
      );

      expect({
        next,
        current: await found(other, second),
        replaced: await found(other, first),
        history: await readAs(other, source, 1),
        named: await found(other, "Handbook 2.vtt"),
        info: await other.api.brainSources.uploadOf(source.id),
        byOther: await outcome(
          async () =>
            await other.api.brainSources.uploadVersion(
              source.id,
              fileOf("Overwritten"),
              crypto.randomUUID()
            )
        ),
      }).toStrictEqual({
        next: { source, version: 2 },
        current: [source.id],
        replaced: [],
        history: `Handbook.vtt\n\n## 0:00\n\n(0:00) Handbook ${first}`,
        named: [source.id],
        info: {
          source,
          readers: everyone,
          mayAddVersion: false,
          deletes: null,
        },
        byOther: { refused: "brain.upload_not_allowed" },
      });
    }
  );

  it(
    "keeps a retried new version the version it made, even after a later version, and refuses its id sent again with another file",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Policy ${word()}`, "Policy.vtt"),
        everyone,
        crypto.randomUUID()
      );
      const [second, third] = [word(), word()];
      const secondId = crypto.randomUUID();
      const secondFile = fileOf(`Policy ${second}`, "Policy 2.vtt");
      await uploader.api.brainSources.uploadVersion(
        source.id,
        secondFile,
        secondId
      );
      await uploader.api.brainSources.uploadVersion(
        source.id,
        fileOf(`Policy ${third}`, "Policy 3.vtt"),
        crypto.randomUUID()
      );

      // The second's answer was lost, and the page sends it again.
      const retried = await uploader.api.brainSources.uploadVersion(
        source.id,
        secondFile,
        secondId
      );
      const otherFile = await outcome(
        async () =>
          await uploader.api.brainSources.uploadVersion(
            source.id,
            fileOf(`Policy ${word()}`, "Policy 4.vtt"),
            secondId
          )
      );
      const badIds = [
        await outcome(
          async () =>
            await uploader.api.brainSources.uploadVersion(
              source.id,
              secondFile,
              source.id
            )
        ),
        await outcome(
          async () =>
            await uploader.api.brainSources.uploadVersion(
              source.id,
              secondFile,
              "v2"
            )
        ),
      ];
      const { versions } = await uploader.api.brainSources.versions(source);
      const [row] = await rowsWith(source.id);
      const actions = await actionsOf(source.id);

      expect({
        retried,
        otherFile,
        badIds,
        versions: versions.length,
        current: await found(uploader, third),
        // The retry changed nothing: the current file's name stays, and
        // each version was audited as added once.
        name: row?.name,
        added: actions.filter((action) => action === "brain.upload.added")
          .length,
      }).toStrictEqual({
        retried: { source, version: 2 },
        otherFile: { refused: "brain.upload_other_file" },
        // Its first version's change, and no UUID.
        badIds: [{ refused: "upload.invalid" }, { refused: "upload.invalid" }],
        versions: 3,
        current: [source.id],
        name: "Policy 3.vtt",
        added: 3,
      });
    }
  );

  it(
    "lets an admin delete a shared upload, erasing it for everyone, and the uploader delete their own",
    slow,
    async () => {
      const [uploader, other, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const [shared, own] = [word(), word()];
      const sharedUpload = await uploader.api.brainSources.upload(
        fileOf(`Price list ${shared}`),
        everyone,
        crypto.randomUUID()
      );
      const ownUpload = await uploader.api.brainSources.upload(
        fileOf(`Diary ${own}`),
        me,
        crypto.randomUUID()
      );
      const adminSees = await admin.api.brainSources.uploadOf(
        sharedUpload.source.id
      );
      await admin.api.brainSources.deleteUpload(sharedUpload.source.id);
      await uploader.api.brainSources.deleteUpload(ownUpload.source.id);

      expect({
        adminSees: adminSees?.deletes,
        shared: {
          found: [await found(other, shared), await found(uploader, shared)],
          read: await readAs(uploader, sharedUpload.source),
          info: await uploader.api.brainSources.uploadOf(
            sharedUpload.source.id
          ),
        },
        own: {
          found: await found(uploader, own),
          read: await readAs(uploader, ownUpload.source),
        },
        again: await outcome(async () => {
          await uploader.api.brainSources.deleteUpload(ownUpload.source.id);
        }),
      }).toStrictEqual({
        adminSees: "erase",
        shared: { found: [[], []], read: null, info: null },
        own: { found: [], read: null },
        again: { refused: "brain.upload_not_found" },
      });
    }
  );

  it(
    "leaves an upload whose erasure failed as it was, to delete again",
    slow,
    async () => {
      const [uploader, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const teamId = await teamOf(uploader);
      const kept = word();
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Contract ${kept}`),
        teamReaders(teamId),
        crypto.randomUUID()
      );
      await failBothBucketPuts();

      const failed = await outcome(async () => {
        await admin.api.brainSources.deleteUpload(source.id);
      });
      const afterFailure = await uploader.api.brainSources.uploadOf(source.id);
      await admin.api.brainSources.deleteUpload(source.id);

      expect({
        failed,
        afterFailure: afterFailure?.source,
        afterRetry: {
          info: await uploader.api.brainSources.uploadOf(source.id),
          found: await found(uploader, kept),
        },
        actions: await actionsOf(source.id),
      }).toStrictEqual({
        failed: { refused: "internal.unexpected" },
        afterFailure: source,
        afterRetry: { info: null, found: [] },
        actions: [
          "brain.upload.added",
          "brain.upload.delete_failed",
          "brain.upload.deleted",
        ],
      });
    }
  );

  it(
    "refuses a version added after its upload was erased, and forgets the upload with the refusal",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const late = word();
      const { source } = await uploader.api.brainSources.upload(
        fileOf("Draft"),
        everyone,
        crypto.randomUUID()
      );
      // Erased, but core never forgot the upload: as a delete whose
      // erasure returned and whose forgetting failed, or a version whose
      // file was read while the delete ran.
      await eraseSource(env, {
        source,
        readers: { kind: "everyone" },
        reason: "deleted",
      });

      const added = await outcome(
        async () =>
          await uploader.api.brainSources.uploadVersion(
            source.id,
            fileOf(`Late ${late}`),
            crypto.randomUUID()
          )
      );
      const foundLate = await found(uploader, late);

      expect({
        added,
        foundLate,
        info: await uploader.api.brainSources.uploadOf(source.id),
        deletedAgain: await outcome(async () => {
          await uploader.api.brainSources.deleteUpload(source.id);
        }),
        actions: await actionsOf(source.id),
      }).toStrictEqual({
        added: { refused: "brain.upload_deleted" },
        foundLate: [],
        info: null,
        deletedAgain: { refused: "brain.upload_not_found" },
        actions: ["brain.upload.added", "brain.upload.refused"],
      });
    }
  );

  it(
    "audits each upload by IDs, never by its file's name or words",
    slow,
    async () => {
      const [uploader, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const teamId = await teamOf(uploader);
      const [inName, inText] = [word(), word()];
      const file = fileOf(`Merger plan ${inText}`, `Merger ${inName}.vtt`);
      const readers = teamReaders(teamId);
      // The upload and event IDs are a fixed pair from before extraction.
      const id = "f4b73de8-03d4-47f1-bd1f-313cd58052a8";
      const { source } = await uploader.api.brainSources.upload(
        file,
        readers,
        id
      );
      const before = await eventsOf(id);
      const rejected = await rejectedCount();
      await uploader.api.brainSources.upload(
        { ...file, extractMemories: false },
        readers,
        id
      );
      await expect(eventsOf(id)).resolves.toStrictEqual(before);
      await expect(rejectedCount()).resolves.toBe(rejected);
      await admin.api.brainSources.deleteUpload(source.id);
      const events = await eventsOf(source.id);

      expect({
        actions: events.map(({ action }) => action),
        addedId: events[0]?.id,
        added: events[0]?.detail,
        deleted: events[1]?.detail,
        leaked: [inName, inText].filter((each) =>
          textOf(events).includes(each)
        ),
      }).toStrictEqual({
        actions: ["brain.upload.added", "brain.upload.deleted"],
        addedId: "12087c37-664a-524b-b5ef-0e27cb3f5dd3",
        added: {
          readers: "team",
          teamId,
          mediaType: "text/vtt",
          bytes: captions(`Merger plan ${inText}`).byteLength,
          version: 1,
        },
        deleted: { readers: "team" },
        leaked: [],
      });
    }
  );

  it(
    "settles an upload and its erasure once when both replies are lost",
    slow,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const uploadId = crypto.randomUUID();
      const file = fileOf("Travel policy");
      await loseBrainReply("brain", "addSource");
      const added = await admin.api.brainSources.upload(
        file,
        everyone,
        uploadId
      );
      const again = await admin.api.brainSources.upload(
        file,
        everyone,
        uploadId
      );
      const versions = await admin.api.brainSources.versions(added.source);
      await loseBrainReply("brain", "eraseSource");
      await admin.api.brainSources.deleteUpload(uploadId);
      expect({
        added,
        again,
        versions: versions.versions.map(({ version }) => version),
        actions: await actionsOf(uploadId),
        remaining: await rowsWith(uploadId),
      }).toStrictEqual({
        added: { source: uploadSource(uploadId), version: 1 },
        again: added,
        versions: [1],
        actions: ["brain.upload.added", "brain.upload.deleted"],
        remaining: [],
      });
    }
  );

  it.each([false, true])(
    "holds an upload to its original extraction choice (%s) after both replies are lost",
    async (extractMemories) => {
      const uploader = await signedInApi(idp, "user");
      const { file, provider, name } = await travelPolicy();
      const id = crypto.randomUUID();
      const send = async (choice: boolean) =>
        await uploader.api.brainSources.upload(
          { ...file, extractMemories: choice },
          me,
          id
        );
      await loseBrainReply(`person:${uploader.userId}`, "addSource", 2);
      await expect(send(extractMemories)).rejects.toMatchObject({
        code: "internal.unexpected",
      });
      await expect(send(!extractMemories)).rejects.toMatchObject({
        code: "brain.upload_other_file",
      });
      await brainWorkedNow();
      await send(extractMemories);
      const events = await eventsOf(id);
      expect({
        sent: provider.requests.some(({ body }) =>
          JSON.stringify(body).includes(name)
        ),
        actions: events.map(({ action }) => action),
        consent: events.at(-1)?.detail?.extractMemories,
      }).toStrictEqual({
        sent: extractMemories,
        actions: [
          "brain.upload.failed",
          "brain.upload.refused",
          "brain.upload.added",
        ],
        consent: extractMemories ? true : undefined,
      });
    },
    slow.timeout
  );

  it(
    "records consent once when the same private file is submitted again and erases its memories with it",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const { name, policy, start, renewal, file, provider } =
        await travelPolicy();
      const consentAt = new Date();
      const uploadedAt = new Date(consentAt.getTime() - 60_000);
      vi.useFakeTimers({ toFake: ["Date"], now: uploadedAt });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { source } = await uploader.api.brainSources.upload(
        file,
        me,
        crypto.randomUUID()
      );
      await brainWorkedNow();
      const before = await eventsOf(source.id);
      expect({
        sent: provider.requests.some(({ body }) =>
          JSON.stringify(body).includes(name)
        ),
        choices: before.map(({ detail }) => detail?.extractMemories),
      }).toStrictEqual({ sent: false, choices: [undefined] });

      const rejected = await rejectedCount();
      const change = crypto.randomUUID();
      const grant = async () =>
        await uploader.api.brainSources.uploadVersion(
          source.id,
          { ...file, extractMemories: true },
          change
        );
      vi.setSystemTime(consentAt);
      await loseBrainReply(`person:${uploader.userId}`, "addSource");
      await expect(grant()).resolves.toStrictEqual({ source, version: 1 });
      await brainWorkedNow();
      const events = await eventsOf(source.id);
      expect(events).toMatchObject([
        {
          action: "brain.upload.added",
          at: uploadedAt.toISOString(),
          detail: { version: 1 },
        },
        {
          action: "brain.upload.added",
          at: consentAt.toISOString(),
          detail: { version: 1, extractMemories: true },
        },
      ]);
      vi.setSystemTime(consentAt.getTime() + 60_000);
      await grant();
      expect({
        events: await eventsOf(source.id),
        rejected: await rejectedCount(),
        leaked: [file.name, name].filter((each) =>
          textOf(events).includes(each)
        ),
      }).toStrictEqual({ events, rejected, leaked: [] });

      const reader = { person: uploader.userId, groups: [] };
      const own = personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        uploader.userId
      );
      const {
        entities: [entity],
      } = await own.findEntities({ reader, name });
      const read = async () => {
        const { memories } = await own.readMemories({
          reader,
          entity: entity?.id ?? "",
        });
        return memories.map((memory) => memory.statement);
      };
      const kept = await read();
      const shared = await sharedBrain().findEntities({ reader, name });
      await uploader.api.brainSources.deleteUpload(source.id);
      expect({
        kept: kept.toSorted(),
        shared: shared.entities,
        after: await read(),
      }).toStrictEqual({
        kept: [policy, start, renewal].toSorted(),
        shared: [],
        after: [],
      });
    }
  );

  it(
    "draws policy facts for the chosen team only with consent and keeps relative dates literal",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const teamId = await teamOf(uploader);
      const { name, policy, start, renewal, file, provider } =
        await travelPolicy();
      const { source } = await uploader.api.brainSources.upload(
        { ...file, extractMemories: true },
        teamReaders(teamId),
        crypto.randomUUID()
      );
      await expect(found(uploader, name)).resolves.toContain(source.id);
      await expect(eventsOf(source.id)).resolves.toMatchObject([
        { action: "brain.upload.added", detail: { extractMemories: true } },
      ]);
      await brainWorkedNow();
      const reader = { person: uploader.userId, groups: [`team:${teamId}`] };
      const {
        entities: [entity],
      } = await sharedBrain().findEntities({ reader, name });
      const { memories } = await sharedBrain().readMemories({
        reader,
        entity: entity?.id ?? "",
      });
      const outside = await sharedBrain().findEntities({
        reader: { person: crypto.randomUUID(), groups: [] },
        name,
      });
      expect({
        sent: provider.requests.filter(({ body }) =>
          JSON.stringify(body).includes(name)
        ).length,
        outside: outside.entities,
        facts: Object.fromEntries(
          memories.map(({ statement, value, speaker }) => [
            statement,
            { value, speaker },
          ])
        ),
      }).toStrictEqual({
        sent: 2,
        outside: [],
        facts: {
          [renewal]: { value: "next Friday", speaker: { kind: "outside" } },
          [policy]: { value: null, speaker: { kind: "outside" } },
          [start]: { value: "2030-04-15", speaker: { kind: "outside" } },
        },
      });
      await uploader.api.brainSources.deleteUpload(source.id);
      await expect(
        sharedBrain().readMemories({
          reader,
          entity: entity?.id ?? "",
        })
      ).resolves.toMatchObject({ memories: [] });
    }
  );

  it(
    "indexes direct uploads and replacements locally while extracting facts from eligible run output",
    slow,
    async () => {
      const [uploader, mate] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await teamOf(uploader, mate);
      const first = "originalcobalt";
      const amended = "revisedtopaz";
      const own = "privatequartz";
      const company = "publiczircon";
      const drawn = "runemerald";
      const provider = await fakeProvider({
        text: JSON.stringify({ entities: [], memories: [] }),
        inputTokens: 1,
        outputTokens: 1,
      });
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Contract ${first}`),
        teamReaders(teamId),
        crypto.randomUUID()
      );
      // A replacement retires the first version's pending work.
      await brainWorkedNow();
      await expect(found(mate, first)).resolves.toStrictEqual([source.id]);
      await uploader.api.brainSources.uploadVersion(
        source.id,
        { ...fileOf(`Contract as amended ${amended}`), extractMemories: false },
        crypto.randomUUID()
      );
      const mine = await uploader.api.brainSources.upload(
        fileOf(`Notes ${own}`),
        me,
        crypto.randomUUID()
      );
      const shared = await uploader.api.brainSources.upload(
        fileOf(`Handbook ${company}`),
        everyone,
        crypto.randomUUID()
      );
      // A run's output for the same team, which the Brain draws from: the
      // same work reaches the model.
      await addSource(env, {
        source: { producer: "run", id: crypto.randomUUID() },
        change: crypto.randomUUID(),
        text: `Run output ${drawn}`,
        readers: { kind: "team", teamId },
        said: { by: { kind: "system" }, at: new Date(), priority: "asked" },
      });
      await brainWorkedNow();
      const sent = provider.requests.map(
        ({ body }) => JSON.stringify(body) ?? ""
      );

      expect({
        drawn: sent.some((body) => body.includes(drawn)),
        uploaded: [first, amended, own, company].filter((each) =>
          sent.some((body) => body.includes(each))
        ),
        companyFinds: await found(mate, company),
        mateFinds: await found(mate, amended),
        uploaderFinds: await found(uploader, own),
      }).toStrictEqual({
        drawn: true,
        uploaded: [],
        companyFinds: [shared.source.id],
        mateFinds: [source.id],
        uploaderFinds: [mine.source.id],
      });
    }
  );

  it(
    "lets a shared upload's uploader remove it, out of use for everyone and them too with its history kept, refuses a team-mate, and lets an admin outside the team see it removed and erase it, never its text",
    slow,
    async () => {
      const [uploader, mate, admin, stranger] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await teamOf(uploader, mate);
      const [secret, later] = [word(), word()];
      const shared = await uploader.api.brainSources.upload(
        fileOf(`Payroll plan ${secret}`, "Payroll.vtt"),
        teamReaders(teamId),
        crypto.randomUUID()
      );
      const { id } = shared.source;
      await uploader.api.brainSources.uploadVersion(
        id,
        fileOf(`Payroll plan ${later}`, "Payroll 2.vtt"),
        crypto.randomUUID()
      );
      const missing = crypto.randomUUID();
      /** How many versions of it the Brain keeps. */
      const versionsKept = async () =>
        await runInDurableObject(
          sharedStore(),
          (_store, state) =>
            state.storage.sql
              .exec<{ count: number }>(
                "SELECT count(*) AS count FROM source_versions WHERE source = ?",
                `upload:${id}`
              )
              .one().count
        );

      const [uploaderSees, mateSees] = await Promise.all([
        uploader.api.brainSources.uploadOf(id),
        mate.api.brainSources.uploadOf(id),
      ]);
      const sees = {
        uploader: uploaderSees?.deletes,
        mate: mateSees?.deletes,
      };
      const refused = await outcome(async () => {
        await mate.api.brainSources.deleteUpload(id);
      });
      const rowsAfterRefusal = await rowsWith(id);
      const afterRefusal = {
        rows: rowsAfterRefusal.length,
        mateFinds: await found(mate, later),
      };
      await uploader.api.brainSources.deleteUpload(id);
      const [row] = await rowsWith(id);
      const removed = {
        row:
          row === undefined
            ? undefined
            : { name: row.name, removed: row.removedAt !== null },
        versions: await versionsKept(),
        found: [
          await found(uploader, secret),
          await found(uploader, later),
          await found(mate, later),
        ],
        read: [
          await readAs(uploader, shared.source, 1),
          await readAs(mate, shared.source, 2),
        ],
        asUploader: await askedOf(uploader, id),
        asMate: await askedOf(mate, id),
        asStranger: await askedOf(stranger, id),
      };
      // The admin isn't in the team: the listing shows it removed, without
      // its name, and never its text.
      const listing = await admin.api.brainSources.sharedUploads();
      const listed = listing.uploads.find(({ source }) => source.id === id);
      const adminSees = await admin.api.brainSources.uploadOf(id);
      await admin.api.brainSources.deleteUpload(id);
      await workBrain(env, new Date(), noProducers);
      const rowsAfterErase = await rowsWith(id);
      const events = await eventsOf(id);
      const detailOf = (action: string) =>
        events.find((event) => event.action === action)?.detail;

      expect({
        sees,
        refused,
        afterRefusal,
        removed,
        listed:
          listed === undefined
            ? undefined
            : {
                ...listed,
                uploadedAt: "",
                removedAt: listed.removedAt === null ? null : "",
              },
        adminSees,
        textInReplies: [secret, later, "Payroll"].some((said) =>
          textOf([listing, adminSees]).includes(said)
        ),
        afterErase: {
          rows: rowsAfterErase.length,
          versions: await versionsKept(),
          key: await brainOf(inJurisdiction(env, env.BRAIN_STORE)).keyState(
            `upload:${id}`
          ),
        },
        actions: events.map(({ action }) => action),
        details: {
          refused: detailOf("brain.upload.refused"),
          removed: detailOf("brain.upload.removed"),
          deleted: detailOf("brain.upload.deleted"),
        },
      }).toStrictEqual({
        sees: { uploader: "remove", mate: null },
        refused: { refused: "brain.upload_not_allowed" },
        afterRefusal: { rows: 1, mateFinds: [id] },
        removed: {
          // Its file's name goes from core's row: no one reads it.
          row: { name: null, removed: true },
          // Its history stays in the Brain, read by no one.
          versions: 2,
          found: [[], [], []],
          read: [null, null],
          asUploader: await askedOf(uploader, missing),
          asMate: await askedOf(mate, missing),
          asStranger: await askedOf(stranger, missing),
        },
        listed: {
          source: shared.source,
          name: null,
          readers: teamReaders(teamId),
          teamName: `Team ${teamId}`,
          uploaderName: String(uploader.person.name),
          uploadedAt: "",
          removedAt: "",
        },
        adminSees: {
          source: shared.source,
          readers: teamReaders(teamId),
          mayAddVersion: false,
          deletes: "erase",
        },
        textInReplies: false,
        afterErase: { rows: 0, versions: 0, key: "erased" },
        actions: [
          "brain.upload.added",
          "brain.upload.added",
          "brain.upload.refused",
          "brain.upload.removed",
          "brain.upload.deleted",
        ],
        details: {
          refused: { reason: "not_allowed", readers: "team" },
          removed: { readers: "team", teamId },
          deleted: { readers: "team", removed: true },
        },
      });
    }
  );

  it(
    "refuses a new version or a retried first upload the Brain's removal lands before, as its key is closed, and records the removal once however often it is asked",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const uploadId = crypto.randomUUID();
      const rota = word();
      const first = fileOf(`Rota ${rota}`, "Rota.vtt");
      const { source } = await uploader.api.brainSources.upload(
        first,
        everyone,
        uploadId
      );
      // A delete's removal landed in the Brain between a new version's
      // check of core's row and its add, before the row was marked.
      await removeSource(env, { source, readers: { kind: "everyone" } });

      const version = await outcome(
        async () =>
          await uploader.api.brainSources.uploadVersion(
            uploadId,
            fileOf(`Rota ${word()}`, "Rota 2.vtt"),
            crypto.randomUUID()
          )
      );
      const retried = await outcome(
        async () =>
          await uploader.api.brainSources.upload(first, everyone, uploadId)
      );
      const rowsKept = await rowsWith(uploadId);
      const keptRow = rowsKept.length;
      // Its uploader's delete finishes the removal; two at once mark it once.
      await Promise.all([
        uploader.api.brainSources.deleteUpload(uploadId),
        uploader.api.brainSources.deleteUpload(uploadId).catch(() => null),
      ]);
      const afterRemoval = await outcome(
        async () =>
          await uploader.api.brainSources.upload(first, everyone, uploadId)
      );
      const events = await eventsOf(uploadId);

      expect({
        version,
        retried,
        keptRow,
        afterRemoval,
        found: await found(uploader, rota),
        actions: events.map(({ action }) => action),
        reasons: events.flatMap(({ detail }) =>
          typeof detail?.reason === "string" ? [detail.reason] : []
        ),
      }).toStrictEqual({
        version: { refused: "brain.upload_deleted" },
        retried: { refused: "brain.upload_retry_refused" },
        keptRow: 1,
        afterRemoval: { refused: "brain.upload_retry_refused" },
        found: [],
        actions: [
          "brain.upload.added",
          "brain.upload.refused",
          "brain.upload.refused",
          "brain.upload.removed",
          "brain.upload.refused",
        ],
        reasons: ["removed", "removed", "id_taken"],
      });
    }
  );

  it(
    "completes a removal whose record failed after the Brain took it, by the clock, with its one event",
    slow,
    async () => {
      const removing = await sharedToRemove();
      await env.DB.exec(
        `CREATE TRIGGER ${heldCompletion} BEFORE UPDATE OF removal_owed ON brain_uploads WHEN OLD.removal_owed = 1 AND NEW.removal_owed = 0 BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
      );
      let refused: unknown;
      let owed: unknown;
      let told: unknown;
      try {
        refused = await outcome(async () => {
          await removing.uploader.api.brainSources.deleteUpload(
            removing.source.id
          );
        });
        await completeOwedRemovals(env);
        owed = await removalOf(removing);
        told = await loggedNowAndLater(
          "brain.upload.removal_owed",
          { uploadId: removing.source.id },
          async () => {
            await completeOwedRemovals(env);
          }
        );
      } finally {
        await env.DB.exec(`DROP TRIGGER IF EXISTS ${heldCompletion}`);
      }
      await completeOwedRemovals(env);
      await completeOwedRemovals(env);

      expect({
        refused,
        owed,
        told,
        done: await removalOf(removing),
      }).toStrictEqual({
        refused: { refused: "internal.unexpected" },
        told: { now: ["warn"], later: ["error"] },
        // Out of use in the Brain, and owed in core: no event yet, and
        // none that says it failed.
        owed: {
          row: { removed: true, owed: true, name: null },
          mateFinds: [],
          mateSees: null,
          removed: [],
          failed: 0,
        },
        done: {
          row: { removed: true, owed: false, name: null },
          mateFinds: [],
          mateSees: null,
          // One event, at the time its uploader removed it.
          removed: [true],
          failed: 0,
        },
      });
    }
  );

  it(
    "completes a newer owed removal in the same clock run as an older one whose Brain call keeps failing, which stays owed",
    slow,
    async () => {
      const older = await sharedToRemove();
      const newer = await sharedToRemove();
      const holdAll = "removed_sources_test_holds_every_removal";
      const holdOlder = "removed_sources_test_holds_the_older";
      // Both owed: the Brain takes neither removal.
      await store(
        `CREATE TRIGGER ${holdAll} BEFORE INSERT ON removed_sources BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
      );
      try {
        for (const { uploader, source } of [older, newer]) {
          // oxlint-disable-next-line no-await-in-loop -- the older first
          await outcome(async () => {
            await uploader.api.brainSources.deleteUpload(source.id);
          });
        }
      } finally {
        await store(`DROP TRIGGER IF EXISTS ${holdAll}`);
      }
      // Then the older one's alone keeps failing, through the clock's run.
      await store(
        `CREATE TRIGGER ${holdOlder} BEFORE INSERT ON removed_sources WHEN NEW.source = 'upload:${older.source.id}' BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
      );
      let run;
      try {
        await completeOwedRemovals(env);
        run = {
          older: await removalOf(older),
          newer: await removalOf(newer),
        };
      } finally {
        await store(`DROP TRIGGER IF EXISTS ${holdOlder}`);
      }
      await completeOwedRemovals(env);

      expect({ run, older: await removalOf(older) }).toStrictEqual({
        run: {
          older: {
            row: { removed: true, owed: true, name: null },
            mateFinds: [older.source.id],
            mateSees: null,
            removed: [],
            failed: 0,
          },
          newer: {
            row: { removed: true, owed: false, name: null },
            mateFinds: [],
            mateSees: null,
            removed: [true],
            failed: 0,
          },
        },
        older: {
          row: { removed: true, owed: false, name: null },
          mateFinds: [],
          mateSees: null,
          removed: [true],
          failed: 0,
        },
      });
    }
  );

  it(
    "keeps a removal the Brain failed owed, its upload gone from core, and completes it by the clock once the Brain takes it",
    slow,
    async () => {
      const removing = await sharedToRemove();
      const held = "removed_sources_test_holds";
      await runInDurableObject(sharedStore(), (_store, state) => {
        state.storage.sql.exec(
          `CREATE TRIGGER ${held} BEFORE INSERT ON removed_sources BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
        );
      });
      let refused: unknown;
      let owed: Awaited<ReturnType<typeof removalOf>> | undefined;
      try {
        refused = await outcome(async () => {
          await removing.uploader.api.brainSources.deleteUpload(
            removing.source.id
          );
        });
        await completeOwedRemovals(env);
        owed = await removalOf(removing);
      } finally {
        await runInDurableObject(sharedStore(), (_store, state) => {
          state.storage.sql.exec(`DROP TRIGGER IF EXISTS ${held}`);
        });
      }
      const asUploader = await removing.uploader.api.brainSources.uploadOf(
        removing.source.id
      );
      await completeOwedRemovals(env);

      expect({
        refused,
        owed: { ...owed, mateFinds: undefined },
        asUploader,
        done: await removalOf(removing),
      }).toStrictEqual({
        refused: { refused: "internal.unexpected" },
        // Gone from core at once; the Brain answers as before until it
        // takes the removal (the PR's Known gaps).
        owed: {
          row: { removed: true, owed: true, name: null },
          mateFinds: undefined,
          mateSees: null,
          removed: [],
          failed: 0,
        },
        asUploader: null,
        done: {
          row: { removed: true, owed: false, name: null },
          mateFinds: [],
          mateSees: null,
          removed: [true],
          failed: 0,
        },
      });
    }
  );

  it(
    "records nothing failed for a removal the Brain took whose answer was lost, and completes it by the clock with its one event",
    slow,
    async () => {
      const removing = await sharedToRemove();
      // The store's removal runs and commits, and its answer is lost on
      // the way back: once, for this call alone.
      const original: unknown = await runInDurableObject(
        sharedStore(),
        (instance) => {
          const prototype: unknown = Reflect.getPrototypeOf(instance);
          if (prototype === null || typeof prototype !== "object") {
            throw new TypeError("The store has no class");
          }
          const taken: unknown = Reflect.get(prototype, "removeSources");
          if (typeof taken !== "function") {
            throw new TypeError("The store removes nothing");
          }
          Reflect.set(
            prototype,
            "removeSources",
            async function lost(this: object, request: unknown) {
              Reflect.set(prototype, "removeSources", taken);
              await Reflect.apply(taken, this, [request]);
              throw new Error("The answer was lost, by the test");
            }
          );
          return taken;
        }
      );
      let refused: unknown;
      try {
        refused = await outcome(async () => {
          await removing.uploader.api.brainSources.deleteUpload(
            removing.source.id
          );
        });
      } finally {
        await runInDurableObject(sharedStore(), (instance) => {
          Reflect.set(
            Object.getPrototypeOf(instance),
            "removeSources",
            original
          );
        });
      }
      const lost = await removalOf(removing);
      await completeOwedRemovals(env);

      expect({ refused, lost, done: await removalOf(removing) }).toStrictEqual({
        refused: { refused: "internal.unexpected" },
        lost: {
          row: { removed: true, owed: true, name: null },
          mateFinds: [],
          mateSees: null,
          removed: [],
          failed: 0,
        },
        done: {
          row: { removed: true, owed: false, name: null },
          mateFinds: [],
          mateSees: null,
          removed: [true],
          failed: 0,
        },
      });
    }
  );

  it(
    "refuses a removal when its uploader leaves the team between core's check and the statement that records it, changing nothing",
    slow,
    async () => {
      const { uploader, mate, teamId, minutes, source } =
        await sharedToRemove();
      const identity = await uploader.api.whoami();
      let left = false;
      const leaving = interleaved(marking, async () => {
        left = true;
        await leave(teamId, uploader);
      });

      const refused = await outcome(async () => {
        await deleteBrainUpload(leaving, identity, source.id);
      });
      const [row] = await rowsWith(source.id);
      const mateSees = await mate.api.brainSources.uploadOf(source.id);

      expect({
        left,
        refused,
        row: {
          removed: row?.removedAt !== null,
          owed: row?.removalOwed,
          name: row?.name,
        },
        mateFinds: await found(mate, minutes),
        mateSees: mateSees?.source,
      }).toStrictEqual({
        left: true,
        refused: { refused: "brain.upload_not_found" },
        row: { removed: false, owed: false, name: "Board.vtt" },
        mateFinds: [source.id],
        mateSees: source,
      });
    }
  );

  it(
    "refuses a removal of an upload for everyone when its uploader stops being a member between core's check and the statement that records it",
    slow,
    async () => {
      const [uploader, reader] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const rota = word();
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Rota ${rota}`, "Rota.vtt"),
        everyone,
        crypto.randomUUID()
      );
      const identity = await uploader.api.whoami();
      let gone = false;
      const removing = interleaved(marking, async () => {
        gone = true;
        await drizzle(env.DB)
          .delete(members)
          .where(eq(members.userId, uploader.userId));
      });

      const refused = await outcome(async () => {
        await deleteBrainUpload(removing, identity, source.id);
      });
      const [row] = await rowsWith(source.id);

      expect({
        gone,
        refused,
        row: { removed: row?.removedAt !== null, name: row?.name },
        readerFinds: await found(reader, rota),
      }).toStrictEqual({
        gone: true,
        refused: { refused: "brain.upload_not_found" },
        row: { removed: false, name: "Rota.vtt" },
        readerFinds: [source.id],
      });
    }
  );

  it(
    "records its uploader's removal when an admin erases an upload whose removal the Brain hadn't taken yet: added, removed, deleted, once each",
    slow,
    async () => {
      const removing = await sharedToRemove();
      const admin = await signedInApi(idp, "admin");
      const held = "removed_sources_test_holds_for_erase";
      await runInDurableObject(sharedStore(), (_store, state) => {
        state.storage.sql.exec(
          `CREATE TRIGGER ${held} BEFORE INSERT ON removed_sources BEGIN SELECT RAISE(ABORT, 'held by the test'); END`
        );
      });
      try {
        await outcome(async () => {
          await removing.uploader.api.brainSources.deleteUpload(
            removing.source.id
          );
        });
      } finally {
        await runInDurableObject(sharedStore(), (_store, state) => {
          state.storage.sql.exec(`DROP TRIGGER IF EXISTS ${held}`);
        });
      }
      const [marked] = await rowsWith(removing.source.id);
      // The Brain's removal was held: still owed when the admin erases.
      expect(marked?.removalOwed).toBeTruthy();
      await admin.api.brainSources.deleteUpload(removing.source.id);
      await completeOwedRemovals(env);

      await expect(ledgerOf(removing.source.id)).resolves.toStrictEqual([
        { action: "brain.upload.added", by: removing.uploader.userId },
        {
          action: "brain.upload.removed",
          by: removing.uploader.userId,
          at: marked?.removedAt?.toISOString(),
        },
        {
          action: "brain.upload.deleted",
          by: admin.userId,
          detail: { readers: "team", removed: true },
        },
      ]);
    }
  );

  it(
    "records its uploader's removal when an admin's erase lands between the Brain's removal and its record: added, removed, deleted, once each",
    slow,
    async () => {
      const removing = await sharedToRemove();
      const admin = await signedInApi(idp, "admin");
      const identity = await removing.uploader.api.whoami();
      let removedAt: string | undefined;
      const erasing = interleaved(completing, async () => {
        const [marked] = await rowsWith(removing.source.id);
        removedAt = marked?.removedAt?.toISOString();
        await admin.api.brainSources.deleteUpload(removing.source.id);
      });
      const answered = await outcome(async () => {
        await deleteBrainUpload(erasing, identity, removing.source.id);
      });
      const events = await ledgerOf(removing.source.id);
      await completeOwedRemovals(env);

      expect({
        answered,
        events,
        again: await ledgerOf(removing.source.id),
        rows: await rowsWith(removing.source.id),
      }).toStrictEqual({
        answered: { value: undefined },
        events: [
          { action: "brain.upload.added", by: removing.uploader.userId },
          {
            action: "brain.upload.removed",
            by: removing.uploader.userId,
            at: removedAt,
          },
          {
            action: "brain.upload.deleted",
            by: admin.userId,
            detail: { readers: "team", removed: true },
          },
        ],
        again: events,
        rows: [],
      });
    }
  );

  it(
    "records its uploader's removal when they remove it after an admin read it to erase and before the admin's erase forgets it: added, removed, deleted, once each",
    slow,
    async () => {
      const removing = await sharedToRemove();
      const admin = await signedInApi(idp, "admin");
      const adminIdentity = await admin.api.whoami();
      const uploaderIdentity = await removing.uploader.api.whoami();
      // Just before the admin's erase forgets the row it read in use, its
      // uploader removes it, and their call stops right after their mark
      // (its record of the Brain's removal fails): owed when the admin's
      // erase reads the row again.
      const stopsAfterMark = interleaved(completing, async () => {
        await Promise.reject(new Error("Stopped after the mark, by the test"));
      });
      let marked: { removedAt?: string; owed?: boolean } = {};
      const removedMeanwhile = interleaved(forgetting, async () => {
        await outcome(async () => {
          await deleteBrainUpload(
            stopsAfterMark,
            uploaderIdentity,
            removing.source.id
          );
        });
        const [row] = await rowsWith(removing.source.id);
        marked = {
          removedAt: row?.removedAt?.toISOString(),
          owed: row?.removalOwed,
        };
      });
      await deleteBrainUpload(
        removedMeanwhile,
        adminIdentity,
        removing.source.id
      );
      await completeOwedRemovals(env);

      expect({
        owed: marked.owed,
        events: await ledgerOf(removing.source.id),
        rows: await rowsWith(removing.source.id),
      }).toStrictEqual({
        owed: true,
        events: [
          { action: "brain.upload.added", by: removing.uploader.userId },
          {
            action: "brain.upload.removed",
            by: removing.uploader.userId,
            at: marked.removedAt,
          },
          {
            action: "brain.upload.deleted",
            by: admin.userId,
            detail: { readers: "team", removed: true },
          },
        ],
        rows: [],
      });
    }
  );

  it(
    "keeps a removed upload's name cleared when a new version's add began before the removal and is recorded after it",
    slow,
    async () => {
      const removing = await sharedToRemove();
      const identity = await removing.uploader.api.whoami();
      const removedMeanwhile = interleaved(recordingVersion, async () => {
        await removing.uploader.api.brainSources.deleteUpload(
          removing.source.id
        );
      });
      await uploadVersionToBrain(
        removedMeanwhile,
        identity,
        removing.source.id,
        fileOf(`Board minutes ${word()}`, "Board 2.vtt"),
        crypto.randomUUID()
      );
      const [row] = await rowsWith(removing.source.id);

      expect({
        removed: row?.removedAt !== null,
        name: row?.name,
        mateFinds: await found(removing.mate, removing.minutes),
      }).toStrictEqual({ removed: true, name: null, mateFinds: [] });
    }
  );

  it(
    "brings a removed upload back removed when the Brain's store is restored, and erased again once an admin erased it",
    slow,
    async () => {
      const [uploader, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const secret = word();
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Price list ${secret}`),
        everyone,
        crypto.randomUUID()
      );
      await uploader.api.brainSources.deleteUpload(source.id);
      const key = `upload:${source.id}`;
      const held = async () => ({
        key: await sharedBrain().keyState(key),
        found: await found(uploader, secret),
        versions: await runInDurableObject(
          sharedStore(),
          (_store, state) =>
            state.storage.sql
              .exec<{ count: number }>(
                "SELECT count(*) AS count FROM source_versions WHERE source = ?",
                key
              )
              .one().count
        ),
      });
      const copy = await copyOfStore();
      await restoreStore(copy);
      const restored = await held();
      await admin.api.brainSources.deleteUpload(source.id);
      await workBrain(env, new Date(), noProducers);
      const erased = await held();
      // A copy from before the erasure: the ledger erases it again.
      await restoreStore(copy);
      await workBrain(env, new Date(), noProducers);
      const restoredAfterErasure = await held();

      expect({ restored, erased, restoredAfterErasure }).toStrictEqual({
        restored: { key: "held", found: [], versions: 1 },
        erased: { key: "erased", found: [], versions: 0 },
        restoredAfterErasure: { key: "erased", found: [], versions: 0 },
      });
    }
  );

  it(
    "audits each version added exactly once, whatever order its adds land in or how often one is retried, and keeps the latest version's name",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      // What the log and the drain held before: a retry sent after its
      // version's event was logged must be a duplicate the log drops,
      // never a conflict (a gap, a rejected row).
      const loggedBefore = await allEvents();
      const rejectedBefore = await rejectedCount();
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`First ${word()}`, "First.vtt"),
        everyone,
        crypto.randomUUID()
      );
      const version = async (
        file: ReturnType<typeof fileOf>,
        versionId = crypto.randomUUID()
      ) =>
        await uploader.api.brainSources.uploadVersion(
          source.id,
          file,
          versionId
        );
      // Two tabs at once: whichever lands second, each is audited.
      await Promise.all([
        version(fileOf(`Alpha ${word()}`, "Alpha.vtt")),
        version(fileOf(`Beta ${word()}`, "Beta.vtt")),
      ]);
      // The Brain takes one whose answer is lost before core writes
      // anything: the text core sends for it, read from a scratch upload.
      const lost = fileOf(`Gamma ${word()}`, "Gamma.vtt");
      const scratch = await uploader.api.brainSources.upload(
        lost,
        everyone,
        crypto.randomUUID()
      );
      const lostId = crypto.randomUUID();
      const landed = await addSource(env, {
        source: uploadSource(source.id),
        change: lostId,
        text: String(await readAs(uploader, scratch.source)),
        readers: { kind: "everyone" },
      });
      // A later version, then the lost one sent again, then the later
      // one sent twice more: each after the log took what came before.
      const laterId = crypto.randomUUID();
      const later = fileOf(`Delta ${word()}`, "Delta.vtt");
      const last = await version(later, laterId);
      await allEvents();
      const retried = await version(lost, lostId);
      await allEvents();
      await version(later, laterId);
      await allEvents();
      await version(later, laterId);
      const events = await eventsOf(source.id);
      const loggedAfter = await allEvents();
      const sinceStart = loggedAfter.slice(loggedBefore.length);
      const rejectedAfter = await rejectedCount();
      const [row] = await rowsWith(source.id);

      expect({
        landed: landed.version,
        last: last.version,
        retried: retried.version,
        added: events
          .filter(({ action }) => action === "brain.upload.added")
          .map(({ detail }) => Number(detail?.version))
          .toSorted((a, b) => a - b),
        name: row?.name,
        version: row?.version,
        gaps: sinceStart.filter(({ action }) => action === "audit.gap").length,
        rejected: rejectedAfter - rejectedBefore,
      }).toStrictEqual({
        landed: 4,
        last: 5,
        retried: 4,
        added: [1, 2, 3, 4, 5],
        name: "Delta.vtt",
        version: 5,
        gaps: 0,
        rejected: 0,
      });
    }
  );

  it(
    "lists a shared upload to an admin by name only if they may read it, and one for a team since removed as that team's still, to open and erase",
    slow,
    async () => {
      const [uploader, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const teamId = await teamOf(uploader);
      const forTeam = await uploader.api.brainSources.upload(
        fileOf(`Rota ${word()}`, "Rota.vtt"),
        teamReaders(teamId),
        crypto.randomUUID()
      );
      const forAll = await uploader.api.brainSources.upload(
        fileOf(`Handbook ${word()}`, "Handbook.vtt"),
        everyone,
        crypto.randomUUID()
      );
      // Removed as an admin removes a team.
      const removed = await callAuth(
        "/organization/remove-team",
        admin.session,
        { teamId, organizationId }
      );
      const { uploads } = await admin.api.brainSources.sharedUploads();
      const shown = (id: string) => {
        const upload = uploads.find(({ source }) => source.id === id);
        return upload === undefined
          ? undefined
          : {
              name: upload.name,
              readers: upload.readers,
              teamName: upload.teamName,
            };
      };
      const opened = await admin.api.brainSources.uploadOf(forTeam.source.id);
      await admin.api.brainSources.deleteUpload(forTeam.source.id);
      const teamLeft = await drizzle(env.DB)
        .select()
        .from(teams)
        .where(eq(teams.id, teamId));
      const rowsLeft = await rowsWith(forTeam.source.id);

      expect({
        removed: removed.status,
        teamLeft: teamLeft.length,
        forTeam: shown(forTeam.source.id),
        forAll: shown(forAll.source.id),
        opened: opened?.deletes,
        rows: rowsLeft.length,
        actions: await actionsOf(forTeam.source.id),
      }).toStrictEqual({
        removed: 200,
        teamLeft: 0,
        forTeam: { name: null, readers: teamReaders(teamId), teamName: null },
        forAll: { name: "Handbook.vtt", readers: everyone, teamName: null },
        opened: "erase",
        rows: 0,
        actions: ["brain.upload.added", "brain.upload.deleted"],
      });
    }
  );

  it(
    "pages an admin through every shared upload once, newest first, uploads made in the same moment across a page's end included",
    slow,
    async () => {
      const [uploader, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      // Four at each moment, a private one among every three shared, so a
      // page of 50 ends within a moment.
      const rows = Array.from({ length: 160 }, (_, index) => ({
        id: crypto.randomUUID(),
        uploadedBy: uploader.userId,
        name: `Shared ${index}.vtt`,
        readers: index % 4 === 3 ? ("me" as const) : ("everyone" as const),
        createdAt: moment(index),
        updatedAt: moment(index),
      }));
      const db = drizzle(env.DB);
      const [first, ...rest] = rows.map((row) =>
        db.insert(brainUploads).values(row)
      );
      if (first !== undefined) {
        await db.batch([first, ...rest]);
      }
      onTestFinished(async () => {
        await db
          .delete(brainUploads)
          .where(eq(brainUploads.uploadedBy, uploader.userId));
      });
      const seeded = new Set(rows.map(({ id }) => id));
      const listed: string[] = [];
      let after: BrainSharedUploadsAfter | null | undefined;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page starts where the last ended
        const page = await admin.api.brainSources.sharedUploads(after);
        listed.push(
          ...page.uploads.flatMap(({ source }) =>
            seeded.has(source.id) ? [source.id] : []
          )
        );
        after = page.next;
      } while (after !== null);

      expect(listed).toStrictEqual(
        rows
          .filter(({ readers }) => readers !== "me")
          .toSorted(
            (one, other) =>
              other.createdAt.getTime() - one.createdAt.getTime() ||
              (other.id < one.id ? -1 : 1)
          )
          .map(({ id }) => id)
      );
    }
  );

  it(
    "erases a shared upload for good when an admin deletes it: its key closed, erased again after a restore, and an export holding it stale",
    slow,
    async () => {
      const [uploader, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const secret = word();
      const { source } = await uploader.api.brainSources.upload(
        fileOf(`Price list ${secret}`),
        everyone,
        crypto.randomUUID()
      );
      const copy = await copyOfStore();
      // An export of the company's Brain holding it, written before.
      const started = await routed(brainExportsPath, {
        method: "POST",
        headers: {
          cookie: admin.session,
          origin: clientOrigin,
          "sec-fetch-site": "same-origin",
        },
      });
      const { id: exportId } = z
        .object({ id: z.string() })
        .parse(await started.json());
      await workBrain(env, new Date(), noProducers);
      const statusOf = async (): Promise<unknown> => {
        const response = await routed(
          `${brainExportsPath}?${new URLSearchParams({ id: exportId }).toString()}`,
          {
            headers: { cookie: admin.session, "sec-fetch-site": "same-origin" },
          }
        );
        return z.object({ state: z.string() }).parse(await response.json())
          .state;
      };
      const before = await statusOf();

      await admin.api.brainSources.deleteUpload(source.id);
      const erased = {
        key: await brainOf(inJurisdiction(env, env.BRAIN_STORE)).keyState(
          `upload:${source.id}`
        ),
        found: await found(uploader, secret),
        exported: await statusOf(),
      };
      await restoreStore(copy);
      const restored = {
        found: await found(uploader, secret),
        key: await brainOf(inJurisdiction(env, env.BRAIN_STORE)).keyState(
          `upload:${source.id}`
        ),
      };

      expect({ before, erased, restored }).toStrictEqual({
        before: "done",
        erased: { key: "erased", found: [], exported: "erased" },
        restored: { found: [], key: "erased" },
      });
    }
  );

  it(
    "keeps a retried upload one source, and refuses an id someone else's upload holds without touching it",
    slow,
    async () => {
      const [uploader, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const once = word();
      const uploadId = crypto.randomUUID();
      const file = fileOf(`Sent twice ${once}`);
      const first = await uploader.api.brainSources.upload(
        file,
        everyone,
        uploadId
      );
      // The answer lost, the page sends it again with the same id.
      const again = await uploader.api.brainSources.upload(
        file,
        everyone,
        uploadId
      );
      const otherReaders = await outcome(
        async () => await uploader.api.brainSources.upload(file, me, uploadId)
      );
      const byOther = await outcome(
        async () =>
          await other.api.brainSources.upload(
            fileOf(`Taken over ${word()}`),
            everyone,
            uploadId
          )
      );
      const rows = await drizzle(env.DB)
        .select()
        .from(brainUploads)
        .where(eq(brainUploads.id, uploadId));
      const { versions } = await other.api.brainSources.versions(first.source);

      expect({
        first,
        again,
        otherReaders,
        byOther,
        found: await found(other, once),
        versions: versions.length,
        rows: rows.map(({ uploadedBy, readers }) => ({ uploadedBy, readers })),
      }).toStrictEqual({
        first: { source: { producer: "upload", id: uploadId }, version: 1 },
        again: first,
        otherReaders: { refused: "brain.upload_retry_refused" },
        byOther: { refused: "brain.upload_retry_refused" },
        found: [uploadId],
        versions: 1,
        rows: [{ uploadedBy: uploader.userId, readers: "everyone" }],
      });
    }
  );

  it(
    "keeps a landed first upload when its id is sent again with another file: refused as such, nothing changed, and still deletable",
    slow,
    async () => {
      const [uploader, admin, mate] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await teamOf(uploader, mate);
      const once = word();
      const uploadId = crypto.randomUUID();
      const first = await uploader.api.brainSources.upload(
        fileOf(`First ${once}`, "Same.vtt"),
        teamReaders(teamId),
        uploadId
      );

      const retried = await outcome(
        async () =>
          await uploader.api.brainSources.upload(
            fileOf(`Changed ${word()}`, "Same.vtt"),
            teamReaders(teamId),
            uploadId
          )
      );
      const rows = await rowsWith(uploadId);
      const mateBefore = await found(mate, once);
      const uploaderSees = await uploader.api.brainSources.uploadOf(uploadId);
      await admin.api.brainSources.deleteUpload(uploadId);

      expect({
        retried,
        rows: rows.length,
        mateBefore,
        versions: uploaderSees === null ? 0 : 1,
        deletes: uploaderSees?.deletes,
        mateAfter: [await found(mate, once), await readAs(mate, first.source)],
        actions: await actionsOf(uploadId),
      }).toStrictEqual({
        retried: { refused: "brain.upload_other_file" },
        rows: 1,
        mateBefore: [uploadId],
        versions: 1,
        // Its uploader would remove it; an admin erases it, below.
        deletes: "remove",
        mateAfter: [[], null],
        actions: [
          "brain.upload.added",
          "brain.upload.refused",
          "brain.upload.deleted",
        ],
      });
    }
  );

  it(
    "keeps the row of a first upload whose add's outcome isn't known, so it can be deleted or sent again",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const uploadId = crypto.randomUUID();
      const file = fileOf(`Unknown ${word()}`);
      // The store's write fails part-way: core can't tell whether it landed.
      await failBothBucketPuts();

      const failed = await outcome(
        async () =>
          await uploader.api.brainSources.upload(file, everyone, uploadId)
      );
      const kept = await rowsWith(uploadId);
      const shown = await uploader.api.brainSources.uploadOf(uploadId);
      const retried = await uploader.api.brainSources.upload(
        file,
        everyone,
        uploadId
      );
      const admin = await signedInApi(idp, "admin");
      const adminSees = await admin.api.brainSources.uploadOf(uploadId);
      await admin.api.brainSources.deleteUpload(uploadId);

      expect({
        failed,
        kept: kept.length,
        shown: shown?.source,
        deletes: adminSees?.deletes,
        retried,
        afterDelete: await rowsWith(uploadId),
        actions: await actionsOf(uploadId),
      }).toStrictEqual({
        failed: { refused: "internal.unexpected" },
        kept: 1,
        shown: { producer: "upload", id: uploadId },
        deletes: "erase",
        retried: { source: { producer: "upload", id: uploadId }, version: 1 },
        afterDelete: [],
        actions: [
          "brain.upload.failed",
          "brain.upload.added",
          "brain.upload.deleted",
        ],
      });
    }
  );

  it(
    "refuses a file whose text is past the Brain's bound as it indexes it, before anything is written",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const uploadId = crypto.randomUUID();
      // "ﷺ" is 3 bytes as given and 33 as the word index folds it: some
      // 40,000 of them are under the extractor's limit, past the Brain's.
      const cue = "ﷺ".repeat(19_000);
      const cues = [0, 1, 2]
        .map((index) => `00:00:0${index}.000 --> 00:00:0${index}.500\n${cue}`)
        .join("\n\n");
      const bytes = new TextEncoder().encode(`WEBVTT\n\n${cues}\n`);

      expect({
        refused: await outcome(
          async () =>
            await uploader.api.brainSources.upload(
              { name: "Folded.vtt", bytes },
              everyone,
              uploadId
            )
        ),
        rows: await rowsWith(uploadId),
        actions: await actionsOf(uploadId),
      }).toStrictEqual({
        refused: { refused: "brain.upload_text_too_long" },
        rows: [],
        actions: [],
      });
    }
  );

  it(
    "keeps two uploads of one id sent at once one source, one version and one row",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const uploadId = crypto.randomUUID();
      const file = fileOf(`At once ${word()}`);

      const both = await Promise.all([
        uploader.api.brainSources.upload(file, everyone, uploadId),
        uploader.api.brainSources.upload(file, everyone, uploadId),
      ]);
      const { versions } = await uploader.api.brainSources.versions({
        producer: "upload",
        id: uploadId,
      });
      const rows = await rowsWith(uploadId);

      expect({
        both,
        versions: versions.length,
        rows: rows.length,
      }).toStrictEqual({
        both: [
          { source: { producer: "upload", id: uploadId }, version: 1 },
          { source: { producer: "upload", id: uploadId }, version: 1 },
        ],
        versions: 1,
        rows: 1,
      });
    }
  );

  it(
    "refuses a deleted upload's id on a new upload, whoever sends it, keeping nothing",
    slow,
    async () => {
      const [uploader, other, admin] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
      ]);
      const uploadId = crypto.randomUUID();
      await uploader.api.brainSources.upload(
        fileOf(`Gone ${word()}`),
        everyone,
        uploadId
      );
      await admin.api.brainSources.deleteUpload(uploadId);

      expect({
        byUploader: await outcome(
          async () =>
            await uploader.api.brainSources.upload(
              fileOf(`Again ${word()}`),
              everyone,
              uploadId
            )
        ),
        byOther: await outcome(
          async () =>
            await other.api.brainSources.upload(
              fileOf(`Other ${word()}`),
              me,
              uploadId
            )
        ),
        rows: await rowsWith(uploadId),
      }).toStrictEqual({
        byUploader: { refused: "brain.upload_retry_refused" },
        byOther: { refused: "brain.upload_retry_refused" },
        rows: [],
      });
    }
  );

  it(
    "says a file's text is too long, not that the file is, and keeps nothing of it",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      // Captions of about 1.4 MB: well within an upload's 10 MB, but text
      // past what a source keeps.
      const cue = "word ".repeat(3999);
      const cues = Array.from(
        { length: 70 },
        (_, index) =>
          `00:00:${String(index % 60).padStart(2, "0")}.000 --> 00:00:${String(index % 60).padStart(2, "0")}.500\n${cue}`
      ).join("\n\n");
      const bytes = new TextEncoder().encode(`WEBVTT\n\n${cues}\n`);

      expect({
        size: bytes.byteLength < uploadMaxBytes,
        refused: await outcome(
          async () =>
            await uploader.api.brainSources.upload(
              { name: "Long.vtt", bytes },
              me,
              crypto.randomUUID()
            )
        ),
        kept: await drizzle(env.DB)
          .select()
          .from(brainUploads)
          .where(eq(brainUploads.uploadedBy, uploader.userId)),
      }).toStrictEqual({
        size: true,
        refused: { refused: "brain.upload_text_too_long" },
        kept: [],
      });
    }
  );

  it(
    "refuses an upload while the Brain restores an export, keeps its row, and takes the same id once the restore is done",
    slow,
    async () => {
      const uploader = await signedInApi(idp, "user");
      const uploadId = crypto.randomUUID();
      const file = fileOf(`While it restores ${word()}`);
      // A restore under way in the shared store, as an admin starts one.
      const restore = crypto.randomUUID();
      await runInDurableObject(sharedStore(), (_instance, state) => {
        state.storage.sql.exec(
          "INSERT INTO restores (export, checked, part, restored, state, started_at) VALUES (?, 0, 0, 0, 'running', ?)",
          restore,
          Date.now()
        );
      });

      let refused: unknown;
      try {
        refused = await outcome(
          async () =>
            await uploader.api.brainSources.upload(file, everyone, uploadId)
        );
      } finally {
        await runInDurableObject(sharedStore(), (_instance, state) => {
          state.storage.sql.exec(
            "DELETE FROM restores WHERE export = ?",
            restore
          );
        });
      }
      const kept = await rowsWith(uploadId);
      const events = await eventsOf(uploadId);
      const retried = await uploader.api.brainSources.upload(
        file,
        everyone,
        uploadId
      );

      expect({
        refused,
        kept: kept.length,
        refusedAs: events[0]?.detail?.reason,
        retried,
        actions: await actionsOf(uploadId),
      }).toStrictEqual({
        refused: { refused: "brain.restoring" },
        kept: 1,
        refusedAs: "restoring",
        retried: { source: { producer: "upload", id: uploadId }, version: 1 },
        actions: ["brain.upload.refused", "brain.upload.added"],
      });
    }
  );

  it(
    "finds as the company only what everyone may read: uploads for a person or a team, new versions included, change none of it, while their readers' own search finds them",
    { timeout: 180_000 },
    async () => {
      const [ann, ben, outsider] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // Ann and Ben's team; the outsider is in none.
      const teamId = await teamOf(ann, ben);
      const depot = word();
      // Held only by what everyone may not read: never found as the company.
      const hidden = word();
      const marks = { company: word(), team: word(), own: word() };
      const question = `What about depot ${depot} ${hidden}?`;
      const uploaded = async (
        text: string,
        readers: BrainUploadReaders
      ): Promise<string> => {
        const { source } = await ann.api.brainSources.upload(
          fileOf(text),
          readers,
          crypto.randomUUID()
        );
        return source.id;
      };
      // What everyone may read: the words once each, in longer passages,
      // fewer than recall lists of each way.
      const companyIds = [
        await uploaded(
          `The loading bay of depot ${depot} keeps its weekly schedule on the board by the door, ${marks.company}.`,
          everyone
        ),
        await uploaded(
          `Deliveries to depot ${depot} are signed for at the front desk and filed by the end of each day.`,
          everyone
        ),
      ];
      /**
       * What `person` is handed as the company: the recall before their
       * question in a chat others share (here only they are on its
       * roster), whole, as the model reads it; and a recall as the company
       * whose budget holds one passage, as Home and runs nobody started
       * make theirs (`recallAs`).
       */
      const asCompany = async ({ userId }: Person) => {
        await fakeProvider(says("Noted."));
        const { chatId } = await conversationTurn(userId, question, {
          kind: "group",
          audience: { members: [userId], outsiders: false },
        });
        const recalls = await toolResults(
          workspace(env, personalWorkspaceId(userId)),
          chatId,
          { recalls: true }
        );
        return {
          chat: recalls.map(({ tool, isError, text }) => ({
            tool,
            isError,
            returned: returnedOf(text),
          })),
          cut: await recallAs(env, userId, {
            question,
            budget: { tokens: 80 },
            personal: false,
            company: true,
          }),
        };
      };
      /** Everything each of them is handed, and the outsider's own reads. */
      const seen = async () => {
        // Every passage embedded, so recall by meaning has them all too.
        await brainWorkedNow();
        return {
          company: {
            ann: await asCompany(ann),
            ben: await asCompany(ben),
            outsider: await asCompany(outsider),
          },
          outsider: {
            search: await outsider.api.brainSources.search(question),
            list: await outsider.api.brainSources.list(),
          },
        };
      };

      const before = await seen();
      // More of the team's and Ann's own than recall lists of a way, each
      // holding the question's words more often than the company's do.
      const dense = (mark = "") =>
        `Depot ${depot} ${hidden}: depot ${depot} ${hidden} rota ${word()} ${mark}`;
      const teamIds: string[] = [];
      for (let index = 0; index < 11; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one upload after another
        teamIds.push(await uploaded(dense(), teamReaders(teamId)));
      }
      const ownIds = [await uploaded(dense(), me), await uploaded(dense(), me)];
      // A new version of each, denser still, carrying its own mark.
      const [teamReplaced = "", ownReplaced = ""] = [teamIds[0], ownIds[0]];
      await ann.api.brainSources.uploadVersion(
        teamReplaced,
        fileOf(`${dense(marks.team)} ${dense()}`),
        crypto.randomUUID()
      );
      await ann.api.brainSources.uploadVersion(
        ownReplaced,
        fileOf(`${dense(marks.own)} ${dense()}`),
        crypto.randomUUID()
      );
      const after = await seen();
      /** Which of this test's sources `handed` cites, by kind. */
      const cited = (handed: unknown) => {
        const text = JSON.stringify(handed);
        return {
          company: companyIds.filter((id) => text.includes(id)).length,
          team: teamIds.filter((id) => text.includes(id)).length,
          own: ownIds.filter((id) => text.includes(id)).length,
        };
      };
      const [chatRecall] = after.company.ann.chat;
      const marked = `${marks.company} ${marks.team} ${marks.own}`;

      expect({
        // The whole of what they are handed, each way, as before: no
        // passage ranked, listed, counted or cut short differently.
        unchanged: after.company,
        // As the company, Ann, in the team and uploader of all of them,
        // reads what Ben and the outsider do.
        sameForAll: [after.company.ben, after.company.outsider],
        outsider: after.outsider,
        cited: {
          chat: cited(after.company.ann.chat),
          cut: cited(after.company.ann.cut),
        },
        // A word only what they may not read holds is said not found.
        notFound: [
          z
            .object({ notFound: z.array(z.string()) })
            .parse(chatRecall?.returned).notFound,
          after.company.ann.cut.notFound,
        ],
        // Their own search, which combines what each may read.
        own: {
          ann: new Set(await found(ann, marked)),
          ben: new Set(await found(ben, marked)),
          outsider: await found(outsider, marked),
        },
      }).toStrictEqual({
        unchanged: before.company,
        sameForAll: [after.company.ann, after.company.ann],
        outsider: before.outsider,
        cited: {
          chat: { company: 2, team: 0, own: 0 },
          // Its budget holds one passage: the company's, and cut short.
          cut: { company: 1, team: 0, own: 0 },
        },
        notFound: [[hidden], [hidden]],
        own: {
          ann: new Set([companyIds[0], teamReplaced, ownReplaced]),
          ben: new Set([companyIds[0], teamReplaced]),
          outsider: [companyIds[0]],
        },
      });
    }
  );
});
