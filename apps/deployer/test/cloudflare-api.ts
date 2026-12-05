/**
 * A stand-in for the Cloudflare REST API: it answers at the real URLs, in
 * the API's envelope, and keeps what each account holds, so the admin's
 * client runs unchanged against it. Only the token it was made with gets
 * in, and only to the accounts it holds. A test can plan failures (the
 * Nth call answers 429 or 500) and read every call it got.
 *
 * It answers in place of `fetch` in the isolate the admin runs in, which
 * is also where its runs' steps run: the tests' isolate, for each test
 * (test/cloudflare-api-mock.ts), and the browser journeys' admin, for its
 * whole run (test/e2e-worker.ts). D1 queries run on real D1 databases, one
 * for each database the fake holds at once (`CLIENT_D1_<n>`,
 * vite.test.config.ts and vite.e2e.config.ts).
 */
import {
  adminCommandEnvelopeSchema,
  adminCommandPath,
  adminCommandPurpose,
} from "@grasp-os/shared/admin-command";
import {
  adminKickoffPath,
  adminKickoffPurpose,
  adminKickoffRequestSchema,
} from "@grasp-os/shared/admin-kickoff";
import {
  adminSnapshotPath,
  adminSnapshotPurpose,
  adminSnapshotRequestSchema,
} from "@grasp-os/shared/admin-snapshot";
import {
  adminSummaryPath,
  adminSummaryPurpose,
  adminSummaryRequestSchema,
} from "@grasp-os/shared/admin-summary";
import {
  aiStatusReportPath,
  aiStatusReportPurpose,
  aiStatusReportRequestSchema,
} from "@grasp-os/shared/ai-status-report";
import {
  brainActionPath,
  brainActionPurpose,
  brainActionRequestSchema,
  brainErasurePath,
  brainErasurePurpose,
  brainErasureRequestSchema,
  brainReportPath,
  brainReportPurpose,
  brainReportRequestSchema,
} from "@grasp-os/shared/brain-report";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { whenAborted } from "@grasp-os/shared/deadline";
import { toHex } from "@grasp-os/shared/encoding";
import { gatewayScriptOf } from "@grasp-os/shared/gateway";
import { requestIdHeader } from "@grasp-os/shared/http";
import {
  clientsNamespace,
  platformWorkerName,
  stages,
} from "@grasp-os/shared/names";
import { defaultFlow } from "@grasp-os/shared/onboarding-flow";
import {
  onboardingSummaryPath,
  onboardingSummaryPurpose,
  onboardingSummaryRequestSchema,
} from "@grasp-os/shared/onboarding-summary";
import type { OnboardingSummary } from "@grasp-os/shared/onboarding-summary";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import {
  connectVersionPath,
  connectVersionPurpose,
  provisionProbePath,
  provisionProbePurpose,
  provisionProbeRequestSchema,
} from "@grasp-os/shared/provision-probe";
import type { ProvisionProbe } from "@grasp-os/shared/provision-probe";
import {
  routerHostKey,
  routerHostSchema,
  routerSecretHeader,
} from "@grasp-os/shared/router";
import { env } from "cloudflare:workers";
import { z } from "zod";

import {
  base,
  envelope,
  notFound,
  paged,
  refusal,
  text,
} from "./cloudflare-api-kit.ts";
import type {
  AccountState,
  AnalyticsDataset,
  ApiCall,
  CoreState,
  CoreVia,
  Json,
  Route,
  ScriptState,
  VersionState,
} from "./cloudflare-api-kit.ts";
import {
  dispatchRoutes,
  forgetDatabase,
  forgetDatabases,
  lastMigrationOf,
  workerRoutes,
} from "./cloudflare-api-workers.ts";
import {
  aiStatusOf,
  emptyAdminSnapshot,
  emptyAdminSummary,
  emptyKickoff,
} from "./snapshots.ts";

/** A client's core where it runs: the account its scripts are in, and its own state. */
interface CoreHost {
  account: AccountState;
  core: CoreState;
}

/** A client resource's name in a path: `grasp-<deploymentId>-…`. */
const deploymentPath = /\/grasp-(?<deployment>[a-z0-9]{10})-/u;

/** The client deployment whose resource `url` names, if it names one. */
export const deploymentOfPath = (url: string): string | undefined =>
  deploymentPath.exec(url)?.groups?.deployment;

/** The R2 jurisdiction a call names, as the API reads its header. */
const jurisdictionOf = (call: ApiCall): string =>
  call.headers.get("cf-r2-jurisdiction") ?? "default";

/** What core answers a path it has no route for: its frontend's page. */
const frontendPage = (): Response =>
  new Response("<!doctype html><title>Grasp</title>", {
    headers: { "content-type": "text/html" },
  });

/** The binding kinds core's probe asks, of core and of connect (core's src/provision-probe.ts). */
const probedKinds = new Set([
  "d1",
  "r2_bucket",
  "durable_object_namespace",
  "worker_loader",
  "service",
]);

const bindingsSchema = z.array(
  z
    .object({
      type: z.string(),
      name: z.string(),
      json: z.unknown().optional(),
      service: z.string().optional(),
    })
    .loose()
);

/** A few of each clock's tasks, as core's and connect's src/clock.ts name them. */
const clockTaskNames = {
  core: ["audit.drain", "workflows.schedules", "connect.clock"],
  connect: ["oauth.flows", "vault.tokens"],
};

/**
 * The connect script core's `CONNECT` binding reaches: the script it names
 * in the account's own Workers, or, bound to the gateway, the
 * script its props name in the clients' dispatch namespace, as the gateway
 * forwards to it (@grasp-os/shared/gateway). A core with no
 * `CONNECT` binding reaches no connect.
 */
const connectOf = (
  account: AccountState,
  binding: z.infer<typeof bindingsSchema>[number] | undefined
): ScriptState | undefined => {
  // A stage's gateway forwards into its stage's clients' namespace.
  const stage = stages.find(
    (each) => binding?.service === platformWorkerName("gateway", each)
  );
  if (stage === undefined) {
    return binding?.service === undefined
      ? undefined
      : account.scripts.get(binding.service);
  }
  const script = gatewayScriptOf(binding?.props);
  return script === undefined
    ? undefined
    : account.namespaces.get(clientsNamespace(stage))?.get(script);
};

/**
 * The version a core whose live version is `live` names for its connect:
 * the version all of its connect's traffic goes to (`connectOf`), unless
 * the account says otherwise (`connectAnswersFirst`, `connectAnswering`);
 * null with no connect.
 */
const connectAnswering = (
  { account, core }: CoreHost,
  live: VersionState
): string | null => {
  const [early, ...later] = core.connectAnswersFirst ?? [];
  if (early !== undefined) {
    core.connectAnswersFirst = later;
    return early;
  }
  if (core.connectAnswering !== undefined) {
    return core.connectAnswering;
  }
  const connect = connectOf(
    account,
    bindingsSchema
      .parse(live.metadata.bindings ?? [])
      .find(({ name }) => name === "CONNECT")
  );
  const [only] = connect?.deployments[0]?.versions ?? [];
  return only?.percentage === 100 ? only.version_id : null;
};

/**
 * What a client's core answers the admin's provisioning probe with, as
 * core does (core's src/provision-probe.ts), once the signature checks
 * out with the key its live version's auth secret gives and the request
 * parses: the version answering, the `CLIENT_ID` its live version runs
 * with, the release its `PLATFORM_CHANGE` names, each of its databases'
 * last migration as the account's database has it, each of its private
 * bindings answering, both clocks armed, and how many members may use it
 * where it's given one, unless the account says otherwise (`coreProbe`). Anything else, and any request to a core from
 * before the probe, gets its frontend's page.
 */
