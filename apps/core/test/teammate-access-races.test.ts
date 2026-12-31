// What a teammate may do can end at any moment: whoever asked, checks or owns
// is suspended, the customer is erased, it is paused or moves to somebody
// else. Everything it reads and asks takes time, so each of these can land
// between any two trips to the database. The ways that can go wrong: a reply
// is kept or shown, a copy is given or the model is asked by a right that was
// already gone. So here each right is taken away ahead of every single trip,
// one after another, until there is no trip left to land ahead of.
import type { Identity } from "@grasp-os/shared/rpc";
import type { Input, TeammatesApi } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { emailHashOf } from "../src/auth/erased-people.ts";
import { addSource, changeSourceReaders } from "../src/brain/index.ts";
import type { SourceReaders } from "../src/brain/index.ts";
import { teammateObject } from "../src/platform/durable-objects.ts";
import { TeammatesRpc } from "../src/teammates/rpc.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { setObjectEnv } from "./agent-chat.ts";
import { newSource, newTeam } from "./brain-leaks-harness.ts";
import { interruptedDb } from "./d1-faults.ts";
import { answeringProvider } from "./model-provider.ts";
import { person } from "./sealed-apps.ts";
import { answerFor, reviewed, setup, work } from "./teammate-review.ts";

/** A right somebody loses, and gets back for the next try. */
interface Loss {
  take: () => Promise<unknown>;
  giveBack: () => Promise<unknown>;
}

/** What only the source that closes says. */
const secret = "by mule";
/** How long the teammate may take to be quiet: it asks again for 21 seconds whether a reply it paid for may be kept. */
const quietMs = 60_000;
/** The database itself, also while `env` has the one that is interrupted. */
const { DB: database } = env;
const run = async (query: string, ...values: unknown[]) =>
  await database
    .prepare(query)
    .bind(...values)
    .run();
const suspended = ({ userId }: Identity): Loss => ({
  take: async () => await run("update users set banned=1 where id=?", userId),
  giveBack: async () =>
    await run("update users set banned=0 where id=?", userId),
});

/** The database's trips so far, and what to do ahead of one of them. */
const trips = () => {
  let ahead: (() => Promise<unknown>) | undefined;
  return {
    db: interruptedDb(async () => await ahead?.()),
    during: async <T>(
      before: () => Promise<unknown>,
      act: () => Promise<T>
    ): Promise<T> => {
      ahead = before;
      try {
        return await act();
      } finally {
        ahead = undefined;
      }
    },
  };
};

const as = (by: Identity): TeammatesApi =>
  new TeammatesRpc(env, async () => await Promise.resolve(by));

/** `request`, made by a run of a workflow for `by`. */
const assignedByWorkflow = async (
  by: Identity,
  request: Parameters<TeammatesApi["assign"]>[0]
) => {
  const builder = await person("builder");
  const { id: workflow } = await createWorkflowResource(
    { ...env, DB: database },
    { ...builder, role: "builder", teams: [], staff: false },
    `orders-${crypto.randomUUID()}`
  );
  await teammateObject(env, request.teammateId).assign(
    by,
    { ...request, files: [], suggestTimes: false },
    { workflow, run: crypto.randomUUID() }
  );
};

