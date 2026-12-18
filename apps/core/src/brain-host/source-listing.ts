import { sourcesAcross } from "@grasp-os/brain-next/across";
import { firstLineOf } from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { SyncAbout } from "@grasp-os/shared/sync";
import { z } from "zod";

import { memberRole } from "../auth/identity.ts";
import {
  chatsOf,
  chatTurnOf,
  oversizedChatQuestion,
} from "../chat-source-keys.ts";
import {
  connectionIdSchema,
  connectionPrefix,
  personReaderOf,
} from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import {
  listedKinds,
  sourceKeyOf,
  sourceRefOf,
  sourceRefSchema,
  versionRefSchema,
} from "./source-keys.ts";
import type { SourceRef, SourceVersion } from "./source-keys.ts";
import { brain, ownBrain, ownBrainOf, ownOr } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema } from "./validation.ts";

/**
 * Version `version` of `source`, current or history, whole, for the
 * member `personId`: only if they are among that version's readers and
 * the current version's, so narrowing a source's readers hides its
 * history from those taken off. Both are read with the teams core counts
 * them in now: someone who joins a team reads the history that team
 * could read from before they joined. `null` when there is none or they
 * may not, alike. Asked of the shared store first, and of their own only
 * when the shared one has no version they may read: a source is in one of
 * them (`keptIn`), and a shared one stays readable whatever their own
 * store does. Refused once they are no longer a member. For the server
 * only, as `addSource`.
 */
export const readSourceVersionAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: { source: SourceRef; version: number }
): Promise<SourceVersion | null> => {
  const { source, version } = checked(versionRefSchema, wanted);
  const reader = await personReaderOf(env, personId);
  const request = { source: sourceKeyOf(source), version, reader };
  const read =
    (await brain(env).readVersion(request)) ??
    (await ownBrainOf(env, reader)?.readVersion(request)) ??
    null;
  return read === null
    ? null
    : { source, version, text: read.text, addedAt: read.addedAt };
};

/** Where a page of a listing starts: after this source, as its producer named it. */
export interface SourcesAfter {
  addedAt: Date;
  source: SourceRef;
}

const sourcesAfterSchema = z.strictObject({
  addedAt: z.date(),
  source: sourceRefSchema,
});

/**
 * A source, as a listing names it: its current version, when that was
 * added, its first line (of its first passage, as its text gives it, for
 * a title: empty when that passage opens with no line of text), whether
 * it is the reader's alone (nobody else may read it, admins included),
 * and how many of its versions the reader may read.
 */
export interface ListedSource {
  source: SourceRef;
  version: number;
  addedAt: Date;
  firstLine: string;
  personal: boolean;
  versions: number;
  /** When its current version was last read where it lives, if its producer said. */
  readAt?: Date;
}

/** A page of sources, and where the next one starts: null at the last. */
export interface SourcePage {
  sources: ListedSource[];
  next: SourcesAfter | null;
}

/**
 * The shared connections whose audience holds the member
 * `personId` now, as their own reader does (`personReaderOf`): those
 * whose kept reads every read of theirs may return (GRA-1831), by ID.
 * Refused once they are no longer a member.
 */
export const readableConnectionsOf = async (
  env: ReaderEnv,
  personId: string
): Promise<string[]> => {
  const { groups } = await personReaderOf(env, personId);
  return groups.flatMap((group) =>
    group.startsWith(connectionPrefix)
      ? [group.slice(connectionPrefix.length)]
      : []
  );
};

/** A source listed, with the opening of its current version's text. */
export interface OpenedSource extends ListedSource {
  /** Its text's first characters, as the Brain keeps them for a listing. */
  opening: string;
}

/**
 * A page of the sources whose keys start with one of `prefixes` that
 * the member `personId` may read, newest first by when their current
 * version was added, after `after` when given: what they may not read
 * takes no place in it. Of the shared store and their own, merged as one
 * store holding both would list them (`sourcesAcross`); the shared one's
 * alone while their own store fails (`ownOr`). Refused once they are no
 * longer a member.
 */
const openedSourcesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  prefixes: readonly string[],
  after: SourcesAfter | undefined
): Promise<{ sources: OpenedSource[]; next: SourcesAfter | null }> => {
  const from =
    after === undefined ? undefined : checked(sourcesAfterSchema, after);
  const reader = await personReaderOf(env, personId);
  const request = {
    reader,
    prefixes: [...prefixes],
    ...(from === undefined
      ? {}
      : { after: { addedAt: from.addedAt, source: sourceKeyOf(from.source) } }),
  };
  const { sources, more } = sourcesAcross(
    await Promise.all([
      brain(env).listSources(request),
      ownOr(
        async () =>
          (await ownBrainOf(env, reader)?.listSources(request)) ?? {
            sources: [],
            more: false,
          },
        {
          sources: [],
          more: false,
        }
      ),
    ])
  );
  const listed = sources.map(
    ({
      source,
      version,
      addedAt,
      opening,
      personal,
      versions,
      readAt,
    }): OpenedSource => ({
      source: sourceRefOf(source),
      version,
      addedAt,
      firstLine: firstLineOf(opening),
      opening,
      personal,
      versions,
      ...(readAt === undefined ? {} : { readAt }),
    })
  );
  const last = listed.at(-1);
  return {
    sources: listed,
    next:
      more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : null,
  };
};

