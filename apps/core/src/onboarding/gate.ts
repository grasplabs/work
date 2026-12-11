import { dayOf } from "@grasp-os/shared/admin/org-record";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import type { SetupChoices } from "@grasp-os/shared/onboarding-choices";
import {
  flowOpening,
  flowScreens,
  flowWaitsForGo,
} from "@grasp-os/shared/onboarding-flow";
import {
  gateThresholdDefault,
  gateThresholds,
  knownPercent,
  knownSourcesOf,
  knownWeights,
} from "@grasp-os/shared/onboarding-gate";
import type {
  GateThreshold,
  GateView,
  KnownPart,
} from "@grasp-os/shared/onboarding-gate";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "../audit-outbox.ts";
import { activeMember } from "../auth/membership-sql.ts";
import { onboardingGate, sessions, users } from "../db/core/schema.ts";
import { identityChanged } from "../identity-changes.ts";
import { closesOn } from "./rules.ts";
import { onboardingStore } from "./store-stub.ts";

// The gate of a deployment that is onboarding (`@grasp-os/shared/onboarding-gate`).
// From the threat model (GRA-307, W10), what it can't let happen, and what
// stops it:
//
// - Someone in the company reaching the platform while the gate is
//   closed: a sign-in through the company's IdP is refused
//   (`not_open_yet`) unless its email is one of the admins named in
//   `SIGN_IN`, or one an interview link went to (GRA-1790); no user, no
//   membership and no session is made for anyone else. Grasp's staff sign
//   in as ever.
// - Someone signing in for their interview reaching anything else: their
//   session is marked as an interview's (`sessions.interview`), no
//   membership is made, every route but the interview's finds nobody
//   behind it (identity.ts `sessionIdentity`), and opening the gate ends
//   it, so they sign in again as a member.
// - A session from before the gate closed: closing it ends every session
//   but staff's, the admins' and interviews', in the same batch.
// - Someone in the company talking to Stephen in a chat app (Teams,
//   Slack) while the gate is closed: the door asks the gate of every
//   member who writes, as their sign-in does (`memberMayBeIn`,
//   channels/door.ts), and tells them Grasp isn't open yet.
// - Opening or closing it without a trace, or by anyone else: only staff
//   move it, and each move is in the audit log as the staff member.
//
// Where the company's flow opens only on Grasp's go (`opens: "go"`,
// @grasp-os/shared/onboarding-flow), its admins finishing every screen
// opens nothing, and they wait for the go like everyone else
// (`waitsForGo`): from then until the gate opens, the gate lets no admin
// of the company in. What it can't let happen then, and what stops it:
//
// - An admin who finished reaching the platform on the session they
//   finished on, or on one from before, or through a chat app: the
//   moment the company waits, every session but staff's and interviews'
//   ends (`holdBehindClosedGate`), and the door answers no admin then.
//   The company starts waiting by a change to the onboarding's object
//   (the last screen finished, or staff setting such a flow on a finished
//   onboarding), or by staff closing the gate again.
// - An admin signing in again, a second admin, one an admin made, one
//   invited as one, or one the config names: the gate's checks of a
//   sign-in let no admin in while the company waits (`mayComeIn`,
//   `adminsMayComeIn`, `memberMayBeIn`), checked again once the session
//   is stored (auth.ts). They are told Grasp opens soon (`opens_soon`).
// - Staff switching the mode under a finished onboarding: to `go`, it
//   holds the admins at once; back to opening as the admin finishes, it
//   opens to everyone at once, as that flow says (`openAsFlowSays`). A
//   screen staff add later makes the onboarding unfinished again: its
//   admins come back in to do it.
// - Grasp's staff held with them: their sessions stay, and the platform
//   is open to them once every screen is finished (rpc.ts `behind`).
// - The waiting outliving Grasp's go: opening the gate lets everyone in,
//   the admins with them. Closing it again holds them again.
// - Ending the sessions failing, or racing what makes the company wait.
//   The two facts are in two stores, the flow and the screens finished
//   in the onboarding's object, the gate and the sessions here, so no one
//   transaction holds both. Each side writes first and reads the other
//   after:
//   - The object notes in the transaction of its change that a hold is
//     owed, then ends the sessions, the gate's check part of that delete;
//     what fails is its alarm's to do again, until it is done, with no
//     page or person asking (store.ts `holdIfWaiting`).
//   - Closing the gate ends the admins' sessions in its batch where the
//     company waits already, and asks the object again once the batch
//     landed, so a last screen finished meanwhile is held too.
//   - A sign-in asks the gate again once its session is stored.
//   Whichever lands last sees both, so no order leaves an admin's session
//   standing.
//
// A deployment whose gate was never moved is open, unless it was made
// closed: one staff added with an onboarding starts closed
// (`ONBOARDING_CLOSED_FROM`), so nobody but its admins comes in before
// staff remember to close it. Any other is open until staff close it.

