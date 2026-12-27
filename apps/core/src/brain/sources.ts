import {
  changeTaken,
  erasedSource,
  evidenceWeekSchema,
  fitsSourceText,
  isSourceText,
  removedSource,
  sourceTitleSchema,
  storeErased,
  wellFormedString,
  workPriorities,
} from "@grasp-os/brain/contract";
import type {
  Extract as BrainExtract,
  Speaker,
} from "@grasp-os/brain/contract";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { syncAboutSchema } from "@grasp-os/shared/sync";
import type { SyncAbout } from "@grasp-os/shared/sync";
import { z } from "zod";

import { organizationTimeZone } from "../organization/company-day.ts";
import { accessFor, sourceReadersSchema } from "./readers.ts";
import type { ReaderEnv, SourceReaders } from "./readers.ts";
import { changeSchema, sourceKeyOf, sourceRefSchema } from "./source-keys.ts";
import type { SourceRef, SourceVersionRef } from "./source-keys.ts";
import { brain, keptIn } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema, whileNotRestoring } from "./validation.ts";

/**
 * Whose words a source's text is, as core names them: a person of the
 * company speaking for themselves (or an admin), an outside party (a
 * customer's mail, a supplier's document), an agent, or the system. A
 * producer that can't say for sure says the least trusted one. Each
 * memory drawn records it; none drawn from a source is ever a preference
 * or an instruction, whoever's words they were.
 */
const saidBySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("person"), personId: idSchema }),
  z.strictObject({ kind: z.literal("outside") }),
  z.strictObject({ kind: z.literal("agent"), agentId: idSchema }),
  z.strictObject({ kind: z.literal("system") }),
]);

/**
 * To draw memories from a version as it is added: whose words it is, when
 * they were said (what "next Friday" counts from, in the organization's
 * time zone), and which class of the Brain's work it takes.
 *
 * It describes ONE message's own words: one speaker, one moment. A thread
 * (a mail thread, a chat) is one source version per message, each with its
 * own `said`. A producer that keeps quoted or forwarded history for
 * search must mark the entire message outside. Otherwise a customer's
 * "we pay next Friday" quoted in a reply would become the colleague's
 * word and count from the reply's date. A synced file's last editor
 * need not be its author, so files stay outside too.
 * An uploaded document may have no known writing date (null).
 */
const saidSchema = z.strictObject({
  by: saidBySchema,
  // From 1970 on, as the Brain takes it (`extractSchema`).
  at: z.date().min(new Date(0)).nullable(),
  priority: z.enum(workPriorities),
});

export type Said = z.infer<typeof saidSchema>;

/** `by` as the Brain names whose word something is. */
const speakerOf = (by: Said["by"]): Speaker => {
  switch (by.kind) {
    case "person": {
      return { kind: "internal", person: by.personId };
    }
    case "agent": {
      return { kind: "agent", agent: by.agentId };
    }
    case "outside": {
      return { kind: "outside" };
    }
    case "system": {
      return { kind: "system" };
    }
    default: {
      throw new Error("Unknown speaker");
    }
  }
};

const newSourceSchema = z.strictObject({
  source: sourceRefSchema,
  change: changeSchema,
  text: wellFormedString(),
  title: sourceTitleSchema,
  readers: sourceReadersSchema,
  said: saidSchema.optional(),
  group: sourceRefSchema.optional(),
  about: syncAboutSchema.optional(),
  evidenceWeek: evidenceWeekSchema.nullish(),
  readAt: z.date().optional(),
});

/**
 * What keeps `text` from being a source's text, by the store's own rules
 * (`isSourceText`, `fitsSourceText`): `brain.source_no_text` for one of
 * whitespace alone, or not well-formed; `brain.source_too_large` past a
 * source's bound, as given or as indexed. `undefined` for a text the
 * Brain keeps. For a producer that checks a text before it writes
 * anything of its own (brain/uploads.ts); `addSource` checks it too.
 */
export const sourceTextProblem = (
  text: string
): "brain.source_no_text" | "brain.source_too_large" | undefined => {
  if (!isSourceText(text)) {
    return "brain.source_no_text";
  }
  return fitsSourceText(text) ? undefined : "brain.source_too_large";
};

/**
 * Refuses `readers` for `source` unless both are a shared connection's or
 * neither is (GRA-1831): what agents read through a shared connection is
 * for whoever its audience holds, keyed under that connection, and
 * nothing else is ever for a connection's audience. So a person's own
 * capture never lands in the shared store, nor this in anyone's own.
 */
