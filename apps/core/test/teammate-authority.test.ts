import { runIdSchema } from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import {
  teammateRuns,
  users,
  teammateMailboxes,
  teammatePrincipals,
} from "../src/db/core/schema.ts";
import { agentOffice } from "../src/durable-objects.ts";
import { simulateTeammateReply } from "../src/teammates/dev.ts";
import { requireWorkContext } from "../src/work-contexts.ts";
import { admin } from "./email-triggers.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import {
  runInstance,
  runObject,
  decisionTimePassed,
  statusOnce,
} from "./runs.ts";
import { signedInApi } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

const idp = mockIdp();

// Spoofed instructions must stop before a write. Neither another person
// nor a superseded draft may authorize delivery. The key survives replay.
const setup = async (sponsor?: { userId: string }) => {
  const { userId } = sponsor ?? (await admin());
  const principal = `tm_${crypto.randomUUID()}`;
  const address = `nova-${crypto.randomUUID()}@acme-4821.staging.graspmail.com`;
  const db = drizzle(env.DB);
  await db.insert(teammatePrincipals).values({
    id: principal,
    sponsor: userId,
    generation: 1,
    suffix: "4821",
    role: sponsor ? "sdr" : principal,
  });
  await db
    .insert(teammateMailboxes)
    .values({ address, principal, display: "Nova" });
  const office = agentOffice(env, principal);
  return { db, principal, address, office, userId };
};

