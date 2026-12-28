/**
 * Setting an organization up, as the people who created it watch it: one
 * line per thing that actually happens, in plain words, each waiting,
 * being done, done, being tried again or needing a look, with what's
 * technical under its details.
 *
 * The lines are the operation's own steps (`provisionSteps`,
 * src/hosting/operation/state.ts), each in exactly one line (`cloudLines`, a
 * test holds them to it), so the view can't drift from what runs; then
 * its admins, invited once it's live. An on-prem organization
 * has the steps of its install connecting instead, which arrive with
 * GRA-1291: until then they wait, and say so.
 */
import { configuredClientDomain } from "@grasp-os/shared/deployer/client-domain";
import type {
  Jurisdiction,
  LineState,
  OperationState,
  ProgressLine,
  ProvisioningProgress,
} from "@grasp-os/shared/deployer/hosting";
import { clientSignInSchema } from "@grasp-os/shared/deployer/sign-in";
import { operationErrorWords } from "@grasp-os/shared/deployer/stop-reasons";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { adminDatabase } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  auditEvents,
  clientDeploys,
  clientRuns,
  clients,
} from "../db/schema.ts";
import { currentRun, hasEnded } from "../runners.ts";
import { episodeStart, needsAttentionOf } from "./attention.ts";
import {
  attemptLostAction,
  attemptLostCode,
  operationStateOf,
  provisionOf,
  provisionSteps,
  stepReached,
} from "./operation/state.ts";
import type { ProvisionStep } from "./operation/state.ts";
import { clientHostingOf } from "./organization.ts";

/** What a line's words are made from. */
interface LineContext {
  hostname: string;
  releaseId: string | null;
  /** Its sign-in providers in words (`signInProvidersOf`); null when none is known. */
  signIn: string | null;
  jurisdiction: Jurisdiction;
  /** Whether it's provisioned again after it was live (`hasBeenLive`): taken back. */
  returning: boolean;
}

/** A line of Grasp's cloud's own steps. */
interface CloudLine {
  id: string;
  steps: readonly ProvisionStep[];
  label: (context: LineContext) => string;
  details: (context: LineContext) => string[];
}

/** Every step of the operation, each in one line, in order. */
export const cloudLines: readonly CloudLine[] = [
  {
    id: "reserve",
    steps: ["validated"],
    label: ({ hostname }) => `Reserving ${hostname}`,
    details: ({ releaseId }) => [
      `Release ${releaseId ?? "not chosen yet"} checked, and the organization's resources named`,
    ],
  },
  {
    id: "storage",
    steps: ["resources", "snapshot", "migrations"],
    // Live before, its databases and storage are there: updated, not made.
    label: ({ returning }) =>
      returning
        ? "Updating its databases"
        : "Creating its databases and file storage",
    details: ({ jurisdiction, returning }) => [
      ...(returning
        ? []
        : [
            jurisdiction === "eu"
              ? "Created in Cloudflare's EU jurisdiction, and read back"
              : "Created in Cloudflare's network, in no jurisdiction",
          ]),
      "A restore point of each database kept before it's migrated",
      "Its databases brought to the release's schema",
    ],
  },
  {
    id: "install",
    steps: ["connect", "core"],
    label: ({ signIn }) =>
      signIn === null
        ? "Installing Grasp and setting up sign-in"
        : `Installing Grasp and setting up sign-in with ${signIn}`,
    details: () => [
      "Its connect, then its core, uploaded with their keys and sign-in, and observed live",
    ],
  },
  {
    id: "reachable",
    steps: ["probe"],
    label: ({ hostname }) =>
      `Making sure ${hostname} is reachable and everything answers`,
    details: () => [
      "Its health check answers as the version just installed",
      "It serves its pages, and answers the signed health check as this organization, on this release and its schema",
      "Each of its databases, buckets and Durable Objects answers, and its clocks run",
    ],
  },
  {
    id: "publish",
    steps: ["route"],
    label: ({ hostname }) => `Publishing ${hostname}`,
    details: () => ["Its address added to Grasp's router"],
  },
];

/**
 * Its admins' invitation, as a line, done once it's live; none for one
 * live before (taken back), whose admins are its people already.
 */
const adminLines = (
  returning: boolean,
  ready: boolean,
  admins: readonly string[],
  hostname: string
): ProgressLine[] =>
  returning
    ? []
    : [
        {
          id: "admins",
          label: "Inviting admins",
          state: ready ? "done" : "waiting",
          details: admins.map(
            (email) =>
              `${email} becomes an admin on first signing in at ${hostname}`
          ),
        },
      ];

/** What an on-prem organization's install does, once GRA-1291 lands. */
const onPremLines = (releaseId: string | null): ProgressLine[] => [
  {
    id: "pairing",
    label: "Create pairing credential",
    state: "waiting",
    details: [],
  },
  {
    id: "connect",
    label: "Waiting for your install to connect",
    state: "waiting",
    details: [],
  },
  {
    id: "heartbeat",
    label: "First heartbeat received",
    state: "waiting",
    details: [],
  },
  {
    id: "up_to_date",
    label:
      releaseId === null
        ? "Up to date on the newest release"
        : `Up to date on release ${releaseId}`,
    state: "waiting",
    details: [],
  },
];

