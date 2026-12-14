import { actorOf } from "@grasp-os/shared/audit";
import { authErrors, isExpectedError } from "@grasp-os/shared/errors";
import {
  homePreferencesErrors,
  homePreferencesLimits,
  homePreferencesSchema,
  homePreferencesVersionSchema,
  muteSimilarSchema,
  noHomePreferences,
} from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomeApi,
  HomeBriefView,
  HomeMutedSimilar,
  HomePreferences,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { briefItemIdPattern, waitingErrors } from "@grasp-os/shared/waiting";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { z } from "zod";

import { activeMember as activeMemberCondition } from "./auth/auth.ts";
import { activeMember } from "./auth/membership-sql.ts";
import { offeredConnections, personOf } from "./connections.ts";
import { homeItemState, personErasures } from "./db/core/schema.ts";
import { holds } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import { workspace } from "./durable-objects.ts";
import { makeHomeBrief } from "./home-brief.ts";
import { modelSettings } from "./models.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { outOfSubrequests } from "./subrequests.ts";
import { ownedBy } from "./ungranted-reads.ts";

// A person's own Home (@grasp-os/shared/home-preferences): what they chose
// it shows and reads, kept in their own Workspace object, never in core's
// database, as nothing of it is read across people. Always the session's
// person's, by the user ID their session check returned: no call names
// whose.
//
// Home is the person's own: it shows and reads only what they connected
// themself, never a shared connection, whose items are the company's
// Brain's, not theirs. Which connections they may choose: an active
// connection of an entry no admin hid (`offeredConnections`) that is
// their own (`ownedBy`, the one rule of whose a connection is, which the
// chat's agent reads by too). Checked when they save and again whenever
// the choices are read; if what it reads can't be read, neither are the
// choices. Until they first save, every one of those is on
// (`homeChoicesOf`); after it, only what they kept, so a connection added
// later stays off until they switch it on. One they kept that is no
// longer theirs to choose (a shared one, kept before Home was theirs
// alone) stays stored and is left out wherever the choices are read: the
// dialog neither shows it nor sends it back, so their next save drops it.

/**
 * The connections `person` may have Home read now, by ID: the rule above,
 * as it stands at this call.
 */
const usableBy = async (
  env: Env,
  person: Identity
): Promise<Map<string, ChoosableConnection>> => {
  const offered = await offeredConnections(env, await personOf(env, person));
  return new Map(
    offered.flatMap((connection) => {
      const id = connectionIdSchema.safeParse(connection.id);
      return id.success && ownedBy(connection, person.userId)
        ? [
            [
              id.data,
              {
                id: id.data,
                name: connection.name,
                account: connection.accountName,
              },
            ] as const,
          ]
        : [];
    })
  );
};

/**
 * What Home reads for a person: before their first save (version 0),
 * every connection of their own they may use now; after it, what they kept, and an empty list is none. Both the
 * choices they are shown and the brief go by this, so the first save
 * stores what they saw. A connection they may no longer use is left out
 * where it is read, never here.
 */
const homeChoicesOf = (
  kept: HomePreferencesView,
  usable: ReadonlyMap<string, ChoosableConnection>
): HomePreferences =>
  kept.version === 0
    ? {
        ...kept.preferences,
        enabledConnectionIds: [...usable.values()]
          .map(({ id }) => id)
          .slice(0, homePreferencesLimits.maxConnections),
      }
    : kept.preferences;