describe("company mail authority", () => {
  it("presents a pending reply only to its sponsor and settles it through Home", async () => {
    const sponsor = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "admin");
    const { address, office } = await setup(sponsor);
    await simulateTeammateReply(env, address, "reply");
    const [received] = await office.list(sponsor.userId);
    if (!received) {
      throw new Error("Missing message");
    }
    await statusOnce(received.id, "waiting");
    const { teammate } = await sponsor.api.waiting.list();
    const proposal = teammate?.proposals[0];
    if (!proposal) {
      throw new Error("Missing Home approval");
    }
    const decision = {
      type: "skip",
      id: proposal.id,
      digest: proposal.digest,
    } as const;
    const otherFeed = await other.api.waiting.list();
    expect({
      display: teammate?.display,
      id: proposal.id,
      other: otherFeed.teammate,
      refused: await other.api.waiting.decideTeammate(decision),
      accepted: await sponsor.api.waiting.decideTeammate(decision),
    }).toStrictEqual({
      display: "Nova",
      id: received.id,
      other: undefined,
      refused: false,
      accepted: true,
    });
    await statusOnce(received.id, "complete");
    const settled = await sponsor.api.waiting.list();
    expect(settled.teammate).toBeUndefined();
  });

  it("rejects outside instructions and retired addresses", async () => {
    const { db, userId, address, office } = await setup();
    await expect(
      simulateTeammateReply(env, address, "hostile")
    ).resolves.toBeTruthy();
    await expect(office.list(userId)).resolves.toStrictEqual([]);
    await db
      .update(teammateMailboxes)
      .set({ retired: true })
      .where(eq(teammateMailboxes.address, address));
    await expect(
      simulateTeammateReply(env, address, "reply")
    ).resolves.toBeTruthy();
    await expect(
      db
        .insert(teammateMailboxes)
        .values({ address, principal: "tm_other", display: "Another" })
        .run()
    ).rejects.toThrow(/teammate_mailboxes/iu);
  });

  it("captures only the sponsor’s exact edited reply across replay", async () => {
    const { address, office, userId } = await setup();
    await simulateTeammateReply(env, address, "reply");
    const [received] = await office.list(userId);
    if (!received) {
      throw new Error("Missing message");
    }
    const waiting = await statusOnce(received.id, "waiting");
    await runInDurableObject(runObject(received.id), (_object, state) => {
      state.storage.sql.exec(
        "UPDATE steps SET deadline=deadline-? WHERE type='waitForEvent'",
        25 * 60 * 60 * 1000
      );
    });
    const [item] = await office.list(userId);
    if (!item) {
      throw new Error("Missing proposal");
    }
    const { id, digest } = item;

    const body = "Tuesday at 10 works for me.\n\nNova";
    const approve = { type: "approve", body, id, digest } as const;
    const other = await office.decide("other", approve);
    const decisions = await Promise.all([
      office.decide(userId, approve),
      office.decide(userId, approve),
    ]);
    expect({
      waiting,
      other,
      winners: decisions.filter(Boolean).length,
    }).toStrictEqual({ waiting: "waiting", other: false, winners: 1 });
    await expect(statusOnce(id, "complete")).resolves.toBe("complete");
    await expect(office.deliver(id, 1, 0)).resolves.toBe("sent");
    const captures = await runInDurableObject(office, (_object, state) =>
      state.storage.sql
        .exec("SELECT json_extract(delivery,'$.text') AS body FROM receipts")
        .toArray()
    );
    expect(captures).toStrictEqual([{ body }]);
    const [sent] = await office.list(userId);
    expect(sent?.digest).not.toBe(digest);
  });

  it("threads another reply and delivers after the original wait expired", async () => {
    const { address, office, userId } = await setup();
    await simulateTeammateReply(env, address, "reply");
    const [first] = await office.list(userId);
    if (!first) {
      throw new Error("Missing first message");
    }
    const { id } = first;
    await statusOnce(id, "waiting");
    const [draft] = await office.list(userId);
    if (!draft) {
      throw new Error("Missing first draft");
    }
    await office.decide(userId, {
      type: "approve",
      body: draft.body,
      id,
      digest: draft.digest,
    });
    await statusOnce(id, "complete");
    const parent = `<${id}@acme-4821.staging.graspmail.com>`;
    await expect(
      simulateTeammateReply(env, address, "reply", parent)
    ).resolves.toBeFalsy();
    const [follow] = await office.list(userId);
    if (!follow) {
      throw new Error("Missing follow-up");
    }
    await statusOnce(follow.id, "waiting");
    await decisionTimePassed(follow.id, 31 * 86_400_000);
    await expect(statusOnce(follow.id, "errored")).resolves.toBe("errored");
    const [next] = await office.list(userId);
    if (!next) {
      throw new Error("Missing draft");
    }
    await expect(
      office.decide(userId, {
        type: "approve",
        body: next.body,
        digest: next.digest,
        id: next.id,
      })
    ).resolves.toBeTruthy();
    await expect(
      statusOnce(
        `${next.id}-delivery-${next.digest.slice(0, 16)}-0`,
        "complete"
      )
    ).resolves.toBe("complete");
  });

  it.each(["pause", "revoke"] as const)(
    "fences an approved delivery racing %s",
    async (action) => {
      const { db, principal, address, office, userId } = await setup();
      await simulateTeammateReply(env, address, "reply");
      const [received] = await office.list(userId);
      if (!received) {
        throw new Error("Missing message");
      }
      const { id } = received;
      await statusOnce(id, "waiting");
      await runInstance(id).pause();
      const [item] = await office.list(userId);
      const current = await db
        .select()
        .from(teammatePrincipals)
        .where(eq(teammatePrincipals.id, principal))
        .get();
      if (!current || !item) {
        throw new Error("Missing draft");
      }
      await expect(
        office.decide(userId, {
          type: "approve",
          body: item.body,
          id,
          digest: item.digest,
        })
      ).resolves.toBeTruthy();
      const [changed, receipt] = await Promise.all([
        office.changeAuthority(current, action, userId),
        office.deliver(id, 1, 0),
      ]);
      await runInstance(id).resume();
      await statusOnce(id, "complete");
      const fence = await connectDb()
        .prepare("SELECT generation FROM autonomous_fences WHERE principal=?")
        .bind(principal)
        .first("generation");
      const captures = await runInDurableObject(office, (_object, state) =>
        state.storage.sql.exec("SELECT id FROM receipts").toArray()
      );
      expect({ changed, receipt, captures, fence }).toStrictEqual({
        changed: true,
        receipt: "skipped",
        captures: [],
        fence: 2,
      });
    }
  );

  it("refuses a running teammate after suspension or removal for erasure", async () => {
    const { db, principal, userId } = await setup();
    const runId = runIdSchema.parse(crypto.randomUUID());
    await db
      .insert(teammateRuns)
      .values({ id: runId, principal, generation: 1, status: "running" });
    const authority = authoritySchema.parse({
      mode: "autonomous",
      subject: { type: "agent", agentId: principal },
      onBehalfOf: userId,
      autonomous: {
        principal: { type: "company", id: principal, sponsor: userId },
        generation: 1,
        trust: "ask_first",
        responsibility: "reply",
        proposalHash: "a".repeat(64),
      },
    });
    const check = async () => {
      await requireWorkContext(env, authority, { type: "teammate", runId });
    };
    await expect(check()).resolves.toBeUndefined();
    await db.update(users).set({ banned: true }).where(eq(users.id, userId));
    await expect(check()).rejects.toMatchObject({
      code: "permission.context_invalid",
    });
    await db
      .update(users)
      .set({ banReason: "removed" })
      .where(eq(users.id, userId));
    await expect(check()).rejects.toMatchObject({
      code: "permission.context_invalid",
    });
  });

  it("recovers a due decision after eviction alongside an unreadable wake", async () => {
    const { address, office, userId } = await setup();
    await simulateTeammateReply(env, address, "reply");
    const [received] = await office.list(userId);
    if (!received) {
      throw new Error("Missing message");
    }
    const { id } = received;
    await statusOnce(id, "waiting");
    await runInDurableObject(office, async (_object, state) => {
      const { sql } = state.storage;
      sql.exec(
        "INSERT INTO proposals(id,status,draft,digest) VALUES('bad','pending','','')"
      );
      sql.exec("INSERT INTO mail_messages VALUES('bad','','invalid')");
      sql.exec("INSERT INTO wakeups VALUES('bad','pending',5,1)");
      sql.exec("UPDATE proposals SET status='approved' WHERE id=?", id);
      sql.exec("INSERT OR REPLACE INTO wakeups VALUES(?,'approved',0,2)", id);
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    await evictDurableObject(office);
    const unnamed = env.AGENT_OFFICES.get(
      env.AGENT_OFFICES.idFromString(office.id.toString())
    );
    // The test pool preserves a name even across eviction. Present the
    // alarm with the same opaque ID it gets on a cold wake in production.
    await runInDurableObject(unnamed, async (instance, state) => {
      const opaque = env.AGENT_OFFICES.idFromString(state.id.toString());
      Object.defineProperty(state, "id", { value: opaque, configurable: true });
      await instance.alarm();
    });
    await expect(statusOnce(id, "complete")).resolves.toBe("complete");
    const recovered = await runInDurableObject(unnamed, (_object, state) => ({
      name: state.id.name,
      receipt: state.storage.sql.exec("SELECT status FROM receipts").one(),
      remaining: state.storage.sql
        .exec("SELECT id,attempts,next_at FROM wakeups")
        .toArray(),
    }));
    expect(recovered).toStrictEqual({
      name: undefined,
      receipt: { status: "sent" },
      remaining: [{ id: "bad", attempts: 6, next_at: null }],
    });
  });

  it("quotes the incoming email to the model and keeps the response pending review", async () => {
    const provider = await fakeProvider(
      {
        text: JSON.stringify({ body: "Would Thursday work for you?" }),
        inputTokens: 20,
        outputTokens: 10,
      },
      {
        text: JSON.stringify({ skip: true, reason: "No reply needed." }),
        inputTokens: 20,
        outputTokens: 10,
      }
    );
    const { address, office, userId } = await setup();
    await simulateTeammateReply(env, address, "reply");
    const [received] = await office.list(userId);
    if (!received) {
      throw new Error("Missing message");
    }
    await statusOnce(received.id, "waiting");
    const [draft] = await office.list(userId);
    expect(draft).toMatchObject({
      body: "Would Thursday work for you?",
      status: "pending",
      contact: "femke@hofstra.test",
    });
    expect(JSON.stringify(provider.requests[0]?.body)).toContain("quotedEmail");
    if (!draft) {
      throw new Error("Missing draft");
    }
    await office.decide(userId, {
      type: "skip",
      id: draft.id,
      digest: draft.digest,
    });
    await expect(statusOnce(draft.id, "complete")).resolves.toBe("complete");
    await simulateTeammateReply(env, address, "reply");
    const [later] = await office.list(userId);
    if (!later) {
      throw new Error("Missing message");
    }
    await expect(statusOnce(later.id, "complete")).resolves.toBe("complete");
    const [skipped] = await office.list(userId);
    expect(skipped).toMatchObject({
      status: "skipped",
      body: "No reply needed.",
    });
  });

  it("keeps the chat assistant outside company authority", () => {
    expect(
      authoritySchema.safeParse({
        mode: "autonomous",
        subject: { type: "agent", agentId: chatAgentId },
        onBehalfOf: "sponsor",
        autonomous: {
          principal: { type: "company", id: chatAgentId, sponsor: "sponsor" },
          generation: 1,
          trust: "bounded",
          responsibility: "reply",
          proposalHash: "a".repeat(64),
        },
      }).success
    ).toBeFalsy();
  });
});
