import {
  devInterviewPath,
  devResetPath,
  devTeammatesSeedPath,
  devTeammatesSimulatePath,
  devVoiceBudgetPath,
} from "@grasp-os/shared/dev-reset";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { simulateInboundSchema } from "@grasp-os/shared/teammates";

import { identify } from "../auth/identity.ts";
import { errorResponse } from "../errors.ts";
import { isLocalDevRequest } from "../router-secret.ts";
import { interviewCaller } from "./interview-caller.ts";
import { onboardingStore } from "./store-stub.ts";

// The onboarding started over, `POST /api/dev/onboarding/start-over`: on
// a local stack only (`vp run dev`, the requests the router-secret check
// lets through there), for whoever is signed in there, so whoever works on the
// onboarding can walk the setup and an interview again and again without
// stopping the stack and deleting its state. Everything the onboarding
// object kept goes: the setup's place and choices, the plan, the links,
// what was said. What the Brain was given from it stays.
//
// This module is a local stack's alone: core's entry imports it only
// behind the build-time `import.meta.env.DEV` (src/env.d.ts), so a release
// holds neither these routes nor this code, and the store's side of each
// is dropped from it too (dev-shortcuts.bundle.node.test.ts). Within a local
// stack's build, each answers only a request the router-secret check let
// through as this machine's (`isLocalDevRequest`).

/** The same sites `fetch` reports for a request a page of our own made, or none at all. */
const sameSiteFetches = new Set(["same-origin", "none"]);

/** A POST from a page of a local stack's own: what every route here answers, and nothing else. */
const isLocalPost = (request: Request, env: Env): boolean => {
  const fetchSite = request.headers.get("sec-fetch-site");
  return (
    isLocalDevRequest(request, env) &&
    request.method === "POST" &&
    (fetchSite === null || sameSiteFetches.has(fetchSite))
  );
};

const notFound = (requestId: string): Response =>
  errorResponse(404, requestErrors.create("request.not_found"), requestId);

const devResetResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (!isLocalPost(request, env)) {
    return notFound(requestId);
  }
  const person = await identify(env, request.headers);
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const done = await onboardingStore(env).startOverLocally();
  return done ? new Response(null, { status: 204 }) : notFound(requestId);
};

/**
 * `POST /api/dev/onboarding/interview`, on a local stack only: gives
 * whoever is signed in there the interview of whoever has their address on
 * the list, or else noor@acme.test's, made ready to open, so the page's
 * `/interviews?dev` opens one (the web's interview/route.tsx) however
 * often the onboarding started over or was seeded again
 * (the store's `devInterviewFor`).
 */
const devInterviewResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (!isLocalPost(request, env)) {
    return notFound(requestId);
  }
  const caller = await interviewCaller(env, request.headers);
  if (typeof caller === "string") {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const given = await onboardingStore(env).devInterviewFor(caller);
  return given ? new Response(null, { status: 204 }) : notFound(requestId);
};

/**
 * `POST /api/dev/onboarding/voice-budget`, on a local stack only: today's
 * seconds of voice, heard and said, given back to everyone, so the live
 * interview can be tried again without starting the whole onboarding over.
 */
const devVoiceBudgetResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (!isLocalPost(request, env)) {
    return notFound(requestId);
  }
  const person = await identify(env, request.headers);
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const done = await onboardingStore(env).clearVoiceUseLocally();
  return done ? new Response(null, { status: 204 }) : notFound(requestId);
};

/**
 * `POST /api/dev/teammates/seed`, on a local stack only: creates or reuses
 * demo Teammate Nova for the signed-in user, simulates a prospect email so a
 * Brain-backed draft appears on Home's Waiting feed, and starts a 4-day
 * durable follow-up run on a second thread.
 */
const devTeammatesSeedResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (!isLocalPost(request, env)) {
    return notFound(requestId);
  }
  const person = await identify(env, request.headers);
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const {
    createTeammate,
    listTeammates,
    simulateTeammateInbound,
    startTeammateFollowUp,
  } = await import("../teammates/service.ts");
  const listed = await listTeammates(env, person);
  const existing = listed.find(
    (item) => item.handle === "nova" && item.status !== "erased"
  );
  const teammate =
    existing ??
    (await createTeammate(env, person, {
      name: "Nova",
      handle: "nova",
      role: "Handles customer quotes, scheduling, and polite follow-ups.",
      externalDisclosurePolicy: "confirm_each",
      playbookInstructions: [
        "Be warm, concise, and factual.",
        "Always cite confirmed company pricing and SLA terms.",
        "When asked for a call, offer two concrete open slots.",
        "Never commit to custom discounts without sponsor approval.",
      ].join("\n"),
    }));
  const simulated = await simulateTeammateInbound(env, person, {
    teammateId: teammate.id,
    kind: "reply",
  });
  const followUpRun = await startTeammateFollowUp(env, person, {
    teammateId: teammate.id,
    threadId: "<quote-followup-dev@graspmail.com>",
    contact: "pieter@vanderberg.test",
    subject: "Re: Q4 enterprise onboarding proposal",
    waitMs: 4 * 24 * 60 * 60 * 1000,
    contextNote:
      "Check in politely on the Q4 enterprise onboarding quote sent 4 days ago.",
  });
  return Response.json({
    teammate,
    proposal: simulated.proposal,
    followUpRun,
  });
};

/**
 * `POST /api/dev/teammates/simulate`, on a local stack only: simulates an
 * inbound email to an existing Teammate through the real `receiveEmail` path.
 */
const devTeammatesSimulateResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (!isLocalPost(request, env)) {
    return notFound(requestId);
  }
  const person = await identify(env, request.headers);
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const parsed = simulateInboundSchema.safeParse(await request.json());
  if (!parsed.success) {
    return errorResponse(
      400,
      requestErrors.create("request.unsupported_value"),
      requestId
    );
  }
  const { simulateTeammateInbound } = await import("../teammates/service.ts");
  const result = await simulateTeammateInbound(env, person, parsed.data);
  return Response.json(result);
};

/** A local stack's routes, by path (core's entry, in its dev build alone). */
export const devRoutes: ReadonlyMap<
  string,
  (request: Request, env: Env, requestId: string) => Promise<Response>
> = new Map([
  [devResetPath, devResetResponse],
  [devInterviewPath, devInterviewResponse],
  [devVoiceBudgetPath, devVoiceBudgetResponse],
  [devTeammatesSeedPath, devTeammatesSeedResponse],
  [devTeammatesSimulatePath, devTeammatesSimulateResponse],
]);
