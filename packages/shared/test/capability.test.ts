// Buffer, to take a token apart the way an attacker would.
/// <reference types="node" />
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  capabilityClaimsSchema,
  capabilityClockSkewMs,
  capabilityTtlMs,
  signCapability,
  verifyCapability,
} from "../src/capability.ts";
import type { CapabilityScope } from "../src/capability.ts";
import { authoritySchema } from "../src/permissions.ts";

const key = "capability-test-key-of-32-characters-or-more";
const now = Date.UTC(2026, 8, 25, 12);

const authority = authoritySchema.parse({
  subject: { type: "app", appId: "app-invoices" },
  onBehalfOf: "user-anna",
  mode: "workflow",
  appVersion: 1,
});

/** Anna's authority, acting as an agent or an App, in `mode`. */
const acting = (type: "agent" | "app", mode: "interactive" | "workflow") =>
  authoritySchema.parse({
    subject:
      type === "agent"
        ? { type, agentId: "acme" }
        : { type, appId: "app-invoices" },
    onBehalfOf: "user-anna",
    mode,
    ...(type === "app" ? { appVersion: 1 } : {}),
  });

const scope: CapabilityScope = {
  connectionId: "connection-outlook",
  resource: "finance@acme.test",
  action: "mail.send",
  idempotencyKey: "run-1/book",
  origin: {
    permissionId: "permission-outlook",
    context: { type: "app", appId: "app-invoices" },
  },
};

const refusedSchema = z.object({
  code: z.literal("capability.invalid"),
  details: z.object({ reason: z.string() }),
});

/** Why `run` was refused, or "none" if it wasn't. */
const refusal = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return "none";
  } catch (error) {
    return refusedSchema.parse(error).details.reason;
  }
};

