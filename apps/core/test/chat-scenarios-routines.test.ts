import { routinesOnMax } from "@grasp-os/shared/routines";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Key as TeammateKey } from "@grasp-os/shared/teammates";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { chatRequestKeys, routines } from "../src/db/workspace/schema.ts";
import { workspace } from "../src/durable-objects.ts";
import {
  codeStep,
  model,
  says,
  setObjectEnv,
  steeredObjects,
} from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { heldCallsOf } from "./chat-follow.ts";
import {
  answered,
  heldMail,
  member,
  openTab,
  restartChat,
  sendMailCode,
  sentText,
  settled,
  suspend,
} from "./chat-scenarios.ts";
import type { Person } from "./chat-scenarios.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider, setAiSource } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { liveNotes, noteTitles, writesNote } from "./notes-app.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { setup } from "./teammate-review.ts";

// A person's routines (src/routines.ts, whose threats these hold), from
// the page's call to what the model is sent and what their Home says. The
// clock is the test's: each due time is asked for as the alarm would.

const idp = mockIdp();
guardNetwork();

const slow = { timeout: 60_000 };
const day = 24 * 60 * 60 * 1000;
const minute = 60 * 1000;

const said = {
  name: "Morning inbox",
  task: "Sum up what came in overnight.",
  days: "daily",
  time: "08:00",
  timeZone: "Europe/Amsterdam",
} as const;

/** `person`'s own object, as its alarm asks at `now`. */
const own = (person: Person) =>
  workspace(env, personalWorkspaceId(person.userId));

/** What `person`'s Home says of their routines. */
const homeOf = async (person: Person) => {
  const { items } = await person.api.waiting.list();
  return items.flatMap((item) =>
    item.kind === "routine"
      ? [
          {
            id: item.id,
            name: item.routine.name,
            soul: item.teammate?.name ?? null,
            ...item.routine.outcome,
          },
        ]
      : []
  );
};

/** A Soul of `owner`'s, which `person` has a routine with. */
const routineOf = async (person: Person, owner = person) => {
  const { teammateId, generation } = await owner.api.teammates.create({
    ...setup,
    name: "Finn",
    key: crypto.randomUUID(),
  });
  const id = crypto.randomUUID();
  const { routines: mine } = person.api.teammates;
  await mine.save({ ...said, id, teammateId });
  return {
    id,
    teammateId,
    key: { teammateId, generation },
    list: async () => await mine.list({ teammateId }),
    chats: async () =>
      await person.api.chats.listForSubject({
        kind: "teammate",
        id: teammateId,
      }),
  };
};

/** The tools a request to the model offers it. */
const offered = (request: { body: unknown } | undefined): string[] =>
  z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(request?.body)
    .tools.map(({ name }) => name);

/** Until `person`'s Home says one thing of their routines. */
const told = async (person: Person) =>
  await vi.waitFor(
    async () => {
      const items = await homeOf(person);
      expect(items).toHaveLength(1);
      return items[0];
    },
    { timeout: 20_000, interval: 50 }
  );