/**
 * A page of the sources the member `personId` may read, of every
 * producer's kind (never an instruction file), newest first by when their
 * current version was added, after `after` when given (`openedSourcesAs`).
 * Refused once they are no longer a member.
 */
export const listSourcesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { after }: { after?: SourcesAfter } = {}
): Promise<SourcePage> => {
  const { sources, next } = await openedSourcesAs(
    env,
    personId,
    listedKinds.map((kind) => `${kind}:`),
    after
  );
  return {
    sources: sources.map(({ opening: _opening, ...listed }) => listed),
    next,
  };
};

/** Where a page of a listing by what sources are about starts. */
export interface AboutAfter {
  at: Date;
  source: SourceRef;
}

const aboutAfterSchema = z.strictObject({
  at: z.date(),
  source: sourceRefSchema,
});

/** A synced source, as a listing by what it is about names it. */
export interface AboutSource {
  source: SourceRef;
  /** Its current version, the one its facts were read with. */
  version: number;
  about: SyncAbout;
}

/** What a listing by what sources are about asks for (`OwnSyncedReader.about`). */
export interface AboutWanted {
  kind: "mail" | "event";
  from: Date;
  until: Date;
  after?: AboutAfter;
  order?: "latest" | "earliest";
}

/**
 * The member's own synced items, for one task that reads many of them
 * (the Home brief, home-brief.ts). Every read asks their own store alone,
 * under its own reader rule (in its SQL) and its erasure checks, as the
 * reader `ownSyncedReaderAs` resolved.
 */
export interface OwnSyncedReader {
  /**
   * A page of what the syncs of `connectionId` kept for them whose facts
   * are of `kind` and whose time is at or after `from` and before
   * `until`, latest first (or `order` `earliest`), after `after` when
   * given. Fails when their store does, as an empty page would read as a
   * day with nothing in it.
   */
  about: (
    connectionId: string,
    wanted: AboutWanted
  ) => Promise<{ sources: AboutSource[]; next: AboutAfter | null }>;
  /**
   * A synced message or event and its own body, with the current facts.
   * A stale citation, a missing source or facts, and a refused read all
   * answer `null`. A refresh may update facts without changing the text.
   */
  version: (wanted: {
    source: SourceRef;
    version: number;
  }) => Promise<(SourceVersion & { about: SyncAbout; body: string }) | null>;
  /** Whether `connectionId` has any readable mail or event facts yet. */
  holds: (connectionId: string) => Promise<boolean>;
}

/** The start of the keys of what the syncs of `connectionId` kept. */
const syncPrefixOf = (connectionId: string): string =>
  `sync:${checked(connectionIdSchema, connectionId)}/`;

/**
 * The member `personId`'s own synced items as one reader
 * (`OwnSyncedReader`): resolved once here, as each `...As` read resolves
 * it (`personReaderOf`), rather than at every page and item, which would
 * spend a task's subrequests on reading the same person again. Facts and
 * the items of a person's own personal syncs are kept only in their own
 * store (`onlyInOwnStore`), so the shared store is never asked: nothing
 * of theirs is there, and nothing shared is read through this. Naming a
 * connection grants nothing: only what the store's rule lets this reader
 * read is listed or read. Refused once they are no longer a member. A
 * change of their membership after this is resolved isn't seen by its
 * reads, as a `...As` read under way doesn't see it either: whoever keeps
 * what was read checks them again where it keeps it (home-rpc.ts). Their
 * erasure is: their store refuses every read once it began.
 */
