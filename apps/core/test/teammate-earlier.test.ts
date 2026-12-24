import type { Card } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { addSource, eraseSource } from "../src/brain/index.ts";
import { teammateObject } from "../src/durable-objects.ts";
import { encodeBrainPin } from "../src/history-access.ts";
import { cleanupTeammates } from "../src/teammate-cleanup.ts";
import { pausedReply } from "./agent-chat.ts";
import { newSource } from "./brain-leaks-harness.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { answerFor, reviewed, setup, work } from "./teammate-review.ts";

// A teammate reads back what it told a person before. It could go wrong by
// giving one person what another was told, what never went out, or its own
// first words where a colleague sent others; and by keeping, in a later
// reply, what was erased or taken back.
const idp = mockIdp();
type Someone = Awaited<ReturnType<typeof signedInApi>>;
type Draft = Pick<Card, "draftId" | "generation" | "revision" | "teammateId">;
const jane = "jane@painite.example";

/** A teammate of `owner`'s, and what is asked of it by who may. */
const teammateOf = async ({ api }: Someone, backup?: Someone) => {
  const { teammateId } = await api.teammates.create({
    ...setup,
    ...(backup && { backupId: backup.userId }),
    key: crypto.randomUUID(),
  });
  const assign = async (task: string, to = jane, by = api) => {
    const { generation } = await api.teammates.get({ teammateId });
    const key = { teammateId, generation };
    const { draftId } = await by.teammates.assign({
      ...key,
      ...work,
      to,
      task,
      key: crypto.randomUUID(),
    });
    // Who only asks isn't told which draft it became.
    const { items } = await api.teammates.threads(key);
    return { ...key, draftId: draftId ?? items[0]?.draftId ?? "" };
  };
  return {
    teammateId,
    assign,
    ask: async (task: string, to = jane, by = api) =>
      await reviewed(api.teammates, await assign(task, to, by)),
  };
};

/** Copies the reply `by` has before them, as `text` where they changed it, and calls it done. */
const goesOut = async (
  { api }: Someone,
  { teammateId, generation, draftId, revision, ...card }: Card,
  text = card.body ?? ""
) => {
  const draft = { teammateId, generation, draftId, revision };
  await api.teammates.copyDraft({ ...draft, seenCopy: null, body: text });
  const { copied } = await api.teammates.confirmCopy({
    ...draft,
    seenCopy: null,
    text,
  });
  return await api.teammates.finishDraft({
    ...draft,
    seenCopy: copied?.at ?? null,
  });
};
/** Has the company part with `someone`, and erases them. */
const erased = async (admin: Someone, { userId, person }: Someone) => {
  await admin.api.members.remove(userId);
  await admin.api.members.erase(userId, String(person.name));
  await cleanupTeammates(env, new Date());
};
const keyOf = ({ teammateId, generation, draftId }: Draft) => ({
  teammateId,
  generation,
  draftId,
});

const requestSchema = z.object({
  messages: z.tuple([
    z.object({ content: z.tuple([z.object({ text: z.string() })]) }),
  ]),
});
const dataSchema = z.object({
  data: z.object({
    earlier: z
      .array(
        z.object({
          index: z.int(),
          sent: z.string(),
          subject: z.string(),
          text: z.string(),
        })
      )
      .optional(),
  }),
});
/** The earlier replies each request gave the model. */
const earlierGiven = ({ requests }: Awaited<ReturnType<typeof fakeProvider>>) =>
  requests.map(({ body }) => {
    const [{ content }] = requestSchema.parse(body).messages;
    return dataSchema.parse(JSON.parse(content[0].text)).data.earlier;
  });
const textsGiven = (provider: Awaited<ReturnType<typeof fakeProvider>>) =>
  earlierGiven(provider).map((given) => given?.map(({ text }) => text) ?? []);

