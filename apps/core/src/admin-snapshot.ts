import {
  adminSnapshotMaxBytes,
  adminSnapshotMaxSkewMs,
  adminSnapshotPurpose,
  adminSnapshotRequestSchema,
  adminSnapshotSchema,
} from "@grasp-os/shared/admin-snapshot";
import type {
  AdminInterview,
  AdminLink,
  AdminSnapshot,
} from "@grasp-os/shared/admin-snapshot";
import { dayOf, METER_PURPOSES } from "@grasp-os/shared/admin/org-record";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Plan } from "@grasp-os/shared/onboarding";
import { staffWorksSchema } from "@grasp-os/shared/onboarding-staff";
import type { StaffWorks } from "@grasp-os/shared/onboarding-staff";
import {
  orgSettingsErrors,
  staffAccessOffCode,
} from "@grasp-os/shared/org-settings";
import { failingTasks } from "@grasp-os/workerflow/clock";
import type { ClockTaskState } from "@grasp-os/workerflow/clock";

import { adminIntegrationsOf } from "./admin-integrations.ts";
import { appendAuditEvent } from "./audit-outbox.ts";
import { organizationId } from "./auth/auth.ts";
import { signInConfig } from "./auth/config.ts";
import { appsAsked } from "./catalog-requests.ts";
import { stephenSignalsOf } from "./channels/signals.ts";
import { clock } from "./clock-start.ts";
import { adminSigned } from "./console-signed.ts";
import { errorResponse } from "./errors.ts";
import { graspAiForAdmin } from "./grasp-ai.ts";
import { membersOf } from "./members.ts";
import { gateView } from "./onboarding/gate.ts";
import { closesOn, talkingMs } from "./onboarding/rules.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";
import type { AdminInterviewFacts } from "./onboarding/store.ts";
import { readOrganization } from "./organization.ts";
import { staffAccessOn } from "./staff-access.ts";
import { soulSignalsOf } from "./teammate-signals.ts";

// Grasp's admin's read of this client (GRA-638): everything its pages are
// worked out from, as `@grasp-os/shared/admin-snapshot` says, for Grasp's
// staff alone. What it can't let happen, and what stops it here:
//
// - Anyone but Grasp's staff reading it: a member, an admin of the
//   company, someone with an interview link, or anyone else. It isn't
//   behind `/rpc` or any session: only the admin's signed request reads
//   it (console-signed.ts), with a key derived for this purpose alone from
//   this client's admin call secret, so a session cookie or a link opens
//   nothing, and the admin's key for another client signs nothing here.
// - A read the company can't see: every read is in its audit log, by the
//   staff member the admin names, before anything is answered; when the
//   log can't take it, nothing is.
// - What anyone said reaching the admin: interviews leave the store as
//   numbers (`Onboarding.adminFacts`), their reviews only as the
//   company's totals, none while too few are reviewed
//   (onboarding/interview-review.ts), and the answer is only what the
//   schema names. Nobody at Grasp reads what anyone said (GRA-329).
//
// - Grasp reading on after the company said stop: while the company's
//   admins keep Grasp's staff out (staff-access.ts), this read is refused
//   too. It names people and their emails, and the switch is the
//   company's one way to say no.
// - A credential of the company's leaving through it: what it connected
//   comes from connect without tokens or server URLs
//   (admin-integrations.ts), but for the address and name of each server
//   an admin chose to suggest to Grasp's catalog, exactly as they were
//   shown it (connect's connector-suggestions.ts), and of personal
//   connections and chats' requests only counts by app. How Stephen
//   fared in the chat apps is counts too (channels/signals.ts): never who
//   wrote or what. So is how its Souls fare (teammate-signals.ts), all of
//   them together: never which Soul, or whose.

/**
 * Where someone stands, as the prototype's admin says it
 * (`personStateOf` in @grasp-os/shared/admin/org-record), from core's
 * records: their link, if it went out, and their interview, if any.
 * Not that function itself: it takes the prototype's records, a link with
 * its secret and a plan with its `told`, which core's rows don't carry.
 */
