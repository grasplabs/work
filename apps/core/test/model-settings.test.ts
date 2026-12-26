import { appIdSchema } from "@grasp-os/shared/ids";
import { modelSpendListed } from "@grasp-os/shared/models";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { modelUsage } from "../src/db/core/schema.ts";
import { defaultModelOf, models, modelSettings } from "../src/models/models.ts";
import type { ModelCall, ModelsNow } from "../src/models/models.ts";
import { monthSpend } from "../src/models/spend.ts";
import { mockIdp } from "./idp.ts";
import {
  askingTasks,
  askingWorkflow,
  endedRun,
  jsonWorkflowAppsOf,
  startedBy,
} from "./json-workflow-apps.ts";
import {
  connectModels,
  countingEnv,
  fakeProviderFor,
} from "./model-provider.ts";
import { recordedUsage } from "./model-usage.ts";
import {
  openRpc,
  outcome,
  signedIn,
  signedInWithRole,
  staffPerson,
} from "./sign-in.ts";

// Admins read the model gateway's settings: the models the organization
// chose, and this month's spend, which real model calls add to, a JSON
// workflow's runs' `grasp.model` tasks among them. The provider behind
// connect is the outside system: a fake (test/model-provider.ts).

const idp = mockIdp();

const mistral = "mistral/mistral-large-2512";
const anthropic = "anthropic/claude-sonnet-4-5";
const euModel = "openai/gpt-5.4";
/** The models the organization chose: its default, then its fallbacks. */
const chosen = [anthropic, mistral, euModel];

/**
 * An answer that costs $0.0045 from Claude Sonnet 4.5, at its list prices:
 * $3 per million tokens in, $15 out.
 */
const pricedAnswer = { text: "Hi.", inputTokens: 1000, outputTokens: 100 };

let monthsUsed = 0;

/** A month no other test counts spend in: from 2200, clear of other files. */
const newMonth = (): string => {
  monthsUsed += 1;
  return `${2200 + Math.floor(monthsUsed / 12)}-${String((monthsUsed % 12) + 1).padStart(2, "0")}`;
};

/** US dollars as whole micros, so sums compare exactly. */
const micros = (dollars: number): number => Math.round(dollars * 1_000_000);

/** The UTC month of `at`, `yyyy-mm`. */
const monthOf = (at: Date): string =>
  at.toISOString().slice(0, "yyyy-mm".length);

/** The UTC day of `at`, `yyyy-mm-dd`. */
const dayOf = (at: Date): string =>
  at.toISOString().slice(0, "yyyy-mm-dd".length);

/**
 * `read`, done again until it began and ended on one UTC day, and that
 * day: what it read is then of that day, even run across midnight.
 */
const onOneDay = async <T>(
  read: () => Promise<T>
): Promise<{ value: T; on: Date }> => {
  for (;;) {
    const on = new Date();
    // oxlint-disable-next-line no-await-in-loop -- read again only across midnight
    const value = await read();
    if (dayOf(new Date()) === dayOf(on)) {
      return { value, on };
    }
  }
};

/** The UTC days of `month` up to its `last`, with nothing spent. */
const unspentTo = (month: string, last: number) =>
  Array.from({ length: last }, (_, at) => ({
    date: `${month}-${String(at + 1).padStart(2, "0")}`,
    amount: 0,
  }));

/** Stores the organization's time zone: one no admin could save, too. */
const storeZone = async (timeZone: string | null): Promise<void> => {
  await env.DB.prepare("UPDATE organizations SET time_zone = ?1")
    .bind(timeZone)
    .run();
};

/** How many days May 2025 has when read at `now`, and the last of them. */
const lastDayAt = async (now: string) => {
  const { days } = await monthSpend(env, "2025-05", new Date(now));
  return [days.length, days.at(-1)];
};

/** The model each role gets. */
const roleIn = (settings: ModelsNow) => ({
  quick: defaultModelOf(settings),
  careful: defaultModelOf(settings),
});

/** Core's env, counting in its own month. */
const envWith = () => {
  const coreEnv: Env = { ...env, SPEND_MONTH: newMonth() };
  return coreEnv;
};