describe("a routine", slow, () => {
  it("asks its person's words in a new chat, once for all the times it missed, and Home tells of the answer until its chat is opened", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(says("Two new orders."));
    const { chats, id, list } = await routineOf(ann);

    // Before it is due, then days after: every missed time at once.
    await own(ann).askRoutines(Date.now());
    const early = await chats();
    const late = Date.now() + 5 * day;
    await own(ann).askRoutines(late);
    await own(ann).askRoutines(late);
    const news = await told(ann);

    const [chat, ...more] = await chats();
    const tab = await openTab(ann.api.chats, chat?.id ?? "");
    await settled(tab);
    const shown = tab.shown().map(({ role, text }) => ({ role, text }));
    await ann.api.chats.markRead(chat?.id ?? "");
    const events = await vi.waitFor(async () => {
      const all = await allEvents();
      const its = all.filter(({ target }) => target?.id === id);
      expect(its).toHaveLength(2);
      return its;
    });

    expect({
      early,
      more,
      news,
      shown,
      title: chat?.title,
      timesAsked: sentText(provider.requests).split(said.task).length - 1,
      home: await homeOf(ann),
      routines: await list(),
    }).toMatchObject({
      early: [],
      more: [],
      title: said.name,
      timesAsked: 1,
      home: [],
      routines: [{ on: true, lastChatId: chat?.id }],
      news: { name: said.name, soul: "Finn", state: "done", chatId: chat?.id },
      shown: [
        { role: "user", text: said.task },
        { role: "assistant", text: "Two new orders." },
      ],
    });
    // Who, which Soul and when, never a word of it.
    expect(events).toMatchObject([
      { action: "routine.made" },
      { action: "routine.asked", detail: { person: ann.userId } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Morning|overnight/u);
  });

  it("asks once when its person's object lost that the chat took the question", async () => {
    const ann = await member(idp);
    const provider = await fakeProvider(says("Two new orders."));
    const { chats, list } = await routineOf(ann);
    const due = Date.now() + 2 * day;
    await own(ann).askRoutines(due);
    await told(ann);
    const [chat] = await chats();
    const chatId = chat?.id ?? "";

    // As a crash leaves it between the chat's taking it and the note of it.
    await runInDurableObject(own(ann), (_instance, state) => {
      const db = drizzle(state.storage);
      const [{ chatId: asked } = { chatId: null }] = db
        .select()
        .from(routines)
        .all();
      if (asked === null) {
        throw new Error("It never asked");
      }
      db.update(routines)
        .set({ claim: { at: due, chatId: asked, tries: 1 }, chatId: null })
        .run();
      db.delete(chatRequestKeys).where(eq(chatRequestKeys.kind, "send")).run();
    });
    await restartChat(ann, chatId);
    await own(ann).askRoutines(due + minute);

    const tab = await openTab(ann.api.chats, chatId);
    await settled(tab);
    await expect(list()).resolves.toMatchObject([{ lastChatId: chatId }]);
    expect(tab.shown().filter(({ role }) => role === "user")).toHaveLength(1);
    expect(sentText(provider.requests).split(said.task)).toHaveLength(2);
    await expect(chats()).resolves.toHaveLength(1);
  });

  it("keeps that it asked where its person switches it off as it does", async () => {
    const ann = await member(idp);
    await fakeProvider(says("Two new orders."));
    const { id } = await routineOf(ann);
    const by = { type: "person", userId: ann.userId } as const;
    const restore = await setObjectEnv(own(ann), {
      CHAT_SESSIONS: steeredObjects(env.CHAT_SESSIONS, {
        send:
          (send) =>
          async (...args) => {
            const taken = await send(...args);
            await own(ann).switchRoutine(ann.userId, id, false, by);
            return taken;
          },
      }),
    });
    try {
      await own(ann).askRoutines(Date.now() + 2 * day);
    } finally {
      await restore();
    }

    await vi.waitFor(async () => {
      const events = await allEvents();
      const its = events.filter(({ target }) => target?.id === id);
      expect(its.map(({ action }) => action)).toStrictEqual([
        "routine.made",
        "routine.switched",
        "routine.asked",
      ]);
    });
  });

  it("holds a change for its person's yes, and the next day asks in another chat", async () => {
    const ann = await member(idp);
    const binding = `MAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
    const mail = await heldMail(idp, binding);
    await fakeProvider(codeStep(sendMailCode(binding)), says("All quiet."));
    const { chats } = await routineOf(ann);
    const due = Date.now() + 2 * day;
    await own(ann).askRoutines(due);
    const held = await vi.waitFor(
      async () => {
        const { items } = await ann.api.waiting.list();
        const kinds = items.map(({ kind }) => kind);
        expect(kinds).toContain("heldWrite");
        return kinds;
      },
      { timeout: 20_000, interval: 50 }
    );
    await own(ann).askRoutines(due + day);

    // The change shows once, as a change; then the next answer beside it.
    expect(held).not.toContain("routine");
    await expect(told(ann)).resolves.toMatchObject({ state: "done" });
    await expect(chats()).resolves.toHaveLength(2);
    await expect(mail.did()).resolves.toMatchObject({ sent: [] });
  });

  it("holds a change to an App while its person is away, and makes it at once when they ask for it there", async () => {
    const ann = await signedInApi(idp, "builder");
    const { app, release } = await liveNotes(ann);
    await requestGranted(idp, ann, {
      subject: { type: "agent", agentId: chatAgentId },
      object: { type: "app", appId: app },
      actions: ["read", "write"],
      binding: `NOTES_${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    });
    const provider = await fakeProvider(
      writesNote(app, release, "Overnight"),
      says("It waits for your yes."),
      writesNote(app, release, "Asked"),
      says("Done.")
    );
    const { chats } = await routineOf(ann);
    await own(ann).askRoutines(Date.now() + 2 * day);
    await told(ann);
    const [chat] = await chats();
    const chatId = chat?.id ?? "";
    const away = {
      notes: await noteTitles(ann.userId, app, release),
      held: await heldCallsOf(ann.api.chats, chatId),
      remembers: offered(provider.requests[0]).includes("remember"),
    };
    const asked = provider.requests.length;
    const tab = await openTab(ann.api.chats, chatId);
    await ann.api.chats.send(chatId, { text: "Add one for me.", model });
    await answered(tab, "Add one for me.");

    expect(away).toMatchObject({
      notes: [],
      held: [{ appId: app, function: "notes.create" }],
      remembers: false,
    });
    expect(offered(provider.requests[asked])).toContain("remember");
    // That nobody is there is said of the routine's question alone.
    expect(
      sentText(provider.requests.slice(-1)).split("<routine>")
    ).toHaveLength(2);
    await expect(noteTitles(ann.userId, app, release)).resolves.toStrictEqual([
      "Asked",
    ]);
  });

  it("says when its answer stopped short", async () => {
    const ann = await member(idp);
    const refused: ProviderReply = {
      status: 400,
      errorType: "invalid_request_error",
    };
    await fakeProvider(refused);
    await routineOf(ann);
    await own(ann).askRoutines(Date.now() + 2 * day);

    await expect(told(ann)).resolves.toMatchObject({ state: "stopped" });
  });

  it("skips a time its Soul is paused, says so, and switches itself off after three", async () => {
    const ann = await member(idp);
    await fakeProvider(says("Back again."));
    const { chats, id, key, list } = await routineOf(ann);
    const paused = await ann.api.teammates.update({ ...key, state: "paused" });
    const due = Date.now() + 2 * day;
    await own(ann).askRoutines(due);
    const first = await homeOf(ann);
    await own(ann).askRoutines(due + day);
    await own(ann).askRoutines(due + 2 * day);
    const third = await homeOf(ann);
    const off = await list();
    await own(ann).askRoutines(due + 3 * day);
    const none = await chats();
    await ann.api.teammates.update({
      ...key,
      generation: paused.generation,
      state: "active",
    });
    await ann.api.teammates.routines.switch({ id, on: true });
    const cleared = await homeOf(ann);
    await own(ann).askRoutines(due + 4 * day);

    const refused = { state: "refused", code: "teammate.paused" };
    expect(first).toMatchObject([{ ...refused, off: false }]);
    expect(third).toMatchObject([{ ...refused, off: true }]);
    expect(off).toMatchObject([{ on: false }]);
    expect({ none, cleared }).toStrictEqual({ none: [], cleared: [] });
    await expect(told(ann)).resolves.toMatchObject({ state: "done" });
  });

  it("tries again for a quarter of an hour while no AI is set up, then skips that time", async () => {
    const ann = await member(idp);
    await fakeProvider(says("Never said."));
    await setAiSource("own");
    await env.DB.prepare(
      "delete from org_settings where kind='ai_models'"
    ).run();
    const { list } = await routineOf(ann);
    const due = Date.now() + 2 * day;
    for (const after of [0, 1, 3, 7]) {
      // oxlint-disable-next-line no-await-in-loop -- one try after another
      await own(ann).askRoutines(due + after * minute);
    }
    const trying = await homeOf(ann);
    await own(ann).askRoutines(due + 15 * minute);

    expect(trying).toStrictEqual([]);
    // Nothing was asked in the chat it began: that is none to find.
    await expect(ann.api.chats.search(said.name)).resolves.toStrictEqual([]);
    await expect(homeOf(ann)).resolves.toMatchObject([
      {
        state: "refused",
        code: "model.no_provider",
        off: false,
      },
    ]);
    await expect(list()).resolves.toMatchObject([
      { on: true, lastChatId: null },
    ]);
  });

  it.each<{ how: string; leaves: (ben: Person, key: TeammateKey) => unknown }>([
    {
      how: "its Soul is gone",
      leaves: async (ben, key) => {
        await ben.api.teammates.erase(key);
      },
    },
    { how: "its Soul's owner is suspended", leaves: suspend },
  ])(
    "switches itself off once $how, and its person may set that aside",
    async ({ leaves }) => {
      const [ann, ben] = [await member(idp), await member(idp)];
      const { chats, key, list } = await routineOf(ann, ben);
      await leaves(ben, key);
      await own(ann).askRoutines(Date.now() + 2 * day);
      const [item] = await homeOf(ann);
      await ann.api.waiting.dismiss({
        itemId: item?.id ?? "",
        kind: "routine",
      });
      const { itemStates } = await ann.api.waiting.list();

      expect(item).toMatchObject({
        soul: null,
        state: "refused",
        code: "teammate.not_found",
        off: true,
      });
      expect(itemStates[item?.id ?? ""]).toMatchObject({ status: "dismissed" });
      await expect(list()).resolves.toMatchObject([{ on: false }]);
      await expect(chats()).resolves.toStrictEqual([]);
    }
  );

  it("asks nothing for someone who left", async () => {
    const [ann, ben] = [await member(idp), await member(idp)];
    const provider = await fakeProvider(says("Never said."));
    await routineOf(ann, ben);
    const admin = await signedInApi(idp, "admin");
    await admin.api.members.remove(ann.userId);
    await own(ann).askRoutines(Date.now() + 2 * day);

    expect(provider.requests).toStrictEqual([]);
    await expect(own(ann).routineNews(ann.userId)).resolves.toMatchObject([
      { outcome: { code: "permission.person_inactive", off: true } },
    ]);
  });

  it("is only its person's to see, change, switch off or remove", async () => {
    const [ann, ben] = [await member(idp), await member(idp)];
    const { id, teammateId, list } = await routineOf(ann);
    const { routines: bens } = ben.api.teammates;
    const tried = {
      list: await bens.list({ teammateId }),
      switched: await outcome(bens.switch({ id, on: false })),
      removed: await outcome(bens.remove({ id })),
      // The same ID in his own object is a routine of his.
      saved: await outcome(bens.save({ ...said, id, teammateId, name: "Ben" })),
      asAnn: await outcome(own(ben).routines(ann.userId, teammateId)),
      gone: await outcome(
        ann.api.teammates.routines.save({
          ...said,
          id: crypto.randomUUID(),
          teammateId: teammateIdSchema.parse(`tm_${crypto.randomUUID()}`),
        })
      ),
    };
    const kept = await list();
    await ann.api.teammates.routines.remove({ id });

    expect(tried).toStrictEqual({
      list: [],
      switched: "teammate.not_found",
      removed: "ok",
      saved: "ok",
      asAnn: "auth.unauthenticated",
      gone: "teammate.not_found",
    });
    expect(kept).toMatchObject([{ id, name: said.name, on: true }]);
    await expect(list()).resolves.toStrictEqual([]);
  });

  it("takes no more than a person may have on, until one is switched off", async () => {
    const ann = await member(idp);
    const { id, teammateId, list } = await routineOf(ann);
    const { routines: mine } = ann.api.teammates;
    const more = () => ({ ...said, id: crypto.randomUUID(), teammateId });
    for (let on = 1; on < routinesOnMax; on += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as a person makes them
      await mine.save(more());
    }
    const last = more();
    const full = await outcome(mine.save(last));
    // One there already may still change.
    await mine.save({ ...said, id, teammateId, name: "Evening inbox" });
    await mine.switch({ id, on: false });
    const freed = await outcome(mine.save(last));

    expect({ full, freed }).toStrictEqual({
      full: "teammate.routine_limit",
      freed: "ok",
    });
    await expect(outcome(mine.switch({ id, on: true }))).resolves.toBe(
      "teammate.routine_limit"
    );
    const kept = await list();
    expect(kept.filter(({ on }) => on)).toHaveLength(routinesOnMax);
  });

  it("stays off when changed while off", async () => {
    const ann = await member(idp);
    const { id, teammateId, list } = await routineOf(ann);
    const { routines: mine } = ann.api.teammates;
    await mine.switch({ id, on: false });
    await mine.save({ ...said, id, teammateId, days: "monday", time: "09:30" });
    await own(ann).askRoutines(Date.now() + 8 * day);

    await expect(list()).resolves.toMatchObject([
      { on: false, days: "monday", time: "09:30", lastChatId: null },
    ]);
  });
});
