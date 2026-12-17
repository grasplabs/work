import { runIdSchema } from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { teammatePageSchema } from "@grasp-os/shared/teammate-actions";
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
import { clientOrigin } from "./sign-in-config.ts";
import { routed, signedInApi } from "./sign-in.ts";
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
  it("reserves one domain, holds mail and requires fresh approval from the new sponsor", async () => {
    const first = await signedInApi(idp, "admin");
    const second = await signedInApi(idp, "user");
    const post = async (action: unknown, cookie = first.session) =>
      await routed("/api/teammates", {
        method: "POST",
        headers: {
          cookie,
          origin: clientOrigin,
          "content-type": "application/json",
        },
        body: JSON.stringify(action),
      });
    const read = async () => {
      const response = await post({ type: "read" });
      return teammatePageSchema.parse(await response.json());
    };
    const status = async (action: unknown, cookie = first.session) => {
      const response = await post(action, cookie);
      return response.status;
    };
    const { suffix, members } = await read();
    const colleague = members.find((member) => member.id === first.userId);
    if (!colleague) {
      throw new Error("Missing member");
    }
    const hire = {
      type: "hire",
      handle: "nova",
      display: "Nova",
      palette: "dusk",
      sponsor: second.userId,
      brief: { focus: "reply", tone: "formal" },
    };
    const attempts = [
      await status({ ...hire, sponsor: "missing" }),
      await status(hire, second.session),
      await status(hire),
    ];
    const { principal, mailbox, manager } = await read();
    if (principal === null || !mailbox) {
      throw new Error("Missing appointment");
    }
    const { address } = mailbox;
    expect({ attempts, sponsor: manager?.id, address }).toStrictEqual({
      attempts: [409, 403, 204],
      sponsor: second.userId,
      address: `nova${suffix}`,
    });
    const office = agentOffice(env, principal);
    await simulateTeammateReply(env, address, "reply");
    const [received] = await office.list(second.userId);
    if (!received) {
      throw new Error("Missing incoming mail");
    }
    await statusOnce(received.id, "waiting");
    const [pending] = await office.list(second.userId);
    if (!pending) {
      throw new Error("Missing draft");
    }
    const pause = await status({ type: "pause", principal, generation: 1 });
    const refused = await simulateTeammateReply(
      env,
      address,
      "forward",
      undefined,
      colleague.email
    );
    const [held] = await office.list(second.userId);
    if (!held) {
      throw new Error("Missing held mail");
    }
    const change = await status({
      type: "reassignSponsor",
      principal,
      generation: 2,
      sponsor: first.userId,
    });
    const former = await office.list(second.userId);
    const resume = await status({ type: "resume", principal, generation: 3 });
    expect({
      pause,
      refused,
      status: held.status,
      badge: held.badge,
      change,
      former,
      resume,
    }).toStrictEqual({
      pause: 204,
      refused: false,
      status: "held",
      badge: "verified",
      change: 204,
      former: [],
      resume: 204,
    });
    await runInDurableObject(office, async (instance) => {
      await instance.alarm();
    });
    await statusOnce(held.id, "waiting");
    const find = async () => {
      const page = await read();
      return page.items.find((item) => item.id === pending.id);
    };
    const fresh = await find();
    if (!fresh) {
      throw new Error("Missing preserved draft");
    }
    const accept = {
      type: "approve",
      body: fresh.body,
      id: fresh.id,
      digest: fresh.digest,
    } as const;
    expect({
      body: fresh.body,
      status: fresh.status,
      stale: await office.decide(first.userId, {
        ...accept,
        digest: pending.digest,
      }),
      former: await office.decide(second.userId, accept),
      current: await office.decide(first.userId, accept),
    }).toStrictEqual({
      body: pending.body,
      status: "pending",
      stale: false,
      former: false,
      current: true,
    });
    const approved = await find();
    if (!approved) {
      throw new Error("Missing decision");
    }
    await statusOnce(
      `${fresh.id}-delivery-${approved.digest.slice(0, 16)}-3`,
      "complete"
    );
    await expect(find()).resolves.toMatchObject({
      status: "sent",
      edited: false,
    });
    const revoke = await status({ type: "revoke", principal, generation: 4 });
    const retired = await status(hire);
    const rehire = await status({ ...hire, handle: "nova2" });
    const replacement = await read();
    const stale = await status({ type: "pause", principal, generation: 1 });
    const release = await status({
      type: "revoke",
      principal: replacement.principal,
      generation: 1,
    });
    expect({
      revoke,
      retired,
      rehire,
      stale,
      release,
      address: replacement.mailbox?.address,
    }).toStrictEqual({
      revoke: 204,
      retired: 409,
      rehire: 204,
      stale: 409,
      release: 204,
      address: `nova2${suffix}`,
    });
  });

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

  it("follows a colleague’s CC only for the introduced participant", async () => {
    const { userId, address, office } = await setup();
    const colleague = await signedInApi(idp, "user");
    const sender = String(colleague.person.email);
    const parent = "<sales-introduction@acme.test>";
    const copied = await simulateTeammateReply(
      env,
      address,
      "cc",
      parent,
      sender
    );
    const stranger = await simulateTeammateReply(
      env,
      address,
      "hostile",
      parent
    );
    const reply = await simulateTeammateReply(env, address, "reply", parent);
    const items = await office.list(userId);
    expect({
      copied,
      stranger,
      reply,
      people: items.map((item) => item.contact).toSorted(),
    }).toStrictEqual({
      copied: false,
      stranger: true,
      reply: false,
      people: [sender, "femke@hofstra.test"].toSorted(),
    });
    await Promise.all(
      items.map(async (item) => await statusOnce(item.id, "waiting"))
    );
    const drafts = await office.list(userId);
    await Promise.all(
      drafts.map(async (draft) => {
        await office.decide(userId, {
          type: "skip",
          id: draft.id,
          digest: draft.digest,
        });
        await statusOnce(draft.id, "complete");
      })
    );
  });

  it("keeps an authority wake scheduled beyond the usual retry budget", async () => {
    const { office, principal, userId } = await setup();
    const scheduled = await runInDurableObject(
      office,
      async (instance, state) => {
        const { sql } = state.storage;
        sql.exec("INSERT INTO wakeups VALUES(?,'authority',8,1)", principal);
        await instance.alarm();
        const retry = sql
          .exec(
            "SELECT attempts,next_at IS NOT NULL AS armed FROM wakeups WHERE phase='authority'"
          )
          .one();
        sql.exec(
          "INSERT INTO authority VALUES(?,2,'paused',?,0)",
          principal,
          userId
        );
        sql.exec("UPDATE wakeups SET next_at=1");
        await instance.alarm();
        return {
          retry,
          authority: sql.exec("SELECT generation,synced FROM authority").one(),
        };
      }
    );
    expect(scheduled).toStrictEqual({
      retry: { attempts: 9, armed: 1 },
      authority: { generation: 2, synced: 1 },
    });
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
    expect({
      sent,
      changed: sent?.digest !== digest,
      dated: (sent?.at ?? 0) > 0,
    }).toMatchObject({
      changed: true,
      dated: true,
      sent: {
        edited: true,
        trust: "asks_first",
      },
    });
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
        receipt: action === "pause" ? "pending" : "skipped",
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
        trust: "asks_first",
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
          trust: "in_limits",
          responsibility: "reply",
          proposalHash: "a".repeat(64),
        },
      }).success
    ).toBeFalsy();
  });
});
