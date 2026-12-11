import { actorOf } from "@grasp-os/shared/audit";
import type { OutputClass } from "@grasp-os/shared/data-policy";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { pageErrors } from "@grasp-os/shared/pages";
import type { PageDelivery } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { currentVersionSql } from "./apps.ts";
import { pagePolicies, sdkReleaseManifests } from "./db/core/schema.ts";
import { appHost } from "./durable-objects.ts";
import { releaseRevocationSql } from "./release-in-force.ts";
import type { Revocation } from "./release-in-force.ts";

// Whether a page gets its App's data: the one gate every way from an
// App to a page passes (app-frame-rpc.ts, page-calls.ts), and which build
// of which version a frame runs.
//
// A page's build needs nobody's approval. It runs in a frame at its App's
// own address (app-hosts.ts), with no network but that address
// (`connect-src 'self'`, page-frame.ts and security-headers.ts), which
// answers nothing of Grasp's and nothing of any other App's: it reaches
// only its own App's functions, as the person viewing it (the address's
// cookie), with that person's role in the App. So a page gets no more
// than its viewer may already read through the App's functions, and the
// App's functions get no more than the connections and resources an admin
// granted the App (permissions.ts). It can't send what it read anywhere
// else: WebRTC, the one way out no directive closes, is taken from the
// frame before the page runs, and the page can make no nested document to
// find it, or a network, in (frame/bootstrap.ts, security-headers.ts). Nor can
// it post it to another window: the page keeps no handle on a site that
// opened it (its opener policy), and a message from any window but the
// page or the frame itself never reaches a page, so another App's frame
// beside it hears nothing overtly (two colluding Apps side by side can
// still signal through what the tab shares, such as its history's
// length, and pass it on only through the second App's own grants). The
// one way out its App declares, a link to its own listed sites, opens
// only once the person confirmed it with the whole URL shown, unless an
// admin classified the App's data `ordinary` (page-links.ts). What a
// page puts on the clipboard (a copy behind a click) or in a drag can
// carry data the person doesn't see, but only if the person then pastes
// or drops it elsewhere themselves: accepted, as no browser offers a
// block that keeps copying usable. Every call it makes is the person's
// and recorded as such.
//
// What the gate still refuses, read on every call and every push:
//
// - A build of a release that was revoked (release-retention.ts): its
//   pages get nothing more.
// - Code core didn't serve: a request at the App's published address
//   with no mark of the build its document runs (app-hosts.ts
//   `frameRunOf`). It gets the App's data only once an admin classified
//   it `ordinary` (data-policy.ts), which a grant to the App takes back.
//
// What could go wrong, and what stops it:
//
// - A mark naming another version, App or address. It is core's MAC over
//   the address, the build and the version, which only core makes and
//   hands only to the document it serves that build in; another App's or
//   address's is no mark here, and a call with no valid mark is code core
//   didn't serve (above).
// - A revocation while a call runs. Whether the release is in force (an
//   admin's revocation, or a package graph of it revoked as malware:
//   release-in-force.ts) is read before the App is called and again
//   before its answer or its error is handed over (an error carries the
//   App's own message), and before every push: a revocation that
//   committed stops the next of them.
// - Code other than the build running in the frame: HTML from the App's
//   server that the page renders, a module from a string, eval. The
//   frame's document runs its build's modules and nothing else, by its
//   own policy (page-frame.ts).

/**
 * One build of an App's page as core handed it out: its hash, and the
 * App's version it was opened from, whose revocation stops it
 * (`deliveryStateOf`). It says what core served, never which code answers:
 * every call of the frame's is answered by the App's current release
 * (app-functions.ts, `publicFunctionOf`), so a mark kept from an older
 * version reaches only the current code. The same hash can be a page of
 * several versions, so the version is in core's mark with it, never read
 * from the frame.
 */
export interface FrameBuild {
  readonly artifact: string;
  readonly version: number;
}

