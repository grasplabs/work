import { adminCommandPath } from "@grasp-os/shared/admin-command";
import { adminKickoffPath } from "@grasp-os/shared/admin-kickoff";
import { adminSnapshotPath } from "@grasp-os/shared/admin-snapshot";
import { adminSummaryPath } from "@grasp-os/shared/admin-summary";
import { aiStatusReportPath } from "@grasp-os/shared/ai-status-report";
import { auditExportPath } from "@grasp-os/shared/audit-log";
import {
  brainExportsPath,
  brainOwnExportPath,
  brainRestorePath,
} from "@grasp-os/shared/brain-exports";
import {
  brainActionPath,
  brainErasurePath,
  brainReportPath,
} from "@grasp-os/shared/brain-report";
import { channelPlatformOf } from "@grasp-os/shared/channels";
import { connectionCallbackPath } from "@grasp-os/shared/connections";
import { connectorClientMetadataPath } from "@grasp-os/shared/connectors";
import { errorReportPath } from "@grasp-os/shared/error-reports";
import { requestErrors } from "@grasp-os/shared/errors";
import { eventSourceTokenAt } from "@grasp-os/shared/event-source-path";
import { interviewLeavePath } from "@grasp-os/shared/interview-leave";
import { mailIngressPath } from "@grasp-os/shared/mail-ingress";
import { onboardingSummaryPath } from "@grasp-os/shared/onboarding-summary";
import { adminDeckPath } from "@grasp-os/shared/opportunity-deck";
import {
  connectVersionPath,
  provisionProbePath,
} from "@grasp-os/shared/provision-probe";
import { boundedBytes } from "@grasp-os/shared/request-body";
import { speechPath, transcriptionPath } from "@grasp-os/shared/voice";
import { webIconPath } from "@grasp-os/shared/web-sources";

import { appAddressResponse } from "./apps/pages/address-route.ts";
import { appPictureResponse } from "./apps/pictures.ts";
import { auditExportResponse } from "./audit/rpc.ts";
import { authBasePath } from "./auth/auth.ts";
import { handleAuthRequest } from "./auth/routes.ts";
import {
  brainExportsResponse,
  brainOwnExportResponse,
  brainRestoreResponse,
} from "./brain/export-routes.ts";
import {
  brainActionResponse,
  brainErasureResponse,
  brainReportResponse,
} from "./brain/report-routes.ts";
import { goOnConnected } from "./chat/connections.ts";
import { chatFileResponse } from "./chat/file-route.ts";
import {
  clientMetadataResponse,
  handleConnectionCallback,
} from "./connections/callback.ts";
import {
  catalogLogoResponse,
  isCatalogLogoPath,
} from "./connections/catalog-logos.ts";
import { errorReportResponse } from "./http/error-reports.ts";
import { errorResponse } from "./http/errors.ts";
import { frontendResponse } from "./http/frontend.ts";
import { webIconResponse } from "./http/web-icons.ts";
import { mailIngressResponse } from "./mail-ingress.ts";
import { leaveResponse } from "./onboarding/leave.ts";
import { speechResponse } from "./onboarding/speech.ts";
import { onboardingSummaryResponse } from "./onboarding/summary.ts";
import { transcriptionResponse } from "./onboarding/transcription.ts";
import { logoResponse } from "./organization/logo.ts";
import {
  connectVersionResponse,
  provisionProbeResponse,
} from "./provision-probe.ts";
import { aiStatusReportResponse } from "./staff/ai-status-report.ts";
import { adminCommandResponse } from "./staff/command.ts";
import { adminDeckResponse } from "./staff/deck.ts";
import { adminKickoffResponse } from "./staff/kickoff.ts";
import { adminSnapshotResponse } from "./staff/snapshot.ts";
import { adminSummaryResponse } from "./staff/summary.ts";
import {
  runFileResponse,
  runFileRouteOf,
} from "./workflows/run-file-downloads.ts";
import { sourceEventResponse } from "./workflows/source-events.ts";

const isUnder = (pathname: string, base: string): boolean =>
  pathname === base || pathname.startsWith(`${base}/`);

/**
 * The most a request to sign-in (`/api/auth`) may carry. The largest any
 * sign-in sends is its start (`POST /sign-in/sso`): a provider's id and
 * the path to come back to, twice (`callbackURL`, `errorCallbackURL`),
 * each no longer than an address Cloudflare takes (16 KB).
 */
export const authBodyMaxBytes = 64 * 1024;