const gateRow = "gate";

/** The env the gate reads: its row, and how the deployment starts. */
type GateEnv = Pick<Env, "DB" | "ONBOARDING_CLOSED_FROM" | "SIGN_IN">;

/** When a deployment that starts closed was made; null for one that starts open. */
const startsClosedAt = (env: GateEnv): Date | null => {
  const from = z.iso.datetime().safeParse(env.ONBOARDING_CLOSED_FROM);
  return from.success ? new Date(from.data) : null;
};

/**
 * Whether this deployment starts closed, as the admin's probe asks
 * before it publishes a new company's address (provision-probe.ts).
 */
export const startsClosed = (
  env: Pick<Env, "ONBOARDING_CLOSED_FROM">
): boolean => z.iso.datetime().safeParse(env.ONBOARDING_CLOSED_FROM).success;

/**
 * The gate as stored: closed since when, and the threshold. A deployment
 * that starts closed has that kept the first time its gate is read, as
 * closed since it was made: from then on the gate is only what was done
 * to it, and the deployment's config no longer says anything of it.
 */
const stored = async (
  env: GateEnv
): Promise<{
  closedAt: Date | null;
  openedAt: Date | null;
  threshold: GateThreshold;
}> => {
  const db = drizzle(env.DB);
  const read = async () => {
    const [found] = await db
      .select()
      .from(onboardingGate)
      .where(eq(onboardingGate.id, gateRow));
    return found;
  };
  let row = await read();
  const start = row === undefined ? startsClosedAt(env) : null;
  if (start !== null) {
    await db
      .insert(onboardingGate)
      .values({ id: gateRow, closedAt: start, threshold: gateThresholdDefault })
      .onConflictDoNothing();
    row = await read();
  }
  const threshold = gateThresholds.find((each) => each === row?.threshold);
  return {
    closedAt: row?.closedAt ?? null,
    openedAt: row?.openedAt ?? null,
    threshold: threshold ?? gateThresholdDefault,
  };
};

/** Whether the gate is open: the company's people come in. */
export const gateOpen = async (env: Pick<Env, "DB">): Promise<boolean> => {
  const { closedAt } = await stored(env);
  return closedAt === null;
};

/**
 * The company's admins as its members stand now: whoever holds the admin
 * role and may act, whether the deployment's config names them or another
 * admin made them one. As SQL on `users`.
 */
const isAdminMember = (env: Pick<Env, "SIGN_IN">): SQL =>
  activeMember(env, users.id, ["admin"]);

/**
 * Whether the company waits for Grasp's go: its flow opens only on it,
 * and its admins finished every screen. While the gate is closed, its
 * admins then stay out too.
 */
export const waitsForGo = async (env: Env): Promise<boolean> => {
  const store = onboardingStore(env);
  const [{ flow }, { done }] = await Promise.all([store.flow(), store.place()]);
  return flowWaitsForGo(flow, done);
};

/**
 * Whether the gate lets the company's admins in now: always while it is
 * open; while it is closed, unless the company waits for Grasp's go.
 */
export const adminsMayComeIn = async (env: Env): Promise<boolean> => {
  const { closedAt } = await stored(env);
  return closedAt === null || !(await waitsForGo(env));
};

/**
 * Whether `email` may sign in through the company's IdP now: anyone while
 * the gate is open; while it is closed, the admins the deployment's config
 * names, and every member who is an admin, so the onboarding is all of
 * its admins' to do, not the first one's alone; none of them once the
 * company waits for Grasp's go.
 */
export const mayComeIn = async (
  env: Env,
  config: SignInConfig,
  email?: string
): Promise<boolean> => {
  const { closedAt } = await stored(env);
  if (closedAt === null) {
    return true;
  }
  const address = email?.toLowerCase();
  if (address === undefined) {
    return false;
  }
  if (!config.admins.includes(address)) {
    const [admin] = await drizzle(env.DB)
      .select({ id: users.id })
      .from(users)
      .where(and(eq(sql`lower(${users.email})`, address), isAdminMember(env)))
      .limit(1);
    if (admin === undefined) {
      return false;
    }
  }
  return !(await waitsForGo(env));
};

/**
 * Whether the member `userId` may hold a session now, as they are once
 * they joined: anyone while the gate is open; while it is closed, an
 * admin the deployment's config names, or a member who is an admin now,
 * unless the company waits for Grasp's go. Asked after their membership
 * is made, so whoever came in as the admin they were about to be, and
 * joined as less, is not let in after all.
 */