const answerProbe = async (
  { account, core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const probe = core.coreProbe ?? {};
  if (probe === "absent") {
    return frontendPage();
  }
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("BETTER_AUTH_SECRET") ?? "",
    provisionProbePurpose,
    ["sign"]
  );
  const expected = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  if (
    request.headers.get(platformUpdateSignatureHeader) !== expected ||
    !provisionProbeRequestSchema.safeParse(JSON.parse(body)).success
  ) {
    return frontendPage();
  }
  const bindings = bindingsSchema.parse(live.metadata.bindings ?? []);
  // Connect's own, as core asks connect for them: the script its CONNECT
  // binding names, at its latest version.
  const connectBindings = bindingsSchema.parse(
    connectOf(
      account,
      bindings.find(({ name }) => name === "CONNECT")
    )?.versions.at(-1)?.metadata.bindings ?? []
  );
  const clientId = bindings.find(({ name }) => name === "CLIENT_ID")?.json;
  const change = z
    .object({ release: z.string() })
    .safeParse(bindings.find(({ name }) => name === "PLATFORM_CHANGE")?.json);
  const named = change.success ? change.data.release : null;
  const databases = bindingsSchema.element
    .extend({ id: z.string() })
    .array()
    .parse(bindings.filter(({ type }) => type === "d1"));
  const schema = Object.fromEntries(
    await Promise.all(
      databases.map(async ({ name, id }): Promise<[string, string | null]> => [
        name,
        account.d1.some(({ uuid }) => uuid === id)
          ? await lastMigrationOf(id)
          : null,
      ])
    )
  );
  const down = new Set(probe.down);
  const clock = (name: "core" | "connect") =>
    probe.clocksDown?.includes(name) === true
      ? null
      : { armed: true, tasks: clockTaskNames[name] };
  return Response.json({
    version: core.answeringVersion ?? live.id,
    ...(probe.noConnectVersion === true
      ? {}
      : { connectVersion: connectAnswering({ account, core }, live) }),
    clientId:
      probe.asClient ?? (typeof clientId === "string" ? clientId : null),
    ...(probe.beforeRelease === true
      ? {}
      : {
          release: probe.asRelease === undefined ? named : probe.asRelease,
          schema: { ...schema, ...probe.schemaAt },
        }),
    bindings: Object.fromEntries(
      [
        ...bindings.map((binding) => ({ ...binding, answers: binding.name })),
        ...connectBindings.map((binding) => ({
          ...binding,
          answers: `connect.${binding.name}`,
        })),
      ]
        .filter(({ type }) => probedKinds.has(type))
        .map(({ answers }) => [answers, !down.has(answers)])
    ),
    ...(probe.beforeStartingClosed === true
      ? {}
      : {
          startsClosed: bindings.some(
            ({ name }) => name === "ONBOARDING_CLOSED_FROM"
          ),
        }),
    // Left out of the JSON where it's given none.
    people: probe.people,
    clocks: { core: clock("core"), connect: clock("connect") },
  } satisfies ProvisionProbe);
};

/**
 * What a client's core answers the admin's signed request for its
 * connect's version with, as core does (core's src/provision-probe.ts):
 * the version its connect answers as (`connectAnswering`), or 503 when it
 * names none, once the signature checks out with the key its live
 * version's auth secret gives for this purpose and the request parses.
 * Anything else, the router's secret alone included, gets its frontend's
 * page, as any path core has no route for.
 */
const answerConnectVersion = async (
  { account, core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const probe = core.coreProbe ?? {};
  if (probe === "absent" || probe.noConnectVersion === true) {
    return frontendPage();
  }
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("BETTER_AUTH_SECRET") ?? "",
    connectVersionPurpose,
    ["sign"]
  );
  const expected = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  if (
    request.headers.get(platformUpdateSignatureHeader) !== expected ||
    !provisionProbeRequestSchema.safeParse(JSON.parse(body)).success
  ) {
    return frontendPage();
  }
  const version = connectAnswering({ account, core }, live);
  return version === null
    ? Response.json({ ok: false }, { status: 503 })
    : Response.json({ ok: true, version });
};

/** None begun: what a core answers that has no onboarding. */
const noOnboarding: OnboardingSummary = {
  stage: "none",
  day: null,
  days: null,
  known: 0,
  needs: 0,
};

/**
 * What a client's core answers the admin's onboarding summary request
 * with, as core does (core's src/onboarding/summary.ts): the account's
 * summary once the signature checks out, with the key its live
 * version's admin call secret gives, and the request parses; 403
 * otherwise; 404 from a core from before the summary.
 */
const answerSummary = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  if (core.onboarding === "absent") {
    return new Response("Not found", { status: 404 });
  }
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    onboardingSummaryPurpose,
    ["sign"]
  );
  const expected = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  const asked = onboardingSummaryRequestSchema.safeParse(JSON.parse(body));
  if (
    request.headers.get(platformUpdateSignatureHeader) !== expected ||
    !asked.success
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return Response.json(core.onboarding ?? noOnboarding);
};

/**
 * What a client's core answers the admin's summary request with, as core
 * does (core's src/admin-summary.ts): the account's summary once the
 * signature checks out, with the key its live version's admin call secret
 * gives, and the request parses; 403 otherwise; 404 from a core from
 * before the summary. It names nobody, so no reader is kept.
 */
const answerAdminSummary = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  if (core.summary === "absent") {
    return new Response("Not found", { status: 404 });
  }
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    adminSummaryPurpose,
    ["sign"]
  );
  const expected = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  const asked = adminSummaryRequestSchema.safeParse(JSON.parse(body));
  if (
    request.headers.get(platformUpdateSignatureHeader) !== expected ||
    !asked.success
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  const summary = core.summary ?? emptyAdminSummary();
  await core.summaryHeld?.();
  return Response.json(summary);
};

/**
 * What a client's core answers the admin's AI status request with, as
 * core does (core's src/ai-status-report.ts): the account's report once
 * the signature checks out, with the key its live version's admin call secret
 * gives, and the request parses; 403 otherwise.
 */
const answerAiStatus = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  if (core.aiRedirect === true) {
    // As fetch does: a request that follows redirects gets what the other
    // end answers, here a report that reads as working.
    return request.redirect === "manual"
      ? new Response(null, {
          status: 302,
          headers: { location: "https://elsewhere.test/ai" },
        })
      : Response.json(core.ai ?? aiStatusOf());
  }
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    aiStatusReportPurpose,
    ["sign"]
  );
  const expected = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  const asked = aiStatusReportRequestSchema.safeParse(JSON.parse(body));
  if (
    request.headers.get(platformUpdateSignatureHeader) !== expected ||
    !asked.success
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  return Response.json(core.ai ?? aiStatusOf());
};

/**
 * `request`'s body as `schema` reads it, when it is signed for the Brain
 * with the key its live version's admin call secret gives; null otherwise.
 */
const signedForBrain = async <T>(
  live: VersionState,
  request: Request,
  { purpose, schema }: { purpose: string; schema: z.ZodType<T> }
): Promise<T | null> => {
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    purpose,
    ["sign"]
  );
  const expected = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  const asked = schema.safeParse(JSON.parse(body));
  return request.headers.get(platformUpdateSignatureHeader) === expected &&
    asked.success
    ? asked.data
    : null;
};

