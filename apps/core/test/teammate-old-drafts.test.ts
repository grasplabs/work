import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { teammateObject } from "../src/platform/durable-objects.ts";
import { clearOldDrafts, keptMs } from "../src/teammates/old-drafts.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";
import {
  answerFor,
  copyOut,
  reviewed,
  setup,
  work,
} from "./teammate-review.ts";

// Deleting is for good. The ways it can go wrong:
//
// - Something still open, waiting to be sent or taught from goes.
// - The last replies to an address go, and with them how it was written to.
// - A list names a draft that is gone, or a run cut off in between leaves one.

const idp = mockIdp();
const dayMs = 86_400_000;
/** Longer than any draft of these tests is kept. */
const later = () => new Date(Date.now() + keptMs + dayMs);

const soulAtWork = async () => {
  await answeringProvider(() => answerFor("We are on it."));
  const { api } = await signedInApi(idp, "user");
  const { teammateId, generation } = await api.teammates.create({
    ...setup,
    key: crypto.randomUUID(),
  });
  const key = { teammateId, generation };
  const soul = teammateObject(env, teammateId);
  /** A reply to `to`, written and waiting to be checked. */
  const asked = async (to: string) => {
    const { draftId } = await api.teammates.assign({
      ...key,
      ...work,
      to,
      // Each its own request: the same one again is the one before.
      task: `${work.task} ${crypto.randomUUID()}`,
      key: crypto.randomUUID(),
    });
    const draft = { ...key, draftId: draftId ?? "" };
    const { revision } = await reviewed(api.teammates, draft);
    return { draft, revision };
  };
  const finished = async (to: string) => {
    const { draft } = await asked(to);
    // The revision copying it leaves, and who copied it when.
    const { revision, copied } = await copyOut(api.teammates, draft);
    await api.teammates.finishDraft({
      ...draft,
      revision,
      seenCopy: copied?.at ?? null,
    });
    return draft.draftId;
  };
  const dismissed = async (to: string) => {
    const { draft, revision } = await asked(to);
    await api.teammates.dismissDraft({ ...draft, revision });
    return draft.draftId;
  };
  const listed = async () => {
    const { results } = await env.DB.prepare(
      "select draft_id id from teammate_drafts where teammate_id=?"
    )
      .bind(teammateId)
      .all<{ id: string }>();
    return results.map(({ id }) => id).toSorted();
  };
  /** The drafts it holds, once it has told the lists of every change. */
  const held = async () =>
    await vi.waitFor(async () => {
      const rows = await runInDurableObject(soul, (_soul, { storage }) =>
        storage.sql
          .exec<{ id: string; due: number | null }>(
            "select id,sync_due due from drafts order by id"
          )
          .toArray()
      );
      expect(rows.filter(({ due }) => due !== null)).toStrictEqual([]);
      return rows.map(({ id }) => id);
    });
  /** How many requests and threads it holds. */
  const around = async () =>
    await runInDurableObject(soul, (_soul, { storage }) =>
      storage.sql
        .exec<{ messages: number; threads: number }>(
          "select (select count(*) from messages) messages,(select count(*) from threads) threads"
        )
        .one()
    );
  return { soul, asked, finished, dismissed, listed, held, around };
};

describe("the drafts of a teammate past their year", () => {
  it("deletes what was settled over a year ago, but the last three to each address and what is open", async () => {
    const { asked, finished, dismissed, listed, held, around } =
      await soulAtWork();
    const first = await finished("anna@example.com");
    const kept = [
      await finished("anna@example.com"),
      await finished("anna@example.com"),
      await finished("anna@example.com"),
      await finished("ben@example.com"),
    ];
    const unused = await dismissed("ben@example.com");
    const { draft: open } = await asked("carl@example.com");
    const all = [first, ...kept, unused, open.draftId].toSorted();
    await expect(held()).resolves.toStrictEqual(all);

    // Within the year everything stays.
    await expect(
      clearOldDrafts(env, new Date(Date.now() + keptMs - dayMs))
    ).resolves.toBe(0);
    expect({ held: await held(), listed: await listed() }).toStrictEqual({
      held: all,
      listed: all,
    });

    await expect(clearOldDrafts(env, later())).resolves.toBe(0);
    const left = [...kept, open.draftId].toSorted();
    expect({
      held: await held(),
      listed: await listed(),
      around: await around(),
    }).toStrictEqual({
      held: left,
      listed: left,
      around: { messages: left.length, threads: left.length },
    });
  });

  it("keeps what a line of the playbook rests on, and a mail nobody knows the end of", async () => {
    const { soul, dismissed, held } = await soulAtWork();
    const [taught, behind, unknown, plain] = [
      await dismissed("anna@example.com"),
      await dismissed("ben@example.com"),
      await dismissed("carl@example.com"),
      await dismissed("dora@example.com"),
    ];
    await held();
    await runInDurableObject(soul, (_soul, { storage }) => {
      storage.sql.exec(
        "update drafts set lesson=? where id=?",
        JSON.stringify({
          rule: "Be brief.",
          replaces: null,
          from: [taught, behind],
          state: "refused",
        }),
        taught
      );
      storage.sql.exec(
        `update drafts set mail='{"state":"unknown"}' where id=?`,
        unknown
      );
    });
    await clearOldDrafts(env, later());
    const left = await held();
    expect(left).toStrictEqual([taught, behind, unknown].toSorted());
    expect(left).not.toContain(plain);
  });

  it("takes out of the lists what a run that was cut off had deleted already", async () => {
    const { soul, dismissed, held, listed } = await soulAtWork();
    const draftId = await dismissed("anna@example.com");
    await held();
    await runInDurableObject(soul, (_soul, { storage }) => {
      storage.sql.exec("delete from threads");
    });
    await expect(listed()).resolves.toStrictEqual([draftId]);
    await expect(clearOldDrafts(env, later())).resolves.toBe(0);
    await expect(listed()).resolves.toStrictEqual([]);
  });

  it("keeps a reopened draft in the lists when its projection lags, and keeps human replies separate from workflow drafts", async () => {
    const { soul, finished, held, listed } = await soulAtWork();
    const reopened = await finished("reopen@example.com");
    const human = await finished("anna@example.com");
    const wf = [
      await finished("anna@example.com"),
      await finished("anna@example.com"),
      await finished("anna@example.com"),
    ];
    await held();
    // Simulate a reopened draft whose D1 projection hasn't synced yet, and three workflow drafts.
    await runInDurableObject(soul, (_soul, { storage }) => {
      storage.sql.exec(
        "update drafts set state='review',settled_at=null,updated_at=?,sync_due=? where id=?",
        Date.now() + keptMs,
        Date.now() + keptMs,
        reopened
      );
      for (const id of wf) {
        storage.sql.exec(
          "update messages set workflow='wf-1' where id=(select message_id from drafts where id=?)",
          id
        );
      }
    });

    await expect(clearOldDrafts(env, later())).resolves.toBe(0);
    const keep = [reopened, human, ...wf].toSorted();
    await expect(listed()).resolves.toStrictEqual(keep);
  });

  it("does nothing when the clock is not past the retention window", async () => {
    const { dismissed, held } = await soulAtWork();
    const draftId = await dismissed("anna@example.com");
    await expect(clearOldDrafts(env, new Date(0))).resolves.toBe(0);
    await expect(clearOldDrafts(env, new Date(Number.NaN))).resolves.toBe(0);
    await expect(held()).resolves.toStrictEqual([draftId]);
  });
});
