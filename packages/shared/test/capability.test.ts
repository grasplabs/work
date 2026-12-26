// Buffer, to take a token apart the way an attacker would.
/// <reference types="node" />
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  capabilityClockSkewMs,
  calendarInputHash,
  capabilityTtlMs,
  signCapability,
  verifyCapability,
} from "../src/capability.ts";
import type { CapabilityScope } from "../src/capability.ts";
import { authoritySchema } from "../src/permissions.ts";
import type { Authority } from "../src/permissions.ts";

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
  classesOn: ["read-own", "change-own"],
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

const claimsSchema = z.record(z.string(), z.unknown());

/**
 * `token` with its claims changed by `change`, made again with `key` as
 * `signCapability` makes one, past the schema it signs by.
 */
const madeAgain = async (
  token: string,
  change: (claims: Record<string, unknown>) => Record<string, unknown>
): Promise<string> => {
  const [payload = ""] = token.split(".");
  const claims = claimsSchema.parse(
    JSON.parse(Buffer.from(payload, "base64url").toString())
  );
  const remade = Buffer.from(JSON.stringify(change(claims))).toString(
    "base64url"
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    ),
    new TextEncoder().encode(`grasp-os capability v1\n${remade}`)
  );
  return `${remade}.${Buffer.from(mac).toString("base64url")}`;
};

/** Claims without a list of mailboxes. */
const unlisted = ({ mailboxes: _left, ...claims }: Record<string, unknown>) =>
  claims;

/** Claims with a list of one mailbox. */
const withList = (claims: Record<string, unknown>) => ({
  ...claims,
  mailboxes: ["finance@acme.test"],
});

/** The field signing `what` for `by` was refused on, or "made". */
const signs = async (by: Authority, what: CapabilityScope) => {
  try {
    await signCapability(key, by, what, now);
    return "made";
  } catch (error) {
    return error instanceof z.ZodError
      ? error.issues.map(({ path }) => path.join(".")).join(", ")
      : String(error);
  }
};

/** What `run` gives for each of `authorities`, by its name. */
const each = async (
  authorities: Record<string, Authority>,
  run: (by: Authority) => Promise<string>
) =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(authorities).map(
        async ([name, by]) => [name, await run(by)] as const
      )
    )
  );

describe("capabilities", () => {
  it("binds a calendar read to one consent, actor, connection, range and provider page", async () => {
    const teammateId = "tm_78aa2446-832b-43c7-8fa4-bfab4ca198be";
    const actor = {
      type: "teammate",
      ownerId: "desk-owner",
      teammateId,
      generation: 2,
    } as const;
    const subject = { type: "teammate", teammateId };
    const holder = authoritySchema.parse({
      subject,
      onBehalfOf: "account-holder",
      mode: "teammate",
    });
    const call = {
      connectionId: "calendar-1",
      action: "me.calendarView.list",
      input: {
        startDateTime: "2026-03-26T00:00:00Z",
        endDateTime: "2026-04-02T00:00:00Z",
        next: "page-2",
      },
    };
    const context = {
      type: "teammate",
      actor,
      inputHash: await calendarInputHash(call),
    } as const;
    const signed: CapabilityScope = {
      ...call,
      origin: { permissionId: "consent-1", context },
      context,
      readOnly: true,
      classesOn: ["read-own"],
    };
    const token = await signCapability(key, holder, signed, now);
    const valid = await verifyCapability([key], token, call, now);
    const changed = await refusal(
      async () =>
        await verifyCapability(
          [key],
          token,
          { ...call, input: { ...call.input, next: "page-3" } },
          now
        )
    );
    const denied = await signCapability(
      key,
      holder,
      { ...signed, classesOn: [] },
      now
    );
    // A calendar given for its free and busy times never gives an event.
    const opened = {
      connectionId: call.connectionId,
      action: "calendar.calendars.primary.events.get",
      input: { eventId: "event-1" },
    };
    const openedContext = {
      ...context,
      inputHash: await calendarInputHash(opened),
    };
    const event = await signCapability(
      key,
      holder,
      {
        ...signed,
        ...opened,
        origin: { permissionId: "consent-1", context: openedContext },
        context: openedContext,
      },
      now
    );
    expect({
      lifetime: valid.exp - valid.iat,
      changed,
      event: await refusal(
        async () => await verifyCapability([key], event, opened, now)
      ),
      off: await refusal(
        async () => await verifyCapability([key], denied, call, now)
      ),
      paired: authoritySchema.safeParse({ ...holder, mode: "interactive" })
        .success,
    }).toStrictEqual({
      lifetime: 30_000,
      changed: "scope",
      event: "scope",
      off: "scope",
      paired: false,
    });
  });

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

  it("name the shared mailboxes pointed at an agent, an empty list for none, and never any for an App or workflow", async () => {
    // Connect holds an agent's mail calls to its own mailbox and these,
    // and takes every listed address as known: an agent's capability
    // without the list, or an App's or workflow's with one, is neither
    // made nor accepted, even with the real key past the schema (as a
    // core that signed past it would send).
    const workflow = authoritySchema.parse({
      subject: { type: "workflow", workflowId: "workflow-invoices" },
      onBehalfOf: "user-anna",
      mode: "workflow",
    });
    const agents = {
      agentInChat: acting("agent", "interactive"),
      agentInWorkflow: acting("agent", "workflow"),
    };
    const others = { app: authority, workflow };
    const listed = { ...scope, mailboxes: ["finance@acme.test"] };
    const remade = async (
      by: Authority,
      what: CapabilityScope,
      change: (claims: Record<string, unknown>) => Record<string, unknown>
    ) =>
      await refusal(
        async () =>
          await verifyCapability(
            [key],
            await madeAgain(await signCapability(key, by, what, now), change),
            scope,
            now
          )
      );
    expect({
      signed: {
        ...(await each(agents, async (by) => await signs(by, scope))),
        ...(await each(others, async (by) => await signs(by, listed))),
      },
      verified: {
        ...(await each(
          agents,
          async (by) => await remade(by, { ...scope, mailboxes: [] }, unlisted)
        )),
        ...(await each(
          others,
          async (by) => await remade(by, scope, withList)
        )),
      },
      // Made again unchanged, each is taken as signed.
      unchanged: {
        ...(await each(
          agents,
          async (by) =>
            await remade(by, { ...scope, mailboxes: [] }, (claims) => claims)
        )),
        ...(await each(
          others,
          async (by) => await remade(by, scope, (claims) => claims)
        )),
      },
    }).toStrictEqual({
      signed: {
        agentInChat: "mailboxes",
        agentInWorkflow: "mailboxes",
        app: "mailboxes",
        workflow: "mailboxes",
      },
      verified: {
        agentInChat: "malformed",
        agentInWorkflow: "malformed",
        app: "malformed",
        workflow: "malformed",
      },
      unchanged: {
        agentInChat: "none",
        agentInWorkflow: "none",
        app: "none",
        workflow: "none",
      },
    });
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
            await signCapability(
              key,
              by,
              {
                ...where,
                readOnly,
                ...(by.subject.type === "agent" ? { mailboxes: [] } : {}),
              },
              now
            ),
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
