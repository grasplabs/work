import type { BrainOutput } from "@grasp-os/runtime/brain";
import type { AuditActor } from "@grasp-os/shared/audit";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import type { AppId, PermissionId } from "@grasp-os/shared/ids";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import type { MemberRole } from "@grasp-os/shared/subject-members";

import { requireAppRole } from "../apps/access.ts";
import { findApp } from "../apps/apps.ts";
import { holdingsOf, readerOf, unreadableBy } from "../apps/provenance.ts";
import type { AppSources } from "../apps/provenance.ts";
import { loadRelease } from "../apps/versions/releases.ts";
import { appendAuditEvent, auditedIdOf } from "../audit/outbox.ts";
import { memberOf } from "../auth/identity.ts";
import type { InvocationOrigin } from "../bindings/resource-adapter.ts";
import { authorize } from "../permissions/permissions.ts";
import { audited, inHostBrainWords, retryLostReply } from "./audited.ts";
import type { MemoryCaller } from "./audited.ts";
import {
  credentialIssues,
  forgetForAppAs,
  isCodeWriteRequest,
  rememberForAppAs,
} from "./index.ts";
import type { CodeWriteOperation } from "./index.ts";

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
//   guests (apps/provenance.ts `heldBy`).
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
//   (apps/provenance.ts `holdingsOf`, one walk of the graph for all of it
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
  // anyone outside writes to (apps/provenance.ts `guestsIn`); `Held.outside`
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
    const { memory, entity, learnedAt } = await retryLostReply(
      async () => await rememberForAppAs(env, person, as, input)
    );
    return {
      answer: { memory, entity },
      detail: { memory, entity },
      once: { change, at: learnedAt },
    };
  }
  const retired = await retryLostReply(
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