export const memberMayBeIn = async (
  env: Env,
  config: SignInConfig,
  userId: string
): Promise<boolean> => {
  const [user] = await drizzle(env.DB)
    .select({
      email: users.email,
      admin: sql<number>`${isAdminMember(env)}`,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (user === undefined) {
    return false;
  }
  const { closedAt } = await stored(env);
  if (closedAt === null) {
    return true;
  }
  const admin =
    config.admins.includes(user.email.toLowerCase()) || user.admin === 1;
  return admin && !(await waitsForGo(env));
};

const part = (source: KnownPart["source"], known: number): KnownPart => ({
  source,
  weight: knownWeights[source],
  known: Math.min(Math.max(known, 0), 1),
});

const share = (some: number, of: number): number => (of === 0 ? 0 : some / of);

/**
 * What Grasp knows of the company, part by part, from what the onboarding
 * holds; the kickoff by how much of what Stephen needs from it is in
 * (`kickoff`, 0 to 1), and the documents once any is shared (`documents`).
 * From what the admin chose (`choices`): where the documents live once a
 * place is noted or connected (one only asked for by name is not), and
 * the leads from an HR platform
 * named, as from every team taking part having one. The review by how
 * much of what needs the admin is settled and how much of the work is
 * known (`review`, 0 to 1).
 */
export const knownParts = (
  view: OnboardingView,
  kickoff = 0,
  documents = 0,
  choices: SetupChoices = noChoices,
  review = 0
): KnownPart[] => {
  const { roster, progress } = view;
  const taking = roster?.teams.filter((team) => !team.off) ?? [];
  const conversations =
    progress === null
      ? 0
      : 0.5 * share(progress.leadsTalked, progress.leads) +
        0.5 * share(progress.talked, progress.asked);
  return [
    part("kickoff", kickoff),
    part("people", roster === null ? 0 : 1),
    part("sources", choices.sources.length > 0 ? 1 : 0),
    part("documents", documents),
    part(
      "leads",
      choices.hr?.kind === "platform" ||
        (taking.length > 0 && taking.every((team) => team.lead !== null))
        ? 1
        : 0
    ),
    part("conversations", conversations),
    part("review", review),
  ];
};

/** The gate, with how much Grasp knows by `view` of the onboarding. */
export const gateView = async (
  env: Env,
  view: OnboardingView,
  now: string = new Date().toISOString()
): Promise<GateView> => {
  const { closedAt, openedAt, threshold } = await stored(env);
  const store = onboardingStore(env);
  const shared = await store.documents();
  // Only what this company's flow asks it for counts: a step that is off
  // can't hold the percentage down.
  const { flow } = await store.flow();
  const asked = knownSourcesOf(flow);
  const every = knownParts(
    view,
    await store.kickoffKnown(),
    shared.length > 0 ? 1 : 0,
    await store.choices(),
    await store.reviewKnown()
  );
  const parts = every.filter(({ source }) => asked.includes(source));
  const known = knownPercent(parts);
  const over = view.plan !== null && dayOf(now) > closesOn(view.plan);
  return {
    open: closedAt === null,
    closedSince: closedAt?.toISOString() ?? null,
    threshold,
    known,
    parts,
    ready: known >= threshold || over,
    over,
    openedAt: openedAt?.toISOString() ?? null,
  };
};

/**
 * Closes the gate, and ends every session but staff's, interviews' and
 * the admins' (those the config names, and every member who is one), the
 * admins' too where the company waits for Grasp's go: one batch, with its
 * audit event, so either all of it happened and is on record, or none.
 * Then the onboarding's object is asked whether the company waits now,
 * so a last screen finished as the gate closed holds its admins as well.
 */
export const closeGate = async (
  env: Env,
  config: SignInConfig,
  by: AuditActor
): Promise<void> => {
  const db = drizzle(env.DB);
  const now = new Date();
  const { threshold } = await stored(env);
  const waits = await waitsForGo(env);
  const admins = db
    .select({ id: users.id })
    .from(users)
    .where(
      config.admins.length === 0
        ? isAdminMember(env)
        : or(
            inArray(sql`lower(${users.email})`, config.admins),
            isAdminMember(env)
          )
    );
  const results = await auditedBatch(env, db, [
    db
      .insert(onboardingGate)
      .values({ id: gateRow, closedAt: now, threshold })
      .onConflictDoUpdate({
        target: onboardingGate.id,
        set: { closedAt: now },
        setWhere: isNull(onboardingGate.closedAt),
      }),
    outboxedIfChanged(db, {
      actor: by,
      action: "onboarding.gate.closed",
      target: { type: "deployment", id: gateRow },
      detail: {},
    }),
    db
      .delete(sessions)
      .where(
        and(
          eq(sessions.staff, false),
          eq(sessions.interview, false),
          waits ? undefined : not(inArray(sessions.userId, admins))
        )
      )
      .returning({ userId: sessions.userId }),
  ]);
  identityChanged(
    env,
    results[2].map(({ userId }) => userId)
  );
  await onboardingStore(env).holdIfWaiting();
};

/**
 * Ends every session of the company's own people but those for an
 * interview alone, while the gate is closed, as the onboarding's object
 * holds the company waiting for Grasp's go: its admins are held out with
 * everyone else. Only staff's and interviews' stay. The gate's check is
 * part of the delete, so one that opened meanwhile ends nobody's. Nothing
 * to put on record of its own: what made the company wait is (the last
 * screen finished, staff's flow, or staff closing the gate).
 */
export const holdBehindClosedGate = async (env: Env): Promise<void> => {
  // A deployment that starts closed keeps that first (`stored`).
  await stored(env);
  const db = drizzle(env.DB);
  const ended = await db
    .delete(sessions)
    .where(
      and(
        eq(sessions.staff, false),
        eq(sessions.interview, false),
        exists(
          db
            .select({ id: onboardingGate.id })
            .from(onboardingGate)
            .where(
              and(
                eq(onboardingGate.id, gateRow),
                isNotNull(onboardingGate.closedAt)
              )
            )
        )
      )
    )
    .returning({ userId: sessions.userId });
  identityChanged(
    env,
    ended.map(({ userId }) => userId)
  );
};

/**
 * Why the gate opened: Grasp's `go`; the admin `finished` the last screen
 * of an onboarding; or the company goes through `no_onboarding` at all.
 */
export type GateOpening = "go" | "finished" | "no_onboarding";

/**
 * Opens the gate to everyone in the company: on Grasp's go, unless
 * `reason` says the company's flow opened it. On record with why. Every
 * session for an interview alone ends in the same batch: whoever had one
 * signs in again, and joins as a member.
 */
export const openGate = async (
  env: Env,
  by: AuditActor,
  reason: GateOpening = "go"
): Promise<void> => {
  const db = drizzle(env.DB);
  const results = await auditedBatch(env, db, [
    db
      .update(onboardingGate)
      // Grasp's go is given once: opening again keeps its time, so closing
      // and opening never moves the onboarding scope's cutoff.
      .set({
        closedAt: null,
        openedAt: sql`coalesce(${onboardingGate.openedAt}, ${Date.now()})`,
      })
      .where(
        and(eq(onboardingGate.id, gateRow), isNotNull(onboardingGate.closedAt))
      ),
    outboxedIfChanged(db, {
      actor: by,
      action: "onboarding.gate.opened",
      target: { type: "deployment", id: gateRow },
      detail: { reason },
    }),
    db
      .delete(sessions)
      .where(eq(sessions.interview, true))
      .returning({ userId: sessions.userId }),
  ]);
  identityChanged(
    env,
    results[2].map(({ userId }) => userId)
  );
};

/** Sets how much Grasp has to know before the gate is ready to open. */
export const setGateThreshold = async (
  env: Env,
  threshold: GateThreshold,
  by: AuditActor
): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .insert(onboardingGate)
      .values({ id: gateRow, closedAt: null, threshold })
      .onConflictDoUpdate({
        target: onboardingGate.id,
        set: { threshold },
        setWhere: sql`${onboardingGate.threshold} <> ${threshold}`,
      }),
    outboxedIfChanged(db, {
      actor: by,
      action: "onboarding.gate.threshold_set",
      target: { type: "deployment", id: gateRow },
      detail: { threshold },
    }),
  ]);
};

