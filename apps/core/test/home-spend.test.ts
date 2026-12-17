import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { workspace } from "../src/durable-objects.ts";
import { autoRefreshHomeBrief } from "../src/home-auto-refresh.ts";
import { companyDayOf, daysAround } from "../src/home-brief.ts";
import { decisionSpend } from "../src/home-decision.ts";
import { prepareCards } from "../src/home-drafts.ts";
import { homeSpendLimits, shadowSpendLimit } from "../src/home-spend.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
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
// The ways it can fail: a day of mail takes Home past its cent; the bound
// is kept by refreshing hardly at all; or a company on a dearer model gets
// a Home that overspends, or one the person can't make themself.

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

describe("what Home spends in a day", slow, () => {
  beforeAll(async () => {
    await storeHomeSkills();
  });

  it("stays within a cent over a day of mail every half hour, keeps refreshing and preparing through a good part of it, and then still prepares what the person asks for", async () => {
    const model = await homeModel({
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
    });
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
      {
        under: shadowSpendLimit,
        within: shadowSpendLimit,
      }
    );
    const refreshed: string[] = [];
    const spent: number[] = [];
    let now = began;
    for (let later = 1; later <= 20; later += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the day goes on
      await gmail.receive(mailAt(later));
      now = new Date(began.getTime() + later * halfHour + 60_000);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const { status } = await autoRefreshHomeBrief(env, person.userId, now);
      refreshed.push(status);
      // oxlint-disable-next-line no-await-in-loop -- as above
      spent.push(await own.homeSpendOn(person.userId, day));
    }
    const prepared = model.drafts().length;
    const cards = await cardsOf(person);
    const bare = cards.find((card) => card.prepared === null);
    const asked = await prepareCards(
      env,
      me,
      { itemIds: [bare?.id ?? ""], ahead: false },
      now
    );

    expect({
      shadow: await own.homeSpendOn(person.userId, `${day}:shadow`),
      within: Math.max(...spent) <= homeSpendLimits.background,
      cycles: refreshed.filter((status) => status === "refreshed").length >= 7,
      prepared: prepared >= 5,
      ended: refreshed.at(-1),
      asked: asked.cards[bare?.id ?? ""]?.status,
    }).toStrictEqual({
      shadow: shadowSpendLimit,
      within: true,
      cycles: true,
      prepared: true,
      ended: "reschedule",
      asked: "ready",
    });
  });

  it("makes nothing by itself on a model too dear for a cent a day, and still makes what the person asks for", async () => {
    const model = await homeModel({
      triage: () => ({ cards: [triaged("t1")] }),
      draft: () => ({ c1: drafted("Hi,\n\nConfirmed.\n\nSam") }),
    });
    const person = await signedInApi(idp, "user");
    const gmail = await ownGmail(person);
    await person.api.home.makeBrief();
    await env.DB.prepare(
      "INSERT INTO org_settings (kind, value, updated_at) VALUES ('ai_small_model', ?, ?) ON CONFLICT (kind) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
    )
      .bind(
        JSON.stringify({ model: "anthropic/claude-sonnet-4-5" }),
        Date.now()
      )
      .run();
    await gmail.receive({ ...mailAt(0), ago: 5 });

    const { status } = await autoRefreshHomeBrief(env, person.userId);
    const byItself = model.triages().length;
    await person.api.home.makeBrief();
    const [card] = await cardsOf(person);
    const id = card?.id ?? "";
    const asked = await person.api.home.prepareCards({
      itemIds: [id],
      ahead: false,
    });
    await env.DB.prepare(
      "DELETE FROM org_settings WHERE kind = 'ai_small_model'"
    ).run();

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

describe("ordinary and optional spend", () => {
  it("meters zero-priced output but refuses unpriced input and missing counts", () => {
    expect(decisionSpend(100, 50, { input: 0.1, output: 0 })).toBe(10);
    expect(decisionSpend(100, 0, { output: 0 })).toBeNull();
    expect(decisionSpend(0, 0)).toBeNull();
  });

  it("reserves the full fallback once before optional work competes for the last cent", async () => {
    const userId = crypto.randomUUID();
    const own = workspace(env, personalWorkspaceId(userId));
    const day = "2027-03-10";
    const claim = crypto.randomUUID();
    await own.claimHomeBrief(userId, claim);
    const limit = { under: 10_000, within: 10_000 };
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