describe("what a person was told before", () => {
  it("is in the next reply to them as it went out, with its day, and in nobody else's", async () => {
    const [owner, colleague] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "user"),
    ];
    const { ask, teammateId } = await teammateOf(owner);
    const provider = await fakeProvider(
      answerFor("Storage is free for one month."),
      answerFor("Never sent."),
      answerFor("Copied, then thrown away."),
      answerFor("For a workflow."),
      answerFor("Your crate leaves on Friday."),
      answerFor("Not checked yet."),
      answerFor("Free for two months, as promised.", "en", { cited: [1] }),
      answerFor("I can't tell you that.")
    );
    const first = await ask("Do I pay for storage?");
    // What a colleague changed is what the customer was told.
    await goesOut(owner, first, "Storage is free for two months.");
    const unsent = await ask("Another thing.");
    await owner.api.teammates.dismissDraft({
      ...keyOf(unsent),
      revision: unsent.revision,
    });
    const thrown = await goesOut(owner, await ask("And this?"));
    const back = await owner.api.teammates.undoDraft({
      ...keyOf(thrown),
      revision: thrown.revision,
    });
    await owner.api.teammates.dismissDraft({
      ...keyOf(back),
      revision: back.revision,
    });
    const automatic = await goesOut(owner, await ask("From a workflow."));
    await runInDurableObject(
      teammateObject(env, teammateId),
      (_instance, { storage }) => {
        storage.sql.exec(
          "update messages set workflow='another',run='its' where id=(select message_id from drafts where id=?)",
          automatic.draftId
        );
      }
    );
    const from = new Date();
    await goesOut(owner, await ask("When does my crate leave?"));
    const until = new Date();
    await ask("Is this checked?");
    const next = await ask("What did you promise me?", jane, colleague.api);
    await ask(`What did you promise ${jane}?`, "tom@painite.example");
    const day = new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      dateStyle: "full",
    });
    const given = earlierGiven(provider);

    expect(
      given.map((replies) => replies?.map(({ text }) => text))
    ).toStrictEqual([
      undefined,
      ["Storage is free for two months."],
      ["Storage is free for two months."],
      ["Storage is free for two months."],
      ["Storage is free for two months."],
      ["Storage is free for two months.", "Your crate leaves on Friday."],
      ["Storage is free for two months.", "Your crate leaves on Friday."],
      undefined,
    ]);
    expect(given[6]?.[1]).toMatchObject({ index: 2, subject: work.subject });
    expect([day.format(from), day.format(until)]).toContain(
      given[6]?.[1]?.sent
    );
    // Whoever checks it sees which reply it goes by.
    expect(
      next.sources.map(({ kind, excerpt, cited }) => [kind, excerpt, cited])
    ).toStrictEqual([
      ["reply", `${work.subject}\n\nStorage is free for two months.`, true],
      ["reply", `${work.subject}\n\nYour crate leaves on Friday.`, false],
    ]);
    expect(next.reasons).toStrictEqual(["outside"]);
  });

  it("is never the teammate's own words where nobody knows any more what went out", async () => {
    const [owner, backup, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    const { ask, teammateId } = await teammateOf(owner, backup);
    const provider = await fakeProvider(
      answerFor("We never refund."),
      answerFor("You get it back, as we said."),
      answerFor("What was it about?")
    );
    const changed = await ask("Can I have my money back?");
    await goesOut(backup, changed, "You get everything back.");
    const next = await ask("So when do I get it?");
    const before = next.body;
    await erased(admin, backup);
    await ask("Hello?");
    // The teammate goes on without its backup.
    const { generation } = await owner.api.teammates.get({ teammateId });
    const after = await owner.api.teammates.draft({
      ...keyOf(next),
      generation,
    });

    expect({ given: textsGiven(provider), before, after }).toMatchObject({
      given: [[], ["You get everything back."], []],
      before: "You get it back, as we said.",
      // It was written from the words of someone who is gone now.
      after: { body: null, sources: [] },
    });
  });

  it("goes from every reply it reached once whoever asked is erased, also from one still being written", async () => {
    const [owner, colleague, admin] = [
      await signedInApi(idp, "user"),
      await signedInApi(idp, "user"),
      await signedInApi(idp, "admin"),
    ];
    const { ask, assign } = await teammateOf(owner);
    // Too long to leave room, so that the third reply is given the second alone.
    const long = `As we said, it is teal. ${"More on it. ".repeat(250)}`.trim();
    const paused = pausedReply(answerFor("Teal, still."), 3);
    const provider = await fakeProvider(
      answerFor("Your order is teal."),
      answerFor(long),
      answerFor("Teal."),
      paused.reply,
      answerFor("Which order?")
    );
    const first = await ask("What colour?", jane, colleague.api);
    await goesOut(owner, first);
    const second = await goesOut(owner, await ask("Are you sure?"));
    const third = await ask("Really?");
    const writing = await assign("And now?");
    await paused.reached;
    await erased(admin, colleague);
    paused.release();
    const last = await reviewed(owner.api.teammates, writing);
    const kept = await Promise.all(
      [first, second, third].map(
        async (draft) => await owner.api.teammates.draft(keyOf(draft))
      )
    );
    const texts = textsGiven(provider);

    expect(texts.map((given) => given.length)).toStrictEqual([0, 1, 1, 1, 0]);
    expect(texts[2]?.[0]).toMatch(/^As we said, it is teal\..*…$/u);
    expect({
      kept: kept.map(({ body }) => body),
      last: last.body,
    }).toStrictEqual({ kept: [null, null, null], last: "Which order?" });
  });

  it("stands while what it was written from changes, and is gone once that is erased", async () => {
    const owner = await signedInApi(idp, "user");
    const { ask } = await teammateOf(owner);
    const source = newSource();
    const readers = { kind: "everyone" } as const;
    const tell = async (text: string) =>
      await addSource(env, {
        source,
        readers,
        text,
        change: crypto.randomUUID(),
      });
    await tell("Poudretteite ships by canoe.");
    const provider = await fakeProvider(
      answerFor("It ships by canoe.", "en", { cited: [1] }),
      answerFor("By canoe, as I said."),
      answerFor("How may I help?")
    );
    await goesOut(owner, await ask("How does Poudretteite ship?"));
    await tell("Poudretteite ships by kayak.");
    const next = await ask("Say that again, please.");
    const read = async () => await owner.api.teammates.draft(keyOf(next));
    const changed = await read();
    await eraseSource(env, { source, readers, reason: "deleted" });
    const gone = await read();
    await ask("Hello?");

    expect({
      given: textsGiven(provider),
      changed: [changed.body, changed.reasons],
      gone: [gone.body, gone.sources, gone.reasons],
    }).toStrictEqual({
      given: [[], ["It ships by canoe."], []],
      changed: ["By canoe, as I said.", ["missing", "outside"]],
      gone: [null, [], ["erased", "outside"]],
    });
  });

  it("has a reply that went by it look changed once it is taken back and written again", async () => {
    const owner = await signedInApi(idp, "user");
    const { ask } = await teammateOf(owner);
    const { teammates } = owner.api;
    const provider = await fakeProvider(
      answerFor("It costs nothing."),
      answerFor("Nothing, as I said."),
      answerFor("It is ten a month."),
      answerFor("Ten a month, as I said.")
    );
    const told = await goesOut(owner, await ask("What does it cost?"));
    const next = await ask("What was it again?");
    const undone = await teammates.undoDraft({
      ...keyOf(told),
      revision: told.revision,
    });
    // Taken back, it was still said.
    const stands = await teammates.draft(keyOf(next));
    await teammates.redraft({
      ...keyOf(told),
      revision: undone.revision,
      instruction: "It is ten a month.",
    });
    await goesOut(owner, await reviewed(teammates, keyOf(told)));
    const { revision } = next;
    const stale = await teammates.draft(keyOf(next));
    const copying = await outcome(
      teammates.copyDraft({
        ...keyOf(next),
        revision,
        seenCopy: null,
        body: "Nothing, as I said.",
      })
    );
    await teammates.redraft({ ...keyOf(next), revision });
    const again = await reviewed(teammates, keyOf(next));

    expect({
      stands: stands.reasons,
      stale: [stale.reasons, stale.sources, stale.actions],
      copying,
      again: [again.body, again.reasons],
      given: textsGiven(provider),
    }).toStrictEqual({
      stands: ["missing", "outside"],
      stale: [
        ["changed", "missing", "outside"],
        [],
        ["dismissDraft", "redraft"],
      ],
      copying: "teammate.conflict",
      again: ["Ten a month, as I said.", ["missing", "outside"]],
      given: [[], ["It costs nothing."], [], ["It is ten a month."]],
    });
  });

  it("is as many whole replies as fit, the latest first in line, and a chat can read what went by them", async () => {
    const owner = await signedInApi(idp, "user");
    const { ask } = await teammateOf(owner);
    const replies = Array.from({ length: 5 }, (_, i) =>
      `Reply ${i}. ${"Some words more. ".repeat(50)}`.trim()
    );
    const provider = await fakeProvider(
      ...replies.map((body) => answerFor(body)),
      answerFor("Last.")
    );
    const askers = await Promise.all(
      replies.map(async () => await signedInApi(idp, "user"))
    );
    for (const [i, { api }] of askers.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as they went out
      await goesOut(owner, await ask(`Question ${i}?`, jane, api));
    }
    const { teammateId, draftId, generation } = await ask("And?");
    const { about } = await teammateObject(env, teammateId).draftForChat(
      owner.userId,
      { teammateId, draftId, generation }
    );
    const pin = encodeBrainPin({
      kind: "draft",
      teammateId,
      draftId,
      ...about,
    });

    expect(textsGiven(provider).at(-1)).toStrictEqual(replies.slice(3));
    // Each reply was given the ones before it, so all who asked are in it.
    expect(
      [owner, ...askers].filter(({ userId }) => !pin.includes(userId))
    ).toStrictEqual([]);
  });
});