/**
 * What a frame runs, as core marked it: a build of the App's release,
 * whose calls the App's current release answers on the App's store; or a
 * build of the App's one shared draft, whose calls that draft answers as
 * it is then, for one who builds the App, on the preview's test store
 * with no resources (draft-runs.ts). Which one follows from the App's
 * address it runs at, the published one's or the draft's, so nothing a
 * frame sends picks it, and no store is ever named at all.
 */
export type FrameRun =
  | { readonly kind: "release"; readonly build: FrameBuild }
  | { readonly kind: "draft"; readonly artifact: string };

/** `run` as JSON, to key what is shared only under the same one. */
export const runKey = (run: FrameRun | undefined): Json => {
  if (run === undefined) {
    return null;
  }
  return run.kind === "release"
    ? ["release", run.build.artifact, run.build.version]
    : ["draft", run.artifact];
};

/** What core holds for one build of an App's page, read in one statement. */
export interface DeliveryState {
  /** What the App's data is to code core didn't serve (data-policy.ts). */
  output: OutputClass;
  /** Whether core marked the caller's build: code it served. */
  served: boolean;
  /**
   * Why the release of the version the build was opened from, or of the
   * App's current version, is out of force, if one is
   * (release-in-force.ts): its pages then get nothing more.
   */
  revocation: Revocation | null;
}

/** What `deliveryStateQuery` reads, in one row. */
interface DeliveryStateRow {
  output: OutputClass | null;
  opened: Revocation | null;
  current: Revocation | null;
}

/** Why release `version` (SQL) of `app` is out of force, if it is, as SQL (`releaseRevocationSql`). */
const revocationOf = (app: string, version: SQL): SQL<Revocation | null> =>
  sql<Revocation | null>`(SELECT ${releaseRevocationSql(sql.raw("release"))}
    FROM ${sdkReleaseManifests} AS release
    WHERE release.app_id = ${app} AND release.version = ${version})`;

/**
 * What core holds for `build` of `app`, as a statement to batch with
 * others, read back with `deliveryStateFrom`; with no build (code core
 * didn't serve), only the current version's release counts.
 */
export const deliveryStateQuery = (
  db: DrizzleD1Database,
  app: string,
  build?: FrameBuild
) =>
  db
    .select({
      output: sql<OutputClass | null>`(SELECT ${pagePolicies.output} FROM ${pagePolicies} WHERE ${pagePolicies.appId} = ${app})`,
      opened: revocationOf(app, sql`${build?.version ?? null}`),
      current: revocationOf(app, currentVersionSql(app)),
    })
    .from(sql`(SELECT 1)`);

/** The delivery state of `build` (none: code core didn't serve), from what `deliveryStateQuery` read. */
export const deliveryStateFrom = (
  [row]: readonly DeliveryStateRow[],
  build: FrameBuild | undefined
): DeliveryState => ({
  output: row?.output ?? "sensitive",
  served: build !== undefined,
  revocation: row?.opened ?? row?.current ?? null,
});

/**
 * What core holds now for `build` of `app`; with no build (code core
 * didn't serve), only the current version's release counts.
 */
export const deliveryStateOf = async (
  env: Env,
  app: AppId,
  build?: FrameBuild
): Promise<DeliveryState> =>
  deliveryStateFrom(
    await deliveryStateQuery(drizzle(env.DB), app, build),
    build
  );

/**
 * Whether code in that state gets its App's data: never once the
 * release it runs, or the App's current one, is out of force (`revoked`
 * by an admin, `blocked` for a package graph revoked as malware);
 * otherwise always when core served it, and when it didn't, only once an
 * admin classified the App's data `ordinary`.
 */
export const deliveryOf = ({
  output,
  served,
  revocation,
}: DeliveryState): PageDelivery => {
  if (revocation === "version") {
    return "revoked";
  }
  if (revocation === "dependency") {
    return "blocked";
  }
  return served || output === "ordinary" ? "open" : "unreviewed";
};

/** Where a page was refused: what it asked, and at which check. */
interface DeliveryCheck {
  /** `open`, `call`, `runs`, …: the call of `PagesApi`. */
  operation: string;
  /**
   * `admission` before anything ran, `delivery` before an answer (or an
   * error) was handed over, `push` before the App's push through a
   * callback.
   */
  stage: "admission" | "delivery" | "push";
}

