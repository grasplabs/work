import { agentIdSchema } from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { proposalHash } from "@grasp-os/shared/teammate-actions";
import type { TrustLevel } from "@grasp-os/shared/teammates";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { hashCall, idempotencyStore } from "../src/idempotency.ts";
import { fakeApps } from "./app-provider.ts";
import {
  addConnection,
  choose,
  classesNow,
  outcome,
  someone,
  signedAs,
} from "./connect.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

fakeProviders();
const apps = fakeApps();
fakeInternet(() => json({ items: [{ id: "one", title: "First" }] }));

// No provider credential or external server exists. A dispatch would fail.
const setup = async (personal = false) => {
  const sponsor = "user-anna";
  const connectionId = await addConnection({
    provider: "microsoft",
    serverKind: "native",
    server: "microsoft-365",
    accountName: "anna@acme.test",
    ...(personal ? { scope: "personal", ownerUserId: sponsor } : {}),
  });
  const action = "users.sendMail";
  await choose(connectionId, action, "write");
  const input = {
    mailbox: "anna@acme.test",
    message: { subject: "Hello", body: { content: "Draft" } },
  };
  const idempotencyKey = crypto.randomUUID();
  const call = { connectionId, action, idempotencyKey, input };
  const runId = "run-1";
  const permissionId = "permission-mail";
  const make = async (trust: TrustLevel, generation = 1, approved = false) => {
    const principal = `tm_${connectionId}`;
    const responsibility = "reply";
    const digest = await proposalHash({
      principal,
      sponsor,
      responsibility,
      generation,
      trust,
      runId,
      permissionId,
      connectionId,
      action,
      idempotencyKey,
      inputHash: await hashCall(null, input),
    });
    const authority = authoritySchema.parse({
      subject: { type: "agent", agentId: principal },
      onBehalfOf: sponsor,
      mode: "autonomous",
      autonomous: {
        principal: { type: "company", id: principal, sponsor },
        responsibility,
        generation,
        trust,
        proposalHash: digest,
        ...(approved ? { approvedHash: digest } : {}),
      },
    });
    const capability = await signedAs(authority, {
      ...call,
      origin: { permissionId, context: { type: "teammate", runId } },
      classesOn: classesNow.classes,
    });
    return { ...call, capability };
  };
  return make;
};

describe("company connector authority", () => {
  it.each(["shadow", "asks_first", "tells_you", "in_limits"] as const)(
    "permits a scoped read in %s",
    async (trust) => {
      const person = someone("admin");
      const account = apps.account("sample-key", person.email);
      const { connectionId } = await exports.default.connectWithKey({
        classes: classesNow.classes,
        person,
        provider: "sample-key",
        scope: "shared",
        key: apps.keyFor(account),
      });
      const action = "boards.items.list";
      await choose(connectionId, action, "read");
      const input = { board: "east" };
      const idempotencyKey = crypto.randomUUID();
      const principal = `tm_${connectionId}`;
      const sponsor = person.userId;
      const runId = "run-1";
      const permissionId = "permission-board";
      const responsibility = "reply";
      const generation = 1;
      const digest = await proposalHash({
        principal,
        sponsor,
        responsibility,
        generation,
        trust,
        runId,
        permissionId,
        connectionId,
        action,
        idempotencyKey,
        inputHash: await hashCall(input.board, input),
      });
      const authority = authoritySchema.parse({
        subject: { type: "agent", agentId: principal },
        onBehalfOf: sponsor,
        mode: "autonomous",
        autonomous: {
          principal: { type: "company", id: principal, sponsor },
          responsibility,
          generation,
          trust,
          proposalHash: digest,
        },
      });
      const call = {
        connectionId,
        action,
        idempotencyKey,
        input,
        resource: input.board,
      };
      const capability = await signedAs(authority, {
        ...call,
        origin: { permissionId, context: { type: "teammate", runId } },
        classesOn: classesNow.classes,
      });
      const result = await exports.default.call({ ...call, capability });
      expect(JSON.parse(result.output)).toMatchObject({
        items: [{ id: "one" }],
      });
    }
  );

  it.each(["shadow", "asks_first", "tells_you", "in_limits"] as const)(
    "checks %s without sending and binds its digest to the input",
    async (trust) => {
      const make = await setup();
      const call = await make(trust, 2);
      const result = await exports.default.call(call);
      expect(JSON.parse(result.output)).toMatchObject({
        state: trust === "shadow" ? "shadow" : "held",
      });
      await expect(
        outcome(
          exports.default.call({
            ...call,
            input: { ...call.input, message: { subject: "Changed" } },
          })
        )
      ).resolves.toBe("connect.invalid");
      await expect(
        exports.default.call(await make(trust))
      ).resolves.toMatchObject({ provenance: [] });
      await exports.default.fenceTeammate({
        principal: `tm_${call.connectionId}`,
        generation: 3,
      });
      await expect(outcome(exports.default.call(call))).resolves.toBe(
        "connect.invalid"
      );
    }
  );

  it.each(["asks_first"] as const)(
    "leaves an uncertain %s write spent on replay",
    async (trust) => {
      const make = await setup();
      const { connectionId, action, input, idempotencyKey } = await make(trust);
      const store = idempotencyStore(
        env.DB,
        {
          subject: {
            type: "agent",
            agentId: agentIdSchema.parse(`tm_${connectionId}`),
          },
          onBehalfOf: "user-anna",
          connectionId,
          action,
          idempotencyKey,
          resource: null,
        },
        await hashCall(null, input)
      );
      await store.claim();
      await expect(store.spend()).resolves.toBeTruthy();
      await expect(
        outcome(exports.default.call(await make(trust, 1, true)))
      ).resolves.toBe("connect.outcome_unknown");
    }
  );

  it("rejects a sponsor's personal connection", async () => {
    const make = await setup(true);
    await expect(
      outcome(exports.default.call(await make("in_limits")))
    ).resolves.toBe("connect.connection_not_found");
  });
});