describe("capabilities", () => {
  it("name who, for whom and how, for the one call they were made for", async () => {
    const token = await signCapability(key, authority, scope, now);
    const claims = await verifyCapability([key], token, scope, now + 1000);
    expect(claims).toMatchObject({
      aud: "connect",
      authority,
      connectionId: scope.connectionId,
      resource: scope.resource,
      action: scope.action,
      idempotencyKey: scope.idempotencyKey,
      origin: scope.origin,
    });
  });

  it("are made only with the permission and context core checks again when a held call is confirmed", async () => {
    // Without them connect couldn't hold the call for the person: nothing
    // may sign a capability that leaves them out.
    const withoutOrigin: CapabilityScope = { ...scope };
    Reflect.deleteProperty(withoutOrigin, "origin");
    await expect(
      signCapability(key, authority, withoutOrigin, now)
    ).rejects.toThrow(/origin/u);
  });

  it("are refused when made with another key", async () => {
    const forged = await signCapability(
      "an-attackers-own-key-of-32-characters-or-more",
      authority,
      scope,
      now
    );
    await expect(
      refusal(async () => await verifyCapability([key], forged, scope, now))
    ).resolves.toBe("mac");
  });

  it("are refused when any claim was changed on the way", async () => {
    const token = await signCapability(key, authority, scope, now);
    const [payload = "", mac = ""] = token.split(".");
    const claims = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
    const changes = [
      { action: "mail.delete" },
      { connectionId: "connection-other" },
      { authority: { ...authority, subject: { type: "agent", agentId: "a" } } },
      { authority: { ...authority, onBehalfOf: "user-admin" } },
      { exp: now + 3_600_000 },
    ];
    for (const change of changes) {
      const altered = Buffer.from(
        JSON.stringify({ ...claims, ...change })
      ).toString("base64url");
      // oxlint-disable-next-line no-await-in-loop -- one change at a time
      const reason = await refusal(
        async () =>
          await verifyCapability([key], `${altered}.${mac}`, scope, now)
      );
      expect(reason).toBe("mac");
    }
  });

  it("are refused when they aren't one", async () => {
    const token = await signCapability(key, authority, scope, now);
    const [payload = ""] = token.split(".");
    const notTokens = [
      undefined,
      null,
      42,
      { token },
      "",
      payload,
      `${payload}.`,
      `${token}.extra`,
      `${payload}.not base64`,
      `${payload}.${Buffer.from("x".repeat(32)).toString("base64url")}`,
    ];
    const reasons = await Promise.all(
      notTokens.map(
        async (notToken) =>
          await refusal(
            async () => await verifyCapability([key], notToken, scope, now)
          )
      )
    );
    expect(reasons).toStrictEqual([
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "malformed",
      "mac",
    ]);
  });

  it("expire, and aren't accepted before they were issued", async () => {
    const token = await signCapability(key, authority, scope, now);
    await expect(
      refusal(
        async () =>
          await verifyCapability([key], token, scope, now + capabilityTtlMs - 1)
      )
    ).resolves.toBe("none");
    await expect(
      refusal(
        async () =>
          await verifyCapability([key], token, scope, now + capabilityTtlMs)
      )
    ).resolves.toBe("expired");

    const early = await signCapability(
      key,
      authority,
      scope,
      now + capabilityClockSkewMs + 1000
    );
    await expect(
      refusal(async () => await verifyCapability([key], early, scope, now))
    ).resolves.toBe("expired");
  });

  it("expire by the end of the work they were made for, if that comes first", async () => {
    const notAfter = now + 5000;
    const token = await signCapability(
      key,
      authority,
      { ...scope, notAfter },
      now
    );
    const later = await signCapability(
      key,
      authority,
      { ...scope, notAfter: now + capabilityTtlMs * 2 },
      now
    );
    const at = async (signed: string, time: number): Promise<string> =>
      await refusal(
        async () => await verifyCapability([key], signed, scope, time)
      );
    expect({
      before: await at(token, notAfter - 1),
      at: await at(token, notAfter),
      // Its own lifetime still bounds one that ends later.
      later: await at(later, now + capabilityTtlMs),
    }).toStrictEqual({ before: "none", at: "expired", later: "expired" });
  });

  it("cover only their own connection, resource, action and idempotency key", async () => {
    const token = await signCapability(key, authority, scope, now);
    const otherCalls: CapabilityScope[] = [
      { ...scope, action: "mail.delete" },
      { ...scope, connectionId: "connection-gmail" },
      { ...scope, resource: "ceo@acme.test" },
      { ...scope, resource: undefined },
      { ...scope, idempotencyKey: "run-1/another-step" },
      { ...scope, idempotencyKey: undefined },
    ];
    const reasons = await Promise.all(
      otherCalls.map(
        async (call) =>
          await refusal(
            async () => await verifyCapability([key], token, call, now)
          )
      )
    );
    expect(reasons).toStrictEqual(otherCalls.map(() => "scope"));

    // Made for the whole connection, it still names no resource.
    const whole = await signCapability(
      key,
      authority,
      { ...scope, resource: undefined },
      now
    );
    await expect(
      refusal(async () => await verifyCapability([key], whole, scope, now))
    ).resolves.toBe("scope");
  });

  it("with no grant, are accepted only for work that may only read, or the chat's agent, whose every change waits for its person", async () => {
    const grantless: CapabilityScope = {
      ...scope,
      idempotencyKey: undefined,
      origin: { ...scope.origin, permissionId: null },
    };
    const inChat: CapabilityScope = {
      ...grantless,
      origin: {
        permissionId: null,
        context: {
          type: "chat",
          workspaceId: "workspace-anna",
          chatId: "chat-1",
        },
      },
    };
    const verified = async (
      readOnly: boolean,
      by = authority,
      where = grantless
    ) =>
      await refusal(
        async () =>
          await verifyCapability(
            [key],
            await signCapability(key, by, { ...where, readOnly }, now),
            where,
            now
          )
      );
    expect({
      reads: await verified(true),
      mayWrite: await verified(false),
      chatAgentMayWrite: await verified(
        false,
        acting("agent", "interactive"),
        inChat
      ),
      // Narrow: no App, no agent a workflow runs, and no agent outside a chat.
      appInChat: await verified(false, acting("app", "interactive"), inChat),
      agentInWorkflow: await verified(
        false,
        acting("agent", "workflow"),
        inChat
      ),
      agentOutsideChat: await verified(false, acting("agent", "interactive")),
    }).toStrictEqual({
      reads: "none",
      mayWrite: "scope",
      chatAgentMayWrite: "none",
      appInChat: "scope",
      agentInWorkflow: "scope",
      agentOutsideChat: "scope",
    });
  });

  it("are each unique", async () => {
    const tokens = await Promise.all(
      [1, 2, 3].map(
        async () => await signCapability(key, authority, scope, now)
      )
    );
    expect(new Set(tokens).size).toBe(3);
  });

  it("need a key long enough to resist guessing, on both sides", async () => {
    await expect(
      signCapability("short", authority, scope, now)
    ).rejects.toThrow("at least 32 characters");
    const token = await signCapability(key, authority, scope, now);
    await expect(verifyCapability([""], token, scope, now)).rejects.toThrow(
      "at least 32 characters"
    );
    await expect(verifyCapability([], token, scope, now)).rejects.toThrow(
      "No capability signing key"
    );
  });

  it("verify with the previous key while a rotation is under way, and not after", async () => {
    const previous = "the-previous-key-of-32-characters-or-more";
    const fromBefore = await signCapability(previous, authority, scope, now);
    const fromNow = await signCapability(key, authority, scope, now);
    const during = await Promise.all(
      [fromBefore, fromNow].map(
        async (token) =>
          await refusal(
            async () =>
              await verifyCapability([key, previous], token, scope, now)
          )
      )
    );
    const after = await refusal(
      async () => await verifyCapability([key], fromBefore, scope, now)
    );
    // A previous key set wrong doesn't stop the current one.
    const withBadPrevious = await refusal(
      async () => await verifyCapability([key, "short"], fromNow, scope, now)
    );
    expect({ during, after, withBadPrevious }).toStrictEqual({
      during: ["none", "none"],
      after: "mac",
      withBadPrevious: "none",
    });
  });
});