/**
 * What a client's core answers the admin's Brain report request with, as
 * core does (core's src/brain-report.ts): its report once signed, 403
 * otherwise, 404 for a core without one; after `brainHeld`, when set.
 */
const answerBrainReport = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const asked = await signedForBrain(live, request, {
    purpose: brainReportPurpose,
    schema: brainReportRequestSchema,
  });
  if (asked === null) {
    return new Response("Forbidden", { status: 403 });
  }
  core.brainAsks.push(asked);
  await core.brainHeld?.();
  if (core.brain === undefined) {
    return new Response("Not found", { status: 404 });
  }
  return Response.json(core.brain);
};

/** What a client's core answers the admin's Brain action with, as core does. */
const answerBrainAction = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const asked = await signedForBrain(live, request, {
    purpose: brainActionPurpose,
    schema: brainActionRequestSchema,
  });
  if (asked === null) {
    return new Response("Forbidden", { status: 403 });
  }
  core.brainAsks.push(asked);
  return Response.json({ outcome: core.brainOutcome ?? "done" });
};

/** What a client's core answers the admin's erasure lookup with, as core does. */
const answerBrainErasure = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const asked = await signedForBrain(live, request, {
    purpose: brainErasurePurpose,
    schema: brainErasureRequestSchema,
  });
  if (asked === null) {
    return new Response("Forbidden", { status: 403 });
  }
  core.brainAsks.push(asked);
  return Response.json(core.brainErasure ?? { state: "not_erased" });
};

/** Two hex characters at a time. */
const hexPair = /../gu;

/**
 * What a client's core answers the admin's snapshot request with,
 * as core does (core's src/admin-snapshot.ts): the account's snapshot
 * once the signature checks out, with the key its live version's auth
 * secret gives for the admin's purpose, and the request parses, keeping
 * whom it names as the reader; 401 for a request signed otherwise, 403
 * for one that doesn't parse; 404 from a core from before the snapshot.
 */
const answerAdmin = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  if (core.admin === "absent") {
    return new Response("Not found", { status: 404 });
  }
  await core.adminHeld?.();
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    adminSnapshotPurpose,
    ["verify"]
  );
  const signature = request.headers.get(platformUpdateSignatureHeader) ?? "";
  const signed = await crypto.subtle.verify(
    "HMAC",
    key,
    Uint8Array.from(signature.match(hexPair) ?? [], (pair) =>
      Number.parseInt(pair, 16)
    ),
    new TextEncoder().encode(body)
  );
  if (!signed) {
    return new Response("Unauthorized", { status: 401 });
  }
  const asked = adminSnapshotRequestSchema.safeParse(JSON.parse(body));
  if (!asked.success) {
    return new Response("Forbidden", { status: 403 });
  }
  if (core.admin === "staff_off") {
    // As core answers while the company keeps Grasp's staff out.
    return Response.json(
      {
        code: "org_settings.staff_access_off",
        message:
          "This organization doesn't let Grasp staff in. Its admins can turn Grasp staff access back on in its settings.",
      },
      { status: 403, headers: { [requestIdHeader]: "request-staff-off" } }
    );
  }
  core.adminReaders.push(asked.data.staff.email);
  if (core.admin === "garbled") {
    return Response.json({ company: core.name });
  }
  // The flow staff last gave, as core keeps it: all of it until they give one.
  const given = core.commands.findLast(
    (command) => command.type === "onboarding.flow"
  );
  const flow =
    given?.type === "onboarding.flow" && given.payload.flow !== null
      ? { flow: given.payload.flow, changed: true }
      : { flow: defaultFlow, changed: false };
  return Response.json({
    ...(core.admin ?? emptyAdminSnapshot(core.name)),
    flow,
  });
};

/**
 * What a client's core answers the admin's kickoff request with, as core
 * does (core's src/admin-kickoff.ts): the account's kickoff once the
 * signature checks out, with the key its live version's admin call
 * secret gives for the kickoff's purpose, and the request parses, keeping
 * it; 401 for a request signed otherwise, 403 for one that doesn't parse
 * or a company that keeps Grasp's staff out.
 */
const answerKickoff = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    adminKickoffPurpose,
    ["verify"]
  );
  const signature = request.headers.get(platformUpdateSignatureHeader) ?? "";
  const signed = await crypto.subtle.verify(
    "HMAC",
    key,
    Uint8Array.from(signature.match(hexPair) ?? [], (pair) =>
      Number.parseInt(pair, 16)
    ),
    new TextEncoder().encode(body)
  );
  if (!signed) {
    return new Response("Unauthorized", { status: 401 });
  }
  const asked = adminKickoffRequestSchema.safeParse(JSON.parse(body));
  if (!asked.success) {
    return new Response("Forbidden", { status: 403 });
  }
  core.kickoffAsks.push(asked.data);
  if (core.kickoff === "shut_out") {
    return Response.json(
      { code: "org_settings.staff_access_off" },
      { status: 403 }
    );
  }
  return Response.json(core.kickoff ?? emptyKickoff());
};

/**
 * What a client's core answers a command from the admin with, as core does
 * (core's src/admin-command.ts): applied once the signature checks out,
 * with the key its live version's admin call secret gives for commands,
 * and the envelope parses, keeping it; 401 for one signed otherwise, 403
 * for one that doesn't parse; its core's refusal when it has one.
 */
const answerCommand = async (
  { core }: CoreHost,
  live: VersionState,
  request: Request
): Promise<Response> => {
  const body = await request.text();
  const key = await hkdfHmacKey(
    live.secrets.get("ADMIN_CALL_SECRET") ?? "",
    adminCommandPurpose,
    ["verify"]
  );
  const signature = request.headers.get(platformUpdateSignatureHeader) ?? "";
  const signed = await crypto.subtle.verify(
    "HMAC",
    key,
    Uint8Array.from(signature.match(hexPair) ?? [], (pair) =>
      Number.parseInt(pair, 16)
    ),
    new TextEncoder().encode(body)
  );
  if (!signed) {
    return new Response("Unauthorized", { status: 401 });
  }
  const command = adminCommandEnvelopeSchema.safeParse(JSON.parse(body));
  if (!command.success) {
    return new Response("Forbidden", { status: 403 });
  }
  if (core.commandRefusal !== undefined) {
    const { status, code } = core.commandRefusal;
    return Response.json({ code }, { status });
  }
  core.commands.push(command.data);
  return Response.json({ id: command.data.id, applied: "now" });
};

/** The admin's signed requests core answers alike: by path, a `POST` each. */
const signedPosts: ReadonlyMap<
  string,
  (host: CoreHost, live: VersionState, request: Request) => Promise<Response>
> = new Map([
  [onboardingSummaryPath, answerSummary],
  [adminSummaryPath, answerAdminSummary],
  [
    provisionProbePath,
    async (host, live, request) => {
      await host.core.probeHeld?.();
      return await answerProbe(host, live, request);
    },
  ],
  [connectVersionPath, answerConnectVersion],
  [adminKickoffPath, answerKickoff],
  [adminCommandPath, answerCommand],
  [aiStatusReportPath, answerAiStatus],
  [brainReportPath, answerBrainReport],
  [brainActionPath, answerBrainAction],
  [brainErasurePath, answerBrainErasure],
]);

/**
 * The objects of the bucket a call names, in the jurisdiction it names;
 * undefined when the account has no such bucket.
 */
