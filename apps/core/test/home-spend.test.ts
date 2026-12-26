import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { companyDayOf } from "../src/company-day.ts";
import { autoRefreshHomeBrief } from "../src/home-auto-refresh.ts";
import { homeCardClaimMs } from "../src/home-brief-cache.ts";
import { daysAround } from "../src/home-brief.ts";
import { prepareCards } from "../src/home-drafts.ts";
import {
  activeSmallModel,
  homeModelCall,
  homeSpendLimits,
  HomeSpentError,
  projectedSpendOf,
  soulsShareOf,
} from "../src/home-spend.ts";
import type { HomeCaller } from "../src/home-spend.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { allEvents } from "./audit-events.ts";
import {
  cardsOf,
  drafted,
  homeModel,
  ownGmail,
  triaged,
} from "./home-mail-harness.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";
import { storeHomeSkills } from "./stored-skills.ts";

// What a person's Home spends on a working day (home-spend.ts), each call
// costing what one of that size does at list price (home-mail-harness.ts).
// The ways it can fail: a usual day of mail runs out of its share, so mails
// wait with no reply ready; Home goes on by itself past its share; or a
// company on a dearer model gets a Home that overspends, or one the person
// can't make themself.

const idp = mockIdp();

/** Signing people in and connecting an account can be slow on CI. */
const slow = { timeout: 120_000 };

const halfHour = 30 * 60_000;

/** A new mail, as long as a usual one, `later` half hours after the day began. */
const mailAt = (later: number) => ({
  thread: `t-day-${later}`,
  from: `Customer ${later} <c${later}@customer.test>`,
  subject: `Order ${later}`,
  body: `Can you confirm this order? ${"We need it on site in good time. ".repeat(30)}`,
  ago: -later * 30,
});