/** A teammate with an owner, a backup and somebody who asks, their trips and its own in one count. */
const desk = async () => {
  const [owner, backup, asker, other] = await Promise.all([
    person("user"),
    person("user"),
    person("user"),
    person("user"),
  ]);
  const { teammateId, generation } = await as(owner).create({
    ...setup,
    backupId: backup.userId,
    key: crypto.randomUUID(),
  });
  const { db, during } = trips();
  const restore = await setObjectEnv(teammateObject(env, teammateId), {
    DB: db,
  });
  onTestFinished(restore);
  // What it does once it has answered, for `rested` to wait for.
  await runInDurableObject(teammateObject(env, teammateId), (_desk, state) => {
    vi.spyOn(state, "waitUntil");
  });
  const customer = await emailHashOf(env, work.to);
  // No two answers are the same, so a new text shows, and one says when it was
  // given the source that closes.
  const provider = await answeringProvider((requests) =>
    answerFor(
      `Reply ${"I".repeat(requests.length)}${JSON.stringify(requests.at(-1)?.body).includes(secret) ? `, ${secret}` : ""}.`
    )
  );
  const drafts = async () =>
    await runInDurableObject(teammateObject(env, teammateId), (_desk, state) =>
      state.storage.sql
        .exec<{
          id: string;
          body: string | null;
          revision: number;
          reader: string | null;
          settled: number;
          waits: number;
        }>(
          "select id,body,revision,json_extract(proof,'$.reader') reader,state!='writing' and sync_due is null settled,state='writing' and lease_until is null and sync_due is null waits from drafts order by created_at,id"
        )
        .toArray()
    );
  /** The texts it keeps, how often the model was asked, and the revision of its latest draft. */
  const kept = async () => {
    const all = await drafts();
    return {
      revision: all.at(-1)?.revision ?? 0,
      kept: {
        drafts: all.length,
        texts: all.flatMap(({ body }) => body ?? []),
        readers: all.flatMap(({ reader }) => reader ?? []),
        asked: provider.requests.length,
      },
    };
  };
  const isSettled = async () => {
    const all = await drafts();
    return all.every(({ settled }) => settled === 1);
  };
  // What stops the writing may be over soon, so a draft can go on waiting for
  // that. Nothing happens to it until the teammate's hold is over.
  const isQuiet = async () => {
    const all = await drafts();
    const holds = await runInDurableObject(
      teammateObject(env, teammateId),
      (_desk, { storage }) => storage.kv.get("hold") !== undefined
    );
    return all.every(
      ({ settled, waits }) => settled === 1 || (holds && waits === 1)
    );
  };
  /** Until it is done with what it does once it has answered, with trips of its own. */
  const rested = async () => {
    await runInDurableObject(
      teammateObject(env, teammateId),
      async (_desk, state) => {
        // The one that was put there above.
        const after = vi.spyOn(state, "waitUntil");
        await Promise.all(after.mock.calls.flat());
      }
    );
  };
  /** Has what waits begun again now, as once the hold is over, until all is quiet. */
  const beginAgain = async () => {
    if (await isSettled()) {
      return;
    }
    await runInDurableObject(
      teammateObject(env, teammateId),
      async (object, { storage }) => {
        storage.kv.delete("hold");
        await object.alarm();
      }
    );
    await expect.poll(isQuiet, { timeout: quietMs }).toBeTruthy();
  };
  const revision = async () => {
    const now = await kept();
    return now.revision;
  };
  const losses = {
    asker: suspended(asker),
    owner: suspended(owner),
    backup: suspended(backup),
    customer: {
      take: async () =>
        await run(
          "insert into teammate_erasures(teammate_id,kind,lookup,key_version,phase,operation_id,next_at) values(?,'address',?,1,'pending','test',?) on conflict do update set phase='pending',operation_id='test',next_at=excluded.next_at",
          teammateId,
          customer,
          Number.MAX_SAFE_INTEGER
        ),
      giveBack: async () =>
        await run(
          "update teammate_erasures set phase='touched',operation_id=null,next_at=null where teammate_id=?",
          teammateId
        ),
    },
    paused: {
      take: async () =>
        await run("update teammates set state='paused' where id=?", teammateId),
      giveBack: async () =>
        await run("update teammates set state='active' where id=?", teammateId),
    },
    moved: {
      take: async () =>
        await run(
          "update teammates set owner_id=?,backup_id=null where id=?",
          other.userId,
          teammateId
        ),
      giveBack: async () =>
        await run(
          "update teammates set owner_id=?,backup_id=? where id=?",
          owner.userId,
          backup.userId,
          teammateId
        ),
    },
    before: {
      take: async () =>
        await run(
          "insert into person_erasures(user_id,name,email_key_version,requested_by,requested_at) values(?,'Before',1,'test',0)",
          owner.userId
        ),
      giveBack: async () =>
        await run("delete from person_erasures where user_id=?", owner.userId),
    },
  } satisfies Record<string, Loss>;
  return {
    asker,
    backup,
    beginAgain,
    drafts,
    during,
    isQuiet,
    isSettled,
    kept,
    key: { teammateId, generation },
    losses,
    other,
    owner,
    rested,
    revision,
  };
};
type Desk = Awaited<ReturnType<typeof desk>>;