const bucketObjects = (
  account: AccountState,
  call: ApiCall,
  params: Record<string, string>
): Map<string, Uint8Array<ArrayBuffer>> | undefined => {
  const name = params.name ?? "";
  const exists = account.buckets.some(
    (bucket) =>
      bucket.name === name && bucket.jurisdiction === jurisdictionOf(call)
  );
  if (!exists) {
    return undefined;
  }
  const objects =
    account.objects.get(name) ?? new Map<string, Uint8Array<ArrayBuffer>>();
  account.objects.set(name, objects);
  return objects;
};

/** What each account holds, at the paths the API serves it. */
const accountRoutes: Route[] = [
  {
    method: "GET",
    path: /^$/u,
    answer: ({ account }) => envelope({ id: account.id, name: account.name }),
  },
  {
    method: "GET",
    path: /^\/d1\/database$/u,
    // The API matches `name` as a substring.
    answer: ({ account, call }) => {
      const name = call.query.get("name") ?? "";
      return paged(
        account.d1.filter((database) => database.name.includes(name)),
        call.query
      );
    },
  },
  {
    method: "POST",
    path: /^\/d1\/database$/u,
    answer: ({ account, json }) => {
      const jurisdiction = account.d1Reports ?? text(json, "jurisdiction");
      const database = {
        uuid: crypto.randomUUID(),
        name: text(json, "name"),
        ...(jurisdiction === "" ? {} : { jurisdiction }),
      };
      account.d1.push(database);
      return envelope(database);
    },
  },
  {
    method: "GET",
    path: /^\/r2\/buckets\/(?<name>[^/]+)$/u,
    answer: ({ account, call, params }) => {
      const bucket = account.buckets.find(
        ({ name, jurisdiction }) =>
          name === params.name && jurisdiction === jurisdictionOf(call)
      );
      return bucket === undefined
        ? notFound()
        : envelope({
            name: bucket.name,
            jurisdiction: account.r2Reports ?? bucket.jurisdiction,
          });
    },
  },
  {
    method: "POST",
    path: /^\/r2\/buckets$/u,
    answer: ({ account, call, json }) => {
      const bucket = {
        name: text(json, "name"),
        jurisdiction: jurisdictionOf(call),
      };
      account.buckets.push(bucket);
      return envelope({
        ...bucket,
        jurisdiction: account.r2Reports ?? bucket.jurisdiction,
      });
    },
  },
  {
    method: "DELETE",
    path: /^\/d1\/database\/(?<uuid>[^/]+)$/u,
    answer: ({ account, params }) => {
      const index = account.d1.findIndex(({ uuid }) => uuid === params.uuid);
      if (index === -1) {
        return notFound();
      }
      account.d1.splice(index, 1);
      // Its real database is free for the next one the fake makes.
      forgetDatabase(params.uuid ?? "");
      return envelope(null);
    },
  },
  {
    method: "DELETE",
    path: /^\/r2\/buckets\/(?<name>[^/]+)$/u,
    answer: ({ account, call, params }) => {
      const index = account.buckets.findIndex(
        ({ name, jurisdiction }) =>
          name === params.name && jurisdiction === jurisdictionOf(call)
      );
      if (index === -1) {
        return notFound();
      }
      if (account.fullBuckets.has(params.name ?? "")) {
        return refusal(
          409,
          10_008,
          "The bucket you tried to delete is not empty"
        );
      }
      account.buckets.splice(index, 1);
      return envelope(null);
    },
  },
  // A bucket's objects under a prefix, as R2's API lists them, on one page.
  {
    method: "GET",
    path: /^\/r2\/buckets\/(?<name>[^/]+)\/objects$/u,
    answer: ({ account, call, params }) => {
      const objects = bucketObjects(account, call, params);
      if (objects === undefined) {
        return notFound();
      }
      const prefix = call.query.get("prefix") ?? "";
      return envelope(
        [...objects]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, bytes]) => ({ key, size: bytes.byteLength })),
        { is_truncated: false }
      );
    },
  },
  // An object, as R2's API serves it: its bytes, or "not found" in the
  // envelope; a put answers its key and size.
  {
    method: "GET",
    path: /^\/r2\/buckets\/(?<name>[^/]+)\/objects\/(?<key>.+)$/u,
    answer: ({ account, call, params }) => {
      const objects = bucketObjects(account, call, params);
      const bytes = objects?.get(params.key ?? "");
      if (bytes === undefined) {
        return refusal(404, 10_007, "The specified key does not exist.");
      }
      return new Response(bytes, {
        headers: { "content-length": String(bytes.byteLength) },
      });
    },
  },
  {
    method: "PUT",
    path: /^\/r2\/buckets\/(?<name>[^/]+)\/objects\/(?<key>.+)$/u,
    answer: ({ account, call, params }) => {
      const objects = bucketObjects(account, call, params);
      if (objects === undefined || !(call.body instanceof Uint8Array)) {
        return objects === undefined
          ? notFound()
          : refusal(400, 10_040, "No body");
      }
      objects.set(params.key ?? "", new Uint8Array(call.body));
      return envelope({ key: params.key, size: call.body.byteLength });
    },
  },
  {
    method: "DELETE",
    path: /^\/r2\/buckets\/(?<name>[^/]+)\/objects\/(?<key>.+)$/u,
    answer: ({ account, call, params }) => {
      const objects = bucketObjects(account, call, params);
      if (objects === undefined) {
        return notFound();
      }
      objects.delete(params.key ?? "");
      return envelope(null);
    },
  },
  {
    method: "PUT",
    path: /^\/r2\/buckets\/(?<name>[^/]+)\/lifecycle$/u,
    answer: ({ account, call, params, json }) => {
      const bucket = account.buckets.find(
        ({ name, jurisdiction }) =>
          name === params.name && jurisdiction === jurisdictionOf(call)
      );
      if (bucket === undefined) {
        return notFound();
      }
      account.lifecycles.set(bucket.name, json);
      return envelope(null);
    },
  },
];

/** An account's scripts, as the API lists them. */
const memberRoutes: Route[] = [
  {
    method: "GET",
    path: /^\/workers\/scripts$/u,
    answer: ({ account }) =>
      envelope([...account.scripts.keys()].map((id) => ({ id }))),
  },
];

const routes = [
  ...accountRoutes,
  ...memberRoutes,
  ...workerRoutes,
  ...dispatchRoutes,
];

/** Whether `caller` is an accepted member of `account`. */
const isMember = (account: AccountState, caller: string | undefined) =>
  caller !== undefined && account.members.get(caller) === "accepted";

/** Who the deployer's token belongs to. */
export const deployerEmail = "deployer@grasp.test";

/** The route that serves `call`, with its path's named parts. */
const routeOf = (
  call: ApiCall,
  rest: string
): { route: Route; params: Record<string, string> } | null => {
  for (const route of routes) {
    const match = route.method === call.method ? route.path.exec(rest) : null;
    if (match !== null) {
      return { route, params: { ...match.groups } };
    }
  }
  return null;
};

/**
 * How a planned call fails: timed out at the edge (408), rate-limited
 * (429, optionally with a `Retry-After`), a server error in the envelope (500, 503), the edge's
 * HTML error page (502), no answer before it ran (`network`), or no answer
 * after it ran (`lost`: the change is made, its response never arrives),
 * or, for a D1 query, an answer that succeeds with a statement that didn't
 * (`statement-failed`).
 */