const linkStateOf = (
  link: { openedAt: string | null } | undefined,
  interview: AdminInterviewFacts | undefined,
  plan: Plan | null,
  now: string
): AdminLink["state"] => {
  if (link === undefined) {
    return "waiting";
  }
  if ((interview?.completedAt ?? null) !== null) {
    return "completed";
  }
  const over = plan !== null && dayOf(now) > closesOn(plan);
  const talked = (interview?.startedAt ?? null) !== null;
  if (over) {
    return talked ? "incomplete" : "expired";
  }
  if (interview !== undefined && talked) {
    const recent =
      Date.parse(now) - Date.parse(interview.updatedAt) < talkingMs;
    return interview.state === "progress" && recent ? "progress" : "incomplete";
  }
  return link.openedAt === null ? "invited" : "opened";
};

/** An interview as the admin reads it: its numbers, and where it stopped. */
const interviewOf = (facts: AdminInterviewFacts): AdminInterview => {
  const { startedAt, completedAt, updatedAt, phase } = facts;
  const agreed = completedAt !== null;
  return {
    person: facts.person,
    kind: facts.kind,
    startedAt,
    completedAt,
    updatedAt,
    agreed,
    phase,
    stoppedAt: !agreed && startedAt !== null ? phase : null,
    minutes:
      startedAt === null
        ? null
        : Math.max(
            0,
            Math.round(
              (Date.parse(completedAt ?? updatedAt) - Date.parse(startedAt)) /
                60_000
            )
          ),
    facts: facts.facts,
    out: facts.out,
    confirmed: facts.confirmed,
    shared: facts.shared,
    rating: facts.rating,
    feedback: facts.feedback,
    typed: facts.typed,
    interviewer: facts.interviewer,
  };
};

/** The AI the onboarding used, by day, then purpose, then model. */
const usageOf = (
  rows: {
    day: string;
    purpose: string;
    model: string;
    calls: number;
    tokensIn: number;
    tokensCached: number;
    tokensOut: number;
    seconds: number;
  }[]
): AdminSnapshot["usage"] => {
  const days = new Map<string, AdminSnapshot["usage"][number]["use"]>();
  for (const row of rows) {
    const purpose = METER_PURPOSES.find((each) => each === row.purpose);
    if (purpose === undefined) {
      continue;
    }
    const use = days.get(row.day) ?? {};
    use[purpose] = {
      ...use[purpose],
      [row.model]: {
        calls: row.calls,
        tokensIn: row.tokensIn,
        kept: row.tokensCached,
        tokensOut: row.tokensOut,
        seconds: row.seconds,
      },
    };
    days.set(row.day, use);
  }
  return [...days].map(([day, use]) => ({ day, use }));
};

/**
 * The drawn work as the snapshot sends it: what each person told of it as
 * counts and yes or no, never the example they shared or a fact of theirs
 * (`out`), which are in their own words.
 */
const worksFor = (works: StaffWorks): StaffWorks => ({
  ...works,
  works: works.works.map((work) => {
    if (work.drawn === null) {
      return work;
    }
    return {
      ...work,
      drawn: {
        ...work.drawn,
        told: Object.fromEntries(
          Object.entries(work.drawn.told).map(([person, told]) => [
            person,
            { ...told, example: null, out: [] },
          ])
        ),
      },
    };
  }),
});

/**
 * What the company connected and what its workflows still need, or null
 * when connect doesn't answer: the rest of the snapshot is core's own and
 * still worth reading.
 */
const integrationsOf = async (
  env: Env
): Promise<AdminSnapshot["integrations"]> => {
  try {
    return await adminIntegrationsOf(env);
  } catch (error) {
    log.warn("admin.snapshot.integrations_unread", errorFields(error));
    return null;
  }
};

/**
 * How Stephen fared in the chat apps up to `now`, or null when its counts
 * can't be read: the rest of the snapshot is still worth reading.
 */
const stephenOf = async (
  env: Env,
  now: string
): Promise<AdminSnapshot["stephen"]> => {
  try {
    return await stephenSignalsOf(env, new Date(now));
  } catch (error) {
    log.warn("admin.snapshot.stephen_unread", errorFields(error));
    return null;
  }
};

