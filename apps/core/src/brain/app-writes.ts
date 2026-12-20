import type {
  Brain,
  EntityId,
  Identifier,
  MemoryId,
  RetiredMemory,
} from "@grasp-os/brain/contract";
import { brainCatalog, isBrainWrite } from "@grasp-os/runtime/brain";
import type { BrainOutput, BrainWrite } from "@grasp-os/runtime/brain";
import type { AuditActor } from "@grasp-os/shared/audit";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId, PermissionId } from "@grasp-os/shared/ids";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import { holdsKnownCredential, redact } from "@grasp-os/shared/redact";
import type { MemberRole } from "@grasp-os/shared/subject-members";

import { requireAppRole } from "../app-access.ts";
import { holdingsOf, readerOf, unreadableBy } from "../app-provenance.ts";
import type { AppSources } from "../app-provenance.ts";
import { loadRelease } from "../app-releases.ts";
import { findApp } from "../apps.ts";
import { appendAuditEvent, auditedIdOf } from "../audit-outbox.ts";
import { memberOf } from "../auth/identity.ts";
import { authorize } from "../permissions.ts";
import type { InvocationOrigin } from "../resource-adapter.ts";
import { audited, inHostBrainWords, landed } from "./audited.ts";
import type { MemoryCaller } from "./audited.ts";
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
// tables and everything it reaches) is checked by `writeRefusal`
// first: these only ever write under that App's users' group.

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
  const { id, names, identifiers } = parsed.data.about;
  const matchedByName = id === undefined && identifiers.length === 0;
  return [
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

// What an App's code writes to the Brain (GRA-1883, threat model on the
// issue): `ctx.brain.remember` and `ctx.brain.forget`, in the App's own
// word (`app:<id>`), read only through that App's own code by whoever
// uses it when it reads (brain/code-entities.ts `appUsersGroup`). A write may say
// only what everyone who uses the App could read already, so it is
// refused, before anything is written, unless all of this holds at the
// write (`writeRefusal`):
//
// - It comes from a person's own call on the App's page, or a function
//   that call runs nested (`InvocationOrigin`). An agent's call holds
//   what its chat read, which only its person may; Code Mode's too; a
//   workflow's step what its run was started with. Each is refused by
//   name. A guest's call never reaches the Brain: the Brain reads and
//   writes for members only, and an App that holds the Brain takes no
//   guests (app-provenance.ts `heldBy`).
// - The person it is for uses the App now, as `requireAppRole` decides
//   from their membership read now, never the call's own roles.
// - Every table of the version the call runs on (never the App's current
//   one: a publish during the call changes nothing it read) is read by
//   everyone who uses the App: a page can hand on, as an argument, any
//   row its person read, so which rows a call read can't be told apart.
//   A table nobody reads holds nothing a call read. One only builders
//   read refuses a call for someone who builds the App now, or did at any
//   admission of this call (`builtInCall`: a builder taken off it
//   mid-call read the table before), admins building every App; and only
//   them: no one else's call could read it.
// - Everything the App can reach is everyone's in the company: no
//   personal connection, no team's part of the Brain, no other App
//   (app-provenance.ts `holdingsOf`, one walk of the graph for all of it
//   and the person's role), and nothing anyone outside the company could
//   write to it (`outside`: an email address's or a webhook's trigger, an
//   event binding that takes events from outside, a guest it or an App
//   it reaches was ever shared with, the share ended or not): a memory
//   is recalled into every chat
//   as the company's own words. A grant counts once given, revoked or
//   not: the App may still hold what it read.
//   What the walk can't place refuses too, in words of its own: it need
//   not last.
//
// Audited with ids, counts and codes alone, never what a memory says
// (brain/audited.ts): a refusal of the checks above, one event; a write,
// its attempt before anything is written (a write the log can't take
// writes nothing), then its outcome. A `done` is one event per change,
// its ID from the change the store recorded and its time the one it
// recorded (when the memory was learned, when it was retired), so a call
// made again, or a write asked again after a lost reply, keeps the same
// event, whole. A forget of a memory another call retired answers the App
// as a forget does, and is recorded as forgetting nothing.

/** Who writes, as core resolved them: the App's binding's caller. */
export interface AppWriteCaller {
  readonly app: AppId;
  readonly origin: InvocationOrigin;
  readonly authority: Authority;
  readonly context: WorkContext;
  readonly permissionId: PermissionId;
  readonly actor: AuditActor;
  /** The request's own key: the same each time the same call is made again. */
  readonly key: string;
  /**
   * Whether any admission of this call so far gave the person the App's
   * builder role (`BindingCaller.builtInCall`).
   */
  readonly builtInCall: boolean;
  /** Captured before App code runs, absent for callers that cannot write. */
  readonly writerEpoch: number | undefined;
}

/**
 * The role in App `app` that member `personId` has now, as
 * `requireAppRole` decides it (with `sources`, what the App may have
 * read, when the caller read it already): none for no role, or no longer
 * a member.
 */
const appRoleNow = async (
  env: Env,
  personId: string,
  app: AppId,
  sources?: AppSources
): Promise<MemberRole | undefined> => {
  const member = await memberOf(env, personId);
  if (member === undefined) {
    return undefined;
  }
  try {
    return await requireAppRole(
      env,
      member,
      await findApp(env, app),
      "user",
      sources === undefined ? {} : { sources }
    );
  } catch (error) {
    if (isExpectedError(error)) {
      return undefined;
    }
    throw error;
  }
};

/**
 * The App whose users' memories App `app`'s code reads for `origin`'s
 * call for member `personId` (brain/code-entities.ts `appUsersGroup`): `app`, only
 * for a person's own call on its page while they use it now; none for any
 * other, which reads what everyone in the company may read alone. An
 * agent's, Code Mode's or a workflow's call would hand what it read on to
 * a chat or a run, where people read who may not use the App.
 */
export const appUsersReadBy = async (
  env: Env,
  {
    app,
    origin,
    personId,
  }: { app: AppId; origin: InvocationOrigin; personId: string }
): Promise<AppId | undefined> =>
  origin === "page" && (await appRoleNow(env, personId, app)) !== undefined
    ? app
    : undefined;

/** Who reads a table of a version, of its users: everyone, its builders, fewer, or nobody. */
type TableReaders = "everyone" | "builders" | "fewer" | "nobody";

/** A table's access and row rules, as a release holds them. */
interface TableAccess {
  readonly access: { readonly read: string };
  readonly rules?: {
    readonly read?: readonly {
      readonly kind: string;
      readonly role?: string;
    }[];
  };
}

/**
 * Who of an App's users reads `table`, as its store enforces its access
 * (runtime table-access.ts): a row reaches whoever any of its rules
 * admits, so a rule admitting the role `user` reaches everyone the mode
 * does.
 */
const readersOf = ({ access, rules }: TableAccess): TableReaders => {
  const read = rules?.read;
  if (access.read === "none") {
    return "nobody";
  }
  if (access.read === "owner") {
    return "fewer";
  }
  const byRole = (role: string) =>
    read?.some((rule) => rule.kind === "role" && rule.role === role) === true;
  const onlyRoles = read?.every((rule) => rule.kind === "role") !== false;
  if (access.read === "appMembers") {
    if (read === undefined || byRole("user")) {
      return "everyone";
    }
    return onlyRoles ? "builders" : "fewer";
  }
  if (access.read === "appBuilders") {
    return read === undefined || byRole("user") || onlyRoles
      ? "builders"
      : "fewer";
  }
  return "fewer";
};

/**
 * What of `sources` not everyone may read, as a refusal names it: the
 * first restricted connection or Brain team. Unresolved sources
 * already closed the App to this caller in `appRoleNow`.
 */
const unreadableReachOf = (
  sources: AppSources
): "connection" | "team_brain" | undefined => {
  // Someone with no account or teams can read only company-wide sources.
  const unreadable = unreadableBy(sources, readerOf("", []));
  const [first] = unreadable;
  if (first === undefined) {
    return undefined;
  }
  return first.startsWith("connection:") ? "connection" : "team_brain";
};

/**
 * Why `caller`'s write may not be made (see the header), as the function
 * host passes it on to App code; undefined when it may.
 */
const writeRefusal = async (
  env: Env,
  caller: AppWriteCaller
): Promise<Error | undefined> => {
  const { app, origin, authority } = caller;
  if (origin !== "page") {
    return functionErrors.create("permission.brain_write_caller", {
      caller: origin,
    });
  }
  // One walk for all of it: the person's role, the App's sources and the
  // Apps it reaches.
  const { sources, otherApps } = await holdingsOf(env, app);
  const role = await appRoleNow(env, authority.onBehalfOf, app, sources);
  if (role === undefined) {
    return functionErrors.create("permission.brain_write_not_user");
  }
  // The version the call runs on, as the host set it: never the App's
  // current one.
  const version = authority.appVersion;
  if (version === undefined) {
    throw new Error("An App's call names no version");
  }
  const release = await loadRelease(env, app, version);
  const builds = role === "builder" || caller.builtInCall;
  for (const [table, access] of Object.entries(release.app.schema.tables)) {
    const readers = readersOf(access);
    if (readers === "fewer") {
      return functionErrors.create("permission.brain_write_table", { table });
    }
    if (readers === "builders" && builds) {
      return functionErrors.create("permission.brain_write_builders_table", {
        table,
      });
    }
  }
  const reach = unreadableReachOf(sources);
  if (reach !== undefined) {
    return functionErrors.create("permission.brain_write_reach", { reach });
  }
  // `sources.outside` holds an App ever shared with a guest besides what
  // anyone outside writes to (app-provenance.ts `guestsIn`); `Held.outside`
  // doesn't, as the guest rule leaves guests out. A move onto `heldBy`
  // must read `held.guest` too (brain-writes-code.test.ts holds it).
  if (sources.outside.length > 0) {
    return functionErrors.create("permission.brain_write_reach", {
      reach: "outside",
    });
  }
  if (otherApps.length > 0) {
    return functionErrors.create("permission.brain_write_reach", {
      reach: "app",
    });
  }
  return undefined;
};

/** The audit action of each write. */
const actions: Readonly<Record<CodeWriteOperation, string>> = {
  remember: "brain.memory.remembered",
  forget: "brain.memory.forgotten",
};

/** What the audit may name of a request: the memory it forgets, by id. */
const askedOf = (
  operation: CodeWriteOperation,
  input: unknown
): Record<string, string | null> =>
  operation === "forget"
    ? {
        memory: auditedIdOf(
          typeof input === "object" && input !== null
            ? Reflect.get(input, "memory")
            : undefined
        ),
      }
    : {};

type WriteAnswer = BrainOutput<CodeWriteOperation>;

/** What a write answers App code, its outcome's details, and what this call's change did. */
interface Written {
  answer: WriteAnswer;
  detail: Record<string, string | boolean | null>;
  /** Only for what this call's change did: its `done`'s change and stored time. */
  once?: { change: string; at: Date };
}

/** Makes `operation` for `caller`, checked already, under `change`. */
const writeFor = async (
  env: Env,
  caller: AppWriteCaller,
  operation: CodeWriteOperation,
  input: unknown,
  change: string
): Promise<Written> => {
  const person = caller.authority.onBehalfOf;
  if (caller.writerEpoch === undefined) {
    throw functionErrors.create("permission.unavailable");
  }
  const as = { app: caller.app, change, writerEpoch: caller.writerEpoch };
  if (operation === "remember") {
    const { memory, entity, learnedAt } = await landed(
      async () => await rememberForAppAs(env, person, as, input)
    );
    return {
      answer: { memory, entity },
      detail: { memory, entity },
      once: { change, at: learnedAt },
    };
  }
  const retired = await landed(
    async () => await forgetForAppAs(env, person, as, input)
  );
  if (retired === null) {
    return { answer: false, detail: { result: "nothing" } };
  }
  // Retired by another call (another person's, or another of theirs):
  // forgotten for the App all the same, but nothing this call did.
  if (retired.change !== change) {
    return { answer: true, detail: { result: "nothing" } };
  }
  return {
    answer: true,
    detail: { result: "done" },
    once: { change: retired.change, at: retired.retiredAt },
  };
};

/**
 * `ctx.brain.remember` and `ctx.brain.forget` for App `caller.app`'s code
 * (above): refused as `permission.invalid_args` for input that isn't a
 * request (an id the App's code may not see among them, as one nobody
 * holds), `brain.request_invalid` with `details.issues` saying why for
 * an identifier that is a credential, or a name that is on an entity
 * found by its names (`credentialIssues`),
 * `permission.denied` without the grant to read the Brain, one of
 * the `permission.brain_write_*` codes when its code may not write now,
 * and `permission.unavailable` once the person is no longer a member.
 * Audited before it writes and after.
 */
export const appWriteFor = async (
  env: Env,
  caller: AppWriteCaller,
  operation: CodeWriteOperation,
  input: unknown
): Promise<WriteAnswer> => {
  const action = actions[operation];
  const person = caller.authority.onBehalfOf;
  const audit: MemoryCaller = {
    person,
    actor: caller.actor,
    target: { type: "app", id: caller.app },
  };
  const asked = askedOf(operation, input);
  // One change per call and person: the same when the call is made again.
  const change = `app:${caller.app}/${await sha256Hex(
    JSON.stringify([person, caller.key])
  )}`;
  // An identifier that is a credential, or a credential in a name an
  // entity is found by, refused saying which and why, so
  // its builder can act on it (GRA-2003): its value never in it.
  const issues = operation === "remember" ? credentialIssues(input) : [];
  const heldCredential =
    issues.length > 0
      ? brainSourceErrors.create("brain.request_invalid", { issues })
      : undefined;
  try {
    // The input first, as a recall's: a caller with no grant and bad
    // input is refused alike by both.
    if (!isCodeWriteRequest(operation, input)) {
      throw functionErrors.create("permission.invalid_args");
    }
    if (heldCredential !== undefined) {
      throw heldCredential;
    }
    await authorize(
      env,
      caller.authority,
      { type: "platform" },
      "brain",
      caller.permissionId,
      caller.context
    );
    const refusal = await writeRefusal(env, caller);
    if (refusal !== undefined) {
      throw refusal;
    }
  } catch (error) {
    // Refused before anything was tried: one event.
    const refused = error === heldCredential ? error : inHostBrainWords(error);
    await appendAuditEvent(env, {
      actor: audit.actor,
      action,
      target: { type: "app", id: caller.app },
      detail: {
        onBehalfOf: person,
        ...asked,
        outcome: "refused",
        reason: isExpectedError(refused) ? refused.code : "internal.unexpected",
      },
    });
    throw refused;
  }
  const written = await audited(
    env,
    audit,
    action,
    asked,
    async () => await writeFor(env, caller, operation, input, change),
    ({ detail }) => detail,
    { refusedAs: inHostBrainWords, doneOnce: ({ once }) => once }
  );
  return written.answer;
};
