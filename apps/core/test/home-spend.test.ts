import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { workspace } from "../src/durable-objects.ts";
import { autoRefreshHomeBrief } from "../src/home-auto-refresh.ts";
import { homeCardClaimMs } from "../src/home-brief-cache.ts";
import { companyDayOf, daysAround } from "../src/home-brief.ts";
import { decisionSpend } from "../src/home-decision.ts";
import { prepareCards } from "../src/home-drafts.ts";
import {
  activeSmallModel,
  homeModelCall,
  homeSpendLimits,
  HomeSpentError,
  projectedSpendOf,
  shadowSpendLimit,
} from "../src/home-spend.ts";
import type { HomeCaller } from "../src/home-spend.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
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
  draft: (asked) =>
    Object.fromEntries(
      [...new Set(asked.match(/(?<="cardId":")c\d+(?=")/gu))].map((id) => [
        id,
        drafted("Hi,\n\nConfirmed.\n\nSam"),
      ])
    ),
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

    // Even an exhausted observation allowance leaves the whole day of
    // triage and advance draft preparation available.
    await own.reserveHomeSpend(
      person.userId,
      `${day}:shadow`,
      shadowSpendLimit,
      shadowSpendLimit
    );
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
      shadow: await own.homeSpendOn(person.userId, `${day}:shadow`),
      refreshed,
      cards: cards.length,
      unprepared: cards.filter(({ prepared }) => prepared === null).length,
      // With room for a day several times as busy.
      roomy: spent * 4 < homeSpendLimits.ahead,
      ahead: ahead.cards[bare?.id ?? ""]?.status,
      asked: asked.cards[bare?.id ?? ""]?.status,
      within: last < homeSpendLimits.background,
    }).toStrictEqual({
      shadow: shadowSpendLimit,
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

  it("goes on past the mails no reply can be written for, and tries those again one at a time once they waited", async () => {
    // The mails of the first three customers get no answer that fits.
    let failing = true;
    const model = await homeModel({
      ...answersAll,
      draft: (asked) =>
        failing && /Order [0-2]\b/u.test(asked)
          ? { c1: { cardType: "no such type" } }
          : answersAll.draft(asked),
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
    const rest = await refreshed(7);

    expect({ first, second, early, waited, rest }).toStrictEqual({
      first: { calls: 1, ready: [] },
      second: { calls: 2, ready: ["Order 3", "Order 4", "Order 5"] },
      early: { calls: 2, ready: ["Order 3", "Order 4", "Order 5"] },
      waited: {
        calls: 3,
        ready: ["Order 0", "Order 3", "Order 4", "Order 5"],
      },
      rest: {
        calls: 4,
        ready: ["Order 0", "Order 1", "Order 3", "Order 4", "Order 5"],
      },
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

  it("makes nothing by itself on a model too dear for its share of the day, and still makes what the person asks for", async () => {
    const model = await homeModel({
      triage: () => ({ cards: [triaged("t1")] }),
      draft: () => ({ c1: drafted("Hi,\n\nConfirmed.\n\nSam") }),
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

describe("ordinary and optional spend", slow, () => {
  it("meters zero-priced output but refuses unpriced input and missing counts", () => {
    expect(decisionSpend(100, 50, { input: 0.1, output: 0 })).toBe(10);
    expect(decisionSpend(100, 0, { output: 0 })).toBeNull();
    expect(decisionSpend(0, 0)).toBeNull();
  });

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
      background: { decision: 0 },
    });
  });

  it("holds a call to its share at the price of the model it goes to, when the company chose another since it was reserved", async () => {
    await homeModel({ ...answersAll, draft: () => ({ c1: drafted("Hi") }) });
    const { person, me, day, own } = await atWork();
    const before = (await activeSmallModel(env)) ?? "";
    const dear = "anthropic/claude-fable-5";
    const content = {
      prompt: { system: "# Home draft", prompt: "One more." },
      schema: z.object({ drafts: z.array(z.unknown()) }),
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
      draft: () => ({ c1: drafted("Hi") }),
    });
    const { person, me, day, own } = await atWork();
    const prompt = { system: "# Home draft", prompt: "One more." };
    // As long as a draft's answer is described to the model.
    const schema = z.object({
      drafts: z.array(z.unknown()).describe("What it says. ".repeat(500)),
    });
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

  it("reserves the full fallback once before optional work competes for the last cent", async () => {
    const userId = crypto.randomUUID();
    const own = workspace(env, personalWorkspaceId(userId));
    const day = "2027-03-10";
    const claim = crypto.randomUUID();
    await own.claimHomeBrief(userId, claim);
    const limit = 10_000;
    const reserve = async () =>
      await own.reserveHomeSpend(userId, day, 4500, limit, 1000);
    const held = await Promise.all([reserve(), reserve()]);
    expect(held).toStrictEqual([{ decision: 1000 }, { decision: 0 }]);
    await expect(own.homeSpendOn(userId, day)).resolves.toBe(10_000);
    await expect(
      own.reserveHomeSpend(userId, day, 1, limit)
    ).resolves.toBeFalsy();
    await own.settleHomeSpend(userId, day, 1000, 12);
    await own.settleHomeSpend(userId, day, 4500, 1200);
    await expect(own.homeSpendOn(userId, day)).resolves.toBe(5712);
    await own.releaseHomeBrief(userId, claim);
  });
});