/** How long the rest of the snapshot waits for the Souls: the admin's page waits 3 seconds for it all. */
const soulsWaitMs = 1500;

/**
 * How the company's Souls fared up to `now`, or null when one of them can't
 * be read, not in time, or not until an erasure has cleaned it: the rest of
 * the snapshot is still worth reading, and a sum without it would mislead.
 */
const soulsOf = async (
  env: Env,
  now: string
): Promise<AdminSnapshot["souls"]> => {
  try {
    const souls = await Promise.race([
      soulSignalsOf(env, new Date(now)),
      scheduler.wait(soulsWaitMs),
    ]);
    if (souls === undefined) {
      log.warn("admin.snapshot.souls_late", { waitedMs: soulsWaitMs });
    }
    return souls ?? null;
  } catch (error) {
    log.warn("admin.snapshot.souls_unread", errorFields(error));
    return null;
  }
};

/**
 * The servers the company suggested to Grasp's catalog, as connect checks
 * them again now, or null when connect doesn't answer: the rest of the
 * snapshot is still worth reading.
 */
const suggestedOf = async (env: Env): Promise<AdminSnapshot["suggested"]> => {
  try {
    return await env.CONNECT.suggestedServers();
  } catch (error) {
    log.warn("admin.snapshot.suggested_unread", errorFields(error));
    return null;
  }
};

/**
 * Grasp's AI as staff set it, or null when connect, which says which
 * keys Grasp has here, didn't answer: the rest of the snapshot is still
 * worth reading.
 */
const graspAiOf = async (env: Env): Promise<AdminSnapshot["graspAi"]> => {
  try {
    return await graspAiForAdmin(env);
  } catch (error) {
    log.warn("admin.snapshot.grasp_ai_unread", errorFields(error));
    return null;
  }
};

/**
 * `tasks` of `worker`'s clock that don't do their work at `now`; the clock
 * itself when it doesn't answer: then none of its tasks is known to.
 */
const failingOf = async (
  worker: "core" | "connect",
  tasks: () => Promise<ClockTaskState[]>,
  now: string
): Promise<AdminSnapshot["failingJobs"]> => {
  try {
    return failingTasks(await tasks(), Date.parse(now)).map(
      ({ name, failures }) => ({ name, failures })
    );
  } catch (error) {
    log.warn("admin.snapshot.clock_unread", { worker, ...errorFields(error) });
    return [{ name: `${worker}.clock`, failures: 0 }];
  }
};

/** The background jobs, core's and connect's, that don't do their work at `now`. */
const failingJobsOf = async (
  env: Env,
  now: string
): Promise<AdminSnapshot["failingJobs"]> => {
  const jobs = await Promise.all([
    failingOf("core", async () => await clock(env).tasks(), now),
    failingOf("connect", async () => await env.CONNECT.clockTasks(), now),
  ]);
  return jobs.flat();
};

/**
 * Everything the admin reads of this client, from what core holds, at
 * `now`, for the admin's read below. Only what the schema names may
 * leave core.
 * It is all the admin shows of the onboarding it steers: a command's
 * effect (admin-command.ts) shows in the next one.
 * All but how its Souls fare, which wakes each of them: the read below
 * asks that, never the summary (admin-summary.ts), which has no use for it
 * and is read far more often.
 */
