import { actorOf } from "@grasp-os/shared/audit";
import { authErrors } from "@grasp-os/shared/errors";
import type { ChatId } from "@grasp-os/shared/ids";
import { routineInputs } from "@grasp-os/shared/routines";
import type { RoutineInput, RoutinesApi } from "@grasp-os/shared/routines";
import type { Identity } from "@grasp-os/shared/rpc";

import { conditionHolds } from "../db/d1.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { mayActSql, requireTeammate } from "../teammates/access.ts";
import type { Run } from "../teammates/blueprints.ts";
import type { AskedRoutine } from "./routines.ts";

// A person's own routines (routines.ts), each read and changed in their own
// object alone. Made, changed or switched on only for a Soul they may chat
// with now; switched off and removed always. Whether they filled in the form
// or said yes to what a Soul proposed (routine-proposals.ts), it is done here,
// and as them.

const ownOf = (env: Env, { userId }: Pick<Identity, "userId">) =>
  workspace(env, personalWorkspaceId(userId));

/** The person's own routines, with Soul `teammateId` or, with none given, all. */
export const routinesOf = async (
  env: Env,
  userId: string,
  teammateId?: RoutineInput["teammateId"]
) => await ownOf(env, { userId }).routines(userId, teammateId);

export const saveRoutine = async (
  env: Env,
  by: Identity,
  said: RoutineInput,
  /** Where a Soul proposed it (routines.ts `save`). */
  asked?: AskedRoutine
): Promise<void> => {
  await requireTeammate(env, by.userId, said, "public", "workingOrOwned");
  const own = ownOf(env, by);
  if (!(await own.saveRoutine(by.userId, said, actorOf(by), asked))) {
    return;
  }
  // Made new: their erasure may have emptied the object just before.
  // Then, or if that can't be read, it goes again.
  let stays = false;
  try {
    stays = await conditionHolds(env, mayActSql(by.userId));
  } finally {
    if (!stays) {
      await ownOf(env, by).removeRoutine(by.userId, said.id, actorOf(by));
    }
  }
  if (!stays) {
    throw authErrors.create("auth.unauthenticated");
  }
};

export const switchRoutine = async (
  env: Env,
  by: Identity,
  { id, on }: { id: string; on: boolean }
): Promise<void> => {
  const own = ownOf(env, by);
  if (on) {
    const teammateId = await own.routineTeammate(by.userId, id);
    await requireTeammate(
      env,
      by.userId,
      { teammateId },
      "public",
      "workingOrOwned"
    );
  }
  await own.switchRoutine(by.userId, id, on, actorOf(by));
};

const runRoutine = async (
  env: Env,
  by: Identity,
  { id }: { id: string }
): Promise<ChatId | null> => {
  const own = ownOf(env, by);
  const teammateId = await own.routineTeammate(by.userId, id);
  // Paused, also by its owner, it is refused here: tried, it would count as a time it failed.
  await requireTeammate(env, by.userId, { teammateId }, "public", "working");
  return await own.runRoutine(by.userId, id, actorOf(by));
};

export const removeRoutine = async (
  env: Env,
  by: Identity,
  { id }: { id: string }
): Promise<void> => {
  await ownOf(env, by).removeRoutine(by.userId, id, actorOf(by));
};

/** The signed-in person's own routines, as their pages reach them. */
export class RoutinesRpc extends CoreRpcTarget implements RoutinesApi {
  readonly #env: Env;
  readonly #run: Run;

  constructor(env: Env, run: Run) {
    super();
    this.#env = env;
    this.#run = run;
  }

  async list(input: Parameters<RoutinesApi["list"]>[0]) {
    return await this.#run(
      routineInputs.list,
      input,
      async ({ userId }, { teammateId }) =>
        await routinesOf(this.#env, userId, teammateId)
    );
  }

  async save(input: Parameters<RoutinesApi["save"]>[0]) {
    await this.#run(routineInputs.save, input, async (by, said) => {
      await saveRoutine(this.#env, by, said);
    });
  }

  async switch(input: Parameters<RoutinesApi["switch"]>[0]) {
    await this.#run(routineInputs.switch, input, async (by, said) => {
      await switchRoutine(this.#env, by, said);
    });
  }

  async run(input: Parameters<RoutinesApi["run"]>[0]) {
    return await this.#run(
      routineInputs.run,
      input,
      async (by, said) => await runRoutine(this.#env, by, said)
    );
  }

  async delete(input: Parameters<RoutinesApi["delete"]>[0]) {
    await this.#run(routineInputs.delete, input, async (by, said) => {
      await removeRoutine(this.#env, by, said);
    });
  }
}