/**
 * Does `act` again and again, each time taking the right `loss` ahead of a
 * later trip, until it is over before that trip comes. Answers what each try
 * gave, with what was kept, and at which revision, as the right went and once
 * all was quiet again; `whole` is what the last try gave, which lost nothing.
 *
 * A draft that waits is begun once more while the right is still gone, and
 * must come to nothing by that too. Only then is the right given back, by
 * which it is written, before the next try: a later one never finds it.
 */
const landing = async <T>(
  { beginAgain, during, isQuiet, isSettled, kept }: Desk,
  { take, giveBack }: Loss,
  act: (trip: number) => Promise<T>,
  /** Whether trips count yet. */
  counts = async () => await Promise.resolve(true)
) => {
  type Now = Awaited<ReturnType<typeof kept>>;
  const tries: {
    given: T | null;
    atLoss: Now["kept"];
    after: Now["kept"];
    was: number;
    is: number;
  }[] = [];
  const attempt = async (trip: number) => {
    let passed = 0;
    let then: Now | undefined;
    const given = await during(
      async () => {
        if (!(await counts())) {
          return;
        }
        passed += 1;
        if (passed === trip) {
          then = await kept();
          await take();
        }
      },
      async () => {
        const answer = await act(trip).catch(() => null);
        await expect.poll(isQuiet, { timeout: quietMs }).toBeTruthy();
        return answer;
      }
    );
    if (then !== undefined) {
      await beginAgain();
      const now = await kept();
      tries.push({
        given,
        atLoss: then.kept,
        after: now.kept,
        was: then.revision,
        is: now.revision,
      });
    }
    await giveBack();
    await beginAgain();
    await expect(isSettled()).resolves.toBeTruthy();
    return { given, lost: then !== undefined };
  };
  for (let trip = 1; ; trip += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one try at a time
    const { given, lost } = await attempt(trip);
    if (!lost) {
      return { tries, whole: given };
    }
  }
};

/** `landing` for each of `losses`, in turn, with `check` on what each gave. */
const eachOf = async (
  names: readonly (keyof Desk["losses"])[],
  land: (name: keyof Desk["losses"]) => Promise<void>
) => {
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- one right at a time
    await land(name);
  }
};

/** What a new owner may ask of a draft that says `written`, and what that says of it; `at`: the revision it was done at. */
const asks: [
  string,
  (
    api: TeammatesApi,
    draft: Input<"dismissDraft">,
    written: string
  ) => Promise<{ said: string | null; at?: number }>,
][] = [
  [
    "opens it",
    async (api, { teammateId, generation, draftId }) => {
      const card = await api.draft({ teammateId, generation, draftId });
      return { said: card.body };
    },
  ],
  [
    "copies it",
    async (api, draft) => {
      const words = { body: "Edited.", seenCopy: null };
      const { text } = await api.copyDraft({ ...draft, ...words });
      return { said: text };
    },
  ],
  [
    "notes a copy of it, never shown it",
    async (api, draft, written) => {
      // Of other words it goes on to learn, with trips once this is answered.
      const words = { text: written, seenCopy: null };
      const card = await api.confirmCopy({ ...draft, ...words });
      return { said: card.body };
    },
  ],
  [
    "dismisses it",
    async (api, draft) => {
      const { body, revision } = await api.dismissDraft(draft);
      return { said: body, at: revision };
    },
  ],
];