const refuseOtherConnectionReaders = (
  source: SourceRef,
  readers: SourceReaders
): void => {
  const forConnection = readers.kind === "connection";
  if (
    (source.producer === "connected") !== forConnection ||
    (forConnection && !source.id.startsWith(`${readers.connectionId}/`))
  ) {
    throw new Error(
      "Refused: only what agents read through a shared connection is for its audience, keyed under it"
    );
  }
  // What Brain sync copies from a place picked on a shared connection
  // (GRA-1719), and only that, is for the place's group: keyed under the
  // connection (brain/sync/keys.ts `keyOf`).
  if (
    readers.kind === "place" &&
    (source.producer !== "sync" ||
      !source.id.startsWith(`${readers.connectionId}/`))
  ) {
    throw new Error(
      "Refused: only what native sync copies from a shared connection's picked place is for that place, keyed under the connection"
    );
  }
};

/**
 * `error`, one of the Brain's own refusals of an add by its whole message
 * (@grasp-os/brain/contract), as the code producers can test: what an
 * erasure closed (a source's key, or a person's own store erased whole),
 * a change added before with other text, readers or upload consent, or
 * a removed source. Anything else as it was.
 */
const sourceRefusalOf = (error: unknown): unknown => {
  if (!(error instanceof Error)) {
    return error;
  }
  if (error.message === erasedSource || error.message === storeErased) {
    return brainSourceErrors.create("brain.source_erased");
  }
  if (error.message === changeTaken) {
    return brainSourceErrors.create("brain.source_change_taken");
  }
  if (error.message === removedSource) {
    return brainSourceErrors.create("brain.source_removed");
  }
  return error;
};

/** How the Brain draws memories from what `said` says was said. */
const extractOf = async (
  env: Pick<Env, "DB">,
  said: Said
): Promise<BrainExtract> => ({
  speaker: speakerOf(said.by),
  saidAt: said.at,
  timeZone: await organizationTimeZone(env.DB),
  priority: said.priority,
});

/**
 * Adds `text` to the Brain as a version of `source` that `readers` may
 * read; it replaces the version before in recall, which stays as history.
 * What only one person may read (`owner`) is kept in their own store,
 * anything else in the shared one; a source keeps its kind of readers,
 * and its person, for its whole life (`keptIn`): `owner` readers for a
 * source the shared store holds are refused.
 *
 * `group`, for a source of one person alone, names the source it is
 * erased with: erasing the group (`eraseSource` of it) erases every
 * source added in it, in one call to their own store, and refuses every
 * add in it from then on. Of the same producer, its id the start of the
 * source's, then "/"; a source keeps the group of its first add.
 *
 * `change` names this one change, unique per source: an upstream
 * revision, a message id, or an id minted before the first try. Repeat an
 * add with the same `change` (after a lost reply, at once or much later)
 * and it answers with the version it first made, whatever came since; the
 * same `change` with other text, readers or upload consent is refused.
 * A new `change` with the same text and readers as the current version
 * is that version.
 *
 * For producers on the server only: `source.id` and `change` come from
 * the server, never from a person's input. An id is not a secret within
 * its kind (an upload's id is seen by those who can see the upload), so
 * a producer checks that whoever asks for the change may change that
 * source before it calls this; the Brain can't tell. Refused with a
 * code: `brain.source_erased` when an erasure closed what it adds,
 * `brain.source_removed` when its source was removed (`removeSource`),
 * `brain.source_no_text` for a text of whitespace alone and
 * `brain.source_too_large` past a source's bound (`sourceTextProblem`),
 * each final, never to be retried; and `brain.source_change_taken` when
 * `change` was added before with other text, readers or upload consent,
 * which an upload settles as refused, while `handOver` doesn't yet treat
 * it as final: it throws, so the hand-over is tried again until parked.
 * And `brain.restoring` while the Brain restores an export: nothing is
 * added, and the same add made again later is.
 *
 * With `said`, the Brain also draws memories from the version on its work
 * queue, in `said.priority`'s class: whose words it is (`said.by`, the
 * producer's to know, recorded on every memory drawn) and when they were
 * said. Without it, the
 * version is kept and found, and nothing is drawn from it.
 */
