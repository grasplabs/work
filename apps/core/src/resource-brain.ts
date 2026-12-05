import { sha256Hex } from "@grasp-os/shared/encoding";
import { functionErrors } from "@grasp-os/shared/functions";
import { permissionIdSchema } from "@grasp-os/shared/ids";
import type { PermissionId, AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { drizzle } from "drizzle-orm/d1";

import { markBrainOutsideRead } from "./app-provenance.ts";
import { isGuestNow } from "./auth/guest-codes.ts";
import { appUsersReadBy, appWriteFor } from "./brain-app-writes.ts";
import { connectionOfSource } from "./brain-next-origins.ts";
import { entitiesCallFor, recallFor, skillsCallFor } from "./brain-recall.ts";
import type { RecallCaller } from "./brain-recall.ts";
import { brainDefaultReads } from "./db/core/schema.ts";
import type { BoundResource } from "./function-host.ts";
import type {
  BindingCaller,
  InvocationSources,
  ResourceAdapter,
  ServedBinding,
} from "./resource-adapter.ts";
import { platformGrantOf } from "./resource-platform.ts";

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
// (brain-app-writes.ts, threat model on GRA-1883).

/** The contract every brain binding serves. */
const brainContract = "grasp.brain@1";

/**
 * Notes with the invocation (`sources`) each connection whose data the
 * Brain kept that a read hands it (brain-next-origins.ts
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
 * Brain read `method` with `args` for `caller`: a recall, skills,
 * entities (`appUsers` adds what the App remembered for a person on its
 * page who uses it now), each noting what it hands over rests on with
 * the invocation (`noteRecalled`), and the App marked, for good, when
 * that is what the Brain kept of a connection (app-provenance.ts
 * `markBrainOutsideRead`), so a later call that only reads what it kept
 * is named as outside data too. `permission.denied` for anything else.
 */
const brainRead = async (
  env: Env,
  caller: Omit<RecallCaller, "keep"> & {
    readonly target: { type: "app"; id: string };
  },
  sources: InvocationSources,
  method: string,
  args: readonly unknown[],
  appUsers?: () => Promise<AppId | undefined>
) => {
  const app = caller.target;
  if (method === "recall") {
    return await recallFor(
      env,
      {
        ...caller,
        keep: async (pack) => {
          await markBrainOutsideRead(env, app, pack.items);
          noteRecalled(sources, pack.items);
        },
      },
      args[0]
    );
  }
  if (method === "skills.select" || method === "skills.read") {
    return await skillsCallFor(env, caller, method, args[0]);
  }
  if (method === "entities.get" || method === "entities.find") {
    return await entitiesCallFor(
      env,
      {
        ...caller,
        keep: async (restsOn) => {
          await markBrainOutsideRead(env, app, restsOn.versions);
          noteRecalled(sources, restsOn.versions);
        },
        ...(appUsers === undefined ? {} : { appUsers }),
      },
      method,
      args[0]
    );
  }
  throw permissionErrors.create("permission.denied");
};

/** A brain binding's target, served: its recalls, for each caller. */
const served = async (
  env: Env,
  permissionId: PermissionId
): Promise<ServedBinding> => ({
  contractId: brainContract,
  fingerprint: await sha256Hex(
    canonicalJson({ contract: brainContract, permissionId })
  ),
  call: async (caller, { method, args }, context) => {
    const brainCaller = {
      authority: caller.authority,
      context: caller.context,
      permissionId,
      actor: caller.actor,
      target: { type: "app", id: caller.app },
    } as const;
    // The function host allows only a declared operation through.
    if (method === "remember" || method === "forget") {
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
        },
        method,
        args[0]
      );
    }
    return await brainRead(
      env,
      brainCaller,
      caller.sources,
      method,
      args,
      async () =>
        await appUsersReadBy(env, {
          app: caller.app,
          origin: caller.origin,
          personId: caller.authority.onBehalfOf,
        })
    );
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
 * The Brain's reads for App `caller.app` when it declares no permission
 * to read it (GRA-2218; the threat model is on the issue), which the
 * function host lets through alone (the runtime's `brainByDefault`): of
 * only what everyone in the company may read, with no grant, so no
 * team's and nobody's own (`recallFor`, `byDefault`), for a person each
 * read finds a member now, as every reader of the Brain. A guest's call
 * never gets here: it is refused before anything else. The App is marked
 * (`brain_default_reads`), for good, before anything is read: from then
 * on it takes no guests, as a granted App
 * (app-provenance.ts `heldBy`). A mark that can't be written
 * refuses the read.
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
    await drizzle(env.DB)
      .insert(brainDefaultReads)
      .values({
        subjectType: "app",
        subjectId: caller.app,
        firstReadAt: new Date(),
      })
      .onConflictDoNothing();
    return await brainRead(
      env,
      {
        authority: caller.authority,
        context: caller.context,
        permissionId: null,
        byDefault: true,
        actor: caller.actor,
        target: { type: "app", id: caller.app },
      },
      caller.sources,
      method,
      args
    );
  },
});