export type Failure =
  /** A refusal: the admin retries none. */
  | 400
  /**
   * A script upload refused as the Worker's startup went over Cloudflare's
   * CPU time limit, as a measure that varies from upload to upload can.
   */
  | "startup-cpu"
  /**
   * A 400 with no answer Cloudflare wrote, as a proxy in front of it may
   * send: no error code to read.
   */
  | "400-uncoded"
  | 408
  | 429
  | 500
  | 502
  | 503
  | "network"
  | "lost"
  /** The connection lost partway through the request's body (`failNext` only). */
  | "mid-body"
  | "statement-failed"
  | { retryAfter: string };

/** Requests a token may make in five minutes (API limits). */
const fullRateLimit = 1200;

const lostConnection = (): never => {
  throw new TypeError("Network connection lost.");
};

const failed = (failure: Exclude<Failure, "lost">): Response => {
  if (failure === "network" || failure === "mid-body") {
    return lostConnection();
  }
  if (failure === "statement-failed") {
    return envelope([
      { results: [], success: true, meta: {} },
      { results: [], success: false, meta: {} },
    ]);
  }
  if (typeof failure === "object") {
    const response = refusal(
      429,
      971,
      "Please wait and consider throttling your request speed"
    );
    response.headers.set("retry-after", failure.retryAfter);
    return response;
  }
  if (failure === 400) {
    return refusal(400, 10_000, "Bad request");
  }
  if (failure === "startup-cpu") {
    return refusal(400, 10_021, "Script startup exceeded CPU time limit.");
  }
  if (failure === "400-uncoded") {
    return new Response("<html>Bad request</html>", {
      status: 400,
      headers: { "content-type": "text/html" },
    });
  }
  if (failure === 408) {
    return refusal(408, 10_000, "Request timeout");
  }
  if (failure === 502) {
    return new Response("<html>Bad gateway</html>", {
      status: 502,
      headers: { "content-type": "text/html" },
    });
  }
  return failure === 429
    ? refusal(
        429,
        971,
        "Please wait and consider throttling your request speed"
      )
    : refusal(failure, 10_000, "Internal error");
};

/** A GraphQL answer of errors alone, as the API answers a query it refuses. */
const refused = (message: string): Response =>
  Response.json({ data: null, errors: [{ message }] });

/** Email Sending's domains in a zone. */

const accountRoute = /^\/accounts\/(?<id>[^/]+)(?<rest>\/.*)?$/u;

/** A call's body: JSON (a merge patch too) parsed, form data as such, anything else as text. */
const readBody = async (request: Request): Promise<unknown> => {
  const type = request.headers.get("content-type") ?? "";
  if (
    type.startsWith("application/json") ||
    type.startsWith("application/merge-patch+json")
  ) {
    return await request.json();
  }
  if (type.startsWith("multipart/form-data")) {
    return await request.formData();
  }
  if (type.startsWith("application/octet-stream")) {
    return new Uint8Array(await request.arrayBuffer());
  }
  return request.body === null ? undefined : await request.text();
};

/**
 * A fake Cloudflare API that lets `token` (the deployer's) in, to the
 * accounts its user is an accepted member of. It answers what it's
 * sent in place of `fetch` (`fetch`), until it's emptied (`reset`). Add
 * accounts with `addAccount`; plan failures with `failCall`.
 */
/** Composio's API, as the admin's readiness reads it. */
const composioApi = "https://backend.composio.dev/api/v3.1/";