export const addSource = async (
  env: BrainEnv & ReaderEnv,
  added: {
    source: SourceRef;
    change: string;
    text: string;
    title?: string;
    readers: SourceReaders;
    said?: Said;
    group?: SourceRef;
    about?: SyncAbout;
    evidenceWeek?: string | null | undefined;
    /**
     * When the producer read `text` where it lives: a text read before the
     * source's current version was is not added (`newer`), whatever order
     * the adds arrive in.
     */
    readAt?: Date;
  },
  options?: { receipt: true }
): Promise<SourceVersionRef & { newer?: true; addedAt?: Date }> => {
  const {
    source,
    change,
    text,
    title,
    readers,
    said,
    group,
    about,
    readAt,
    evidenceWeek,
  } = checked(newSourceSchema, added);
  if (
    evidenceWeek !== undefined &&
    source.producer !== "claim" &&
    source.producer !== "drawing"
  ) {
    throw new Error("Only team claims and drawings have an evidence week");
  }
  if (about !== undefined && group?.producer !== "sync") {
    throw new Error(
      "Refused: only a personal sync can supply mail or calendar facts"
    );
  }
  if (
    group !== undefined &&
    (readers.kind !== "owner" || group.producer !== source.producer)
  ) {
    throw new Error(
      "Refused: only a source for one person alone is in a group, of its own producer"
    );
  }
  // What an agent read through a person's own connection is theirs alone
  // (connections/captures/capture.ts), and so is their interview (GRA-1790,
  // onboarding/brain-bridge.ts): never in the shared store, so never in a
  // recall that doesn't read their own store, such as code's.
  if (
    (source.producer === "capture" || source.producer === "interview") &&
    readers.kind !== "owner"
  ) {
    throw new Error(
      `Refused: ${source.producer === "capture" ? "a capture" : "an interview"} is for one person alone`
    );
  }
  refuseOtherConnectionReaders(source, readers);
  // The store's own rules for a text, here, so a producer is told what is
  // wrong with it by a code, not by trying.
  const problem = sourceTextProblem(text);
  if (problem !== undefined) {
    throw brainSourceErrors.create(problem);
  }
  const access = await accessFor(env, readers);
  const key = sourceKeyOf(source);
  const extract =
    said === undefined ? {} : { extract: await extractOf(env, said) };
  let version: number;
  let addedAt: Date | undefined;
  let newer: true | undefined;
  try {
    ({ version, newer, addedAt } = await whileNotRestoring(
      async () =>
        await keptIn(
          env,
          key,
          access,
          async (store) =>
            await store.addSource(
              {
                source: key,
                change,
                text,
                ...(title === undefined || title === "" ? {} : { title }),
                access,
                ...extract,
                ...(group === undefined ? {} : { group: sourceKeyOf(group) }),
                ...(evidenceWeek === undefined ? {} : { evidenceWeek }),
                ...(about === undefined ? {} : { about }),
                ...(readAt === undefined ? {} : { readAt: readAt.getTime() }),
              },
              options
            )
        )
    ));
  } catch (error) {
    throw sourceRefusalOf(error);
  }
  return {
    source,
    version,
    ...(addedAt === undefined ? {} : { addedAt }),
    ...(newer === true ? { newer } : {}),
  };
};

const readersChangeSchema = z.strictObject({
  source: sourceRefSchema,
  change: changeSchema,
  readers: sourceReadersSchema,
  said: saidSchema.optional(),
  readAt: z.date().optional(),
  narrowOnly: z.literal(true).optional(),
});

/**
 * Gives `source` other readers (`readers`) as the change `change`: a new
 * version with the text of its current one, so the producer never reads
 * back what it may be taking away (the Brain's `changeReaders`). Every
 * narrowing and every "gone" of a source in the shared store goes through
 * it: in one transaction everything the Brain answers follows the new
 * readers, its history and what was drawn from it included. A repeat of
 * `change` answers with the version it made; readers the current version
 * already has answer with it. Null for a source the Brain doesn't hold.
 * `readAt`, as an add's: a change read before the current version was
 * writes nothing (`newer`). `said`, as an add's: how memories are drawn
 * from the source, for the new version when it needs drawing (a widening,
 * or a drawing not yet finished; the Brain's `changeReaders`).
 * `narrowOnly`: only those of `readers` the current version has too, as
 * of the Brain's write, and nothing drawn (`said` unread): for a producer
 * that hasn't read the text the new readers were given it for, so who it
 * adds reads nothing until the add of that text.
 *
 * For producers on the server only, as `addSource`, with its codes. A
 * person's own source (`owner`) never changes readers: what one person
 * alone may read stays in their store until erased.
 */
export const changeSourceReaders = async (
  env: BrainEnv & Pick<Env, "DB" | "BETTER_AUTH_SECRET">,
  changed: {
    source: SourceRef;
    change: string;
    readers: SourceReaders;
    said?: Said;
    readAt?: Date;
    narrowOnly?: true;
  }
): Promise<(SourceVersionRef & { newer?: true }) | null> => {
  const { source, change, readers, said, readAt, narrowOnly } = checked(
    readersChangeSchema,
    changed
  );
  if (readers.kind === "owner") {
    throw new Error(
      "Refused: what one person alone may read is never given other readers"
    );
  }
  refuseOtherConnectionReaders(source, readers);
  const access = await accessFor(env, readers);
  const extract =
    said === undefined || narrowOnly === true
      ? {}
      : { extract: await extractOf(env, said) };
  try {
    const made = await whileNotRestoring(
      async () =>
        await brain(env).changeReaders({
          source: sourceKeyOf(source),
          change,
          access,
          ...extract,
          ...(narrowOnly === true ? { narrowOnly } : {}),
          ...(readAt === undefined ? {} : { readAt: readAt.getTime() }),
        })
    );
    return made === null
      ? null
      : {
          source,
          version: made.version,
          ...(made.newer === true ? { newer: made.newer } : {}),
        };
  } catch (error) {
    throw sourceRefusalOf(error);
  }
};