export const snapshotOf = async (
  env: Env,
  now: string
): Promise<Omit<AdminSnapshot, "souls">> => {
  const store = onboardingStore(env);
  const view = await store.view(now);
  const [
    facts,
    agreements,
    usage,
    kickoff,
    gate,
    organization,
    members,
    integrations,
    asked,
    stephen,
    works,
    setup,
    flow,
    place,
    failedMails,
    roster,
    graspAi,
    suggested,
    failingJobs,
  ] = await Promise.all([
    store.adminFacts(),
    store.agreements(),
    store.usage(),
    store.kickoffFacts(),
    gateView(env, view, now),
    readOrganization(env),
    membersOf(env),
    integrationsOf(env),
    appsAsked(env),
    stephenOf(env, now),
    store.staffWorks(),
    store.stephen(),
    store.keptFlow(),
    store.place(),
    store.failedMails(),
    // With what each team does as its lead's map drew it: staff's to read
    // (GRA-1748), never a member's.
    store.rosterAsMapped(),
    graspAiOf(env),
    suggestedOf(env),
    failingJobsOf(env, now),
  ]);
  const config = signInConfig(env);
  const sent = new Map(facts.links.map((link) => [link.person, link]));
  const held = new Map(facts.interviews.map((one) => [one.person, one]));
  const links = (view.roster?.people ?? []).map(({ id }): AdminLink => {
    const link = sent.get(id);
    return {
      person: id,
      sentAt: link?.sentAt ?? null,
      openedAt: link?.openedAt ?? null,
      remindedAt: link?.remindedAt ?? null,
      deletedAt: link?.deletedAt ?? null,
      state: linkStateOf(link, held.get(id), view.plan, now),
      failedMail: failedMails.get(id) ?? null,
    };
  });
  return {
    now,
    company: {
      name: organization.name,
      timeZone: organization.timeZone,
      signInDomains: organization.signInDomains,
      signIn: [
        ...(config?.entra === undefined ? [] : (["microsoft"] as const)),
        ...(config?.google === undefined ? [] : (["google"] as const)),
      ],
      admins: config?.admins ?? [],
    },
    contacts: null,
    roster,
    plan: view.plan,
    agreements,
    agreed: view.agreed,
    paused: view.paused,
    told: facts.told,
    mapped: facts.mapped,
    links,
    interviews: facts.interviews.map(interviewOf),
    works: worksFor(staffWorksSchema.parse(works)),
    // What the kickoff said it rests on stays out: the admin never gets
    // the kickoff's words (`adminKickoffViewOf`).
    setup: {
      setup: setup.setup,
      changed: setup.changed,
      suggested: setup.suggested,
    },
    flow,
    place,
    kickoff,
    gate: {
      open: gate.open,
      closedSince: gate.closedSince,
      threshold: gate.threshold,
      known: gate.known,
      ready: gate.ready,
      over: gate.over,
      openedAt: gate.openedAt,
    },
    contract: null,
    members,
    integrations,
    asked,
    suggested,
    usage: usageOf(usage),
    stephen,
    reviews: facts.reviews,
    graspAi,
    failingJobs,
  };
};

/**
 * The admin's request for the snapshot: 200 with it, once the request
 * is signed, fresh and well formed and its read is in the audit log. An
 * unsigned request, or one signed otherwise, is 401; one too large, stale
 * or malformed, or made while the company keeps Grasp's staff out, 403;
 * anything but a `POST` a path core doesn't serve.
 */
export const adminSnapshotResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const asked = await adminSigned(request, env, {
    purpose: adminSnapshotPurpose,
    schema: adminSnapshotRequestSchema,
    maxBytes: adminSnapshotMaxBytes,
    maxSkewMs: adminSnapshotMaxSkewMs,
  });
  if (typeof asked === "string") {
    log.info("admin.snapshot.refused", { reason: asked });
    return asked === "unsigned" || asked === "bad_signature"
      ? errorResponse(401, authErrors.create("auth.unauthenticated"), requestId)
      : errorResponse(
          403,
          requestErrors.create("request.forbidden"),
          requestId
        );
  }
  if (!(await staffAccessOn(env))) {
    log.info("admin.snapshot.refused", { reason: "staff_access_off" });
    // As the kickoff and commands say it: the admin tells it apart from
    // a request it didn't sign right.
    return errorResponse(
      403,
      orgSettingsErrors.create(staffAccessOffCode),
      requestId
    );
  }
  // Only what the schema names leaves core, whatever was built.
  const now = new Date().toISOString();
  const [read, souls] = await Promise.all([
    snapshotOf(env, now),
    soulsOf(env, now),
  ]);
  const snapshot = adminSnapshotSchema.parse({ ...read, souls });
  // On record before it is read; a log that can't take it fails the read.
  await appendAuditEvent(env, {
    actor: { type: "staff", userId: asked.staff.email, via: "console" },
    action: "admin.snapshot.read",
    target: { type: "organization", id: organizationId },
    requestId,
    detail: {},
  });
  return Response.json(snapshot, { headers: { "cache-control": "no-store" } });
};