/** That an erasure of `userId` is recorded, as SQL. */
const erasedSql = (userId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${personErasures}
    WHERE ${personErasures.userId} = ${userId})`;

/** Whether `userId` may act now, and no erasure of theirs is recorded. */
const standing = async (env: Env, userId: string): Promise<boolean> =>
  await holds(
    env,
    sql`(${activeMember(env, userId)} AND NOT ${erasedSql(userId)})`
  );

/** `person`'s own Workspace object. */
const ownOf = (env: Env, person: Identity) =>
  workspace(env, personalWorkspaceId(person.userId));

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
    return ownOf(this.#env, person);
  }

  async preferences(): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      const [kept, usable] = await Promise.all([
        this.#own(person).homePreferences(person.userId),
        usableBy(this.#env, person),
      ]);
      const choices = homeChoicesOf(kept, usable);
      return {
        version: kept.version,
        preferences: {
          ...choices,
          // A connection they may no longer choose is left out here, never
          // deleted from what they chose: one signed in to again, or no
          // longer hidden, is theirs to read once more. A shared one kept
          // before Home was theirs alone never is: the dialog doesn't
          // show it or send it back, so their next save drops it.
          enabledConnectionIds: choices.enabledConnectionIds.filter((id) =>
            usable.has(id)
          ),
        },
      };
    });
  }

  async choosable(): Promise<ChoosableConnection[]> {
    return await withPerson(this.#check, async (person) => {
      const usable = await usableBy(this.#env, person);
      return [...usable.values()];
    });
  }

  async setPreferences(
    preferences: z.input<typeof homePreferencesSchema>,
    version: number
  ): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      const parsed = homePreferencesSchema.safeParse(preferences);
      const replaces = homePreferencesVersionSchema.safeParse(version);
      if (!parsed.success || !replaces.success) {
        throw homePreferencesErrors.create("home.invalid_preferences");
      }
      const chosen = parsed.data.enabledConnectionIds;
      // A first save needs them all: what Home showed them as on, which
      // the audit weighs it against.
      const usable =
        chosen.length > 0 || replaces.data === 0
          ? await usableBy(this.#env, person)
          : new Map<string, ChoosableConnection>();
      if (!chosen.every((id) => usable.has(id))) {
        throw homePreferencesErrors.create("home.connection_not_accessible");
      }
      // Read again here, last before the write, not only as the session
      // was read: someone removed or erased since writes nothing.
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const own = this.#own(person);
      const saved = await own.saveHomePreferences(
        person.userId,
        parsed.data,
        replaces.data,
        actorOf(person),
        homeChoicesOf({ preferences: noHomePreferences, version: 0 }, usable)
          .enabledConnectionIds
      );
      // The object can't read D1, so what is left between the read above
      // and its write is closed here. Someone removed meanwhile keeps a
      // row nobody reads, as they can't sign in, which their erasure
      // wipes with their object. An erasure is recorded before it empties
      // their object (person-erasure.ts): a save that landed before that
      // goes with the wipe, one that landed during it was refused
      // (`#erasing`). After it, only a first save writes (version 1, an
      // insert): a later one updates the row at the version it names,
      // which an emptied object doesn't hold, or a row a first save
      // inserted after the wipe, whose own check here deletes the row.
      // So only a first save is checked, and deleted if the person is
      // erased or that can't be read. A check before the write can't
      // take its place: the erasure may be recorded, and their object
      // emptied, between it and the write. What can go is this call's own
      // save and, as the row goes whole, a save another window made on
      // top of it during the check, which that window finds gone when it
      // opens them again; never choices kept before this one. Undone,
      // they are back to never saved, which Home reads as every
      // connection they may use, whatever this save chose: so the call
      // fails in words that say nothing was kept
      // (`home.preferences_not_kept`), and the dialog, which keeps what
      // they chose on a refused save, lets them save it again. Its audit
      // event, if it changed what Home reads, stays: the save did happen,
      // by them.
      if (saved.version !== 1) {
        return saved;
      }
      try {
        await this.#unlessErased(person, async (fresh) => {
          await fresh.forgetHome(person.userId, ["preferences"]);
        });
      } catch (error) {
        if (isExpectedError(error)) {
          throw error;
        }
        log.warn("home.preferences_check_failed", errorFields(error));
        throw homePreferencesErrors.create("home.preferences_not_kept");
      }
      return saved;
    });
  }

  async brief(): Promise<HomeBriefView> {
    return await withPerson(this.#check, async (person) => {
      const [kept, settings] = await Promise.all([
        this.#own(person).homeBrief(person.userId),
        modelSettings(this.#env),
      ]);
      return { ...kept, canMake: settings.models.length > 0 };
    });
  }

  async makeBrief(): Promise<HomeBriefView> {
    return await withPerson(this.#check, async (person) => {
      // Read again here, not only as the session was: someone removed or
      // erased since makes nothing.
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const own = this.#own(person);
      const [kept, usable] = await Promise.all([
        own.homePreferences(person.userId),
        usableBy(this.#env, person),
      ]);
      const claim = crypto.randomUUID();
      if (!(await own.claimHomeBrief(person.userId, claim))) {
        throw homePreferencesErrors.create("home.brief_running");
      }
      let published: "kept" | "lapsed" | "changed";
      try {
        const brief = await makeHomeBrief(
          this.#env,
          person,
          homeChoicesOf(kept, usable),
          usable,
          new Date()
        );
        published = await own.publishHomeBrief(
          person.userId,
          claim,
          brief,
          kept.version
        );
      } catch (error) {
        // The last brief stays; the claim goes, so they can press again.
        try {
          await this.#own(person).releaseHomeBrief(person.userId, claim);
        } catch (error_) {
          log.warn("home.brief_release_failed", errorFields(error_));
        }
        // An erasure that emptied their object meanwhile may be why it
        // failed: then nothing of their Home is left, as below. Unread,
        // a brief this run published before its answer was lost goes
        // (`forgetHomeBrief` takes only its own); the run's own failure is
        // what they are told either way but for an erasure.
        try {
          await this.#unlessErased(person, async (fresh) => {
            await fresh.forgetHomeBrief(person.userId, claim);
          });
        } catch (error_) {
          if (isExpectedError(error_)) {
            throw error_;
          }
          log.warn("home.brief_check_failed", errorFields(error_));
        }
        // The socket ran out of subrequests: the platform's own error, for
        // rpc.ts to close the socket on, as nothing more runs on it.
        if (isExpectedError(error) || outOfSubrequests(error)) {
          throw error;
        }
        log.error("home.brief_failed", errorFields(error));
        throw homePreferencesErrors.create("home.brief_failed");
      }
      // An erasure recorded while the brief was made emptied their object
      // first, and a claim taken after it made the row the brief went
      // into: checked here as for a first save of their choices.
      await this.#unlessErased(person, async (fresh) => {
        await fresh.forgetHomeBrief(person.userId, claim);
      });
      if (published === "lapsed") {
        // Their claim lapsed and another run took it: that run's brief is
        // the one kept.
        throw homePreferencesErrors.create("home.brief_running");
      }
      if (published === "changed") {
        // They saved their choices again while it was made: a brief for
        // the choices before is not theirs now, and the last stays.
        throw homePreferencesErrors.create("home.preferences_changed");
      }
      return { ...(await own.homeBrief(person.userId)), canMake: true };
    });
  }

  async muteSimilar(
    input: z.input<typeof muteSimilarSchema>
  ): Promise<HomeMutedSimilar> {
    return await withPerson(this.#check, async (person) => {
      const rawItemId =
        typeof input === "object" && input !== null && "itemId" in input
          ? input.itemId
          : undefined;
      if (
        typeof rawItemId !== "string" ||
        !briefItemIdPattern.test(rawItemId)
      ) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      const parsed = muteSimilarSchema.safeParse(input);
      if (!parsed.success) {
        throw homePreferencesErrors.create("home.invalid_preferences");
      }
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const own = this.#own(person);
      if (!(await own.hasHomeBriefItem(person.userId, parsed.data.itemId))) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      let shown: string[] = [];
      try {
        const current = await own.homePreferences(person.userId);
        if (current.version === 0) {
          const usable = await usableBy(this.#env, person);
          shown = homeChoicesOf(
            { preferences: noHomePreferences, version: 0 },
            usable
          ).enabledConnectionIds;
        }
      } catch (error) {
        if (
          !isExpectedError(error) ||
          error.code !== "home.preferences_unreadable"
        ) {
          throw error;
        }
      }
      const muted = await own.addHomeMuteRule(
        person.userId,
        parsed.data.rule,
        shown
      );
      if (muted.added && muted.version === 1) {
        try {
          await this.#unlessErased(person, async (fresh) => {
            await fresh.forgetHome(person.userId, ["preferences"]);
          });
        } catch (error) {
          if (isExpectedError(error)) {
            throw error;
          }
          log.warn("home.preferences_check_failed", errorFields(error));
          throw homePreferencesErrors.create("home.preferences_not_kept");
        }
      }
      const now = Date.now();
      const db = drizzle(this.#env.DB);
      const state = {
        status: "dismissed",
        snoozeUntil: null,
        updatedAt: new Date(now),
      } as const;
      const written = await insertWhere(
        db,
        homeItemState,
        { userId: person.userId, itemId: parsed.data.itemId, ...state },
        activeMemberCondition(this.#env, person.userId)
      ).onConflictDoUpdate({
        target: [homeItemState.userId, homeItemState.itemId],
        set: state,
      });
      if (written.meta.changes === 0) {
        throw authErrors.create("auth.unauthenticated");
      }
      log.info("home.brief_muted", {
        userId: person.userId,
        added: muted.added ? 1 : 0,
      });
      return {
        preferences: muted.preferences,
        version: muted.version,
        added: muted.added,
        updatedAt: new Date(now).toISOString(),
      };
    });
  }

  /**
   * Fails unless `person` is shown not erased: if their erasure is
   * recorded, everything of their Home goes; if that can't be read, what
   * this call wrote goes (`forgetWrote`), and only that, for them to do it
   * again. Through a new stub, as the call's own may have broken.
   */
  async #unlessErased(
    person: Identity,
    forgetWrote: (own: ReturnType<typeof ownOf>) => Promise<void>
  ) {
    let erased: boolean | undefined;
    try {
      erased = await holds(this.#env, erasedSql(person.userId));
    } finally {
      if (erased === true) {
        await this.#own(person).forgetHome(person.userId, [
          "preferences",
          "brief",
        ]);
      } else if (erased === undefined) {
        await forgetWrote(this.#own(person));
      }
    }
    if (erased) {
      throw authErrors.create("auth.unauthenticated");
    }
  }
}
