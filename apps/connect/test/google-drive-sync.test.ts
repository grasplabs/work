import { syncErrors } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  connectAccount,
  heldPicks,
  mailboxAccount,
  someone,
} from "./connect.ts";
import { scopeRefusal, syncGrant } from "./google-scopes.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A missing scope requires a new grant. A service disabled by Google or
// by the organization does not. Exercise both Google error formats and
// the waits that Connect applies to the shared drives listing.

const providers = fakeProviders();
const apisHost = "www.googleapis.com";
const driveId = "drive-sales";

let answer: (() => Response) | undefined;

const internet = fakeInternet((request, url) => {
  const refused = scopeRefusal(providers, request, url);
  if (refused !== undefined) {
    return refused;
  }
  if (url.hostname !== apisHost || url.pathname !== "/drive/v3/drives") {
    return new Response(null, { status: 404 });
  }
  return (
    answer?.() ?? Response.json({ drives: [{ id: driveId, name: "Sales" }] })
  );
});

/** What reached Google. */
const sentToGoogle = () =>
  internet.sent.filter(({ host }) => host === apisHost);

const feed = "shared-drives";

/**
 * A Google account an admin connected for the company, with what the sync
 * holds (`granted`), as a consent with `options`' classes on comes back,
 * its shared drive picked.
 */
const connected = async (
  granted = syncGrant,
  options: Parameters<typeof connectAccount>[3] = {}
): Promise<string> => {
  answer = undefined;
  const admin = someone("admin");
  const connectionId = await connectAccount(
    providers,
    admin,
    { ...mailboxAccount("google"), granted },
    { ...options, provider: "google", scope: "shared" }
  );
  await exports.default.pickSyncPlaces({
    person: admin,
    connectionId,
    feed,
    from: await heldPicks(connectionId, feed),
    places: [driveId],
    audience: { kind: "everyone" },
  });
  return connectionId;
};

const list = async (connectionId: string) =>
  await exports.default.listSyncPlaces({ connectionId, feed, cursor: null });

describe("Google Drive membership listing failures", () => {
  it("asks for reconnecting when the connection's grant can't read the Drive, or its token lacks a scope, and never when Google switched the Drive off for Grasp", async () => {
    // The defaults' grant from before Read own read Drive, with no
    // `drive.readonly`: what a consent with Change own alone on is granted.
    const lacking = await connected(
      syncGrant.replace(" https://www.googleapis.com/auth/drive.readonly", ""),
      { classes: ["change-own"] }
    );
    const lacks = await list(lacking).catch((error: unknown) => error);

    // A grant that holds every right, refused because the Drive API isn't
    // switched on in the OAuth client's project: as Drive says it, and as
    // the newer APIs do, in the `ErrorInfo` alone.
    const connectionId = await connected();
    const legacy = {
      error: {
        code: 403,
        message:
          "Google Drive API has not been used in project 123 before or it is disabled.",
        errors: [{ domain: "usageLimits", reason: "accessNotConfigured" }],
        status: "PERMISSION_DENIED",
      },
    };
    const newer = {
      error: {
        code: 403,
        message: "Google Drive API has not been used in project 123.",
        status: "PERMISSION_DENIED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.Help",
            links: [{ url: "https://console.developers.google.com/" }],
          },
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "SERVICE_DISABLED",
            domain: "googleapis.com",
          },
        ],
      },
    };
    const refusedWith = async (body: unknown) => {
      answer = () => Response.json(body, { status: 403 });
      return await list(connectionId).catch((error: unknown) => error);
    };
    const switchedOff = [await refusedWith(legacy), await refusedWith(newer)];
    // Switched on again: the connection reads on, never marked for it.
    answer = undefined;
    const after = await list(connectionId);
    // A token that lacks a scope, as the newer APIs say it, in the
    // `ErrorInfo` alone: a refusal of the connection's access.
    const scoped = await refusedWith({
      error: {
        code: 403,
        status: "PERMISSION_DENIED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
            domain: "googleapis.com",
          },
        ],
      },
    });

    expect({
      lacks,
      switchedOff,
      readAfter: after.places,
      scoped,
    }).toMatchObject({
      lacks: { code: "sync.inactive" },
      switchedOff: [{ code: "sync.service_off" }, { code: "sync.service_off" }],
      readAfter: [driveId],
      scoped: {
        code: "sync.inactive",
      },
    });
  });

  it("never asks for reconnecting when the company's Workspace settings switched Drive apps off, and reads on once they're on again", async () => {
    const connectionId = await connected();
    answer = () =>
      Response.json(
        {
          error: {
            code: 403,
            message: "The domain administrators have disabled Drive apps.",
            errors: [
              {
                domain: "global",
                reason: "domainPolicy",
                message: "The domain administrators have disabled Drive apps.",
              },
            ],
          },
        },
        { status: 403 }
      );
    const blocked = await list(connectionId).catch((error: unknown) => error);
    answer = undefined;
    const after = await list(connectionId);

    expect({
      blocked,
      readAfter: after.places,
    }).toMatchObject({
      blocked: {
        code: "sync.org_blocked",
      },
      readAfter: [driveId],
    });
  });

  it("recognizes a 403 quota limit and shares a 429 pause across reads", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connectionId = await connected();
    answer = () =>
      Response.json(
        { error: { errors: [{ reason: "userRateLimitExceeded" }] } },
        { status: 403 }
      );
    await expect(list(connectionId)).rejects.toMatchObject({
      code: "sync.throttled",
      details: { retryAfterMs: 60_000 },
    });

    vi.setSystemTime(Date.now() + 60_000);
    answer = () =>
      new Response(null, { status: 429, headers: { "retry-after": "120" } });
    const limited = await list(connectionId).catch((error: unknown) => error);
    const asked = sentToGoogle().length;
    const paused = await list(connectionId).catch((error: unknown) => error);
    expect({
      limited: syncErrors.codeOf(limited),
      paused,
      askedWhilePaused: sentToGoogle().length - asked,
    }).toMatchObject({
      limited: "sync.throttled",
      paused: { code: "sync.throttled", details: { retryAfterMs: 120_000 } },
      askedWhilePaused: 0,
    });
  });
});
