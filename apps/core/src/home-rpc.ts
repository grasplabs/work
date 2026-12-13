import {
  homePreferencesErrors,
  homePreferencesSchema,
} from "@grasp-os/shared/home-preferences";
import type {
  HomeApi,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import type { Identity } from "@grasp-os/shared/rpc";
import type { z } from "zod";

import { personOf } from "./connections.ts";
import { workspace } from "./durable-objects.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// A person's own Home (@grasp-os/shared/home-preferences): what they chose
// it shows and reads, kept in their own Workspace object, never in core's
// database, as nothing of it is read across people. Always the session's
// person's, by the user ID their session check returned: no call names
// whose. Each connection they chose is checked against connect's list of
// what they can use now, when they save and again whenever the choices
// are read, so one they lost since is left out; if that list can't be
// read, neither are the choices.

/** The IDs of the connections `person` can use now, as connect lists them. */
const usableBy = async (env: Env, person: Identity): Promise<Set<string>> => {
  const listed = await env.CONNECT.listConnections(await personOf(env, person));
  return new Set(
    listed.flatMap(({ id, ownerUserId }) =>
      ownerUserId === null || ownerUserId === person.userId ? [id] : []
    )
  );
};

export class HomeRpc extends CoreRpcTarget implements HomeApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  /** `person`'s own Workspace object. */
  #own(person: Identity) {
    return workspace(this.#env, personalWorkspaceId(person.userId));
  }

  async preferences(): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      const [kept, usable] = await Promise.all([
        this.#own(person).homePreferences(person.userId),
        usableBy(this.#env, person),
      ]);
      return {
        version: kept.version,
        preferences: {
          ...kept.preferences,
          enabledConnectionIds: kept.preferences.enabledConnectionIds.filter(
            (id) => usable.has(id)
          ),
        },
      };
    });
  }

  async setPreferences(
    preferences: z.input<typeof homePreferencesSchema>,
    version: number
  ): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      const parsed = homePreferencesSchema.safeParse(preferences);
      if (!parsed.success) {
        throw homePreferencesErrors.create("home.invalid_preferences");
      }
      const chosen = parsed.data.enabledConnectionIds;
      if (chosen.length > 0) {
        const usable = await usableBy(this.#env, person);
        if (!chosen.every((id) => usable.has(id))) {
          throw homePreferencesErrors.create("home.connection_not_accessible");
        }
      }
      return await this.#own(person).saveHomePreferences(
        person.userId,
        parsed.data,
        version
      );
    });
  }
}
