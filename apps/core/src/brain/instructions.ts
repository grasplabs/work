import {
  currentReadMax,
  instructionsTextSchema,
  sourceIdMaxLength,
  staleVersion,
} from "@grasp-os/brain/contract";
import type { Access, SourceId } from "@grasp-os/brain/contract";
import {
  instructionFileErrors,
  instructionsMaxLength,
  instructionsTooLong,
} from "@grasp-os/shared/instruction-files";
import type { InstructionFileRef } from "@grasp-os/shared/instruction-files";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { z } from "zod";

import type { Member } from "../auth/identity.ts";
import { companyGroup, readerMemberOf } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import {
  changeSchema,
  instructionsKind,
  producerIdSchema,
} from "./source-keys.ts";
import { brain, keptIn, ownBrain, ownOr } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema, whileNotRestoring } from "./validation.ts";

// Instruction files: what people write for every chat to start with (the
// company's instructions and lasting facts, a person's own file, an App's
// and an agent's), each a source of its own under `instructions:`, kept
// whole and versioned, never indexed, so recall never returns one. Who
// may read each in the Brain: a person's file, and the file of an agent
// of their own (agents.ts), that person, in their own store alone
// (`keptIn`; the shared store refuses it); an App's, the App's group,
// which core puts in a reader only once they passed the builder check;
// the company's and the company's agents', the company. Which of them
// reaches which chat or run, and who may write each, is
// instruction-files.ts's rule; the functions here only name them for the
// Brain.

/** An App's group: only for a reader who builds the App. */
const appGroup = (appId: string): string => `app:${appId}`;

/** The longest prefix of an instruction file's key. */
const instructionKeyPrefixMax = `${instructionsKind}:person:`.length;

/**
 * The ID in an instruction file's key: never empty, no control
 * characters, the key in bounds.
 */
const instructionIdSchema = producerIdSchema(
  sourceIdMaxLength - instructionKeyPrefixMax
);

/**
 * An instruction file, by its scope: one of the company's two (its
 * instructions, and its lasting facts), one person's, one App's or one
 * agent's. The wire's `InstructionFileRef`, checked: a scope added to one
 * and not the other fails to compile.
 */
const instructionFileSchema = z.discriminatedUnion("scope", [
  z.strictObject({
    scope: z.literal("company"),
    name: z.enum(["instructions", "facts"]),
  }),
  z.strictObject({
    scope: z.literal("person"),
    personId: idSchema.pipe(instructionIdSchema),
  }),
  z.strictObject({ scope: z.literal("app"), appId: instructionIdSchema }),
  z.strictObject({ scope: z.literal("agent"), agentId: instructionIdSchema }),
]) satisfies z.ZodType<InstructionFileRef>;

/**
 * An instruction file as core places it: as named on the wire, or the
 * file of an agent of a person's own with that person (`ownerId`), which
 * is kept in their own store, readable by them alone. Only core names an
 * owner, from its own records: the wire never does (`instructionFileOf`).
 */
const placedFileSchema = z.union([
  instructionFileSchema,
  z.strictObject({
    scope: z.literal("agent"),
    agentId: instructionIdSchema,
    ownerId: idSchema.pipe(instructionIdSchema),
  }),
]);

/** An instruction file, by its scope, placed (above). */
export type InstructionFile = z.infer<typeof placedFileSchema>;

/**
 * `input` as an instruction file named on the wire, checked whole:
 * refused with `permission.invalid` when it isn't one, an owner among
 * what it names. For instruction-files.ts, which checks who may write a
 * file, and places an agent's, before it is added.
 */
export const instructionFileOf = (
  input: unknown
): z.infer<typeof instructionFileSchema> =>
  permissionErrors.parse("permission.invalid", instructionFileSchema, input);

