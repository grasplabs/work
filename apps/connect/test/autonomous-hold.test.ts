import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import {
  agentIdSchema,
  connectionIdSchema,
  permissionIdSchema,
  runIdSchema,
} from "@grasp-os/shared/ids";
import { proposalHash, teammateIdSchema } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { admitGeneration, checkAutonomous } from "../src/autonomous.ts";

const makeClaims = async ({
  generation,
  proposalHashOverride,
  permissionId = permissionIdSchema.parse("perm_1"),
}: {
  generation: number;
  proposalHashOverride?: string;
  permissionId?: ReturnType<typeof permissionIdSchema.parse> | null;
}): Promise<{ claims: CapabilityClaims; inputHash: string }> => {
  const principalId = teammateIdSchema.parse("tm_nova_connect_test");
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
      trust: "asks_first",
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
        trust: "asks_first",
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
  };
  return { claims, inputHash };
};

describe("Connect autonomous Teammate guards", () => {
  it("enforces monotonic generation fences and rejects stale generations", async () => {
    const base = {
      principal: {
        id: teammateIdSchema.parse("tm_fence_01"),
        sponsor: "user_sponsor_1",
      },
      requester: { type: "system" as const },
      audience: { type: "company" as const },
      responsibility: "calendar_availability",
      trust: "asks_first" as const,
      proposalHash: "d".repeat(64),
    };

    await admitGeneration(env, { ...base, generation: 2 });
    // Same generation is allowed (idempotent).
    await admitGeneration(env, { ...base, generation: 2 });
    // Advancing generation succeeds.
    await admitGeneration(env, { ...base, generation: 3 });

    // Stale generation < 3 is strictly refused!
    await expect(
      admitGeneration(env, { ...base, generation: 2 })
    ).rejects.toMatchObject({
      code: connectErrors.create("connect.invalid").code,
    });
  });

  it("refuses autonomous calls lacking explicit permission or matching proposalHash", async () => {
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

    // Valid hash + explicit permission + monotonic generation succeeds.
    const valid = await makeClaims({ generation: 2 });
    await expect(
      checkAutonomous(env, valid.claims, valid.inputHash, true, true)
    ).resolves.toBeUndefined();

    // Stale generation 1 after generation 2 was admitted is rejected.
    const stale = await makeClaims({ generation: 1 });
    await expect(
      checkAutonomous(env, stale.claims, stale.inputHash, true, true)
    ).rejects.toMatchObject({ code: "connect.invalid" });
  });
});
