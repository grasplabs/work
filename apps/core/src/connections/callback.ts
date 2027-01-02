import { deploymentConfig } from "@grasp-os/shared/config";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import {
  connectionCallbackPath,
  isInstallState,
  releaseNameSchema,
  returnPathMaxLength,
} from "@grasp-os/shared/connections";
import type {
  ConsentAsked,
  FlowFinished,
  InstallReturn,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { connectorClientMetadataPath } from "@grasp-os/shared/connectors";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import { authErrors } from "@grasp-os/shared/errors";
import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { platformChangeSchema } from "@grasp-os/shared/platform-change";
import { roleErrors } from "@grasp-os/shared/roles";

import { routeMember } from "../audit/staff-audit.ts";
import { signInConfig } from "../auth/config.ts";
import { identify } from "../auth/identity.ts";
import {
  claimConnectedTokens,
  rememberPersonalAccount,
} from "../brain/source-readers.ts";
import { relayedAuthorizationUrl } from "../http/oauth-relay.ts";
import { personOf } from "./person.ts";
import {
  anyMailboxPointed,
  classesOnIn,
  consentAsked,
  readToolClasses,
  withdrawReadsChangedSince,
} from "./tool-classes.ts";

// Where a provider sends the browser back to after a consent, and how the
// flow it finishes goes on; and the document that says who asked for it.

/**
 * `path` as a URL on `origin`, or `undefined` when it would lead anywhere
 * else: another origin (`//evil.test`, `/\evil.test`, and tabs or newlines
 * the URL parser drops), another scheme, or a fragment. What the browser is
 * sent back to comes only from here, so the callback is no open redirect.
 */
export const onOrigin = (origin: string, path: string): URL | undefined => {
  if (!path.startsWith("/") || path.length > returnPathMaxLength) {
    return undefined;
  }
  try {
    const url = new URL(path, origin);
    // `/.//evil.test` resolves to the path `//evil.test`, which a browser
    // would take for another host if it were ever used as a path again.
    const safe =
      url.origin === origin &&
      url.hash === "" &&
      !url.pathname.startsWith("//");
    return safe ? url : undefined;
  } catch {
    return undefined;
  }
};

/** Why a flow didn't finish, as the page the browser returns to reads it. */
const errorCodeOf = (error: unknown): string => {
  const code =
    connectionErrors.codeOf(error) ??
    connectErrors.codeOf(error) ??
    roleErrors.codeOf(error);
  if (code === undefined) {
    log.error("connection.finish_failed", errorFields(error));
  }
  return code ?? "internal.unexpected";
};

/** The chat whose own page `page` is (apps/web's `/chats/$chatId`), if it is one. */
const chatOn = (page: URL | undefined): ChatId | undefined =>
  chatIdSchema.safeParse(
    /^\/chats\/(?<chat>[^/]+)$/u.exec(page?.pathname ?? "")?.groups?.chat
  ).data;

/**
 * Whether `page` reads `connectionError` and says why a flow didn't finish,
 * as the Connectors page does: the setup, and a chat. A flow that fails and
 * started on one of them goes back there.
 */
const saysWhy = (page: URL): boolean =>
  page.pathname === "/setup" || chatOn(page) !== undefined;

/**
 * Sends the browser on, never caching the answer, and never passing the
 * callback's URL (it carries the code) on as a referrer.
 */
const redirect = (to: URL): Response =>
  new Response(null, {
    status: 303,
    headers: {
      location: to.href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });

/**
 * The deployment's client metadata document (MCP 2026-07-28), where an
 * MCP server's authorization server reads who connect is when connect
 * signs in there without registering (connect's mcp/mcp-discovery.ts): a
 * public client that returns to this origin's callback alone. Public, as
 * the specification has it: it names no secret.
 */
export const clientMetadataResponse = (
  request: Request,
  env: Env
): Response | undefined => {
  const config = signInConfig(env);
  if (request.method !== "GET" || config === undefined) {
    return undefined;
  }
  return Response.json({
    client_id: new URL(connectorClientMetadataPath, config.origin).href,
    client_name: "Grasp",
    redirect_uris: [new URL(connectionCallbackPath, config.origin).href],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
};

/**
 * Whether the connection a consent just stored waits to be connected
 * again for what was turned on since core read `asked`: a class an admin
 * turned on, or a shared mailbox pointed at, while connect checked the
 * grant and stored the connection. Turning it on asks the same of the
 * connections connect holds by then (tool-classes.ts, shared-mailboxes.ts),
 * which may be before this one was stored: read again after it was, one
 * of the two finds it, and it is then read back. Neither Worker reads D1
 * through a session or a replica, so the read after the store sees it.
 */
const askedAgainSince = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  asked: ConsentAsked
): Promise<boolean> => {
  const now = await consentAsked(env);
  const mailboxSince = now.sharedMailbox && !asked.sharedMailbox;
  // A shared mailbox's rights to send from it come with Reach others.
  const since = now.classes.filter(
    (each) =>
      !asked.classes.includes(each) || (mailboxSince && each === "reach-others")
  );
  if (since.length === 0 && !mailboxSince) {
    return false;
  }
  await env.CONNECT.requireClassRights({
    classes: since,
    sharedMailbox: now.sharedMailbox,
  });
  const listed = await env.CONNECT.listConnections(person);
  return listed.some(
    ({ id, status }) => id === connectionId && status === "needs_reauth"
  );
};

/**
 * What a failed flow's redirect names for support, as its query has it:
 * the release this deployment runs (core's `PLATFORM_CHANGE`), as its
 * fixed form has it, never secret.
 */
const supportParams = (env: Env): [string, string][] => {
  const release = releaseNameSchema.safeParse(
    deploymentConfig(
      platformChangeSchema,
      "PLATFORM_CHANGE",
      env.PLATFORM_CHANGE
    )?.release
  );
  return release.success ? [["connectionRelease", release.data]] : [];
};

/**
 * Where a flow that `finished` goes on to, rather than back: the page where
 * Grasp's app, which signed in, is installed, where connect counts no
 * installation of it the person can reach, with its state put through the
 * relay, so the person comes back through it as they came. None without a
 * relay that signs it, which the vendor's setup address is.
 */
const installPageOf = async (
  env: Env,
  config: SignInConfig,
  finished: FlowFinished
): Promise<URL | undefined> => {
  const { callbackOrigin } = config;
  if (finished.install === undefined || callbackOrigin === undefined) {
    return undefined;
  }
  try {
    return new URL(
      await relayedAuthorizationUrl(
        env,
        config.origin,
        callbackOrigin,
        finished.install
      )
    );
  } catch {
    // Connected all the same: back as any flow goes, uninstalled.
    return undefined;
  }
};

/**
 * Where someone goes back to once they connected, and the chat that is, if
 * they started in one. That goes on by itself, so its address says nothing of
 * it. Where an owner at the vendor has yet to approve Grasp's app, there is
 * nothing to go on with: the Connectors page says so instead.
 */
const backFrom = (
  { origin }: SignInConfig,
  { returnTo, connectionId, installed }: InstallReturn
): { back: URL; chatId?: ChatId } => {
  const started = onOrigin(origin, returnTo);
  const chatId = chatOn(started);
  if (started !== undefined && chatId !== undefined && installed !== false) {
    return { back: started, chatId };
  }
  const back =
    started === undefined || chatId !== undefined
      ? new URL("/connectors", origin)
      : started;
  back.searchParams.set("connection", connectionId);
  if (installed === false) {
    back.searchParams.set("approval", "pending");
  }
  return { back };
};

/** What core does once someone connected, after the browser is sent on. */
export interface AfterConnecting {
  /** They connected an account, wherever they started. */
  connected: (userId: string) => void;
  /** They connected one at `provider` from their chat `chatId`, and are back there. */
  backInChat: (userId: string, chatId: ChatId, provider: string) => void;
}

/**
 * The provider's redirect back, on the client's origin. The session cookie
 * comes along (a top-level navigation sends `SameSite=Lax` cookies), and
 * connect finishes the flow only for the person who started it, so a
 * callback URL opened by anyone else (sent by an attacker, say) attaches
 * nothing to anyone. Core forwards the code without logging it: the request
 * log has the path only.
 */
export const handleConnectionCallback = async (
  request: Request,
  env: Env,
  after?: AfterConnecting
): Promise<Response | undefined> => {
  const config = signInConfig(env);
  if (request.method !== "GET" || config === undefined) {
    return undefined;
  }
  // A flow that fails returns to the Connectors page, where people start
  // connecting and can read why; one started on a page that says why too
  // (`saysWhy`: the setup, so an onboarding step stays the onboarding, or
  // the chat that asked for it) returns there. Only a live flow of the same
  // person's says where it started, and only a path on this origin is
  // followed (`onOrigin`).
  const connectorsPage = new URL("/connectors", config.origin);
  let startedFrom: string | undefined;
  // What it names for support (`supportParams`) only once the person
  // signed in is known: anyone may open this URL, and the release a
  // deployment runs is not for anyone.
  const failed = (code: string, signedIn = false): Response => {
    const started =
      startedFrom === undefined
        ? undefined
        : onOrigin(config.origin, startedFrom);
    const back =
      started !== undefined && saysWhy(started) ? started : connectorsPage;
    back.searchParams.delete("connection");
    back.searchParams.set("connectionError", code);
    const support = signedIn ? supportParams(env) : [];
    for (const [name, value] of support) {
      back.searchParams.set(name, value);
    }
    return redirect(back);
  };
  // Connected, and back where they started, which goes on if it is a chat.
  const returned = (userId: string, how: InstallReturn): Response => {
    const { back, chatId } = backFrom(config, how);
    if (chatId !== undefined) {
      after?.backInChat(userId, chatId, how.provider);
    }
    return redirect(back);
  };
  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  if (state === null || state === "") {
    return failed("connection.flow_invalid");
  }
  // A staff member's ask is in the client's audit log, refused or
  // not (audit/staff-audit.ts).
  const identity = await routeMember(
    env,
    await identify(env, request.headers),
    "connections.callback"
  );
  if (identity === undefined) {
    // Spent, so the code in this URL can't be brought back to finish it.
    await env.CONNECT.abandonFlow(state);
    return failed(authErrors.create("auth.unauthenticated").code);
  }
  // Back from installing Grasp's app at the vendor, after signing in with
  // it: connected already, and back to where they started, saying where
  // the vendor still counts no installation that an owner there has to
  // approve it. Nothing but the state is read of what came back.
  if (isInstallState(state)) {
    let installed: InstallReturn;
    try {
      const person = await personOf(env, identity);
      startedFrom = await env.CONNECT.flowReturn({ person, state });
      installed = await env.CONNECT.finishInstall({ person, state });
    } catch (error) {
      return failed(errorCodeOf(error), true);
    }
    return returned(identity.userId, installed);
  }
  let finished: FlowFinished;
  let askedAgain: boolean;
  try {
    const person = await personOf(env, identity);
    // What a suite's grant must hold to be kept: the classes on now, as
    // the consent comes back, not as it started. From the settings they
    // are compared with once it is stored.
    const [before, sharedMailbox] = await Promise.all([
      readToolClasses(env),
      anyMailboxPointed(env),
    ]);
    const asked = { classes: classesOnIn(before), sharedMailbox };
    // Read before finishing, which spends the flow: where to go back to if it fails.
    startedFrom = await env.CONNECT.flowReturn({ person, state });
    finished = await env.CONNECT.finishConnection({
      person,
      state,
      code: params.get("code") ?? undefined,
      // Only whether there is one matters; the provider's text isn't kept.
      error: params.get("error")?.slice(0, 64) ?? undefined,
      // Which authorization server answered (RFC 9207), for connect to
      // check against the one the sign-in started at.
      iss: params.get("iss") ?? undefined,
      ...asked,
    });
    await withdrawReadsChangedSince(env, finished, before, asked.classes);
    askedAgain = await askedAgainSince(
      env,
      person,
      finished.connectionId,
      asked
    );
    // The accounts it proves are theirs, for the reader lists the Brain
    // copies (GRA-1761): failed, the flow fails, and connecting again in
    // place claims them.
    const connectedAccounts = await env.CONNECT.personalAccounts(
      identity.userId
    );
    await claimConnectedTokens(env, identity.userId, connectedAccounts);
    const { connectionId } = finished;
    if (
      connectedAccounts.some(
        (account) => account.connected && account.connectionId === connectionId
      )
    ) {
      await rememberPersonalAccount(env, identity.userId, connectionId);
    }
  } catch (error) {
    return failed(errorCodeOf(error), true);
  }
  // Stored, then asked again for what was turned on since: what the
  // person must do now is give the consent again.
  if (askedAgain) {
    return failed("connection.consent_partial");
  }
  // A chat app may be waiting on it (channels/connect-own.ts).
  after?.connected(identity.userId);
  const installing = await installPageOf(env, config, finished);
  return installing === undefined
    ? returned(identity.userId, { ...finished, installed: undefined })
    : redirect(installing);
};
