import { authErrors, isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import type { PageLanguage } from "@grasp-os/shared/page-limits";
import type { Identity } from "@grasp-os/shared/rpc";

import { erasureBegan } from "./auth/membership-sql.ts";
import { holds } from "./db/d1.ts";
import { makeHomeBrief, pruneBriefStates } from "./home-brief.ts";
import { homeConnectionsOf } from "./home-choices.ts";
import type { HomeChoices } from "./home-choices.ts";
import type { HomeCaller } from "./home-spend.ts";
import { workspace } from "./platform/durable-objects.ts";
import { personalWorkspaceId } from "./platform/personal-workspace.ts";

// The one way a person's Home brief is made and kept, whoever asked: Look
// again (home-rpc.ts `makeBrief`) and the background refresh
// (home-auto-refresh.ts) each take a claim in their own way first.

/** `userId`'s own Workspace object. */
const ownOf = (env: Env, userId: string) =>
  workspace(env, personalWorkspaceId(userId));

/**
 * Fails unless `userId` is shown not erased: if their erasure is recorded,
 * everything of their Home goes; if that can't be read, what the caller wrote
 * goes (`forgetWrote`), and only that. Through a new stub, as the caller's
 * own may have broken.
 */
export const unlessErased = async (
  env: Env,
  userId: string,
  forgetWrote: (own: ReturnType<typeof ownOf>) => Promise<void>
): Promise<void> => {
  let erased: boolean | undefined;
  try {
    erased = await holds(env, erasureBegan(userId));
  } finally {
    if (erased === true) {
      await ownOf(env, userId).forgetHome(userId, ["preferences", "brief"]);
    } else if (erased === undefined) {
      await forgetWrote(ownOf(env, userId));
    }
  }
  if (erased) {
    throw authErrors.create("auth.unauthenticated");
  }
};

/**
 * Keeps the language `userId` has Grasp in, for what Home writes to them
 * from its next brief on. Never fails the page that says it.
 */
export const keepHomeLanguage = async (
  env: Env,
  userId: string,
  language: PageLanguage
): Promise<void> => {
  try {
    if (await ownOf(env, userId).keepHomeLanguage(userId, language)) {
      await unlessErased(env, userId, async (own) => {
        await own.keepHomeLanguage(userId, null);
      });
    }
  } catch (error) {
    log.warn("home.language_not_kept", errorFields(error));
  }
};

/**
 * Makes `person`'s brief under `claim`, which the caller took, and keeps it:
 * `lapsed` when another run took the claim over, whose brief is then the one
 * kept, and `changed` when they saved their choices meanwhile, so the last
 * brief stays. Whatever fails, the claim goes and the last brief stays.
 */
export const refreshHomeBrief = async (
  env: Env,
  person: Identity,
  claim: string,
  {
    now,
    home,
    ...asked
  }: {
    now: Date;
    /** What their Home may use, where the caller read it already. */
    home?: HomeChoices;
    modelId?: string;
    caller?: HomeCaller;
    unread?: ReadonlySet<string>;
  }
): Promise<"kept" | "lapsed" | "changed"> => {
  const { userId } = person;
  // An erasure recorded meanwhile emptied their object first, and a claim
  // taken after it made the row the brief went into.
  const checkErased = async () => {
    await unlessErased(env, userId, async (own) => {
      await own.forgetHomeBrief(userId, claim);
    });
  };
  let published;
  try {
    const own = ownOf(env, userId);
    const [{ choices, version, usable }, { brief: previous }, cached] =
      await Promise.all([
        home ?? homeConnectionsOf(env, person),
        own.homeBrief(userId),
        own.homeBriefThreads(userId),
      ]);
    const made = await makeHomeBrief(
      env,
      person,
      choices,
      usable,
      now,
      previous,
      new Map(cached.map((decision) => [decision.threadKey, decision])),
      asked
    );
    published = await own.publishHomeBrief(
      userId,
      claim,
      made.brief,
      version,
      made.threadDecisions,
      made.reads
    );
  } catch (error) {
    try {
      await ownOf(env, userId).releaseHomeBrief(userId, claim);
    } catch (releaseError) {
      log.warn("home.brief_release_failed", errorFields(releaseError));
    }
    // Their erasure may be why it failed. Unread, a brief this run published
    // before its answer was lost goes; the run's own failure is what is told.
    try {
      await checkErased();
    } catch (checkError) {
      if (isExpectedError(checkError)) {
        throw checkError;
      }
      log.warn("home.brief_check_failed", errorFields(checkError));
    }
    throw error;
  }
  await checkErased();
  if (published.status === "kept") {
    await pruneBriefStates(env, userId, published.itemIds);
  }
  return published.status;
};