/**
 * An on-prem organization's setting up: its install's steps, each
 * waiting until GRA-1291 brings pairing, heartbeats and updates.
 */
const onPremProgress = (
  hostname: string | null,
  startedAt: Date,
  admins: string[]
): ProvisioningProgress => ({
  hosting: "on_prem",
  hostname,
  returning: false,
  lines: onPremLines(null),
  state: "waiting",
  notice:
    "On-prem setup arrives with GRA-1291: its install will pair, connect and report here by itself.",
  code: null,
  startedAt,
  readyAt: null,
  admins,
});

/**
 * The sign-in providers its sign-in config names, in words, as the create
 * page's detection or staff set them: Google Workspace, Microsoft 365, or
 * both; null for none known.
 */
export const signInProvidersOf = (signIn: string | null): string | null => {
  const parsed = clientSignInSchema.safeParse(
    signIn === null ? null : JSON.parse(signIn)
  );
  if (!parsed.success) {
    return null;
  }
  const providers = [
    ...(parsed.data.googleHostedDomain === undefined
      ? []
      : ["Google Workspace"]),
    ...(parsed.data.entraTenantId === undefined ? [] : ["Microsoft 365"]),
  ];
  return providers.length === 0 ? null : providers.join(" and ");
};

/** The admins its sign-in names. */
const adminsOf = (signIn: string | null): string[] => {
  const parsed = clientSignInSchema.safeParse(
    signIn === null ? null : JSON.parse(signIn)
  );
  return parsed.success ? parsed.data.admins : [];
};

/** Where `step` is in the operation's order; -1 before the first. */
const stepOrder: readonly string[] = provisionSteps;
const stepIndex = (step: string | null): number =>
  step === null ? -1 : stepOrder.indexOf(step);

/**
 * Where each of the operation's lines stands: done up to the last step
 * it finished; the next being done while a run goes (tried again once
 * its run is on a later attempt). Once it stopped, with no run going,
 * failed there: nothing is being tried, whatever resumes it later (the
 * admin by itself, src/hosting/reconcile.ts, or staff's Retry); or
 * needing a person once the admin gave up (`needsAttention`).
 */
const cloudLineStates = (
  change: NonNullable<OperationState["last"]>,
  going: boolean,
  retrying: boolean,
  needsAttention: boolean
): LineState[] => {
  // Running or stopped, it records the last step it finished.
  const lastDone =
    change.state === "done"
      ? provisionSteps.length - 1
      : stepIndex(change.step);
  let current = false;
  return cloudLines.map((line) => {
    const last = Math.max(...line.steps.map((step) => stepIndex(step)));
    if (last <= lastDone) {
      return "done";
    }
    if (current) {
      return "waiting";
    }
    current = true;
    // Stopped: failed, or left running by a run that has ended or is gone
    // (a done operation has every line done above).
    if (!going) {
      return needsAttention ? "needs_attention" : "failed";
    }
    return retrying ? "retrying" : "doing";
  });
};

/**
 * Whether a run holds client `clientId` and goes: its provisioning, a
 * deploy or an apply, whichever runs its operation now; and, when it's on
 * a later attempt, its id (`retryingRun`).
 */
const runOf = async (
  env: Env,
  clientId: string
): Promise<{ going: boolean; retryingRun: string | null }> => {
  const run = await currentRun(env, clientId);
  if (run === null || hasEnded(run.status)) {
    return { going: false, retryingRun: null };
  }
  const claim = await adminDatabase(env.DB)
    .select({ attempt: clientRuns.attempt })
    .from(clientRuns)
    .where(
      and(eq(clientRuns.clientId, clientId), eq(clientRuns.runId, run.runId))
    )
    .get();
  return {
    going: true,
    retryingRun: (claim?.attempt ?? 0) > 1 ? run.runId : null,
  };
};

/**
 * Why client `clientId`'s operation stopped, as a code: what it recorded;
 * else the deploy that ran it, once that failed (`deploy.fail`; another
 * run's, such as an earlier deploy's before an apply, says nothing of
 * it); else its last attempt lost at the step it reached
 * (`attemptLostCode`), as one whose run ended with it still running was.
 */
const stopCodeOf = async (
  db: AdminDatabase,
  clientId: string,
  operation: { error: string | null; step: string | null; runId: string | null }
): Promise<string> => {
  if (operation.error !== null) {
    return operation.error;
  }
  const deploy = await db
    .select({ error: clientDeploys.error })
    .from(clientDeploys)
    .where(
      and(
        eq(clientDeploys.clientId, clientId),
        eq(clientDeploys.status, "failed"),
        eq(clientDeploys.runId, operation.runId ?? "")
      )
    )
    .get();
  return deploy?.error ?? attemptLostCode(stepReached(operation.step));
};

