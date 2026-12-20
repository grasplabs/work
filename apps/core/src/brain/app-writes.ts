import type {
  Brain,
  EntityId,
  Identifier,
  MemoryId,
  RetiredMemory,
} from "@grasp-os/brain/contract";
import { brainCatalog, isBrainWrite } from "@grasp-os/runtime/brain";
import type { BrainWrite } from "@grasp-os/runtime/brain";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { holdsKnownCredential, redact } from "@grasp-os/shared/redact";

import { appUsersGroup, codeReaderOf, refusedAs } from "./code-entities.ts";
import { placedMemory } from "./memories.ts";
import type { ReaderEnv } from "./readers.ts";
import { changeSchema } from "./source-keys.ts";
import { brain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

// What an App's code remembers and forgets (GRA-1883, threat model on the
// issue): in the shared store, in the App's own word (`app:<id>`), read
// by the App's users alone (`appUsersGroup`), through its own code. Who
// may call these, for which App, and whether its code may write at all
// (where the call comes from, the person a user of the App now, its
// tables and everything it reaches) is checked by `writeRefusal` in
// app-write-gate.ts first: these only ever write under that App's users' group.

/** Who writes for App `app`'s code, as the Brain names a writer. */
const appWriterOf = (app: AppId): string => `app:${checked(appIdSchema, app)}`;

/** Read once before a page action runs. Never accepted from App code. */
export const appMemoryEpoch = async (
  env: BrainEnv,
  app: AppId
): Promise<number> => await brain(env).writerEpoch(appWriterOf(app));

interface AppMemoryChange {
  app: AppId;
  change: string;
  writerEpoch: number;
}

/**
 * Whether identifier `value` is a credential by its own shape: a known
 * key format (`holdsKnownCredential`), or a link (a URL with a host) that
 * `redact` signs or grants away. Never by a name before it: a `ref`'s
 * system (`session:…`, `token:ETH`) or an id's own words
 * (`checkout_session:cs_test_…`) are ordinary ids. An id shaped like a
 * key (`sk-` and sixteen more letters, digits or dashes) is refused
 * whatever words it spells, and so is a link with a `code`: neither can
 * be told from a credential without a rule of our own.
 */
const credentialShaped = ({ type, value }: Identifier): boolean => {
  // A ref's own system names where the id lives, never a credential.
  const id = type === "ref" ? value.slice(value.indexOf(":") + 1) : value;
  const link = URL.canParse(id) && new URL(id).host !== "";
  return holdsKnownCredential(id) || (link && redact(id) !== id);
};

/**
 * Why code may not remember `request` (a valid `remember`
 * request) as it is, as `details.issues` say it (GRA-2003), each by its
 * path, never its value; none when it may:
 * - each kind or attribute that looks like a key, since redacting it would change the field;
 * - each identifier that is a credential by its own shape
 *   (`credentialShaped`): an identifier finds an entity, so it is never
 *   redacted, which would move the memory; refused instead, so a
 *   credential is never kept as one;
 * - each name `redact` changes, on an entity given no `id` and no
 *   identifier: such an entity is found by its names (identity.ts), and two names redacted alike (`Token: ETH`, `Token:
 *   BTC`) would be one entity. Refused, so two things are never merged;
 *   given an `id` or an identifier, the name is kept redacted.
 */
export const credentialIssues = (request: unknown): string[] => {
  const parsed = brainCatalog.remember.input.safeParse(request);
  if (!parsed.success) {
    return [];
  }
  const { id, names, identifiers, kind } = parsed.data.about;
  const matchedByName = id === undefined && identifiers.length === 0;
  return [
    ...Object.entries({
      "about.kind": kind,
      attribute: parsed.data.attribute,
    }).flatMap(([path, key]) =>
      key !== undefined && holdsKnownCredential(key)
        ? [`${path}: looks like a credential. Use a descriptive name instead.`]
        : []
    ),
    ...identifiers.flatMap((identifier, index) =>
      credentialShaped(identifier)
        ? [
            `about.identifiers.${index}: looks like a password, key, token or signed link, which the Brain never keeps as an identifier. Leave it out, or identify the entity another way.`,
          ]
        : []
    ),
    ...(matchedByName
      ? names.flatMap((name, index) =>
          redact(name) === name
            ? []
            : [
                `about.names.${index}: holds what looks like a password, key or token, and an entity with no id or identifier is found by its names. Leave it out of the name, or give the entity its id or an identifier.`,
              ]
        )
      : []),
  ];
};

/** What App code writes to the Brain: `ctx.brain.<operation>`. */
export type CodeWriteOperation = BrainWrite;

/**
 * Whether `input` is a write App code may ask for as `operation`: for
 * core to refuse it before anything else is looked at, as a recall's.
 */
export const isCodeWriteRequest = (
  operation: CodeWriteOperation,
  input: unknown
): boolean =>
  isBrainWrite(operation) &&
  brainCatalog[operation].input.safeParse(input).success;

/**
 * Remembers a fact App `app`'s code says, in the App's word, its
 * credentials redacted (`redact`, each text whole), for the
 * member `personId` (admitted to the App by the caller), in the shared
 * store, read by the App's users alone: about an entity the App's code
 * may see (by id), or one an exact identifier finds there, or a new one;
 * never a preference or an instruction. Its new word on the same entity
 * and one-value attribute ends its earlier one, which stays as history.
 * `change` names this one write, from the call's own key: the same change
 * again answers what it wrote, with the time the store learned it, the
 * same on every repeat. Refused once `personId` is no longer a member,
 * and as `brain.request_invalid` for what the Brain's rules refuse (an id
 * the App's code may not see among them, as one nobody holds).
 */
export const rememberForAppAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { app, change, writerEpoch }: AppMemoryChange,
  request: unknown
): Promise<{ memory: MemoryId; entity: EntityId; learnedAt: Date }> => {
  const { about, statement, value, attribute } = checked(
    brainCatalog.remember.input,
    request
  );
  const issues = credentialIssues(request);
  if (issues.length > 0) {
    throw brainSourceErrors.create("brain.request_invalid", { issues });
  }
  const writer = appWriterOf(app);
  const reader = await codeReaderOf(env, personId, "company", app);
  let added: Awaited<ReturnType<Brain["addMemories"]>>;
  try {
    added = await brain(env).addMemories({
      change: checked(changeSchema, change),
      writerEpoch,
      access: { kind: "audience", group: appUsersGroup(app) },
      // An entity's id is taken only as the App's code may see it.
      reader,
      // Credentials redacted from what is kept and recalled, each text
      // whole (GRA-2003): code may copy an outside system's answer. The
      // same request redacts the same, so a repeat of `change` compares
      // as what was kept.
      entities: [
        {
          key: "about",
          ...about,
          names: about.names.map((name) => redact(name)),
        },
      ],
      memories: [
        {
          about: "about",
          ...(attribute === undefined ? {} : { attribute }),
          ...(value === undefined ? {} : { value: redact(value) }),
          type: "fact",
          statement: redact(statement),
          speaker: { kind: "agent", agent: writer },
          basis: { kind: "writer", writer },
        },
      ],
    });
  } catch (error) {
    throw refusedAs(error);
  }
  const [saved] = added.memories;
  const entity = added.entities.about;
  // When the store learned it, read back as the App's code reads it,
  // on the card the reader can see now.
  const placed =
    saved === undefined || entity === undefined
      ? undefined
      : await placedMemory(brain(env), reader, entity, saved);
  if (saved === undefined || placed === undefined) {
    throw new Error("The Brain kept no memory");
  }
  return {
    memory: saved,
    entity: placed.entity,
    learnedAt: placed.kept.learnedAt,
  };
};

/**
 * Retires one of App `app`'s own memories (`{ memory }`), as its code
 * reads, for the member `personId` (admitted to the App by the caller),
 * under `change`, this one call's: when the store retired it and the
 * change that did (`change`, the stored one: this call's when it was this
 * call, another's for one retired before), the same on every repeat;
 * null alike for none, another writer's (a person's, a source's, another
 * App's), one its code may not read and an expired one. Refused once
 * `personId` is no longer a member.
 */
export const forgetForAppAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  { app, change, writerEpoch }: AppMemoryChange,
  request: unknown
): Promise<RetiredMemory | null> => {
  const { memory } = checked(brainCatalog.forget.input, request);
  const reader = await codeReaderOf(env, personId, "company", app);
  try {
    return await brain(env).retireMemory({
      memory,
      reader,
      writer: appWriterOf(app),
      writerEpoch,
      change: checked(changeSchema, change),
    });
  } catch (error) {
    throw refusedAs(error);
  }
};
