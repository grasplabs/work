import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import {
  agentIdSchema,
  connectionIdSchema,
  permissionIdSchema,
  runIdSchema,
} from "@grasp-os/shared/ids";
import { proposalHash, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { TeammateTrustMode } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  admitGeneration,
  checkAutonomous,
  fenceAutonomous,
} from "../src/autonomous.ts";

const makeClaims = async ({
  generation,
  trust = "asks_first",
  withDecision = true,
  proposalHashOverride,
  permissionId = permissionIdSchema.parse("perm_1"),
  principalId = teammateIdSchema.parse("tm_nova_connect_test"),
}: {
  generation: number;
  trust?: TeammateTrustMode;
  withDecision?: boolean;
  proposalHashOverride?: string;
  permissionId?: ReturnType<typeof permissionIdSchema.parse> | null;
  principalId?: ReturnType<typeof teammateIdSchema.parse>;
}): Promise<{ claims: CapabilityClaims; inputHash: string }> => {
  const connectionId = connectionIdSchema.parse("conn_cal_1");
  const runId = runIdSchema.parse("run_tm_1");
  const idempotencyKey = `idem_${String(generation)}`;
  const inputHash = "c".repeat(64);
  const action = "mail.messages.send";
  const computed =
    proposalHashOverride ??
    (await proposalHash({
      principal: principalId,
      sponsor: "user_sponsor_1",
      responsibility: "quote_reply",
      generation,
      trust,
      runId,
      permissionId: permissionId ?? "none",
      connectionId,
      action,
      idempotencyKey,
      inputHash,
    }));

  const nowSec = Math.floor(Date.now() / 1000);
  const claims: CapabilityClaims = {
    v: 1,
    aud: "connect",
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + 60,
    authority: {
      subject: { type: "agent", agentId: agentIdSchema.parse(principalId) },
      onBehalfOf: "user_sponsor_1",
      mode: "autonomous",
      autonomous: {
        principal: { id: principalId, sponsor: "user_sponsor_1" },
        requester: {
          type: "external_mail",
          address: "femke@hofstra.test",
          badge: "outside",
        },
        audience: {
          type: "external",
          addresses: ["femke@hofstra.test"],
          policy: "confirm_each",
        },
        responsibility: "quote_reply",
        generation,
        trust,
        proposalHash: computed,
      },
    },
    origin: {
      permissionId,
      context: { type: "teammate", runId },
    },
    connectionId,
    resource: null,
    action,
    idempotencyKey,
    readOnly: false,
    sensitive: false,
    chatApp: false,
    mailboxes: [],
    classesOn: [],
    ...(withDecision
      ? { decision: { kind: "confirm" as const, pendingActionId: "act_1" } }
      : {}),
  };
  return { claims, inputHash };
};

describe("Connect autonomous Teammate guards", () => {
  it("enforces monotonic generation fences and principal-wide revocation propagation", async () => {
    const principalId = teammateIdSchema.parse("tm_fence_01");
    const base = {
      principal: {
        id: principalId,
        sponsor: "user_sponsor_1",
      },
      requester: { type: "system" as const },
      audience: { type: "company" as const },
      responsibility: "calendar_availability",
      trust: "asks_first" as const,
      proposalHash: "d".repeat(64),
    };

    await admitGeneration(env, { ...base, generation: 2 });
    await admitGeneration(env, { ...base, generation: 2 });
    await admitGeneration(env, { ...base, generation: 3 });

    // Stale generation < 3 is strictly refused.
    await expect(
      admitGeneration(env, { ...base, generation: 2 })
    ).rejects.toMatchObject({
      code: connectErrors.create("connect.invalid").code,
    });

    // Principal-wide fence propagation immediately blocks EVERY responsibility below generation 5.
    await fenceAutonomous(env, { principal: principalId, generation: 5 });
    await expect(
      admitGeneration(env, {
        ...base,
        responsibility: "other_responsibility",
        generation: 4,
      })
    ).rejects.toMatchObject({
      code: connectErrors.create("connect.invalid").code,
    });
  });

  it("enforces asks_first human decision requirement, explicit permission, and exact proposalHash", async () => {
    // Under asks_first, a raw proposalHash WITHOUT an explicit signed human decision MUST be refused!
    const unapprovedWrite = await makeClaims({
      generation: 1,
      trust: "asks_first",
      withDecision: false,
    });
    await expect(
      checkAutonomous(
        env,
        unapprovedWrite.claims,
        unapprovedWrite.inputHash,
        true,
        true
      )
    ).rejects.toMatchObject({ code: "connect.invalid" });

    // Missing explicit permissionId is rejected (sponsor owns zero implicit access).
    const noPerm = await makeClaims({ generation: 1, permissionId: null });
    await expect(
      checkAutonomous(env, noPerm.claims, noPerm.inputHash, true, true)
    ).rejects.toMatchObject({ code: "connect.invalid" });

    // Wrong proposalHash on a side effect is rejected.
    const wrongHash = await makeClaims({
      generation: 1,
      proposalHashOverride: "f".repeat(64),
    });
    await expect(
      checkAutonomous(env, wrongHash.claims, wrongHash.inputHash, true, true)
    ).rejects.toMatchObject({ code: "connect.invalid" });

    // Valid hash + explicit decision + explicit permission + monotonic generation succeeds.
    const valid = await makeClaims({ generation: 2, withDecision: true });
    await expect(
      checkAutonomous(env, valid.claims, valid.inputHash, true, true)
    ).resolves.toBeUndefined();

    // Stale generation 1 after generation 2 was admitted is rejected.
    const stale = await makeClaims({ generation: 1, withDecision: true });
    await expect(
      checkAutonomous(env, stale.claims, stale.inputHash, true, true)
    ).rejects.toMatchObject({ code: "connect.invalid" });
  });
});
