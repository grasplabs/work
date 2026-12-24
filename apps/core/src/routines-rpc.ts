import { actorOf } from "@grasp-os/shared/audit";
import { authErrors } from "@grasp-os/shared/errors";
import { routineInputs } from "@grasp-os/shared/routines";
import type { RoutinesApi } from "@grasp-os/shared/routines";
import type { Identity } from "@grasp-os/shared/rpc";

import { holds } from "./db/d1.ts";
import { workspace } from "./durable-objects.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { eligible, live } from "./teammate-access.ts";
import type { Run } from "./teammate-blueprints.ts";

/**
 * The signed-in person's own routines (routines.ts), each read and changed
 * in their own object alone. Made, changed or switched on only for a Soul
 * they may chat with now; switched off and removed always.
 */
export class RoutinesRpc extends CoreRpcTarget implements RoutinesApi {
  readonly #env: Env;
  readonly #run: Run;

  constructor(env: Env, run: Run) {
    super();
    this.#env = env;
    this.#run = run;
  }

  #own({ userId }: Identity) {
    return workspace(this.#env, personalWorkspaceId(userId));
  }

  async list(input: Parameters<RoutinesApi["list"]>[0]) {
    return await this.#run(
      routineInputs.list,
      input,
      async (by, { teammateId }) =>
        await this.#own(by).routines(by.userId, teammateId)
    );
  }

  async save(input: Parameters<RoutinesApi["save"]>[0]) {
    await this.#run(routineInputs.save, input, async (by, said) => {
      await live(this.#env, by.userId, said, "public", "others");
      const own = this.#own(by);
      if (!(await own.saveRoutine(by.userId, said, actorOf(by)))) {
        return;
      }
      // Made new: their erasure may have emptied the object just before.
      // Then, or if that can't be read, it goes again.
      let stays = false;
      try {
        stays = await holds(this.#env, eligible(by.userId));
      } finally {
        if (!stays) {
          await this.#own(by).removeRoutine(by.userId, said.id, actorOf(by));
        }
      }
      if (!stays) {
        throw authErrors.create("auth.unauthenticated");
      }
    });
  }

  async switch(input: Parameters<RoutinesApi["switch"]>[0]) {
    await this.#run(routineInputs.switch, input, async (by, { id, on }) => {
      const own = this.#own(by);
      if (on) {
        const teammateId = await own.routineTeammate(by.userId, id);
        await live(this.#env, by.userId, { teammateId }, "public", "others");
      }
      await own.switchRoutine(by.userId, id, on, actorOf(by));
    });
  }

  async remove(input: Parameters<RoutinesApi["remove"]>[0]) {
    await this.#run(routineInputs.remove, input, async (by, { id }) => {
      await this.#own(by).removeRoutine(by.userId, id, actorOf(by));
    });
  }
}