/** The Brain's key for `file`: its scope is part of it. */
const instructionKeyOf = (file: InstructionFile): SourceId => {
  switch (file.scope) {
    case "company": {
      return `${instructionsKind}:company:${file.name}`;
    }
    case "person": {
      return `${instructionsKind}:person:${file.personId}`;
    }
    case "app": {
      return `${instructionsKind}:app:${file.appId}`;
    }
    case "agent": {
      return `${instructionsKind}:agent:${file.agentId}`;
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

/** Who may read `file` in the Brain (above). */
const instructionAccessOf = (file: InstructionFile): Access => {
  switch (file.scope) {
    case "person": {
      return { kind: "owner", person: file.personId };
    }
    case "app": {
      return { kind: "audience", group: appGroup(file.appId) };
    }
    case "agent": {
      return "ownerId" in file
        ? { kind: "owner", person: file.ownerId }
        : { kind: "audience", group: companyGroup };
    }
    case "company": {
      return { kind: "audience", group: companyGroup };
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

const newInstructionsSchema = z.strictObject({
  file: placedFileSchema,
  change: changeSchema,
  text: instructionsTextSchema,
  after: z.int().min(0),
});

/** A version of an instruction file, whole. */
export interface InstructionFileVersion {
  file: InstructionFile;
  version: number;
  text: string;
  addedAt: Date;
}

/**
 * Adds `text` as the next version of the instruction file `file`, over
 * its version `after` (0 for none), which every add names, so none
 * overwrites a version it never saw; the one before stays as history.
 * Refused over `instructionsMaxLength` UTF-16 units as a chat's prompt
 * holds it (`instructionsTooLong`, never shorter than the text), with
 * `instructions.too_large`, and with `instructions.changed` when `after`
 * is no longer the current version, and `brain.request_invalid` for an
 * add that isn't one, one without `after` among them. Every add that
 * lands makes a new version, even of the current text (the store's rule
 * for an add with `after`). Answers when that version was added, the
 * same on a repeat of its change. Empty text empties the file: a
 * version of its own, which nothing loads. While the Brain restores an
 * export, refused with `brain.restoring`, to be made again later.
 * `change` is as `addSource`'s.
 *
 * For instruction-files.ts only, which checks who may write `file` first:
 * nothing here does.
 */
export const addInstructionFile = async (
  env: BrainEnv,
  added: { file: InstructionFile; change: string; text: string; after: number }
): Promise<{ file: InstructionFile; version: number; addedAt: Date }> => {
  // Counted as a chat's prompt holds it, escaped, which is never shorter
  // than the text: the limit bounds what reaches a model.
  if (typeof added.text === "string" && instructionsTooLong(added.text)) {
    throw instructionFileErrors.create("instructions.too_large", {
      maxLength: instructionsMaxLength,
    });
  }
  const { file, change, after } = checked(newInstructionsSchema, added);
  const access = instructionAccessOf(file);
  const key = instructionKeyOf(file);
  // The store refuses a stale `after` (`staleVersion`); a person's editor
  // gets it as `instructions.changed`. 0 is the editor's "none yet", the
  // store's null.
  const { version, addedAt } = await whileNotRestoring(async () => {
    try {
      return await keptIn(
        env,
        key,
        access,
        async (store) =>
          await store.addInstructions({
            source: key,
            change,
            text: added.text,
            access,
            after: after === 0 ? null : after,
          })
      );
    } catch (error) {
      if (error instanceof Error && error.message === staleVersion) {
        throw instructionFileErrors.create("instructions.changed");
      }
      throw error;
    }
  });
  return { file, version, addedAt };
};

const instructionFilesSchema = z.array(placedFileSchema).max(currentReadMax);

/**
 * The current version of each of `wanted` that the member `personId` may
 * read, as core counts them now, whole, in the order given: their own
 * file and their own agents', the company's and its agents', and the App
 * `builtApp`'s, never another person's, another person's agent's or
 * another App's. A file never written is left out.
 * Refused once they are no longer a member: `member` is them as the caller
 * just read them, else they are read now.
 *
 * For instruction-files.ts, which picks the files a context gets and
 * passes `builtApp` only once they passed its builder check: that is
 * taken here on the caller's word, so no other code may pass it. And for
 * agent-app-access.ts, which reads an agent's file, never an App's, for
 * someone who may change the agent, as instruction-files.ts lets them.
 * (Exported only because core's Brain contract is reachable from this
 * file alone.)
 */
export const readInstructionFilesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted: InstructionFile[],
  { builtApp, member }: { builtApp?: string; member?: Member } = {}
): Promise<InstructionFileVersion[]> => {
  const files = checked(instructionFilesSchema, wanted);
  const app =
    builtApp === undefined ? undefined : checked(instructionIdSchema, builtApp);
  // An instruction file is never a team's or a connection's, so its reader
  // is the person, the company and the App they build, if any.
  const { userId: person } = await readerMemberOf(env, personId, member);
  const groups =
    app === undefined ? [companyGroup] : [companyGroup, appGroup(app)];
  const reader = { person, groups };
  // A file only one person reads (theirs, or their own agent's) is in
  // their own store (`keptIn`): only the reader's own are asked of,
  // there, and their store only when one is wanted. Another person's is
  // left out as a file never written is, and their store is never
  // addressed.
  const ownFile = files.filter((file) => {
    const access = instructionAccessOf(file);
    return access.kind === "owner" && access.person === reader.person;
  });
  const sharedFiles = files.filter(
    (file) => instructionAccessOf(file).kind !== "owner"
  );
  const [fromShared, fromOwn] = await Promise.all([
    brain(env).readCurrent({
      sources: sharedFiles.map((file) => instructionKeyOf(file)),
      reader,
    }),
    // Their own file is left out while their store fails, never the rest.
    ownFile.length === 0
      ? []
      : ownOr(
          async () =>
            await ownBrain(env, reader.person).readCurrent({
              sources: ownFile.map((file) => instructionKeyOf(file)),
              reader,
            }),
          []
        ),
  ]);
  const read = new Map(
    [...fromShared, ...fromOwn].map((current) => [current.source, current])
  );
  // Each file once, in the order given.
  const byKey = new Map(files.map((file) => [instructionKeyOf(file), file]));
  return [...byKey].flatMap(([key, file]) => {
    const current = read.get(key);
    return current === undefined
      ? []
      : [
          {
            file,
            version: current.version,
            text: current.text,
            addedAt: current.addedAt,
          },
        ];
  });
};