/** The model the company's admins chose for small tasks, or none of their own. */
const chooseSmallModel = async (model: string | null) => {
  await (
    model === null
      ? env.DB.prepare("DELETE FROM org_settings WHERE kind = 'ai_small_model'")
      : env.DB.prepare(
          "INSERT INTO org_settings (kind, value, updated_at) VALUES ('ai_small_model', ?, ?) ON CONFLICT (kind) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        ).bind(JSON.stringify({ model }), Date.now())
  ).run();
};

/** The models the gateway called for `userId` and what each call cost, as the audit log says. */
const modelsCalledFor = async (userId: string) => {
  const events = await allEvents();
  return events.flatMap(({ action, actor, model, cost }) =>
    action === "model.call" &&
    actor.type === "person" &&
    actor.userId === userId &&
    model !== undefined
      ? [
          {
            model: `${model.provider}/${model.model}`,
            cost: Math.ceil((cost?.amount ?? 0) * 1_000_000),
          },
        ]
      : []
  );
};

/** Every mail waits for a reply, and gets one. */
const answersAll: Parameters<typeof homeModel>[0] = {
  triage: (asked) => ({
    cards: [...new Set(asked.match(/(?<="id":")t\d+(?=")/gu))].map((id) =>
      triaged(id)
    ),
  }),
  draft: () => drafted("Hi,\n\nConfirmed.\n\nSam"),
};

describe("what Home spends in a day", slow, () => {
  beforeAll(async () => {
    await storeHomeSkills();
  });

  it("has a reply ready for every mail of a day with one each half hour, and past its share makes only what the person asks for", async () => {
    await homeModel(answersAll);
    const began = new Date("2027-03-10T07:00:00Z");
    const person = await signedInApi(idp, "user");
    const me = await person.api.whoami();
    const gmail = await ownGmail(person, began);
    await person.api.home.makeBrief();
    const own = workspace(env, personalWorkspaceId(person.userId));
    const { timeZone } = await daysAround(env, began);
    const day = companyDayOf(began, timeZone);

    const refreshed: string[] = [];
    const arrives = async (later: number) => {
      await gmail.receive(mailAt(later));
      const now = new Date(began.getTime() + later * halfHour + 60_000);
      const { status } = await autoRefreshHomeBrief(env, person.userId, now);
      refreshed.push(status);
      return now;
    };
    for (let later = 1; later <= 20; later += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the day goes on
      await arrives(later);
    }
    const cards = await cardsOf(person);
    const spent = await own.homeSpendOn(person.userId, day);

    // A heavier day comes to its end.
    await own.reserveHomeSpend(
      person.userId,
      day,
      homeSpendLimits.ahead - spent,
      null
    );
    const now = await arrives(21);
    const later = await cardsOf(person);
    const bare = later.find((card) => card.prepared === null);
    const itemIds = [bare?.id ?? ""];
    const ahead = await prepareCards(env, me, { itemIds, ahead: true }, now);
    const asked = await prepareCards(env, me, { itemIds, ahead: false }, now);
    const last = await own.homeSpendOn(person.userId, day);
    await own.reserveHomeSpend(
      person.userId,
      day,
      homeSpendLimits.background - last,
      null
    );
    await arrives(22);

    expect({
      refreshed,
      cards: cards.length,
      unprepared: cards.filter(({ prepared }) => prepared === null).length,
      // With room for a day several times as busy.
      roomy: spent * 4 < homeSpendLimits.ahead,
      ahead: ahead.cards[bare?.id ?? ""]?.status,
      asked: asked.cards[bare?.id ?? ""]?.status,
      within: last < homeSpendLimits.background,
    }).toStrictEqual({
      refreshed: [
        ...Array.from({ length: 21 }, () => "refreshed"),
        "reschedule",
      ],
      cards: 20,
      unprepared: 0,
      roomy: true,
      ahead: "paused",
      asked: "ready",
      within: true,
    });
  });

  it("goes on at each refresh with the mails that have no reply ready yet", async () => {
    await homeModel(answersAll);
    const began = new Date("2027-03-10T07:00:00Z");
    const person = await signedInApi(idp, "user");
    const gmail = await ownGmail(person, began);
    await person.api.home.makeBrief();
    for (let each = 0; each < 5; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      await gmail.receive({ ...mailAt(each), ago: each });
    }
    const ready = async (later: number) => {
      await autoRefreshHomeBrief(
        env,
        person.userId,
        new Date(began.getTime() + later * halfHour)
      );
      const cards = await cardsOf(person);
      return cards.filter(({ prepared }) => prepared !== null).length;
    };

    const first = await ready(1);
    const second = await ready(2);

    expect([first, second]).toStrictEqual([3, 5]);
  });

  it("goes on past the mails no reply can be written for, and tries those again once they waited", async () => {
    // The mails of the first three customers get no answer that fits.
    let failing = true;
    const model = await homeModel({
      ...answersAll,
      draft: async (asked) =>
        failing && /Order [0-2]\b/u.test(asked)
          ? { primaryDraft: "no such reply" }
          : await answersAll.draft(asked),
    });
    const began = new Date("2027-03-10T07:00:00Z");
    const person = await signedInApi(idp, "user");
    const gmail = await ownGmail(person, began);
    await person.api.home.makeBrief();
    for (let each = 0; each < 6; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      await gmail.receive({ ...mailAt(each), ago: each });
    }
    const refreshed = async (later: number) => {
      await autoRefreshHomeBrief(
        env,
        person.userId,
        new Date(began.getTime() + later * halfHour)
      );
      const cards = await cardsOf(person);
      return {
        calls: model.drafts().length,
        ready: cards
          .flatMap(({ entry, prepared }) =>
            entry.kind === "reply" && prepared !== null
              ? [entry.subject ?? ""]
              : []
          )
          .toSorted((one, other) => one.localeCompare(other)),
      };
    };

    const first = await refreshed(1);
    const second = await refreshed(2);
    const early = await refreshed(3);
    failing = false;
    const waited = await refreshed(6);
    const later = ["Order 3", "Order 4", "Order 5"];

    expect({ first, second, early, waited }).toStrictEqual({
      first: { calls: 3, ready: [] },
      second: { calls: 6, ready: later },
      early: { calls: 6, ready: later },
      waited: { calls: 9, ready: ["Order 0", "Order 1", "Order 2", ...later] },
    });
  });

  it("goes on past the mails a run died on", async () => {
    await homeModel(answersAll);
    const person = await signedInApi(idp, "user");
    const gmail = await ownGmail(person);
    await person.api.home.makeBrief();
    for (let each = 0; each < 5; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      await gmail.receive({ ...mailAt(each), ago: each });
    }
    await person.api.home.makeBrief();
    const own = workspace(env, personalWorkspaceId(person.userId));
    const before = await cardsOf(person);
    const first = before.slice(0, 3).map(({ id }) => id);
    const held = await own.homeCards(person.userId, first);
    await own.claimHomeCards(
      person.userId,
      crypto.randomUUID(),
      held.map(({ entry: { key }, state }) => ({ key, state }))
    );
    // It never let go of them, and its claim lapsed.
    await runInDurableObject(own, (_, { storage }) => {
      storage.sql.exec(
        "UPDATE home_cards SET claimed_at = claimed_at - ?",
        homeCardClaimMs
      );
    });

    await autoRefreshHomeBrief(env, person.userId);
    const cards = await cardsOf(person);

    expect(
      cards.filter(({ prepared }) => prepared !== null).map(({ id }) => id)
    ).toStrictEqual(before.slice(3).map(({ id }) => id));
  });

  it("keeps the replies there was room for when its share runs out among them", async () => {
    let most = 0;
    let answer = drafted("Hi", { confidence: "no such word" });
    const person = await signedInApi(idp, "user");
    const own = workspace(env, personalWorkspaceId(person.userId));
    const model = await homeModel({
      ...answersAll,
      draft: async () => {
        // What one call holds while it is under way, on a day of its own.
        most ||= await own.homeSpendOn(person.userId, "2027-03-10");
        return answer;
      },
    });
    const me = await person.api.whoami();
    const gmail = await ownGmail(person);
    for (let each = 0; each < 3; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      await gmail.receive({ ...mailAt(each), ago: 5 + each });
    }
    await person.api.home.makeBrief();
    const cards = await cardsOf(person);
    const itemIds = cards.map(({ id }) => id);
    await prepareCards(
      env,
      me,
      { itemIds: itemIds.slice(0, 1), ahead: true },
      new Date("2027-03-10T09:00:00Z")
    );
    answer = drafted("Hi,\n\nConfirmed.\n\nSam");
    await own.reserveHomeSpend(
      person.userId,
      "2027-03-11",
      homeSpendLimits.ahead - Math.ceil(2.5 * most),
      null
    );
    const { cards: answered } = await prepareCards(
      env,
      me,
      { itemIds, ahead: true },
      new Date("2027-03-11T09:00:00Z")
    );

    expect({
      standings: Object.values(answered)
        .map(({ status }) => status)
        .toSorted(),
      calls: model.drafts().length,
    }).toStrictEqual({ standings: ["paused", "ready", "ready"], calls: 3 });
  });

  it("makes nothing by itself on a model too dear for its share of the day, and still makes what the person asks for", async () => {
    const model = await homeModel({
      triage: () => ({ cards: [triaged("t1")] }),
      draft: () => drafted("Hi,\n\nConfirmed.\n\nSam"),
    });
    const person = await signedInApi(idp, "user");
    const gmail = await ownGmail(person);
    await person.api.home.makeBrief();
    await chooseSmallModel("anthropic/claude-fable-5");
    // The most an answer about all of these may cost is past the day's share.
    for (let each = 0; each < 12; each += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one mail at a time
      await gmail.receive({ ...mailAt(each), ago: 5 + each });
    }

    const { status } = await autoRefreshHomeBrief(env, person.userId);
    const byItself = model.triages().length;
    await person.api.home.makeBrief();
    const [card] = await cardsOf(person);
    const id = card?.id ?? "";
    const asked = await person.api.home.prepareCards({
      itemIds: [id],
      ahead: false,
    });
    await chooseSmallModel(null);

    expect({
      status,
      byItself,
      triages: model.triages().length,
      asked: asked.cards[id]?.status,
    }).toStrictEqual({
      status: "reschedule",
      byItself: 0,
      triages: 1,
      asked: "ready",
    });
  });
});

/** Someone whose Home is at work: a run of their brief holds its row, as one does while it spends. */
const atWork = async () => {
  const person = await signedInApi(idp, "user");
  const own = workspace(env, personalWorkspaceId(person.userId));
  await own.claimHomeBrief(person.userId, crypto.randomUUID());
  return {
    person,
    me: await person.api.whoami(),
    own,
    day: "2027-03-10",
  };
};

describe("the share of each caller", slow, () => {
  it("holds each caller to its own share, the whole of a call counted before it is made", async () => {
    const { person, day, own } = await atWork();
    const spent = 199_000;
    await own.reserveHomeSpend(person.userId, day, spent, null);
    const reserve = async (caller: keyof typeof homeSpendLimits) =>
      await own.reserveHomeSpend(
        person.userId,
        day,
        40_000,
        homeSpendLimits[caller]
      );

    const ahead = await reserve("ahead");
    const afterAhead = await own.homeSpendOn(person.userId, day);
    const background = await reserve("background");

    expect({ ahead, afterAhead, background }).toStrictEqual({
      ahead: false,
      afterAhead: spent,
      background: true,
    });
  });

  it("counts what a person's Souls write apart from Home's own calls, and forgets both with the day", async () => {
    const { person, day, own } = await atWork();
    const next = "2027-03-11";
    const reserve = async (
      share: string,
      amount: number,
      caller: keyof typeof homeSpendLimits
    ) =>
      await own.reserveHomeSpend(
        person.userId,
        share,
        amount,
        homeSpendLimits[caller]
      );
    const kept = async () =>
      await Promise.all(
        [day, soulsShareOf(day), next, soulsShareOf(next)].map(
          async (share) => await own.homeSpendOn(person.userId, share)
        )
      );

    await reserve(soulsShareOf(day), homeSpendLimits.souls, "souls");
    const more = await reserve(soulsShareOf(day), 1, "souls");
    const home = await reserve(day, 1000, "ahead");
    const spent = await kept();
    await reserve(next, 10, "ahead");
    await reserve(soulsShareOf(next), 20, "souls");

    expect({ more, home, spent, after: await kept() }).toStrictEqual({
      more: false,
      home: true,
      spent: [1000, homeSpendLimits.souls, 0, 0],
      after: [0, 0, 10, 20],
    });
  });

  it("holds a call to its share at the price of the model it goes to, when the company chose another since it was reserved", async () => {
    await homeModel({ ...answersAll, draft: () => drafted("Hi") });
    const { person, me, day, own } = await atWork();
    const before = (await activeSmallModel(env)) ?? "";
    const dear = "anthropic/claude-fable-5";
    const content = {
      prompt: { system: "# Home draft", prompt: "One more." },
      schema: z.record(z.string(), z.unknown()),
      maxTokens: 1000,
    };
    const [was, is] = [before, dear].map((model) =>
      projectedSpendOf(model, content.prompt, content)
    );
    // As a call does that read the model before the company's choice.
    const call = async (caller: HomeCaller) => {
      try {
        await homeModelCall(
          env,
          me,
          { day, caller },
          {
            ...content,
            purpose: "home.draft",
            provenance: [],
            timeoutMs: 10_000,
            modelId: before,
          }
        );
        return "made";
      } catch (error) {
        return error instanceof HomeSpentError ? "spent" : "failed";
      }
    };
    const room = homeSpendLimits.ahead - (is ?? 0);
    await chooseSmallModel(dear);

    // Room for it at the price it was reserved at, not at the new one's.
    await own.reserveHomeSpend(person.userId, day, room + 1, null);
    const ahead = await call("ahead");
    const afterAhead = await own.homeSpendOn(person.userId, day);
    const calledAhead = await modelsCalledFor(person.userId);
    const background = await call("background");
    const called = await modelsCalledFor(person.userId);
    const spent = await own.homeSpendOn(person.userId, day);
    await chooseSmallModel(null);

    expect({
      dearer: (is ?? 0) > (was ?? 0),
      ahead,
      afterAhead,
      calledAhead,
      background,
      called: called.map(({ model }) => model),
      counted: spent - afterAhead,
    }).toStrictEqual({
      dearer: true,
      ahead: "spent",
      afterAhead: room + 1,
      calledAhead: [],
      background: "made",
      called: [dear],
      // What it did cost alone: nothing of either reservation is left.
      counted: called[0]?.cost,
    });
  });

  it("makes no call ahead whose request, the schema sent with it included, may pass its share", async () => {
    const model = await homeModel({
      ...answersAll,
      draft: () => drafted("Hi"),
    });
    const { person, me, day, own } = await atWork();
    const prompt = { system: "# Home draft", prompt: "One more." };
    // As long as a draft's answer is described to the model.
    const schema = z
      .record(z.string(), z.unknown())
      .describe("What it says. ".repeat(500));
    const maxTokens = 100;
    const modelId = (await activeSmallModel(env)) ?? "";
    const most = projectedSpendOf(modelId, prompt, { schema, maxTokens });
    const bare = projectedSpendOf(modelId, prompt, {
      schema: z.unknown(),
      maxTokens,
    });
    const call = async (caller: HomeCaller) => {
      try {
        await homeModelCall(
          env,
          me,
          { day, caller },
          {
            prompt,
            purpose: "home.draft",
            schema,
            provenance: [],
            maxTokens,
            timeoutMs: 10_000,
          }
        );
        return "made";
      } catch (error) {
        return error instanceof HomeSpentError ? "spent" : "failed";
      }
    };
    // Room for the prompt alone, and all but the last of the schema.
    await own.reserveHomeSpend(
      person.userId,
      day,
      homeSpendLimits.ahead - most + 1,
      null
    );

    const ahead = await call("ahead");
    const sent = model.drafts().length;
    const background = await call("background");

    expect({ counted: most > bare, ahead, sent, background }).toStrictEqual({
      counted: true,
      ahead: "spent",
      sent: 0,
      background: "made",
    });
  });
});