/**
 * Opens the gate where the company's flow says it opens by itself, as
 * `by`, on what they just did. Staff who `set` the flow open it at once
 * where the company goes through no onboarding, and where its admin
 * already finished every screen of a flow that opens as they finish. The
 * admin who `finished` a screen opens it once every screen is finished,
 * whether or not its people are interviewed (they are, inside the
 * platform), and only where the gate was never opened before: once it
 * was, closing it again is staff's decision, and only staff undo it.
 * Said again after an opening that failed, it opens then. Opening is all
 * it does: a flow never closes the gate, and an open gate is left as it
 * is. A flow that opens only on Grasp's go never opens it (the
 * onboarding's object holds its admins: store.ts `holdIfWaiting`).
 */
export const openAsFlowSays = async (
  env: Env,
  by: AuditActor,
  on: "set" | "finished"
): Promise<void> => {
  const store = onboardingStore(env);
  const { flow } = await store.flow();
  const opening = flowOpening(flow);
  if (opening === "go" || (on === "finished" && opening !== "finished")) {
    return;
  }
  const { openedAt } = await stored(env);
  if (on === "finished" && openedAt !== null) {
    return;
  }
  if (opening === "finished") {
    const { done } = await store.place();
    if (!flowScreens(flow).every((screen) => done.includes(screen))) {
      return;
    }
  }
  await openGate(
    env,
    by,
    opening === "finished" ? "finished" : "no_onboarding"
  );
};