export const ownSyncedReaderAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<OwnSyncedReader> => {
  const reader = await personReaderOf(env, personId);
  const own = ownBrain(env, reader.person);
  return {
    about: async (connectionId, wanted) => {
      const after =
        wanted.after === undefined
          ? undefined
          : checked(aboutAfterSchema, wanted.after);
      const { sources, more } = await own.listAbout({
        reader,
        kind: wanted.kind,
        prefixes: [syncPrefixOf(connectionId)],
        from: wanted.from,
        until: wanted.until,
        ...(wanted.order === undefined ? {} : { order: wanted.order }),
        ...(after === undefined
          ? {}
          : { after: { at: after.at, source: sourceKeyOf(after.source) } }),
      });
      const listed = sources.map(({ source, version, about }) => ({
        source: sourceRefOf(source),
        version,
        about,
      }));
      const last = listed.at(-1);
      return {
        sources: listed,
        next:
          more && last !== undefined
            ? { at: new Date(last.about.at), source: last.source }
            : null,
      };
    },
    version: async (wanted) => {
      const { source, version } = checked(versionRefSchema, wanted);
      if (source.producer !== "sync") {
        return null;
      }
      const read = await own.readVersion({
        source: sourceKeyOf(source),
        version,
        reader,
        withAbout: true,
      });
      if (read?.about === undefined) {
        return null;
      }
      const { about, addedAt, text } = read;
      const start = text.length - about.bodyLength;
      const body = text.slice(start);
      if (start < 0 || !body.isWellFormed()) {
        // A corrupt boundary must neither reveal headers as body nor
        // prevent the owner from reading unrelated messages.
        log.warn("brain.sync.invalid_body_boundary", {});
        return null;
      }
      return { source, version, text, addedAt, about, body };
    },
    holds: async (connectionId) => {
      const { sources } = await own.listSources({
        reader,
        prefixes: [syncPrefixOf(connectionId)],
        withAbout: true,
        limit: 1,
      });
      return sources.length > 0;
    },
  };
};

/** A version of a source, as a listing names it. */
export interface ListedVersion {
  version: number;
  addedAt: Date;
}

/** A page of versions, and the version the next one starts below: null at the last. */
export interface VersionPage {
  versions: ListedVersion[];
  before: number | null;
}

const versionsWantedSchema = z.strictObject({
  source: sourceRefSchema,
  before: z.int().positive().optional(),
});

/**
 * A page of the versions of `source` the member `personId` may read,
 * newest first, below `before` when given: only while they may read its
 * current version, as `readSourceVersionAs` reads them; none, alike, for
 * a source there isn't. Of the shared store, and of their own only when
 * the shared one lists none of it: a source is in one of them, and a
 * shared one's history stays listed whatever their own store does.
 * Refused once they are no longer a member.
 */
export const listVersionsAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: { source: SourceRef; before?: number }
): Promise<VersionPage> => {
  const { source, before } = checked(versionsWantedSchema, wanted);
  const reader = await personReaderOf(env, personId);
  const request = {
    source: sourceKeyOf(source),
    reader,
    ...(before === undefined ? {} : { before }),
  };
  const shared = await brain(env).listVersions(request);
  const { versions, more } =
    shared.versions.length > 0
      ? shared
      : ((await ownBrainOf(env, reader)?.listVersions(request)) ?? shared);
  const last = versions.at(-1);
  return {
    versions: versions.map(({ version, addedAt }) => ({ version, addedAt })),
    before: more && last !== undefined ? last.version : null,
  };
};

/**
 * Count each private chat once, regardless of retries or duplicate turns.
 * The opening is display text only. The Workspace checks the chats again
 * before use. Only the owner can read these sources, so membership alone
 * suffices and we need no groups or connected accounts.
 */
export const repeatedChatRequestsAs = async (
  env: BrainEnv & Pick<ReaderEnv, "DB" | "SIGN_IN">,
  personId: string
) => {
  const person = checked(idSchema, personId);
  if ((await memberRole(env, person)) === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  const own = ownBrain(env, person);
  const prefixes = [sourceKeyOf({ producer: "chat", id: chatsOf(person) })];
  const matches = new Map<string, { opening: string; chats: Set<string> }>();
  let after: { addedAt: Date; source: string } | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page starts where the previous one ended
    const page = await own.listSources({
      reader: { person, groups: [] },
      prefixes,
      repeated: true,
      after,
    });
    for (const { source, opening, textHash } of page.sources) {
      const turn = chatTurnOf(sourceRefOf(source).id);
      if (
        turn?.personId !== person ||
        textHash === undefined ||
        opening === oversizedChatQuestion ||
        // Ignore short acknowledgements, including punctuation and padding.
        opening.replaceAll(/[^\p{L}\p{N}]/gu, "").length < 20
      ) {
        continue;
      }
      const match = matches.get(textHash) ?? {
        opening,
        chats: new Set<string>(),
      };
      match.chats.add(turn.chatId);
      matches.set(textHash, match);
    }
    const last = page.sources.at(-1);
    after =
      page.more && last !== undefined
        ? { addedAt: last.addedAt, source: last.source }
        : undefined;
  } while (after !== undefined);
  // Newest chat first in each set. Repeating the request there changes
  // neither its count nor the identity of the evidence.
  return await Promise.all(
    [...matches]
      .filter(([, match]) => match.chats.size >= 2)
      .toSorted(([, a], [, b]) => b.chats.size - a.chats.size)
      .map(async ([hash, { opening, chats }]) => {
        const chatIds = [...chats];
        const key = await sha256Hex(
          JSON.stringify([person, hash, chatIds.toSorted()])
        );
        return { key, opening, chatIds };
      })
  );
};
