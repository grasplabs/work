import { isBrainRead, isBrainWrite } from "@grasp-os/runtime/brain";
import type { BrainOutput, BrainRead } from "@grasp-os/runtime/brain";
import type { AuditActor } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { functionErrors } from "@grasp-os/shared/functions";
import { permissionIdSchema } from "@grasp-os/shared/ids";
import type { PermissionId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { tellKept } from "./access-revocations.ts";
import { markBrainOutsideRead } from "./app-provenance.ts";
import { auditedBatch } from "./audit-outbox.ts";
import { isGuestNow } from "./auth/guest-codes.ts";
import { appUsersReadBy, appWriteFor } from "./brain/app-write-gate.ts";
import {
  entitiesCallFor,
  recallFor,
  skillsCallFor,
} from "./brain/code-recall.ts";
import type {
  EntitiesCaller,
  RecallCaller,
  SkillsCaller,
  SourceVersionRef,
} from "./brain/code-recall.ts";
import { reachWidened } from "./data-policy.ts";
import { brainDefaultReads } from "./db/core/schema.ts";
import type { BoundResource } from "./function-host.ts";
import type {
  BindingCaller,
  InvocationSources,
  ResourceAdapter,
  ServedBinding,
} from "./resource-adapter.ts";
import { brainContractId } from "./resource-declarations.ts";
import { platformGrantOf } from "./resource-platform.ts";
import { connectionOfSource } from "./source-connections.ts";

// A brain resource (resource-bindings.ts): `ctx.brain.recall`,
// `ctx.brain.skills` and `ctx.brain.entities` for an App's actions, as an
// admin bound the App's `brain` declaration to one of the App's own
// `{ type: "platform" }` permissions to read the Brain. A declaration
// grants nothing: it resolves only through an active binding approved for
// exactly it, naming the App's own active permission, which `recallFor`,
// `skillsCallFor` and `entitiesCallFor` check again on each call, then
// read only what everyone in the company may read, for whoever the call
// acts for (threat models on GRA-1731, GRA-1830 and GRA-1837). An App's
// code remembers and forgets in its own word, for its users, and its
// entity reads read that too for a person on its page who uses it now
// (brain/app-write-gate.ts, threat model on GRA-1883).

/**
 * Notes with the invocation (`sources`) each connection whose data the
 * Brain kept that a read hands it (source-connections.ts
 * `connectionOfSource`): a passage of a shared connection's record, a
 * memory drawn from one. The App's answer is then named as outside data
 * where a chat's code called it (agent-apps.ts), from what the Brain
 * recorded the read rests on, never from what it says.
 */
const noteRecalled = (
  sources: InvocationSources,
  restsOn: readonly {
    readonly source: Parameters<typeof connectionOfSource>[0];
  }[]
): void => {
  for (const { source } of restsOn) {
    const connectionId = connectionOfSource(source);
    if (connectionId !== undefined) {
      sources.noteRecalled(connectionId);
    }
  }
};

/**
 * Each read keeps its evidence before the caller gets the result. Apps track
 * the connections they read from. Runs also pin each version and memory.
 * Only an App with a binding may add its own users' memories to a read.
 */
interface BoundBrainReader extends Omit<RecallCaller, "keep" | "reach"> {
  readonly keep: (
    versions: readonly SourceVersionRef[],
    memories: readonly string[]
  ) => Promise<void>;
  readonly keepSkills?: SkillsCaller["keep"];
  readonly appUsers?: EntitiesCaller["appUsers"];
}

/** Dispatch every SDK read through the same audited operation for Apps and runs. */
export const readBoundBrain = async (
  env: Env,
  reader: BoundBrainReader,
  operation: BrainRead,
  input: unknown
): Promise<BrainOutput<BrainRead>> => {
  const { keep, keepSkills, appUsers, ...caller } = reader;
  switch (operation) {
    case "recall": {
      return await recallFor(
        env,
        {
          ...caller,
          keep: async ({ items }) => {
            await keep(items, []);
          },
        },
        input
      );
    }
    case "skills.select":
    case "skills.read": {
      return await skillsCallFor(
        env,
        {
          ...caller,
          ...(keepSkills === undefined ? {} : { keep: keepSkills }),
        },
        operation,
        input
      );
    }
    case "entities.get":
    case "entities.find": {
      return await entitiesCallFor(
        env,
        {
          ...caller,
          ...(appUsers === undefined ? {} : { appUsers }),
          keep: async ({ versions, memories }) => {
            await keep(
              versions,
              memories.map(({ memory }) => memory)
            );
          },
        },
        operation,
        input
      );
    }
    default: {
      operation satisfies never;
      throw permissionErrors.create("permission.denied");
    }
  }
};

/** Mark an App's connection reads for this invocation and all later calls. */
const readForApp = async (
  env: Env,
  caller: BindingCaller,
  permissionId: PermissionId | null,
  operation: string,
  input: unknown
): Promise<BrainOutput<BrainRead>> => {
  if (!isBrainRead(operation)) {
    throw permissionErrors.create("permission.denied");
  }
  const target = { type: "app" as const, id: caller.app };
  return await readBoundBrain(
    env,
    {
      authority: caller.authority,
      context: caller.context,
      permissionId,
      actor: caller.actor,
      target,
      ...(permissionId === null
        ? { byDefault: true as const }
        : {
            appUsers: async () =>
              await appUsersReadBy(env, {
                app: caller.app,
                origin: caller.origin,
                personId: caller.authority.onBehalfOf,
              }),
          }),
      keep: async (versions) => {
        await markBrainOutsideRead(env, target, versions);
        noteRecalled(caller.sources, versions);
      },
    },
    operation,
    input
  );
};

/** A brain binding's target, served: its recalls, for each caller. */
const served = async (
  env: Env,
  permissionId: PermissionId
): Promise<ServedBinding> => ({
  contractId: brainContractId,
  fingerprint: await sha256Hex(
    canonicalJson({ contract: brainContractId, permissionId })
  ),
  call: async (caller, { method, args }, context) => {
    // The function host allows only a declared operation through.
    if (isBrainWrite(method)) {
      return await appWriteFor(
        env,
        {
          app: caller.app,
          origin: caller.origin,
          authority: caller.authority,
          context: caller.context,
          permissionId,
          actor: caller.actor,
          key: context.idempotencyKey,
          builtInCall: caller.builtInCall(),
          writerEpoch: caller.writerEpoch(),
        },
        method,
        args[0]
      );
    }
    return await readForApp(env, caller, permissionId, method, args[0]);
  },
});

export const brainAdapter: ResourceAdapter<"brain"> = {
  bind: async (env, app, _declaration, target) => {
    const permissionId = permissionIdSchema.parse(target.permissionId);
    return (await platformGrantOf(env, app, permissionId, "brain"))
      ? await served(env, permissionId)
      : undefined;
  },
};

/**
 * Marks App or workflow `subject` (`brain_default_reads`), for good, as
 * reading the Brain by default, before anything is read: from then on it
 * counts as a grant to read the Brain (app-provenance.ts `heldBy`), so an
 * App that may hold its data takes no guests. The first mark widens what
 * those Apps may hold in its own batch (data-policy.ts `reachWidened`),
 * by `actor`, whose call reads: their open pages look again, and data an
 * admin had classified `ordinary` is `sensitive` again before the read's
 * answer is handed over. Already marked, it writes nothing. Throws when
 * the mark can't be written, which refuses the read.
 */
export const markBrainReadByDefault = async (
  env: Env,
  subject: { type: "app" | "workflow"; id: string },
  actor: AuditActor
): Promise<void> => {
  const db = drizzle(env.DB);
  const mark = and(
    eq(brainDefaultReads.subjectType, subject.type),
    eq(brainDefaultReads.subjectId, subject.id)
  );
  // One read on every later call, and the walk only on the first.
  if (
    (await db.select().from(brainDefaultReads).where(mark).get()) !== undefined
  ) {
    return;
  }
  const firstReadAt = new Date();
  const [, kept] = await auditedBatch(env, db, [
    db
      .insert(brainDefaultReads)
      .values({ subjectType: subject.type, subjectId: subject.id, firstReadAt })
      .onConflictDoNothing(),
    // Only the call whose mark landed: one marked meanwhile by another
    // has a mark of another moment.
    ...reachWidened(
      db,
      actor,
      { kind: subject.type, id: subject.id },
      sql`EXISTS (SELECT 1 FROM ${brainDefaultReads} WHERE ${and(mark, eq(brainDefaultReads.firstReadAt, firstReadAt))})`,
      { brainReadByDefault: subject.id }
    ),
  ]);
  await tellKept(env, kept);
};

/**
 * The Brain's reads for App `caller.app` when it declares no permission
 * to read it (GRA-2218; the threat model is on the issue), which the
 * function host lets through alone (the runtime's `brainByDefault`): of
 * only what everyone in the company may read, with no grant, so no
 * team's and nobody's own (`recallFor`, `byDefault`), for a person each
 * read finds a member now, as every reader of the Brain. A guest's call
 * never gets here: it is refused before anything else. The App is marked
 * before anything is read (`markBrainReadByDefault`).
 */
export const brainByDefault = (
  env: Env,
  caller: BindingCaller
): BoundResource => ({
  kind: "brain",
  contract: null,
  call: async (method, args) => {
    // A guest's call (guest-access.ts) reads nothing of the Brain, which
    // is a member's: refused before the mark, which would close the App
    // to every guest for good (app-access.ts) for a read never made.
    if (await isGuestNow(env, caller.authority.onBehalfOf)) {
      // In the function host's words, as a refused read of the Brain.
      throw functionErrors.create("permission.unavailable");
    }
    await markBrainReadByDefault(
      env,
      { type: "app", id: caller.app },
      caller.actor
    );
    return await readForApp(env, caller, null, method, args[0]);
  },
});