/**
 * Records that `by`'s page was refused its App's data. Identifiers
 * only: never what was asked for. The same refusal (who, which build,
 * why, what and where) is recorded once a window (the App's host
 * remembers when, once the row is written), so a page opened again and
 * again, or a page that keeps retrying, adds no row per try.
 */
const recordRefusal = async (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  app: AppId,
  build: FrameBuild | undefined,
  state: DeliveryState,
  { operation, stage }: DeliveryCheck
): Promise<void> => {
  const reason = deliveryOf(state);
  const refusal = canonicalJson([
    by.userId,
    build?.artifact ?? null,
    build?.version ?? null,
    reason,
    operation,
    stage,
  ]);
  await appHost(env, app).auditOnce(refusal, {
    actor: actorOf(by),
    action: "app.artifact.refused",
    target: { type: "app", id: app },
    detail: {
      artifact: build?.artifact ?? null,
      version: build?.version ?? null,
      reason,
      operation,
      stage,
    },
  });
};

/**
 * Whether `build` of `app` gets the App's data now, for a push, and if
 * not, why (`revoked` or `unreviewed`): a refusal is recorded. `read` is
 * what core holds now (`deliveryStateOf`), when its caller shares one read
 * among several checks of the same build.
 */
export const checkDelivery = async (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  app: AppId,
  build: FrameBuild | undefined,
  at: DeliveryCheck,
  read?: Promise<DeliveryState>
): Promise<PageDelivery> => {
  const state = await (read ?? deliveryStateOf(env, app, build));
  const delivery = deliveryOf(state);
  if (delivery !== "open") {
    await recordRefusal(env, by, app, build, state, at);
  }
  return delivery;
};

/**
 * Refuses, with `page.revoked`, `dependency.revoked` or
 * `page.unreviewed`, unless `build` of `app` gets the App's data now. The refusal is recorded first.
 * `state` is what core holds now, when the call's admission read it
 * in the same request (call-admission.ts): not read again.
 */
export const requireDelivery = async (
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  app: AppId,
  build: FrameBuild | undefined,
  at: DeliveryCheck,
  state?: DeliveryState
): Promise<void> => {
  const current = state ?? (await deliveryStateOf(env, app, build));
  const delivery = deliveryOf(current);
  if (delivery === "open") {
    return;
  }
  await recordRefusal(env, by, app, build, current, at);
  if (delivery === "blocked") {
    throw dependencyErrors.create("dependency.revoked");
  }
  throw pageErrors.create(
    delivery === "revoked" ? "page.revoked" : "page.unreviewed"
  );
};

/**
 * `run`'s answer for a page running `build` of `app`: its delivery is
 * read before `run`, so code refused starts nothing, and again before
 * whatever `run` ends with is handed over, its answer or its error, so a
 * release revoked, or data made `sensitive` again, while it ran keeps
 * both here. An error counts: the
 * App's own message travels in it (`app.failed`), and can hold what it
 * read. What `run` already changed stays changed. `admittedState` is
 * the delivery state the call was admitted on, when its admission read
 * it in the same request (call-admission.ts): the check before `run` is
 * decided on it; the one after always reads again.
 */
export const withDelivery = async <Answer>(
  env: Env,
  by: Pick<Identity, "userId" | "staff">,
  app: AppId,
  build: FrameBuild | undefined,
  operation: string,
  run: () => Promise<Answer>,
  admittedState?: DeliveryState
): Promise<Answer> => {
  const before: DeliveryCheck = { operation, stage: "admission" };
  const after: DeliveryCheck = { operation, stage: "delivery" };
  await requireDelivery(env, by, app, build, before, admittedState);
  let answer: Answer;
  try {
    answer = await run();
  } catch (error) {
    // Refused now: the refusal goes to the page in place of the error.
    await requireDelivery(env, by, app, build, after);
    throw error;
  }
  await requireDelivery(env, by, app, build, after);
  return answer;
};