export const fakeCloudflareApi = (token: string) => {
  const accounts = new Map<string, AccountState>();
  const calls: ApiCall[] = [];
  /**
   * The token's rate limit as every answer reports it in its `Ratelimit`
   * header: requests left in its five-minute window, one fewer each call;
   * null for answers that carry no header. `header`, when set, is the
   * header every answer carries instead, as Cloudflare wrote it.
   */
  const rateLimit: { remaining: number | null; header: string | null } = {
    remaining: fullRateLimit,
    header: null,
  };
  const planned = new Map<number, Failure>();
  /** Failures planned for the next call a test picks out, each once. */
  const matched: { matches: (call: ApiCall) => boolean; failure: Failure }[] =
    [];
  /**
   * What runs before the fake answers the next call a test picks out, each
   * once: something else landing while that call is in flight.
   */
  const interleaved: {
    matches: (call: ApiCall) => boolean;
    meanwhile: () => Promise<void>;
  }[] = [];
  /**
   * What runs once the fake has answered the next call a test picks out,
   * before its caller gets the answer, each once: the caller held between
   * what it read and what it does next.
   */
  const answeredThen: {
    matches: (call: ApiCall) => boolean;
    meanwhile: () => Promise<void>;
  }[] = [];

  /**
   * Adds an account `member` is a member of, and returns what it holds; the
   * one there already when one has `id`.
   */
  const addAccount = (
    name = "Client",
    member = deployerEmail,
    /** Its id, for an account the admin knows by its own, such as Grasp's. */
    id = crypto.randomUUID().replaceAll("-", "")
  ): AccountState => {
    const known = accounts.get(id);
    if (known !== undefined) {
      return known;
    }
    const account: AccountState = {
      id,
      name,
      members: new Map([[member, "accepted"]]),
      d1: [],
      buckets: [],
      fullBuckets: new Set(),
      lifecycles: new Map(),
      objects: new Map(),
      scripts: new Map(),
      namespaces: new Map(),
      assets: new Map(),
      sessions: new Map(),
      completions: new Set(),
      spent: new Set(),
      scriptUploads: [],
      analytics: {
        scripts: new Map(),
        databases: new Map(),
        failing: new Set(),
      },
    };
    accounts.set(account.id, account);
    return account;
  };

  /** Each client's core, by client id (`coreOf`). */
  const cores = new Map<string, CoreState>();
  /** Every request a client's core got in this test, by client. */
  const coreRequests: { clientId: string; url: string }[] = [];
  /**
   * Requests cores are answering now, by client; the most clients with one
   * at once; and how many a caller gave up on while their core held them.
   */
  const coreLoad = { now: new Map<string, number>(), peak: 0, aborted: 0 };

  /**
   * Client `clientId`'s core, as the fake answers for it wherever its
   * scripts run: a healthy one that has taken nothing yet, until a test
   * says otherwise.
   */
  const coreOf = (clientId: string): CoreState => {
    const known = cores.get(clientId);
    if (known !== undefined) {
      return known;
    }
    const core: CoreState = {
      name: clientId,
      adminReaders: [],
      kickoffAsks: [],
      commands: [],
      brainAsks: [],
    };
    cores.set(clientId, core);
    return core;
  };

  /** The client a version runs as: the `CLIENT_ID` its bindings give. */
  const clientOf = (live: VersionState): string => {
    const clientId = bindingsSchema
      .parse(live.metadata.bindings ?? [])
      .find(({ name }) => name === "CLIENT_ID")?.json;
    return typeof clientId === "string" ? clientId : "";
  };

  /**
   * Calls being answered now, and the most at once; and the most accounts
   * with a call being answered at once.
   */
  const load = { now: 0, peak: 0, peakAccounts: 0 };
  /** Calls being answered now, by account. */
  const busyAccounts = new Map<string, number>();
  /** Calls being answered now, by the client deployment their path names. */
  const busyClients = new Map<string, number>();
  /** The most clients with a call being answered at once. */
  const clientLoad = { peak: 0 };
  /** Calls whose caller aborted them before they were answered. */
  const aborted = { count: 0 };
  /** Admin snapshot requests to cores under way, and the most at once in this test. */
  const adminReads = { now: 0, peak: 0 };
  /** The requests a redirect sent elsewhere, with the router secret they carried. */
  const redirected: { url: string; routerSecret: string | null }[] = [];
  const dispatched: { namespace: string; script: string; url: string }[] = [];
  /** Each request the router got through the admin's binding: its URL, and the router secret it carried itself, if any. */
  const routerCalls: { url: string; routerSecret: string | null }[] = [];

  /** Whose token a call carries: the deployer's. */
  const callers = new Map([[`Bearer ${token}`, deployerEmail]]);
  /**
   * Answers a call that names no account (`/user`, `/accounts`), or
   * undefined for any other.
   */
  const answerUnscoped = (
    call: ApiCall,
    caller: string | undefined
  ): Response | undefined => {
    if (call.path !== "/user" && call.path !== "/accounts") {
      return undefined;
    }
    if (caller === undefined) {
      return refusal(403, 10_000, "Authentication error");
    }
    if (call.path === "/user") {
      return envelope({ email: caller });
    }
    if (call.method !== "GET") {
      return undefined;
    }
    // The API matches `name` loosely; the fake as a substring.
    const name = call.query.get("name") ?? "";
    return paged(
      [...accounts.values()]
        .filter(
          (account) => isMember(account, caller) && account.name.includes(name)
        )
        .map(({ id, name: accountName }) => ({ id, name: accountName })),
      call.query
    );
  };

  /**
   * The GraphQL Analytics API's answer to the deployer's hosting use query
   * (src/clients/use.ts), read by its variables and by which datasets it
   * names (its aliases): what the account it names counts, each a group as
   * the API sums one. Workers by the namespace asked, and by the scripts
   * asked where their filter names them; Durable Objects by the scripts
   * asked; databases by the ids asked. Errors alone, with no data, for a
   * caller the account doesn't have, a span longer than 30 days or without
   * an end, or an empty list of ids (which the deployer never sends:
   * what the API makes of one isn't known); a dataset a test fails comes
   * back with no groups beside the others, with its error: data alongside
   * errors, as the API answers a dataset it can't read.
   */
  const answerAnalytics = (call: ApiCall, caller: string | undefined) => {
    const asked = z
      .object({
        query: z.string(),
        variables: z.object({
          account: z.string(),
          namespace: z.string(),
          scripts: z.array(z.string()).optional(),
          databases: z.array(z.string()).optional(),
          since: z.iso.datetime(),
          until: z.iso.datetime().optional(),
        }),
      })
      .parse(call.body);
    const { query, variables } = asked;
    const account = accounts.get(variables.account);
    if (account === undefined || !isMember(account, caller)) {
      return refused("not authorized for that account");
    }
    if (
      variables.until === undefined ||
      Date.parse(variables.until) - Date.parse(variables.since) >
        30 * 24 * 60 * 60 * 1000
    ) {
      return refused("query time range is too large");
    }
    if (variables.scripts?.length === 0 || variables.databases?.length === 0) {
      return refused("an empty list of ids");
    }
    const names = (dataset: AnalyticsDataset) =>
      new RegExp(`\\b${dataset}: `, "u").test(query);
    const scriptsAsked = new Set(variables.scripts);
    const workersByScript =
      /workersInvocationsAdaptive\([^)]*scriptName_in/u.test(query);
    const scripts = [...account.analytics.scripts.entries()];
    const groups: Record<AnalyticsDataset, () => unknown[]> = {
      workers: () =>
        scripts
          .filter(
            ([scriptName, each]) =>
              each.namespace === variables.namespace &&
              (!workersByScript || scriptsAsked.has(scriptName))
          )
          .map(([scriptName, { requests, errors, cpuTimeUs }]) => ({
            dimensions: { scriptName },
            sum: { requests, errors, cpuTimeUs },
          })),
      objects: () =>
        scripts
          .filter(([scriptName]) => scriptsAsked.has(scriptName))
          .map(([scriptName, { objectRequests }]) => ({
            dimensions: { scriptName },
            sum: { requests: objectRequests },
          })),
      databases: () =>
        (variables.databases ?? []).flatMap((databaseId) => {
          const sum = account.analytics.databases.get(databaseId);
          return sum === undefined ? [] : [{ dimensions: { databaseId }, sum }];
        }),
    };
    const datasets = (["workers", "objects", "databases"] as const).filter(
      names
    );
    const failing = datasets.filter((dataset) =>
      account.analytics.failing.has(dataset)
    );
    return Response.json({
      data: {
        viewer: {
          accounts: [
            Object.fromEntries(
              datasets.map((dataset) => [
                dataset,
                failing.includes(dataset) ? [] : groups[dataset](),
              ])
            ),
          ],
        },
      },
      errors:
        failing.length === 0
          ? null
          : failing.map((dataset) => ({
              message: `query time range is too large for ${dataset}`,
            })),
    });
  };

  /** Answers `call` as the API would. */
  const respond = async (
    request: Request,
    call: ApiCall
  ): Promise<Response> => {
    const caller = callers.get(request.headers.get("authorization") ?? "");
    if (call.path === "/graphql" && call.method === "POST") {
      return answerAnalytics(call, caller);
    }
    const unscoped = answerUnscoped(call, caller);
    if (unscoped !== undefined) {
      return unscoped;
    }
    const match = accountRoute.exec(call.path)?.groups;
    const found = routeOf(call, match?.rest ?? "");
    const session = found?.route.session === true;
    // An upload session's token opens its upload, and nothing else; the
    // account's token doesn't open the upload.
    if (session ? caller !== undefined : caller === undefined) {
      return refusal(403, 10_000, "Authentication error");
    }
    const account = accounts.get(match?.id ?? "");
    if (account === undefined || (!session && !isMember(account, caller))) {
      return refusal(403, 9109, "Unauthorized to access requested resource");
    }
    if (found === null) {
      // As the API answers a path it doesn't serve.
      return refusal(400, 7003, "No route for the URI");
    }
    const json: Json =
      typeof call.body === "object" && call.body !== null
        ? { ...call.body }
        : {};
    return await found.route.answer({
      account,
      call,
      params: found.params,
      json,
    });
  };

  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const unread: ApiCall = {
      method: request.method,
      path: url.pathname.slice(new URL(base).pathname.length),
      query: url.searchParams,
      headers: request.headers,
      body: undefined,
    };
    // The connection lost partway through the request's body: its first
    // piece read, the rest cancelled, as workerd's fetch cancels a body it
    // can't send, and no answer.
    const cut = matched.findIndex(
      ({ matches, failure }) => failure === "mid-body" && matches(unread)
    );
    if (cut !== -1) {
      matched.splice(cut, 1);
      calls.push(unread);
      const reader = request.body?.getReader();
      await reader?.read();
      await reader?.cancel(new TypeError("Network connection lost."));
      return lostConnection();
    }
    const call: ApiCall = { ...unread, body: await readBody(request) };
    calls.push(call);
    const match = matched.findIndex(({ matches }) => matches(call));
    const [picked] = match === -1 ? [] : matched.splice(match, 1);
    const failure = planned.get(calls.length) ?? picked?.failure;
    let response: Response;
    if (failure === "lost") {
      await respond(request, call);
      response = lostConnection();
    } else if (failure === undefined) {
      const between = interleaved.findIndex(({ matches }) => matches(call));
      const [meanwhile] = between === -1 ? [] : interleaved.splice(between, 1);
      await meanwhile?.meanwhile();
      response = await respond(request, call);
    } else {
      response = failed(failure);
    }
    if (rateLimit.remaining !== null) {
      rateLimit.remaining = Math.max(0, rateLimit.remaining - 1);
      response = new Response(response.body, response);
      response.headers.set(
        "ratelimit",
        rateLimit.header ?? `"default";r=${rateLimit.remaining};t=300`
      );
    }
    // Answered, a failure too: the caller holds what it got back.
    const after = answeredThen.findIndex(({ matches }) => matches(call));
    const [then] = after === -1 ? [] : answeredThen.splice(after, 1);
    await then?.meanwhile();
    return response;
  };

  /**
   * What a client's core answers, once it got to it (`workerAnswer`): its
   * live version's `/health`, to a request carrying the router secret that
   * version has, and the admin's signed requests it answers, its provisioning probe among them. One
   * whose core redirects answers a request that won't follow with the
   * redirect, and one that does as wherever it points would, as its core.
   */
  const coreAnswer = async (
    request: Request,
    url: URL,
    { account, live }: { account: AccountState; live: VersionState }
  ): Promise<Response> => {
    const core = coreOf(clientOf(live));
    if (core.redirectsTo !== undefined) {
      if (request.redirect === "manual") {
        // Its body unread: a redirect that's followed sends it on.
        return new Response(null, {
          status: 307,
          headers: { location: new URL(url.pathname, core.redirectsTo).href },
        });
      }
      redirected.push({
        url: new URL(url.pathname, core.redirectsTo).href,
        routerSecret: request.headers.get("x-grasp-router-secret"),
      });
    }
    if (core.unhealthy !== undefined && core.unhealthy > 0) {
      core.unhealthy -= 1;
      return new Response("Starting", { status: 503 });
    }
    const secret = live.secrets.get("ROUTER_SECRET");
    if (
      secret === undefined ||
      request.headers.get("x-grasp-router-secret") !== secret
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    const signed =
      request.method === "POST" ? signedPosts.get(url.pathname) : undefined;
    if (signed !== undefined) {
      return await signed({ account, core }, live, request);
    }
    if (url.pathname === adminSnapshotPath && request.method === "POST") {
      adminReads.now += 1;
      adminReads.peak = Math.max(adminReads.peak, adminReads.now);
      try {
        // As fetch does: an aborted request ends at once, whatever its
        // core was still doing.
        return await Promise.race([
          answerAdmin({ account, core }, live, request),
          whenAborted(request.signal),
        ]);
      } finally {
        adminReads.now -= 1;
      }
    }
    if (url.pathname === "/" && request.method === "GET") {
      if (core.assetsStub !== undefined && core.assetsStub > 0) {
        core.assetsStub -= 1;
        return new Response(
          "Assets have not yet been deployed. Please try again shortly.",
          { headers: { "content-type": "text/plain" } }
        );
      }
      return frontendPage();
    }
    if (url.pathname !== "/health") {
      return new Response("Not found", { status: 404 });
    }
    const [early, ...later] = core.healthAnswersFirst ?? [];
    core.healthAnswersFirst = later;
    return Response.json({
      ok: true,
      version: early ?? core.answeringVersion ?? live.id,
    });
  };

  /**
   * What a client's core answers a request with, wherever it comes from
   * (the namespace, or its hostname through the router), each request on
   * record, after whatever its core holds it for (`held`).
   */
  const workerAnswer = async (
    request: Request,
    url: URL,
    worker: { account: AccountState; live: VersionState },
    via: CoreVia
  ): Promise<Response> => {
    const clientId = clientOf(worker.live);
    coreRequests.push({ clientId, url: request.url });
    coreLoad.now.set(clientId, (coreLoad.now.get(clientId) ?? 0) + 1);
    coreLoad.peak = Math.max(coreLoad.peak, coreLoad.now.size);
    try {
      const { held } = coreOf(clientId);
      if (held !== undefined) {
        try {
          await Promise.race([held(url, via), whenAborted(request.signal)]);
        } catch (error) {
          coreLoad.aborted += 1;
          throw error;
        }
      }
      // Tagged with a request ID, as core tags every answer it makes.
      const answered = await coreAnswer(request, url, worker);
      const tagged = new Response(answered.body, answered);
      tagged.headers.set(requestIdHeader, crypto.randomUUID());
      return tagged;
    } finally {
      const left = (coreLoad.now.get(clientId) ?? 1) - 1;
      if (left === 0) {
        coreLoad.now.delete(clientId);
      } else {
        coreLoad.now.set(clientId, left);
      }
    }
  };

  /**
   * The dispatch namespace `name` in account `accountId`, as a Worker
   * binding reaches it: only that account's namespace, as a real
   * DISPATCHER binds one namespace in its own account. Each script's live
   * version answers as its client's core (`workerAnswer`); a
   * script it doesn't have, or one only another account holds, throws, as
   * Workers for Platforms does.
   */
  const dispatcher = (accountId: string, name: string) => ({
    get: (scriptName: string) => {
      const account = accounts.get(accountId);
      const script = account?.namespaces.get(name)?.get(scriptName);
      const [only] = script?.deployments[0]?.versions ?? [];
      const live = script?.versions.find(({ id }) => id === only?.version_id);
      const worker =
        account === undefined || live === undefined
          ? undefined
          : { account, live };
      if (worker === undefined) {
        throw new Error(`Worker not found: ${scriptName}`);
      }
      return {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          dispatched.push({
            namespace: name,
            script: scriptName,
            url: request.url,
          });
          return await workerAnswer(
            request,
            new URL(request.url),
            worker,
            "namespace"
          );
        },
      };
    },
  });

  /**
   * The live core a client's hostname reaches, as the router routes it:
   * the hostname's entry in the router's map (`ROUTER_HOSTS`), the script
   * it names in a namespace, and that script's live version, which must
   * run as the client the entry names. Undefined for a hostname the map
   * doesn't route, an entry to an origin, a script no namespace has, or
   * one running as another client: a deleted or wrong route never answers.
   */
  const routedCore = async (
    url: URL
  ): Promise<{ account: AccountState; live: VersionState } | undefined> => {
    const stored: unknown = await env.ROUTER_HOSTS.get(
      routerHostKey(url.hostname),
      "json"
    );
    const entry = routerHostSchema.safeParse(stored);
    if (!entry.success || !("script" in entry.data)) {
      return undefined;
    }
    const { script: scriptName, clientId } = entry.data;
    const routed = [...accounts.values()].flatMap((account) =>
      [...account.namespaces.values()].flatMap((scripts) => {
        const script = scripts.get(scriptName);
        const [only] = script?.deployments[0]?.versions ?? [];
        const live = script?.versions.find(({ id }) => id === only?.version_id);
        return live === undefined || clientOf(live) !== clientId
          ? []
          : [{ account, live }];
      })
    );
    return routed[0];
  };

  /**
   * The router, as the admin's service binding reaches it: a client's
   * hostname answers as the router routes it (`routedCore`), with the
   * router secret its core runs with in place of any the request carried.
   * Its own answers, untagged, as the router's are: 404 for a hostname
   * the map doesn't route, 502 for an entry whose core it can't reach.
   */
  const router = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    routerCalls.push({
      url: request.url,
      routerSecret: request.headers.get(routerSecretHeader),
    });
    const url = new URL(request.url);
    if ((await env.ROUTER_HOSTS.get(routerHostKey(url.hostname))) === null) {
      return new Response("Not found", { status: 404 });
    }
    const core = await routedCore(url);
    if (core === undefined) {
      return new Response("Bad gateway", { status: 502 });
    }
    const headers = new Headers(request.headers);
    headers.set(
      routerSecretHeader,
      core.live.secrets.get("ROUTER_SECRET") ?? ""
    );
    return await workerAnswer(
      new Request(request, { headers }),
      url,
      core,
      "router"
    );
  };

  /** What the API, or a client's hostname through the router, answers `fetch(input, init)` with. */
  /**
   * Composio's lists, as the readiness check reads them with the shared
   * key: each lists none, but those `refused` names by their path's first
   * segment (`auth_configs`, `connected_accounts`, `session_configs`),
   * which it refuses (403), as Composio does a scoped key without that
   * permission. `paths` are the paths it was asked, `keys` the keys.
   */
  const composio: {
    refused: Set<string>;
    paths: string[];
    keys: string[];
  } = { refused: new Set(), paths: [], keys: [] };
  const composioAnswer = (request: Request): Response => {
    const url = new URL(request.url);
    const path = url.pathname.slice(new URL(composioApi).pathname.length);
    composio.paths.push(`${path}${url.search}`);
    composio.keys.push(request.headers.get("x-api-key") ?? "");
    return composio.refused.has(path.split("/")[0] ?? "")
      ? Response.json(
          {
            error: {
              message: "The API key doesn't have permissions",
              code: 1001,
              status: 403,
            },
          },
          { status: 403 }
        )
      : Response.json({ items: [], next_cursor: null });
  };

  const answerFetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const request = new Request(input, init);
    if (request.url.startsWith(composioApi)) {
      return composioAnswer(request);
    }
    if (!request.url.startsWith(`${base}/`)) {
      const url = new URL(request.url);
      const core = await routedCore(url);
      if (core === undefined) {
        throw new Error(`Unexpected outbound request to ${request.url}`);
      }
      return await workerAnswer(request, url, core, "public");
    }
    load.now += 1;
    load.peak = Math.max(load.peak, load.now);
    const accountId = accountRoute.exec(
      new URL(request.url).pathname.slice(new URL(base).pathname.length)
    )?.groups?.id;
    if (accountId !== undefined) {
      busyAccounts.set(accountId, (busyAccounts.get(accountId) ?? 0) + 1);
      load.peakAccounts = Math.max(load.peakAccounts, busyAccounts.size);
    }
    const deployment = deploymentOfPath(request.url);
    if (deployment !== undefined) {
      busyClients.set(deployment, (busyClients.get(deployment) ?? 0) + 1);
      clientLoad.peak = Math.max(clientLoad.peak, busyClients.size);
    }
    try {
      // As fetch does: a request whose signal aborts before it's answered
      // rejects at once, whatever the fake was doing with it.
      let answered = false;
      return await Promise.race([
        (async () => {
          const response = await answer(request);
          answered = true;
          return response;
        })(),
        (async () => {
          try {
            return await whenAborted(request.signal);
          } catch (error) {
            if (!answered) {
              aborted.count += 1;
            }
            throw error;
          }
        })(),
      ]);
    } finally {
      load.now -= 1;
      if (deployment !== undefined) {
        const left = (busyClients.get(deployment) ?? 1) - 1;
        if (left === 0) {
          busyClients.delete(deployment);
        } else {
          busyClients.set(deployment, left);
        }
      }
      if (accountId !== undefined) {
        const left = (busyAccounts.get(accountId) ?? 1) - 1;
        if (left === 0) {
          busyAccounts.delete(accountId);
        } else {
          busyAccounts.set(accountId, left);
        }
      }
    }
  };

  /** Empties the fake: no accounts, calls or plans left. */
  const reset = (): void => {
    composio.refused.clear();
    composio.paths.length = 0;
    composio.keys.length = 0;
    accounts.clear();
    cores.clear();
    coreRequests.length = 0;
    coreLoad.now.clear();
    coreLoad.peak = 0;
    coreLoad.aborted = 0;
    forgetDatabases();
    calls.length = 0;
    rateLimit.remaining = fullRateLimit;
    rateLimit.header = null;
    planned.clear();
    matched.length = 0;
    interleaved.length = 0;
    answeredThen.length = 0;
    load.peak = 0;
    load.peakAccounts = 0;
    busyAccounts.clear();
    clientLoad.peak = 0;
    busyClients.clear();
    aborted.count = 0;
    adminReads.now = 0;
    adminReads.peak = 0;
    redirected.length = 0;
    dispatched.length = 0;
    routerCalls.length = 0;
  };

  return {
    /** Answers in place of `fetch`. */
    fetch: answerFetch,
    /** The dispatch namespace `name`, as the router and the admin bind it. */
    dispatcher,
    /** The router, as the admin's service binding reaches it. */
    router,
    /** Every request the router got through the admin's binding, in this test. */
    routerCalls: (): readonly { url: string; routerSecret: string | null }[] =>
      routerCalls,
    /** Every request a namespace's script got through `dispatcher`, in this test. */
    dispatched: (): readonly {
      namespace: string;
      script: string;
      url: string;
    }[] => dispatched,
    /** Composio's lists, and what they were read with. */
    composio,
    /** Empties the fake. */
    reset,
    /** Every call the fake got in this test, in order. */
    calls,
    /** The token's rate limit its answers report: a test sets what's left, or null for no header. */
    rateLimit,
    /** The most calls it was answering at once in this test. */
    peakConcurrency: () => load.peak,
    /** The most accounts it was answering calls for at once in this test. */
    peakAccounts: () => load.peakAccounts,
    /** The most clients it was answering calls about their resources for at once in this test. */
    peakClients: () => clientLoad.peak,
    /** The most admin snapshot requests cores were answering at once in this test. */
    peakAdminReads: () => adminReads.peak,
    /** The requests a core's redirect sent elsewhere, in this test. */
    redirected: (): readonly { url: string; routerSecret: string | null }[] =>
      redirected,
    /** How many calls their caller aborted before they were answered, in this test. */
    abortedCalls: () => aborted.count,
    /** Adds an account the token is a member of, and returns what it holds. */
    addAccount,
    /** Client `clientId`'s core, as the fake answers for it: a test sets how. */
    coreOf,
    /** Every request a client's core got in this test, in order. */
    coreRequests: (): readonly { clientId: string; url: string }[] =>
      coreRequests,
    /** The most clients whose cores were answering a request at once in this test. */
    peakCores: () => coreLoad.peak,
    /** How many requests a caller gave up on while their core held them, in this test. */
    abortedCoreRequests: () => coreLoad.aborted,
    /** Fails the `n`th call from now as `failure` says, whatever it asks. */
    failCall: (n: number, failure: Failure) => {
      planned.set(calls.length + n, failure);
    },
    /** Fails the next call `matches` picks out as `failure` says, once. */
    failNext: (matches: (call: ApiCall) => boolean, failure: Failure) => {
      matched.push({ matches, failure });
    },
    /**
     * Runs `meanwhile` once the next call `matches` picks out has arrived
     * and before it's answered, once: so what `meanwhile` does lands
     * first, whatever the call then does.
     */
    beforeAnswering: (
      matches: (call: ApiCall) => boolean,
      meanwhile: () => Promise<void>
    ) => {
      interleaved.push({ matches, meanwhile });
    },
    /**
     * Runs `meanwhile` once the next call `matches` picks out has been
     * answered and before its caller gets the answer, once: so what
     * `meanwhile` does lands after the caller's read, and before it acts
     * on it.
     */
    afterAnswering: (
      matches: (call: ApiCall) => boolean,
      meanwhile: () => Promise<void>
    ) => {
      answeredThen.push({ matches, meanwhile });
    },
  };
};