/** Chooses `refs` with a key no other test uses (`connectModels`). */
const choose = async (...refs: string[]): Promise<void> => {
  await connectModels(`test-model-key-${crypto.randomUUID()}`, refs);
};

/** The settings as an admin reads them from `coreEnv`. */
const settingsIn = async (
  coreEnv: Env,
  role: "admin" | "builder" = "admin"
) => {
  const { session } = await signedInWithRole(idp, role);
  const { core } = await openRpc(session, { coreEnv });
  return await core.authenticate().models.settings();
};

/** A call of `month`'s, answered `at`, costing `dollars`. */
const callIn = (
  at: string,
  dollars: number,
  kept: { purpose: string; credential: string; feature?: string }
) => ({
  id: crypto.randomUUID(),
  period: at.slice(0, "yyyy-mm".length),
  personId: "someone",
  triggerType: "person",
  model: anthropic,
  inputTokens: 1000,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cost: dollars,
  estimated: false,
  createdAt: new Date(at),
  ...kept,
});

/** An organization's call answered `at`, costing `micro` millionths of a dollar. */
const organizationCall = (at: string, micro: number) => ({
  id: crypto.randomUUID(),
  period: at.slice(0, "yyyy-mm".length),
  personId: "someone",
  triggerType: "person",
  model: anthropic,
  purpose: "chat.turn",
  credential: "organization",
  inputTokens: 1000,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cost: micro / 1_000_000,
  estimated: false,
  createdAt: new Date(at),
});