/**
 * Serves `/api/auth/*` once its body is read, no further than
 * `authBodyMaxBytes`: anyone may send these, and Better Auth reads a body
 * whole, whatever its size, before any check of its own. 413 past it.
 */
const authResponse = async (
  request: Request,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  if (request.body === null) {
    return await handleAuthRequest(request, env, requestId, ctx);
  }
  const body = await boundedBytes(request.body, authBodyMaxBytes);
  if (body === undefined) {
    return errorResponse(
      413,
      requestErrors.create("request.too_large"),
      requestId
    );
  }
  return await handleAuthRequest(
    new Request(request, { method: request.method, body }),
    env,
    requestId,
    ctx
  );
};

/**
 * An interview's plain routes, beside its calls over core's connection
 * (src/onboarding/interview-rpc.ts), each reading the session of the
 * account it belongs to (interview-caller.ts): its lines are said at the
 * speech endpoint, also for an admin signed in (src/onboarding/speech.ts),
 * and the page's farewell (src/onboarding/leave.ts). And a member's
 * dictation, written down over a WebSocket (src/onboarding/transcription.ts).
 */
const voiceResponse = async (
  pathname: string,
  request: Request,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response | undefined> => {
  if (pathname === speechPath) {
    return await speechResponse(request, env, requestId);
  }
  if (pathname === transcriptionPath) {
    return transcriptionResponse(request, env, requestId, ctx);
  }
  if (pathname === interviewLeavePath) {
    return await leaveResponse(request, env, requestId);
  }
  return undefined;
};

/**
 * The connection routes: a provider's OAuth callback, and a catalog app's
 * logo. Undefined for any other path, and for a callback that isn't one.
 */
const connectionRouteResponse = async (
  request: Request,
  env: Env,
  pathname: string,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response | undefined> => {
  if (pathname === connectionCallbackPath) {
    return await handleConnectionCallback(request, env, {
      // Someone who connected from a chat app is told there, and what they
      // asked is answered again, after the browser is sent on.
      connected: (userId) => {
        // The channel layer, and the Chat SDK with it, loads when first used,
        // not as core starts (GRA-1349).
        const carryOn = async (): Promise<void> => {
          const { carryOnAfterConnecting } =
            await import("./channels/answer.ts");
          await carryOnAfterConnecting(env, userId);
        };
        ctx.waitUntil(carryOn());
      },
      // In a chat of their own that asked for it, it goes on as they are
      // back. The callback finishes a sign-in once, so each has an ID of its
      // own here.
      backInChat: (userId, chatId, provider) => {
        ctx.waitUntil(
          goOnConnected(env, userId, chatId, {
            id: crypto.randomUUID(),
            provider,
          })
        );
      },
    });
  }
  if (pathname === connectorClientMetadataPath) {
    return clientMetadataResponse(request, env);
  }
  if (isCatalogLogoPath(pathname)) {
    return await catalogLogoResponse(request, env, pathname, requestId);
  }
  return undefined;
};

/**
 * A run's finished file, downloaded from its run sheet; `undefined` for
 * any other path. A frame's own requests of its App go to the App's
 * address (apps/pages/address-route.ts).
 */
const appCallResponse = async (
  pathname: string,
  request: Request,
  env: Env,
  requestId: string
): Promise<Response | undefined> => {
  const runFile = runFileRouteOf(pathname);
  return runFile === undefined
    ? undefined
    : await runFileResponse(request, env, runFile, requestId);
};

/** A route's handler that takes the request alone. */
type PathHandler = (
  request: Request,
  env: Env,
  requestId: string
) => Promise<Response>;

/** The routes at one path whose handler takes the request alone. */
const pathHandlers: ReadonlyMap<string, PathHandler> = new Map([
  [auditExportPath, auditExportResponse],
  [errorReportPath, errorReportResponse],
  [onboardingSummaryPath, onboardingSummaryResponse],
  [adminSummaryPath, adminSummaryResponse],
  [aiStatusReportPath, aiStatusReportResponse],
  [brainReportPath, brainReportResponse],
  [brainActionPath, brainActionResponse],
  [brainErasurePath, brainErasureResponse],
  [brainExportsPath, brainExportsResponse],
  [brainOwnExportPath, brainOwnExportResponse],
  [brainRestorePath, brainRestoreResponse],
  [adminSnapshotPath, adminSnapshotResponse],
  [adminKickoffPath, adminKickoffResponse],
  [adminDeckPath, adminDeckResponse],
  [adminCommandPath, adminCommandResponse],
  [mailIngressPath, mailIngressResponse],
  [webIconPath, webIconResponse],
]);

/**
 * The handler of the route at `pathname` that takes the request alone, if
 * any: one of `pathHandlers`, or a local stack's own
 * (onboarding/dev-reset.ts), in `vp run dev`'s build alone: a release
 * bundles neither those routes nor their module.
 */
const pathHandlerOf = async (
  pathname: string
): Promise<PathHandler | undefined> => {
  if (import.meta.env.DEV) {
    const { devRoutes } = await import("./onboarding/dev-reset.ts");
    const devRoute = devRoutes.get(pathname);
    if (devRoute !== undefined) {
      return devRoute;
    }
  }
  return pathHandlers.get(pathname);
};

/**
 * The admin's signed requests, by path: each answers only a request the
 * admin signed, and undefined for anything else.
 */
const adminSignedHandlers: ReadonlyMap<
  string,
  (request: Request, env: Env) => Promise<Response | undefined>
> = new Map([
  [provisionProbePath, provisionProbeResponse],
  [connectVersionPath, connectVersionResponse],
]);

/**
 * The answer to a webhook core takes, if `pathname` is one's: a chat
 * platform's (src/channels/webhook.ts), which only the platform's own signed
 * requests get through, or an event source's deliveries
 * (src/workflows/source-events.ts), which only those signed with its
 * secret get through.
 */
const webhookResponse = async (
  pathname: string,
  request: Request,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response | undefined> => {
  const platform = channelPlatformOf(pathname);
  if (platform !== undefined) {
    const { channelResponse } = await import("./channels/webhook.ts");
    return await channelResponse(request, env, platform, requestId, ctx);
  }
  const token = eventSourceTokenAt(pathname);
  return token === undefined
    ? undefined
    : await sourceEventResponse(request, env, token, requestId, ctx);
};

/**
 * Routes a request that has passed the router-secret check (entry.ts), at
 * `url`, on an App's address if `app`: everything but the frontend's files
 * and a browser's connection (`/rpc`), which entry.ts answers.
 */
export const route = async (
  request: Request,
  url: URL,
  app: boolean,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  const { pathname } = url;
  // An App's own address answers only what an App's frame asks
  // (apps/pages/address-route.ts), and nothing of Grasp's; nor does anything
  // else on or under the Apps' domain.
  if (app) {
    return await appAddressResponse(env, request, url, requestId);
  }
  if (pathname === "/health") {
    // The version answering, where there is version metadata: the admin's
    // smoke check compares it with the version it just deployed. Behind the
    // router-secret check, as every route is.
    const version = env.CF_VERSION_METADATA?.id;
    return Response.json(
      version === undefined ? { ok: true } : { ok: true, version }
    );
  }
  // The admin's alone, the probe and connect's version: anyone else's
  // request goes on as one to a path core has no route for
  // (src/provision-probe.ts).
  const signed = adminSignedHandlers.get(pathname);
  if (signed !== undefined) {
    const answer = await signed(request, env);
    if (answer !== undefined) {
      return answer;
    }
  }
  if (isUnder(pathname, authBasePath)) {
    return await authResponse(request, env, requestId, ctx);
  }
  const connection = await connectionRouteResponse(
    request,
    env,
    pathname,
    requestId,
    ctx
  );
  if (connection !== undefined) {
    return connection;
  }
  const handler = await pathHandlerOf(pathname);
  if (handler !== undefined) {
    return await handler(request, env, requestId);
  }
  const linked = await voiceResponse(pathname, request, env, requestId, ctx);
  if (linked !== undefined) {
    return linked;
  }
  const hooked = await webhookResponse(pathname, request, env, requestId, ctx);
  if (hooked !== undefined) {
    return hooked;
  }
  const appCall = await appCallResponse(pathname, request, env, requestId);
  if (appCall !== undefined) {
    return appCall;
  }
  const logo = await logoResponse(pathname, request, env, requestId);
  if (logo !== undefined) {
    return logo;
  }
  const picture = await chatFileResponse(pathname, request, env, requestId);
  if (picture !== undefined) {
    return picture;
  }
  const appPicture = await appPictureResponse(
    pathname,
    request,
    env,
    requestId
  );
  if (appPicture !== undefined) {
    return appPicture;
  }
  if (isUnder(pathname, "/api")) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  return await frontendResponse(pathname, request, env, requestId);
};