/**
 * `token`, its claims with `extra` among them, signed again with `key` as
 * every capability is (HMAC-SHA256 over its payload): a capability as a
 * core a release behind signs it.
 */
const resigned = async (
  token: string,
  extra: Record<string, unknown>
): Promise<string> => {
  const [payload = ""] = token.split(".");
  const claims: unknown = JSON.parse(
    Buffer.from(payload, "base64url").toString()
  );
  const altered = Buffer.from(
    JSON.stringify({
      ...z.record(z.string(), z.unknown()).parse(claims),
      ...extra,
    })
  ).toString("base64url");
  const macKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    macKey,
    new TextEncoder().encode(`grasp-os capability v1\n${altered}`)
  );
  return `${altered}.${Buffer.from(mac).toString("base64url")}`;
};

// For up to 15 minutes after a deploy, a core and a connect a release
// apart call each other. The release that retired restricted mode
// (GRA-1940) no longer signs `restricted`; the one before signs it on
// every capability and reads it as false when it is left out.
describe("capabilities across a deploy that retired restricted mode", () => {
  it("verify as a core a release behind signs them, saying restricted or not", async () => {
    const token = await signCapability(key, authority, scope, now);
    const said = await Promise.all(
      [true, false].map(async (restricted) => {
        const claims = await verifyCapability(
          [key],
          await resigned(token, { restricted }),
          scope,
          now
        );
        return claims.restricted;
      })
    );
    expect(said).toStrictEqual([true, false]);
  });

  it("are read as unrestricted by a connect a release behind, as this release signs them", async () => {
    const token = await signCapability(key, authority, scope, now);
    const [payload = ""] = token.split(".");
    // That connect's claims: `restricted` a boolean, false when left out.
    const releaseBehind = capabilityClaimsSchema.extend({
      restricted: z.boolean().default(false),
    });
    expect(
      releaseBehind.parse(
        JSON.parse(Buffer.from(payload, "base64url").toString())
      ).restricted
    ).toBeFalsy();
  });
});