describe("model settings", { timeout: 60_000 }, () => {
  it("show admins the organization's models and this month, say when no model is chosen, and read to admins only", async () => {
    await choose(mistral);
    const coreEnv = envWith();
    await expect(settingsIn(coreEnv)).resolves.toStrictEqual({
      models: [mistral],
      month: coreEnv.SPEND_MONTH,
      // No App has a model binding here (resource-bindings.test.ts lists them).
      bindings: { listed: [], more: false },
    });
    await env.DB.prepare(
      "DELETE FROM org_settings WHERE kind = 'ai_models'"
    ).run();
    await expect(settingsIn(envWith())).resolves.toMatchObject({ models: [] });
    await expect(outcome(settingsIn(envWith(), "builder"))).resolves.toBe(
      "role.forbidden"
    );
  });

  it("offer the organization's chosen models, its default first, to admins and in chat, with one read of its providers, the owner’s key and its settings", async () => {
    await choose(euModel, anthropic);
    const coreEnv = envWith();
    await expect(settingsIn(coreEnv)).resolves.toMatchObject({
      models: [euModel, anthropic],
    });
    const { session } = await signedInWithRole(idp, "user");
    const { count, countedEnv } = countingEnv(coreEnv);
    const { core } = await openRpc(session, { coreEnv: countedEnv });
    const api = core.authenticate();
    // The session checked first, as the page has by the time it asks.
    await api.whoami();
    const before = structuredClone(count);

    const { models: offered } = await api.chats.offered();

    expect({
      offered,
      settings: count.settings - before.settings,
      connect: count.connect.slice(before.connect.length),
    }).toStrictEqual({
      offered: [euModel, anthropic],
      settings: 1,
      connect: ["aiProviderRoutes", "aiProviderKeys"],
    });
  });

  it("tell chat the efforts each chosen model takes, and none for one that doesn't think", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const efforts = async (coreEnv: Env) => {
      const { core } = await openRpc(session, { coreEnv });
      const { efforts: taken } = await core.authenticate().chats.offered();
      return taken;
    };

    await choose(...chosen, "anthropic/claude-opus-4-8");
    await expect(efforts(envWith())).resolves.toStrictEqual({
      [mistral]: { levels: [], default: null },
      [anthropic]: { levels: ["low", "medium", "high"], default: "medium" },
      [euModel]: {
        levels: ["low", "medium", "high", "xhigh"],
        default: "medium",
      },
      "anthropic/claude-opus-4-8": {
        levels: ["low", "medium", "high", "xhigh", "max"],
        default: "medium",
      },
    });
    // Mistral Small has no medium, so a question that names no effort
    // gets the next level up.
    await choose("mistral/mistral-small-latest");
    await expect(efforts(envWith())).resolves.toStrictEqual({
      "mistral/mistral-small-latest": { levels: ["high"], default: "high" },
    });
  });

  it("give every role the organization's default model, and none until it chose one", async () => {
    await choose(anthropic, euModel);
    const coreEnv = envWith();
    const { session } = await signedInWithRole(idp, "user");
    const { core } = await openRpc(session, { coreEnv });
    const {
      models: [chat],
    } = await core.authenticate().chats.offered();
    const rolesWith = async () => roleIn(await modelSettings(envWith()));

    const roles = { chat, ...(await rolesWith()) };
    await env.DB.prepare(
      "DELETE FROM org_settings WHERE kind = 'ai_models'"
    ).run();
    const unchosen = await outcome(rolesWith());

    expect({ ...roles, unchosen }).toStrictEqual({
      chat: anthropic,
      quick: anthropic,
      careful: anthropic,
      unchosen: "model.no_provider",
    });
  });

  it("show admins this month's spend: the total, each day's, chat's, and the workflows that spent most with their runs, and nobody else", async () => {
    // The month it is: workflow runs are counted in it.
    const coreEnv: Env = { ...env, SPEND_MONTH: undefined };
    const { signedIn: signedInPerson } = jsonWorkflowAppsOf(idp);
    const [admin, builder] = await Promise.all([
      signedInPerson("admin"),
      signedInPerson("builder"),
    ]);
    const { session } = await signedInWithRole(idp, "admin");
    // Before anything is spent this month: every day of it so far, today
    // the last, each 0.
    const unspent = await onOneDay(async () => {
      const { core } = await openRpc(session, { coreEnv });
      return await core.authenticate().models.spend();
    });
    // Each of an independent workflow's two runs asks Claude in its
    // `grasp.model` task, then a person's chat turn does.
    await fakeProviderFor(
      [anthropic],
      ...Array.from({ length: 2 }, () => ({
        ...pricedAnswer,
        text: '{"line": "Hi."}',
      })),
      pricedAnswer
    );
    const workflow = await askingWorkflow(
      admin,
      builder,
      askingTasks(),
      anthropic
    );
    const runs = [
      await startedBy(builder, workflow.id),
      await startedBy(builder, workflow.id),
    ];
    const ended = await Promise.all(
      runs.map(async (runId) => await endedRun(builder, workflow.id, runId))
    );
    expect(ended.map(({ status }) => status)).toStrictEqual([
      "completed",
      "completed",
    ]);
    // Where a person's chat turn works: an App of theirs.
    const { id: app } = await builder.api.apps.create({ name: "Invoices" });
    const appId = appIdSchema.parse(app);
    const chatTurn: ModelCall<undefined> = {
      model: anthropic,
      input: "Hello.",
      purpose: "chat.turn",
      trigger: { type: "person", userId: builder.userId },
      work: {
        authority: {
          subject: { type: "app", appId },
          onBehalfOf: builder.userId,
          mode: "interactive",
          appVersion: 1,
        },
        context: { type: "app", appId },
      },
    };
    await expect(outcome(models(coreEnv).call(chatTurn))).resolves.toBe("ok");
    // The three calls, recorded after their answers.
    const month = new Date().toISOString().slice(0, "yyyy-mm".length);
    await recordedUsage(month, 3);
    // Workflows of an App no longer here, as many as are listed, each
    // spending less: the least is left out.
    const gone = Array.from({ length: modelSpendListed }, (_, index) => ({
      id: crypto.randomUUID(),
      period: month,
      personId: "someone",
      triggerType: "workflow",
      workflowAppId: "gone-app",
      workflowId: `w${index}`,
      model: anthropic,
      credential: "organization",
      inputTokens: 1000 + index,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cost: (1000 + index) / 1_000_000,
      estimated: false,
      createdAt: new Date(),
    }));
    // One row a statement: D1 binds at most 100 values.
    await Promise.all(
      gone.map(
        async (row) => await drizzle(env.DB).insert(modelUsage).values(row)
      )
    );
    const goneTotal = gone.reduce((sum, { cost }) => sum + cost, 0);

    // Read in the month the calls were recorded in, whenever it is read:
    // up to the day it is read on in that month, and all of it once over.
    const { value: spend, on: readOn } = await onOneDay(async () => {
      const { core } = await openRpc(session, {
        coreEnv: { ...coreEnv, SPEND_MONTH: month },
      });
      return await core.authenticate().models.spend();
    });
    const [year = 0, monthNumber = 0] = month.split("-").map(Number);
    const daysBegun =
      monthOf(readOn) === month
        ? readOn.getUTCDate()
        : new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    expect(spend.workflows).toHaveLength(modelSpendListed);
    // The UTC days the month's calls were recorded on, as they were: a run
    // that crosses midnight records on two.
    const { results } = await env.DB.prepare(
      "SELECT created_at AS at FROM model_usage WHERE period = ?1"
    )
      .bind(month)
      .all<{ at: number }>();
    const recordedOn = [
      ...new Set(results.map(({ at }) => new Date(at).getUTCDate())),
    ].toSorted((one, other) => one - other);
    // Each day of the month so far, spent on the days calls were recorded
    // on, nothing missing: the days add up to the total, and chat is the
    // person's one turn.
    const { days, chat, ...rest } = spend;
    expect({
      unspent: {
        month: unspent.value.month,
        days: unspent.value.days,
        total: unspent.value.total,
      },
      ...rest,
      days: {
        dates: days.map(({ date }) => date),
        sum: micros(days.reduce((sum, { amount }) => sum + amount, 0)),
        spentOn: days.flatMap(({ amount }, at) => (amount > 0 ? [at + 1] : [])),
      },
      chat: micros(chat),
      total: Math.round(spend.total * 1_000_000),
      workflows: spend.workflows.slice(0, 2).map(({ amount, ...listed }) => ({
        ...listed,
        amount: Math.round(amount * 1_000_000),
      })),
    }).toStrictEqual({
      unspent: {
        month: monthOf(unspent.on),
        days: unspentTo(monthOf(unspent.on), unspent.on.getUTCDate()),
        total: 0,
      },
      month,
      total: Math.round((0.0135 + goneTotal) * 1_000_000),
      workflows: [
        {
          appId: null,
          appName: null,
          workflowId: workflow.id,
          name: workflow.name,
          amount: 9000,
          runs: 2,
        },
        {
          appId: "gone-app",
          appName: null,
          workflowId: `w${modelSpendListed - 1}`,
          name: `w${modelSpendListed - 1}`,
          amount: 1000 + modelSpendListed - 1,
          runs: 0,
        },
      ],
      more: true,
      souls: [],
      moreSouls: false,
      days: {
        dates: unspentTo(month, daysBegun).map(({ date }) => date),
        sum: micros(spend.total),
        spentOn: recordedOn,
      },
      chat: 4500,
    });

    const { session: builderSession } = await signedInWithRole(idp, "builder");
    const { core: builderCore } = await openRpc(builderSession, { coreEnv });
    await expect(
      outcome(builderCore.authenticate().models.spend())
    ).resolves.toBe("role.forbidden");
  });

  it("count each call on the day it was answered, UTC days while the organization has no time zone, the days running on to the latest call dated after now, and as chat only people's chat turns", async () => {
    // February of a year that isn't a leap year, 28 days, still to come:
    // no day of it has begun, so the days run to the last one spent on.
    const month = "2300-02";
    const coreEnv: Env = { ...env, SPEND_MONTH: month };
    const chatTurn = { purpose: "chat.turn", credential: "organization" };
    const calls = [
      callIn("2300-02-01T00:00:00.000Z", 0.001, chatTurn),
      callIn("2300-02-28T23:59:59.999Z", 0.002, chatTurn),
      callIn("2300-02-28T12:00:00.000Z", 0.004, {
        purpose: "workflow.step",
        credential: "organization",
      }),
      // A chat turn on Grasp's AI, which the organization pays Grasp for.
      callIn("2300-02-14T08:00:00.000Z", 0.008, {
        ...chatTurn,
        credential: "platform",
        feature: "organization",
      }),
      // Grasp's own feature on its own key, and the next month: neither
      // the organization's spend this month.
      callIn("2300-02-14T08:00:00.000Z", 0.1, {
        purpose: "brain.memory.check",
        credential: "platform",
      }),
      callIn("2300-03-01T00:00:00.000Z", 1, chatTurn),
    ];
    // One row a statement: D1 binds at most 100 values.
    await Promise.all(
      calls.map(
        async (row) => await drizzle(env.DB).insert(modelUsage).values(row)
      )
    );

    const { session } = await signedInWithRole(idp, "admin");
    const { core } = await openRpc(session, { coreEnv });
    const { days, total, chat } = await core.authenticate().models.spend();

    expect({
      days: days.map(({ date, amount }) => [date, micros(amount)]),
      total: micros(total),
      chat: micros(chat),
    }).toStrictEqual({
      days: Array.from({ length: 28 }, (_, at) => {
        const spent: Record<number, number> = { 0: 1000, 13: 8000, 27: 6000 };
        return [`2300-02-${String(at + 1).padStart(2, "0")}`, spent[at] ?? 0];
      }),
      total: 15_000,
      chat: 11_000,
    });
  });

  it("show every day of a month that is over, leap day too, the days adding up to the total exactly", async () => {
    // A leap year's February, over: 29 days, spent on the 3rd alone.
    const coreEnv: Env = { ...env, SPEND_MONTH: "2024-02" };
    const calls = [0.001, 0.002, 0.0000007].map((cost) => ({
      id: crypto.randomUUID(),
      period: "2024-02",
      personId: "someone",
      triggerType: "person",
      model: anthropic,
      credential: "organization",
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cost,
      estimated: false,
      createdAt: new Date("2024-02-03T09:30:00.000Z"),
    }));
    // One row a statement: D1 binds at most 100 values.
    await Promise.all(
      calls.map(
        async (row) => await drizzle(env.DB).insert(modelUsage).values(row)
      )
    );

    const { session } = await signedInWithRole(idp, "admin");
    const { core } = await openRpc(session, { coreEnv });
    const { days, total } = await core.authenticate().models.spend();

    expect({
      days: days.map(({ amount }) => micros(amount)),
      last: days.at(-1)?.date,
      // Added up from the 1st, as a reader adds them: to the last bit.
      exact: days.reduce((sum, { amount }) => sum + amount, 0) === total,
    }).toStrictEqual({
      days: Array.from({ length: 29 }, (_, at) => (at === 2 ? 3001 : 0)),
      last: "2024-02-29",
      exact: true,
    });
  });

  it("count each call on the company's day, in the organization's time zone, the month's first and last days cut at the UTC month's edges and a day the clocks change on 23 or 25 hours long", async () => {
    const calls = [
      // March 2025 in Amsterdam, an hour ahead of UTC until the clocks go
      // forward on the 30th, a day of 23 hours, then two ahead.
      // The month's first instant: 1:00 on the 1st there.
      organizationCall("2025-03-01T00:00:00.000Z", 1),
      // An evening in UTC, past midnight there: the 11th, not the 10th.
      organizationCall("2025-03-10T22:59:59.999Z", 2),
      organizationCall("2025-03-10T23:30:00.000Z", 4),
      // The 30th there runs from 23:00 UTC on the 29th to 22:00 on the 30th.
      organizationCall("2025-03-29T22:59:59.999Z", 8),
      organizationCall("2025-03-29T23:00:00.000Z", 16),
      organizationCall("2025-03-30T21:59:59.999Z", 32),
      organizationCall("2025-03-30T22:00:00.000Z", 64),
      // The month's last two hours are the 1st of April there.
      organizationCall("2025-03-31T21:59:59.999Z", 128),
      organizationCall("2025-03-31T22:00:00.000Z", 256),
      organizationCall("2025-03-31T23:59:59.999Z", 512),
      // November 2025 in New York, four hours behind UTC until the clocks
      // go back on the 2nd, a day of 25 hours, then five behind.
      // The month's first four hours are the 31st of October there.
      organizationCall("2025-11-01T00:00:00.000Z", 1),
      organizationCall("2025-11-01T03:59:59.999Z", 2),
      organizationCall("2025-11-01T04:00:00.000Z", 4),
      // The 2nd there runs from 4:00 UTC on the 2nd to 5:00 on the 3rd.
      organizationCall("2025-11-02T03:59:59.999Z", 8),
      organizationCall("2025-11-02T04:00:00.000Z", 16),
      organizationCall("2025-11-03T04:59:59.999Z", 32),
      organizationCall("2025-11-03T05:00:00.000Z", 64),
      // The month's last instant: the evening of the 30th there.
      organizationCall("2025-11-30T23:59:59.999Z", 128),
    ];
    // One row a statement: D1 binds at most 100 values.
    await Promise.all(
      calls.map(
        async (row) => await drizzle(env.DB).insert(modelUsage).values(row)
      )
    );
    const { session } = await signedInWithRole(idp, "admin");
    /** `month`'s days that spent anything, in micros, how many days it has, and whether they add up. */
    const spentIn = async (month: string) => {
      const { core } = await openRpc(session, {
        coreEnv: { ...env, SPEND_MONTH: month },
      });
      const { days, total } = await core.authenticate().models.spend();
      return {
        days: days.length,
        first: days.at(0)?.date,
        last: days.at(-1)?.date,
        spent: Object.fromEntries(
          days.flatMap(({ date, amount }) =>
            amount > 0 ? [[date, micros(amount)]] : []
          )
        ),
        // Added up from the first day, as a reader adds them: to the last bit.
        exact: days.reduce((sum, { amount }) => sum + amount, 0) === total,
        total: micros(total),
      };
    };
    const read: Record<string, unknown> = {};
    try {
      await storeZone("Europe/Amsterdam");
      read.amsterdam = await spentIn("2025-03");
      // A month nothing was spent in, read on an evening in UTC either
      // side of midnight there, two hours ahead: up to that day there.
      read.amsterdamToday = [
        await lastDayAt("2025-05-10T21:59:59.999Z"),
        await lastDayAt("2025-05-10T22:00:00.000Z"),
      ];
      await storeZone("America/New_York");
      read.newYork = await spentIn("2025-11");
      // A zone the runtime doesn't know: read in UTC, as the company's day is.
      await storeZone("Mars/Olympus");
      read.unknown = await spentIn("2025-03");
    } finally {
      // The other tests read the days with no time zone stored.
      await storeZone(null);
    }

    expect(read).toStrictEqual({
      amsterdam: {
        // The 1st of March to the 1st of April: one more than the month has.
        days: 32,
        first: "2025-03-01",
        last: "2025-04-01",
        spent: {
          "2025-03-01": 1,
          "2025-03-10": 2,
          "2025-03-11": 4,
          "2025-03-29": 8,
          "2025-03-30": 48,
          "2025-03-31": 192,
          "2025-04-01": 768,
        },
        exact: true,
        total: 1023,
      },
      amsterdamToday: [
        [10, { date: "2025-05-10", amount: 0 }],
        [11, { date: "2025-05-11", amount: 0 }],
      ],
      newYork: {
        days: 31,
        first: "2025-10-31",
        last: "2025-11-30",
        spent: {
          "2025-10-31": 3,
          "2025-11-01": 12,
          "2025-11-02": 48,
          "2025-11-03": 64,
          "2025-11-30": 128,
        },
        exact: true,
        total: 255,
      },
      unknown: {
        days: 31,
        first: "2025-03-01",
        last: "2025-03-31",
        spent: {
          "2025-03-01": 1,
          "2025-03-10": 6,
          "2025-03-29": 24,
          "2025-03-30": 96,
          "2025-03-31": 896,
        },
        exact: true,
        total: 1023,
      },
    });
  });

  it("read by Grasp staff, as an admin", async () => {
    await choose(mistral);
    const coreEnv = envWith();
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const { core } = await openRpc(session, { coreEnv });
    const staff = core.authenticate();
    await expect(staff.whoami()).resolves.toMatchObject({
      staff: true,
      role: "admin",
    });
    await expect(outcome(staff.models.settings())).resolves.toBe("ok");
  });
});