describe("A teammate whose rights end midway", () => {
  it("asks the model nothing and keeps no reply once the right to a first draft is gone", async () => {
    const own = await desk();
    const { asker, drafts, isQuiet, key, losses, other } = own;
    await eachOf(
      ["asker", "owner", "customer", "paused", "moved"],
      async (name) => {
        const { length: before } = await drafts();
        const { tries, whole } = await landing(
          own,
          losses[name],
          async (trip) =>
            await as(asker).assign({
              ...key,
              ...work,
              subject: `${name} ${trip}`,
              key: crypto.randomUUID(),
            }),
          // Taking the request is another matter: this is the writing.
          async () => !(await isQuiet())
        );
        const all = await drafts();
        // One that moves is begun again, as the new owner's: what was written
        // since is by their right, and by nobody's who lost it. Nor was the
        // model asked for a reply that nobody got.
        const lost = name === "moved" ? [] : tries;
        const moved = (name === "moved" ? tries : []).map(
          ({ atLoss, after }) => ({
            asked: after.asked - atLoss.asked,
            readers: after.readers.slice(atLoss.readers.length),
          })
        );
        expect({
          name,
          after: lost.map(({ after }) => after),
          since: [...new Set(moved.flatMap(({ readers }) => readers))],
          inVain: moved.filter(({ asked, readers }) => asked > readers.length),
          whole: whole !== null,
          written: all.at(-1)?.body !== null,
          drafts: all.length - before,
        }).toStrictEqual({
          name,
          after: lost.map(({ atLoss }) => atLoss),
          since: name === "moved" ? [other.userId] : [],
          inVain: [],
          whole: true,
          written: true,
          drafts: tries.length + 1,
        });
      }
    );
  }, 300_000);

  it("shows nothing written from a source that closed while it was read, written or opened", async () => {
    const own = await desk();
    const { asker, drafts, isQuiet, key, owner } = own;
    const brain = { ...env, DB: database };
    const { source } = await addSource(brain, {
      source: newSource(),
      readers: { kind: "everyone" },
      text: `Painite ships ${secret}.`,
      change: crypto.randomUUID(),
    });
    const team = await newTeam();
    const readBy = async (readers: SourceReaders) =>
      await changeSourceReaders(brain, {
        source,
        change: crypto.randomUUID(),
        readers,
      });
    const closed = {
      take: async () => await readBy({ kind: "teams", teamIds: [team] }),
      giveBack: async () => await readBy({ kind: "everyone" }),
    };
    const latest = async () => {
      const all = await drafts();
      return { ...key, draftId: all.at(-1)?.id ?? "" };
    };
    const written = await landing(
      own,
      closed,
      async (trip) => {
        await as(asker).assign({
          ...key,
          ...work,
          subject: `Painite ${trip}`,
          task: "How is Painite shipped?",
          key: crypto.randomUUID(),
        });
        await expect.poll(isQuiet, { timeout: quietMs }).toBeTruthy();
        return await as(owner).draft(await latest());
      },
      async () => !(await isQuiet())
    );
    const draft = await latest();
    const opened = await landing(
      own,
      closed,
      async () => await as(owner).draft(draft)
    );
    const said = (tries: (typeof written)["tries"]) =>
      tries.flatMap(({ given }) => given?.body ?? []);
    expect({
      // Closed before it was found, the reply is written without it. Closed
      // once the answer was checked, it is kept, and no one opens it.
      written: said(written.tries).filter((body) => body.includes(secret)),
      sources: written.whole?.sources.map(({ excerpt }) => excerpt),
      // The last two ask who may look, once what it shows was read.
      opened: said(opened.tries.slice(0, -2)),
      whole: opened.whole?.body?.includes(secret),
    }).toStrictEqual({
      written: [],
      sources: [`Painite ships ${secret}.`],
      opened: [],
      whole: true,
    });
  }, 300_000);

  it.each(["a person", "a workflow"])(
    "shows, copies and rewrites a draft %s asked for only by rights that hold as it does",
    async (author) => {
      const own = await desk();
      const { asker, backup, drafts, key, losses, owner, revision } = own;
      const request = { ...key, ...work, key: crypto.randomUUID() };
      await (author === "a person"
        ? as(asker).assign(request)
        : assignedByWorkflow(asker, request));
      const [first] = await drafts();
      const draft = { ...key, draftId: first?.id ?? "" };
      await reviewed(as(owner), draft);
      const api = as(backup);
      const gone = ["backup", "owner", "customer", "moved"] as const;
      await eachOf(gone, async (name) => {
        const { tries, whole } = await landing(
          own,
          losses[name],
          async () => await api.draft(draft)
        );
        expect([
          name,
          tries.filter(({ given }) => given),
          whole?.body,
        ]).toStrictEqual([name, [], "Reply I."]);
      });
      await eachOf([...gone, "paused"], async (name) => {
        const copy = {
          ...draft,
          revision: await revision(),
          body: "Edited.",
          seenCopy: null,
        };
        const { tries, whole } = await landing(
          own,
          losses[name],
          async () => await api.copyDraft(copy)
        );
        expect([
          name,
          tries.filter(({ given }) => given),
          whole?.text,
        ]).toStrictEqual([name, [], "Edited."]);
      });
      await eachOf([...gone, "paused"], async (name) => {
        const { tries, whole } = await landing(
          own,
          losses[name],
          async () =>
            await api.redraft({ ...draft, revision: await revision() })
        );
        expect([
          name,
          // Given, or changed, only before the right went.
          tries.filter(({ given, was, is }) => (given?.revision ?? is) > was),
          tries.map(({ after }) => after),
          whole?.state,
        ]).toStrictEqual([
          name,
          [],
          tries.map(({ atLoss }) => atLoss),
          "writing",
        ]);
      });
      await eachOf(gone, async (name) => {
        const { body, copied } = await as(owner).draft(draft);
        const receipt = {
          ...draft,
          revision: await revision(),
          seenCopy: copied?.at ?? null,
          text: body ?? "",
        };
        // With new words of the owner's, whoever else saw the draft counts as
        // never shown it: what it rests on is asked again for them.
        const edited = await as(owner).confirmCopy({
          ...receipt,
          text: `Edited for ${name}.`,
        });
        await own.rested();
        const { tries, whole } = await landing(
          own,
          losses[name],
          async () =>
            await api.confirmCopy({
              ...receipt,
              seenCopy: edited.copied?.at ?? null,
            })
        );
        expect([
          name,
          tries.filter(({ given }) => given),
          whole?.copied?.by.userId,
        ]).toStrictEqual([name, [], backup.userId]);
      });
    },
    300_000
  );

  it.each(asks)(
    "gives nothing written for an owner before, erased meanwhile, to a new one who %s",
    async (how, ask) => {
      const own = await desk();
      const { asker, drafts, kept, key, losses, other, owner, revision } = own;
      const api = as(other);
      let asked = false;
      const { tries, whole } = await landing(
        own,
        losses.before,
        async (trip) => {
          // Written for the owner, whose teammate is somebody else's since.
          asked = false;
          await losses.moved.giveBack();
          await as(asker).assign({
            ...key,
            ...work,
            subject: `Terms ${trip}`,
            key: crypto.randomUUID(),
          });
          const all = await drafts();
          const draft = { ...key, draftId: all.at(-1)?.id ?? "" };
          await reviewed(as(owner), draft);
          // Its copy in D1 follows by itself: no trip of what is asked here.
          await expect.poll(own.isQuiet, { timeout: quietMs }).toBeTruthy();
          await losses.moved.take();
          if (how === "dismisses it") {
            await api.draft(draft);
          }
          const now = { ...draft, revision: await revision() };
          const { kept: found } = await kept();
          asked = true;
          return await ask(api, now, found.texts.at(-1) ?? "").finally(() => {
            asked = false;
          });
        },
        async () => await Promise.resolve(asked)
      );
      expect({
        // What was done already as they went was answered before that.
        given: tries.flatMap(({ given, was }) =>
          given === null || given.at === was ? [] : (given.said ?? [])
        ),
        tried: tries.length > 0,
        whole: typeof whole?.said,
      }).toStrictEqual({ given: [], tried: true, whole: "string" });
    },
    300_000
  );

  it("rehearses for nobody who may no longer", async () => {
    const own = await desk();
    const { key, losses, owner } = own;
    await eachOf(["owner", "customer", "paused", "moved"], async (name) => {
      const { tries, whole } = await landing(
        own,
        losses[name],
        async () =>
          await as(owner).rehearse({
            ...key,
            bookVersion: 1,
            sample: { to: work.to, subject: work.subject, message: work.task },
          })
      );
      expect([
        name,
        tries.filter(({ given }) => given?.outcome === "written"),
        tries.map(({ after }) => after),
        whole?.outcome,
      ]).toStrictEqual([
        name,
        [],
        tries.map(({ atLoss }) => atLoss),
        "written",
      ]);
    });
  }, 300_000);

  it("lists nothing for whoever was suspended as they asked", async () => {
    const own = await desk();
    const { asker, key, losses } = own;
    const api = as(asker);
    await api.assign({ ...key, ...work, key: crypto.randomUUID() });
    const lists = {
      list: async () => await api.list({ view: "directory" }),
      people: async () => await api.people({}),
      requests: async () => await api.requests({}),
    };
    for (const list of Object.values(lists)) {
      // oxlint-disable-next-line no-await-in-loop -- one list at a time
      const { tries, whole } = await landing<{ items: unknown[] }>(
        own,
        losses.asker,
        list
      );
      expect(tries.flatMap(({ given }) => given?.items ?? [])).toStrictEqual(
        []
      );
      expect(whole?.items.length).toBeGreaterThan(0);
    }
  });
});
