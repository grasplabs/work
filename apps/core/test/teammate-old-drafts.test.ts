import type { Input } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { teammateObject } from "../src/platform/durable-objects.ts";
import {
  batch,
  clearOldDrafts,
  deleteDrafts,
  keptMs,
} from "../src/teammates/old-drafts.ts";
import { tallyOf } from "../src/teammates/tally.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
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
// - The request of one that is gone, asked again, is answered anew.
// - The numbers a chat may ask for miss what was deleted.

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
  const requests = new Map<string, Input<"assign">>();
  /** Asks again for what `draftId` answered, with the same key or another. */
  const again = async (draftId: string, other?: string) => {
    const request = requests.get(draftId);
    if (request === undefined) {
      throw new Error("Nobody asked for it");
    }
    return await outcome(
      api.teammates.assign({ ...request, key: other ?? request.key })
    );
  };
  /** A reply to `to`, written and waiting to be checked. */
  const asked = async (to: string) => {
    const request = {
      ...key,
      ...work,
      to,
      // Each its own request: the same one again is the one before.
      task: `${work.task} ${crypto.randomUUID()}`,
      key: crypto.randomUUID(),
    };
    const { draftId } = await api.teammates.assign(request);
    requests.set(draftId ?? "", request);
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
  return {
    teammateId,
    soul,
    again,
    asked,
    finished,
    dismissed,
    listed,
    held,
    around,
  };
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
    ).resolves.toStrictEqual({ done: 0, full: false });
    expect({ held: await held(), listed: await listed() }).toStrictEqual({
      held: all,
      listed: all,
    });

    await expect(clearOldDrafts(env, later())).resolves.toStrictEqual({
      done: 2,
      full: false,
    });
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
      deleteDrafts(storage.sql, [draftId]);
    });
    await expect(listed()).resolves.toStrictEqual([draftId]);
    await expect(clearOldDrafts(env, later())).resolves.toStrictEqual({
      done: 1,
      full: false,
    });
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

    await clearOldDrafts(env, later());
    const keep = [reopened, human, ...wf].toSorted();
    await expect(listed()).resolves.toStrictEqual(keep);
  });

  it("does nothing when the clock is not past the retention window", async () => {
    const { dismissed, held } = await soulAtWork();
    const draftId = await dismissed("anna@example.com");
    await clearOldDrafts(env, new Date(0));
    await clearOldDrafts(env, new Date(Number.NaN));
    await expect(held()).resolves.toStrictEqual([draftId]);
  });

  it("doesn't let what was erased take the place of the last replies to an address", async () => {
    const { soul, finished, held } = await soulAtWork();
    const usable = [
      await finished("anna@example.com"),
      await finished("anna@example.com"),
      await finished("anna@example.com"),
    ];
    const empty = [
      await finished("anna@example.com"),
      await finished("anna@example.com"),
      await finished("anna@example.com"),
    ];
    await held();
    await runInDurableObject(soul, (_soul, { storage }) => {
      for (const id of empty) {
        // As erasing whoever asked for it leaves it (`cleanup`).
        storage.sql.exec(
          "update messages set person_id=null,body='',files='[]' where id=(select message_id from drafts where id=?)",
          id
        );
        storage.sql.exec(
          "update drafts set body=null,proof=null,copied_by=null,copied_at=null,copied_edited=null where id=?",
          id
        );
      }
    });
    await clearOldDrafts(env, later());
    await expect(held()).resolves.toStrictEqual(usable.toSorted());
  });

  it("deletes a finished one that never said whom it goes to", async () => {
    const { soul, finished, held, listed } = await soulAtWork();
    const draftId = await finished("anna@example.com");
    await held();
    await runInDurableObject(soul, (_soul, { storage }) => {
      // As a chat's mail without an address is kept (`unaddressed`).
      storage.sql.exec(
        "update threads set contact=null,contact_hash=id,person_id=null,audience='former' where id=(select thread_id from drafts where id=?)",
        draftId
      );
    });
    await clearOldDrafts(env, later());
    expect({ held: await held(), listed: await listed() }).toStrictEqual({
      held: [],
      listed: [],
    });
  });

  it("refuses the request of one it deleted, and takes the same words as a new one", async () => {
    const { again, dismissed, held } = await soulAtWork();
    const draftId = await dismissed("anna@example.com");
    await held();
    await clearOldDrafts(env, later());
    await expect(again(draftId)).resolves.toBe("teammate.excluded");
    await expect(held()).resolves.toStrictEqual([]);
    await expect(again(draftId, crypto.randomUUID())).resolves.not.toBe(
      "teammate.excluded"
    );
    // Nor is that new one, open in the same words, what the old request made.
    await expect(held()).resolves.toHaveLength(1);
    await expect(again(draftId)).resolves.toBe("teammate.excluded");
  });

  it("deletes a batch a run until all are gone", async () => {
    const { teammateId, soul, dismissed, held, listed } = await soulAtWork();
    const draftId = await dismissed("anna@example.com");
    await held();
    const copies = Array.from({ length: 2 * batch }, (_, at) => `copy_${at}`);
    await runInDurableObject(soul, (_soul, { storage }) => {
      const copied = (table: string, changed: Record<string, string>) => {
        const names = storage.sql
          .exec<{ name: string }>(
            "select name from pragma_table_info(?)",
            table
          )
          .toArray()
          .map(({ name }) => name);
        storage.sql.exec(
          `insert into ${table}(${names.join(",")}) select ${names.map((name) => (name in changed ? `copy.value||${table}.${name}` : `${table}.${name}`)).join(",")} from ${table},json_each(?) copy where ${changed.where}`,
          JSON.stringify(copies),
          draftId
        );
      };
      copied("threads", {
        id: "",
        where: "threads.id=(select thread_id from drafts where id=?)",
      });
      copied("messages", {
        id: "",
        thread_id: "",
        request_key: "",
        where: "messages.id=(select message_id from drafts where id=?)",
      });
      copied("drafts", {
        id: "",
        thread_id: "",
        message_id: "",
        where: "drafts.id=?",
      });
    });
    await env.DB.prepare(
      "insert into teammate_drafts(teammate_id,draft_id,sync_version,state,updated_at,requested_at) select teammate_id,copy.value||draft_id,sync_version,state,updated_at,requested_at from teammate_drafts,json_each(?) copy where teammate_id=?"
    )
      .bind(JSON.stringify(copies), teammateId)
      .run();
    await expect(held()).resolves.toHaveLength(2 * batch + 1);

    const at = later();
    const runs = [
      await clearOldDrafts(env, at),
      await clearOldDrafts(env, at),
      await clearOldDrafts(env, at),
    ];
    expect(runs).toStrictEqual([
      { done: batch, full: true },
      { done: batch, full: true },
      { done: 1, full: false },
    ]);
    expect({ held: await held(), listed: await listed() }).toStrictEqual({
      held: [],
      listed: [],
    });
  });

  it("keeps all that the numbers over 365 days count", async () => {
    const { soul, dismissed, held } = await soulAtWork();
    const within = await dismissed("anna@example.com");
    const past = await dismissed("anna@example.com");
    await held();
    const counted = async () =>
      await runInDurableObject(soul, (_soul, { storage }) => ({
        year: tallyOf(storage.sql, null, 365).unused,
        more: tallyOf(storage.sql, null, 366).unused,
      }));
    await runInDurableObject(soul, (_soul, { storage }) => {
      for (const [id, at] of [
        [within, Date.now() - 365 * dayMs + 60_000],
        [past, Date.now() - 365 * dayMs - 60_000],
      ]) {
        storage.sql.exec(
          "update drafts set updated_at=?1,settled_at=?1 where id=?2",
          at,
          id
        );
      }
    });
    await env.DB.prepare("update teammate_drafts set updated_at=0").run();
    await expect(counted()).resolves.toStrictEqual({ year: 1, more: 2 });
    await clearOldDrafts(env, new Date());
    await expect(held()).resolves.toStrictEqual([within]);
    await expect(counted()).resolves.toStrictEqual({ year: 1, more: 1 });
  });
});