const lostDetailSchema = z.object({
  run: z.string(),
  // Any name, as recorded: a release may since have dropped the step.
  step: z.string(),
});

/**
 * Why run `runId` of client `clientId` is trying again, when an attempt
 * of it was lost (`provision.attempt_lost`, src/hosting/operation.ts): in
 * words, with the step it reached; null when none of its was.
 */
const lostAttemptNotice = async (
  db: AdminDatabase,
  clientId: string,
  runId: string
): Promise<string | null> => {
  const [event] = await db
    .select({ detail: auditEvents.detail })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.clientId, clientId),
        eq(auditEvents.action, attemptLostAction)
      )
    )
    .orderBy(desc(auditEvents.at))
    .limit(1);
  const detail = lostDetailSchema.safeParse(JSON.parse(event?.detail ?? "{}"));
  return detail.success && detail.data.run === runId
    ? operationErrorWords(attemptLostCode(detail.data.step))
    : null;
};

/**
 * Why it waits, in a sentence: the code it stopped with, or, while it's
 * tried again (`retryingRun`), why an attempt of that run was lost.
 */
const noticeOf = async (
  db: AdminDatabase,
  clientId: string,
  {
    stoppedWith,
    operation,
    retryingRun,
  }: {
    stoppedWith: string | null;
    operation: { error: string | null; errorDetail: string | null } | undefined;
    retryingRun: string | null;
  }
): Promise<string | null> => {
  if (stoppedWith !== null) {
    // The operation's own words, while it's what stopped it.
    return operationErrorWords(
      stoppedWith,
      stoppedWith === operation?.error ? operation.errorDetail : null
    );
  }
  return retryingRun === null
    ? null
    : await lostAttemptNotice(db, clientId, retryingRun);
};

/** Where it all stands, from what its lines say. */
const overallState = (
  ready: boolean,
  stopped: boolean,
  notStarted: boolean
): ProvisioningProgress["state"] => {
  if (ready) {
    return "ready";
  }
  if (stopped) {
    return "needs_attention";
  }
  return notStarted ? "waiting" : "working";
};

/**
 * Whether `client` has a setting up to show: recorded and not offboarded,
 * which is neither being set up nor ready to open.
 */
const shownAsSettingUp = <T extends { status: string }>(
  client: T | undefined
): client is T => client !== undefined && client.status !== "offboarded";

/** Client `clientId`'s setting up, or null when there's no such client or it's offboarded. */
export const provisioningProgress = async (
  env: Env,
  clientId: string
): Promise<ProvisioningProgress | null> => {
  const db = adminDatabase(env.DB);
  const client = await db
    .select({
      status: clients.status,
      signIn: clients.signIn,
      createdAt: clients.createdAt,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  if (!shownAsSettingUp(client)) {
    return null;
  }
  const { hosting, jurisdiction } = await clientHostingOf(db, clientId);
  const domain = configuredClientDomain(env);
  const hostname = domain === null ? null : `${clientId}.${domain}`;
  const admins = adminsOf(client.signIn);
  const operation = await provisionOf(db, clientId);
  if (hosting === "on_prem") {
    return onPremProgress(hostname, client.createdAt, admins);
  }
  const { going, retryingRun } = await runOf(env, clientId);
  const attention = await needsAttentionOf(db, clientId);
  const stands = operationStateOf(client.status, operation);
  const returning = stands.setup === "returning";
  const context: LineContext = {
    hostname: hostname ?? clientId,
    releaseId: operation?.releaseId ?? null,
    signIn: signInProvidersOf(client.signIn),
    jurisdiction,
    returning,
  };
  const states =
    stands.last === null
      ? cloudLines.map((): LineState => "waiting")
      : cloudLineStates(
          stands.last,
          going,
          retryingRun !== null,
          attention !== null
        );
  const lines: ProgressLine[] = cloudLines.map((line, at) => ({
    id: line.id,
    label: line.label(context),
    state: states[at] ?? "waiting",
    details: line.details(context),
  }));
  const ready = stands.live;
  lines.push(...adminLines(returning, ready, admins, hostname ?? clientId));
  const stopped = lines.some(
    ({ state }) => state === "failed" || state === "needs_attention"
  );
  const code =
    stopped && operation !== undefined
      ? await stopCodeOf(db, clientId, {
          ...operation,
          step: stands.last?.step ?? null,
        })
      : null;
  return {
    hosting: "grasp_cloud",
    hostname,
    returning,
    lines,
    // A live client whose release stopped isn't ready: it runs the one before.
    state: overallState(
      ready && !stopped,
      stopped,
      stands.last === null && !going
    ),
    notice: await noticeOf(db, clientId, {
      stoppedWith: code,
      operation,
      retryingRun,
    }),
    code,
    // Taken back, it's set up again from when staff last started it.
    startedAt: returning ? await episodeStart(db, clientId) : client.createdAt,
    readyAt: ready && !stopped ? (operation?.updatedAt ?? null) : null,
    admins,
  };
};
