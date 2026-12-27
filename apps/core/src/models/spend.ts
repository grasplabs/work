import { graspAi } from "@grasp-os/shared/ai-providers";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { BrainModelSpend } from "@grasp-os/shared/brain-report";
import { log } from "@grasp-os/shared/log";
import type {
  ModelMonthSpend,
  PersonalMonthSpend,
  SoulMonthSpend,
} from "@grasp-os/shared/models";
import { modelSpendListed } from "@grasp-os/shared/models";
import type { Authority } from "@grasp-os/shared/permissions";
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  apps,
  graspAiMonths,
  modelUsage,
  orgSettings,
  teammates,
  workflowResourceRuns,
  workflowResources,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { companyMidnightsBetween } from "../organization/company-day.ts";
import { ownerName } from "../teammates/access.ts";
import { graspAiLimitKind, storedGraspLimitSchema } from "./ai-model-choice.ts";
import { nanosPerDollar } from "./prices.ts";

// The overview includes estimates. Grasp AI admission counts reported
// spend plus outstanding holds instead, with no user or internal key costs.

/** What a call's spend is counted by. */
export interface SpendInput {
  trigger: AuditActor;
  /**
   * For a workflow's run: its lineage's root, and its workflow (models.ts,
   * `lineage`).
   */
  lineage?: { rootRunId: string; workflowId: string };
  work?:
    /** `teammate`: the Soul the chat it is made for is with. */
    | { authority: Authority; teammate?: string | undefined }
    | { onboarding: true }
    | {
        platform:
          | "brain_upkeep"
          | "stephen_requests"
          | "provider_test"
          | "agent_builder"
          | "opportunities"
          | "dictation"
          | "home_briefing";
      }
    | { platform: "teammate"; person: string }
    | { platform: "app_picture"; app: string };
  /** The App's model binding the call is made through. */
  binding?: { app: string; alias: string };
}

/**
 * The person a call is made by or for, if any: who makes it, or whom an
 * agent or a run acts for.
 */
export const spendPersonOf = ({
  trigger,
  work,
}: SpendInput): string | undefined => {
  if (trigger.type === "person" || trigger.type === "staff") {
    return trigger.userId;
  }
  if (work && "platform" in work && work.platform === "teammate") {
    return work.person;
  }
  if (trigger.type === "agent") {
    return trigger.onBehalfOf;
  }
  return work !== undefined && "authority" in work
    ? work.authority.onBehalfOf
    : undefined;
};

const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

/**
 * The UTC month spend counts in now, such as `2026-09`; tests set it
 * with `SPEND_MONTH`.
 */
export const spendMonth = (
  env: Pick<Env, "SPEND_MONTH">,
  now = new Date()
): string =>
  env.SPEND_MONTH !== undefined && monthPattern.test(env.SPEND_MONTH)
    ? env.SPEND_MONTH
    : now.toISOString().slice(0, "yyyy-mm".length);

/** What a usage row is counted by: whom, which workflow, run and binding. */
export interface SpendKeys {
  personId: string | null;
  triggerType: string;
  /**
   * The agent or teammate that asked; for a chat with a Soul, that Soul,
   * though the assistant answers in it.
   */
  agentId: string | null;
  workflowAppId: string | null;
  workflowId: string | null;
  runId: string | null;
  bindingAppId: string | null;
  bindingAlias: string | null;
}

/**
 * What a call's usage counts by, from its trigger, work and lineage, which
 * core's host sets, never App code: a workflow's run by its `lineage`.
 */
export const spendKeysOf = (input: SpendInput): SpendKeys => {
  const { trigger, work, lineage, binding } = input;
  const teammate = trigger.type === "teammate" ? trigger.teammateId : null;
  const chatsWith =
    work !== undefined && "authority" in work ? work.teammate : undefined;
  return {
    personId: spendPersonOf(input) ?? null,
    triggerType: trigger.type,
    agentId:
      trigger.type === "agent" ? (chatsWith ?? trigger.agentId) : teammate,
    workflowAppId: null,
    workflowId: lineage?.workflowId ?? null,
    runId: lineage?.rootRunId ?? null,
    bindingAppId: binding?.app ?? null,
    bindingAlias: binding?.alias ?? null,
  };
};

/** Micros in a US dollar: what the platform's spend is reported in. */
const microsPerDollar = 1_000_000;

/**
 * The organization's own spend: its calls on its own key, and on Grasp's
 * AI, which it pays Grasp for. Never Grasp's features on Grasp's key, and
 * never a member's own personal key.
 */
const organizationIn = (month: string) =>
  and(
    eq(modelUsage.period, month),
    or(
      eq(modelUsage.credential, "organization"),
      and(
        eq(modelUsage.credential, "platform"),
        eq(modelUsage.feature, "organization")
      )
    )
  );

/** A workflow whose spend is counted: an App's, in its App; or an independent one (`appId` null). */
interface SpendWorkflow {
  appId: string | null;
  workflowId: string;
}

/** The key `workflow` is told apart by. */
const workflowKey = ({ appId, workflowId }: SpendWorkflow): string =>
  JSON.stringify(appId === null ? [workflowId] : [appId, workflowId]);

/** Names of Apps and independent workflows, by ID, as core still has them. */
interface Names {
  apps: ReadonlyMap<string, string>;
  workflows: ReadonlyMap<string, string>;
}

/** The name of `workflow`: an App's workflow's is its ID; an independent one's, null once it is gone. */
const workflowNameOf = (
  { appId, workflowId }: SpendWorkflow,
  names: Pick<Names, "workflows">
): string | null =>
  appId === null ? (names.workflows.get(workflowId) ?? null) : workflowId;

/** The name of `appId`'s App; null for none, or once it is gone. */
const appNameOf = (
  appId: string | null,
  names: Pick<Names, "apps">
): string | null => (appId === null ? null : (names.apps.get(appId) ?? null));

/** The App IDs of `workflows`, and the IDs of the independent ones. */
const idsOf = (workflows: readonly SpendWorkflow[]) => ({
  appIds: [
    ...new Set(
      workflows.flatMap(({ appId }) => (appId === null ? [] : [appId]))
    ),
  ],
  workflowIds: [
    ...new Set(
      workflows.flatMap(({ appId, workflowId }) =>
        appId === null ? [workflowId] : []
      )
    ),
  ],
});

/** The names of the Apps and independent workflows `workflows` are in or are. */
const workflowNamesOf = async (
  db: DrizzleD1Database,
  workflows: readonly SpendWorkflow[]
): Promise<Names> => {
  const { appIds, workflowIds } = idsOf(workflows);
  const [appRows, workflowRows] = await Promise.all([
    appIds.length === 0
      ? []
      : db
          .select({ id: apps.id, name: apps.name })
          .from(apps)
          .where(inArray(apps.id, appIds)),
    workflowIds.length === 0
      ? []
      : db
          .select({ id: workflowResources.id, name: workflowResources.name })
          .from(workflowResources)
          // A deleted workflow is gone: its spend stays, by its ID, with
          // no name, so nothing links to it.
          .where(
            and(
              inArray(workflowResources.id, workflowIds),
              isNull(workflowResources.deletedAt)
            )
          ),
  ]);
  return {
    apps: new Map(appRows.map(({ id, name }) => [id, name])),
    workflows: new Map(workflowRows.map(({ id, name }) => [id, name])),
  };
};

/** The first millisecond of UTC month `month` (`yyyy-mm`), and of the one after. */
const monthBounds = (month: string): { from: Date; until: Date } => {
  const from = new Date(`${month}-01T00:00:00Z`);
  const until = new Date(from);
  until.setUTCMonth(until.getUTCMonth() + 1);
  return { from, until };
};

/**
 * The runs of `workflows` started in `month`, of any version, by each
 * one's key.
 */
const monthRunsOf = async (
  db: DrizzleD1Database,
  workflows: readonly SpendWorkflow[],
  month: string
): Promise<Map<string, number>> => {
  const { from, until } = monthBounds(month);
  const { workflowIds } = idsOf(workflows);
  const independentRuns =
    workflowIds.length === 0
      ? []
      : await db
          .select({
            workflowId: workflowResourceRuns.workflowResourceId,
            runs: count(),
          })
          .from(workflowResourceRuns)
          .where(
            and(
              inArray(workflowResourceRuns.workflowResourceId, workflowIds),
              gte(workflowResourceRuns.createdAt, from),
              lt(workflowResourceRuns.createdAt, until)
            )
          )
          .groupBy(workflowResourceRuns.workflowResourceId);
  return new Map(
    independentRuns.map(
      ({ runs, workflowId }) =>
        [workflowKey({ appId: null, workflowId }), runs] as const
    )
  );
};

/**
 * What a person's chat turn is called for (chat/harness.ts,
 * chat/workspace.ts): the month's spend counts chat by it.
 */
export const chatTurnPurpose = "chat.turn";

/**
 * What naming a chat is called for (chat/titles.ts): counted in chat's
 * spend with its turns.
 */
export const chatTitlePurpose = "chat.title";

/**
 * What reading one of a chat's many files is called for
 * (chat/assistant/read-alone.ts).
 */
export const chatReadAlonePurpose = "chat.read_alone";

/** What counts as chat in the month's spend. */
const isChat = inArray(modelUsage.purpose, [
  chatTurnPurpose,
  chatTitlePurpose,
  chatReadAlonePurpose,
]);

/**
 * What an App card's sample records are made for (apps/picture-samples.ts):
 * counted in the month's total and its day, for the builder who asked,
 * each call's audit event naming the App.
 */
export const appPicturePurpose = "app.picture";

/** The day `at` falls on in `timeZone`, one the runtime knows: `YYYY-MM-DD`. */
const dayIn = (timeZone: string, at: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

/** The company-day SQL bucket expression and calendar boundaries for `month`. */
const monthDayBuckets = async (db: D1Database, month: string, now: Date) => {
  const { from, until } = monthBounds(month);
  const { midnights, timeZone } = await companyMidnightsBetween(
    db,
    from,
    until
  );
  // When each of the company's days in the month begins: the first at the
  // month's start, the others at their midnights.
  const starts = [from, ...midnights];
  // Which of `starts` each call was answered on or after last, from 0:
  // how many midnights it came at or after. SQLite knows no time zones,
  // so the midnights are found here; `created_at` is in milliseconds. A
  // call of the month recorded outside it (a clock set wrong) counts on
  // the first or the last day, so no spend is lost.
  const day = sql<number>`(${sql.join(
    midnights.map((at) => sql`(${modelUsage.createdAt} >= ${at.getTime()})`),
    sql` + `
  )})`;
  const begun = starts.filter(
    (start) => start.getTime() <= now.getTime()
  ).length;
  return { starts, timeZone, day, begun };
};

/**
 * What each Soul cost in `month` on the organization's keys, most first:
 * the replies it wrote, and the chats people had with it, its routines
 * among them. Sums only: who asked is never told, as a Soul one colleague
 * uses would show what that colleague does. An erased Soul has no name
 * left and isn't listed, nor is one whose model has no price. At most one
 * more than are listed.
 */
const soulSpend = async (
  db: DrizzleD1Database,
  month: string
): Promise<SoulMonthSpend[]> => {
  const spent = sql<number>`sum(${modelUsage.cost})`;
  const rows = await db
    .select({
      teammateId: teammates.id,
      name: teammates.name,
      role: teammates.role,
      ownerName: sql<string | null>`${ownerName}`,
      amount: spent,
      replies: sql<number>`sum(case when ${eq(modelUsage.triggerType, "teammate")} then ${modelUsage.cost} else 0 end)`,
    })
    .from(modelUsage)
    .innerJoin(teammates, eq(teammates.id, modelUsage.agentId))
    .where(and(organizationIn(month), isNotNull(teammates.name)))
    .groupBy(teammates.id)
    .having(sql`${spent} > 0`)
    .orderBy(desc(spent), teammates.id)
    .limit(modelSpendListed + 1);
  return rows.flatMap(({ name, role, ...soul }) =>
    // Never expected: a Soul with a name has a role, and the query keeps
    // only those.
    name === null || role === null ? [] : [{ ...soul, name, role }]
  );
};

/**
 * What the models cost in `month` on the organization's keys: the
 * deployment's total, each of the company's days', chat's without the
 * Souls', what the Souls that cost most did (`soulSpend`), and the
 * workflows that spent most (at most `modelSpendListed`), an App's and an
 * independent one's alike, each with its name and its App's where core
 * still has them, and its runs started in the month: for admins to read
 * (rpc.ts). The month is a UTC month, as everywhere; only its days
 * are the company's, in its time zone, so an evening's spend counts on
 * the day people had it.
 */
export const monthSpend = async (
  env: Pick<Env, "DB">,
  month: string,
  now = new Date()
): Promise<ModelMonthSpend> => {
  const db = drizzle(env.DB);
  const { starts, timeZone, day, begun } = await monthDayBuckets(
    env.DB,
    month,
    now
  );
  const spent = sql<number>`sum(${modelUsage.cost})`;
  const [byDay, rows, souls] = await Promise.all([
    // One pass over the month's rows: at most 32, each day's spend and
    // its chat's; the total and chat's are their sums.
    db
      .select({
        day,
        amount: spent,
        // A chat with a Soul counts with that Soul, below.
        chat: sql<number>`sum(case when ${isChat} and ${isNull(teammates.id)} then ${modelUsage.cost} else 0 end)`,
      })
      .from(modelUsage)
      .leftJoin(teammates, eq(teammates.id, modelUsage.agentId))
      .where(organizationIn(month))
      .groupBy(day),
    // One more than are listed, to tell whether any are left out.
    db
      .select({
        appId: modelUsage.workflowAppId,
        workflowId: modelUsage.workflowId,
        amount: spent,
      })
      .from(modelUsage)
      .where(and(organizationIn(month), isNotNull(modelUsage.workflowId)))
      .groupBy(modelUsage.workflowAppId, modelUsage.workflowId)
      .having(sql`${spent} > 0`)
      .orderBy(desc(spent))
      .limit(modelSpendListed + 1),
    soulSpend(db, month),
  ]);
  const listed = rows
    .slice(0, modelSpendListed)
    .flatMap(({ appId, workflowId, amount }) =>
      // Never expected: the query keeps only rows with a workflow.
      workflowId === null ? [] : [{ workflow: { appId, workflowId }, amount }]
    );
  const workflows = listed.map(({ workflow }) => workflow);
  const [names, runs] = await Promise.all([
    workflowNamesOf(db, workflows),
    monthRunsOf(db, workflows, month),
  ]);
  const spentOn = new Map(byDay.map(({ day: of, amount }) => [of, amount]));
  // Every day begun by `now`, and on to the latest a call was recorded
  // on, if later (a clock ahead of `now`'s), so the days always add up to
  // the total.
  const shown = Math.max(begun, ...byDay.map(({ day: of }) => of + 1));
  const days = starts.slice(0, shown).map((start, at) => ({
    date: dayIn(timeZone, start),
    amount: spentOn.get(at) ?? 0,
  }));
  return {
    month,
    // Added up from the first day, as a reader adds the days: the same
    // sum to the last bit.
    total: days.reduce((sum, { amount }) => sum + amount, 0),
    days,
    chat: byDay.reduce((sum, { chat }) => sum + chat, 0),
    workflows: listed.map(({ workflow, amount }) => ({
      ...workflow,
      name: workflowNameOf(workflow, names),
      appName: appNameOf(workflow.appId, names),
      amount,
      runs: runs.get(workflowKey(workflow)) ?? 0,
    })),
    more: rows.length > modelSpendListed,
    souls: souls.slice(0, modelSpendListed),
    moreSouls: souls.length > modelSpendListed,
  };
};

/**
 * What one member spent in `month`: on their own keys (`personal`) and on
 * the company's AI (`workspace`, strictly organization keys or Grasp AI, never
 * platform features), scoped strictly to `person_id = userId`.
 */
export const personalMonthSpend = async (
  env: Pick<Env, "DB">,
  userId: string,
  month: string,
  now = new Date()
): Promise<PersonalMonthSpend> => {
  const db = drizzle(env.DB);
  const { starts, timeZone, day, begun } = await monthDayBuckets(
    env.DB,
    month,
    now
  );
  const spent = sql<number>`sum(${modelUsage.cost})`;
  const isPersonal = eq(modelUsage.credential, "personal");
  const isWorkspace = or(
    eq(modelUsage.credential, "organization"),
    and(
      eq(modelUsage.credential, "platform"),
      eq(modelUsage.feature, "organization")
    )
  );
  const [byDay, modelRows] = await Promise.all([
    db
      .select({
        day,
        personal: sql<number>`sum(case when ${isPersonal} then ${modelUsage.cost} else 0 end)`,
        workspace: sql<number>`sum(case when ${isWorkspace} then ${modelUsage.cost} else 0 end)`,
        workspaceChat: sql<number>`sum(case when ${isWorkspace} and ${isChat} then ${modelUsage.cost} else 0 end)`,
        workspaceWorkflows: sql<number>`sum(case when ${isWorkspace} and not (${isChat}) and ${isNotNull(modelUsage.workflowId)} then ${modelUsage.cost} else 0 end)`,
        workspaceApps: sql<number>`sum(case when ${isWorkspace} and not (${isChat}) and ${isNull(modelUsage.workflowId)} and ${isNotNull(modelUsage.bindingAppId)} then ${modelUsage.cost} else 0 end)`,
      })
      .from(modelUsage)
      .where(
        and(
          eq(modelUsage.period, month),
          eq(modelUsage.personId, userId),
          or(isPersonal, isWorkspace)
        )
      )
      .groupBy(day),
    db
      .select({
        model: modelUsage.model,
        amount: spent,
      })
      .from(modelUsage)
      .where(
        and(
          eq(modelUsage.period, month),
          eq(modelUsage.personId, userId),
          isPersonal
        )
      )
      .groupBy(modelUsage.model)
      .having(sql`${spent} > 0`)
      .orderBy(desc(spent), modelUsage.model)
      .limit(modelSpendListed + 1),
  ]);
  const dayMap = new Map(byDay.map((row) => [row.day, row]));
  const shown = Math.max(begun, ...byDay.map(({ day: of }) => of + 1));
  const days = starts.slice(0, shown).map((start, at) => {
    const entry = dayMap.get(at);
    return {
      date: dayIn(timeZone, start),
      personal: entry?.personal ?? 0,
      workspace: entry?.workspace ?? 0,
    };
  });
  return {
    month,
    personal: {
      total: days.reduce((sum, { personal }) => sum + personal, 0),
      models: modelRows.slice(0, modelSpendListed),
      more: modelRows.length > modelSpendListed,
    },
    workspace: {
      total: days.reduce((sum, { workspace }) => sum + workspace, 0),
      chat: byDay.reduce((sum, { workspaceChat }) => sum + workspaceChat, 0),
      workflows: byDay.reduce(
        (sum, { workspaceWorkflows }) => sum + workspaceWorkflows,
        0
      ),
      apps: byDay.reduce((sum, { workspaceApps }) => sum + workspaceApps, 0),
    },
    days,
  };
};

/** A model binding, by its App and alias. */
export interface SpendBinding {
  app: string;
  alias: string;
}

/** The key a model binding's spend is told apart by. */
export const bindingKey = ({ app, alias }: SpendBinding): string =>
  JSON.stringify([app, alias]);

/**
 * What the calls through each of `bindings` spent in `month`, in US
 * dollars, by `bindingKey`: only the bindings that spent anything. The
 * binding's App and alias, never its row, so approving the alias again
 * keeps what was spent.
 */
export const bindingSpendOf = async (
  env: Pick<Env, "DB">,
  month: string,
  bindings: readonly SpendBinding[]
): Promise<Map<string, number>> => {
  const appIds = [...new Set(bindings.map(({ app }) => app))];
  if (appIds.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({
      app: modelUsage.bindingAppId,
      alias: modelUsage.bindingAlias,
      amount: sql<number>`sum(${modelUsage.cost})`,
    })
    .from(modelUsage)
    .where(
      and(
        organizationIn(month),
        inList(modelUsage.bindingAppId, appIds),
        isNotNull(modelUsage.bindingAlias)
      )
    )
    .groupBy(modelUsage.bindingAppId, modelUsage.bindingAlias);
  return new Map(
    rows.flatMap(({ app, alias, amount }) =>
      app === null || alias === null
        ? []
        : [[bindingKey({ app, alias }), amount] as const]
    )
  );
};

/** What one model cost one of Grasp's features on Grasp's keys in a month. */
export interface PlatformSpendByPeriod {
  period: string;
  /** The feature as recorded; null for a request without one. */
  feature: string | null;
  model: string;
  micros: number;
}

/**
 * What makes a call's purpose the Brain's: its first segment is `brain`
 * (`brain.recall_analysis`, `brain.extract.check`). A purpose is
 * lowercase segments joined by dots (models.ts `purposePattern`), so a
 * new Brain purpose is counted without a change here, and no other
 * purpose (`chat.turn`, `brainstorm.x`) can match.
 */
export const brainPurposePrefix = "brain.";

const isBrainPurpose = sql`substr(${modelUsage.purpose}, 1, ${brainPurposePrefix.length}) = ${brainPurposePrefix}`;

/**
 * What the Brain's model calls used in `month`, by purpose, as the
 * gateway recorded each answered request (usage.ts): calls, tokens
 * and US dollars at list prices, on whichever key, the dearest first.
 * Totals only: nothing of who asked or what was said. The Brain keeps no
 * figures of its own.
 */
export const brainSpendByPurpose = async (
  env: Pick<Env, "DB">,
  month: string
): Promise<BrainModelSpend> => {
  const cost = sql<number>`sum(${modelUsage.cost})`;
  const rows = await drizzle(env.DB)
    .select({
      purpose: modelUsage.purpose,
      calls: count(),
      inputTokens: sql<number>`sum(${modelUsage.inputTokens})`,
      outputTokens: sql<number>`sum(${modelUsage.outputTokens})`,
      cost,
    })
    .from(modelUsage)
    .where(and(eq(modelUsage.period, month), isBrainPurpose))
    .groupBy(modelUsage.purpose)
    .orderBy(desc(cost), modelUsage.purpose);
  return {
    month,
    purposes: rows.flatMap(({ purpose, ...used }) =>
      // Never expected: the query keeps only rows with a Brain purpose.
      purpose === null ? [] : [{ purpose, ...used }]
    ),
  };
};

/**
 * What Grasp's own features cost on its keys in each of `periods`, by
 * feature and model, the dearest first: none that came to nothing.
 */
export const platformSpend = async (
  env: Pick<Env, "DB">,
  periods: readonly string[]
): Promise<PlatformSpendByPeriod[]> => {
  const spent = sql<number>`sum(${modelUsage.cost})`;
  const rows = await drizzle(env.DB)
    .select({
      period: modelUsage.period,
      feature: modelUsage.feature,
      model: modelUsage.model,
      amount: spent,
    })
    .from(modelUsage)
    .where(
      and(
        eq(modelUsage.credential, "platform"),
        inList(modelUsage.period, periods)
      )
    )
    .groupBy(modelUsage.period, modelUsage.feature, modelUsage.model)
    .orderBy(desc(spent));
  return rows.flatMap(({ amount, ...row }) => {
    const micros = Math.round(amount * microsPerDollar);
    return micros > 0 ? [{ ...row, micros }] : [];
  });
};

/**
 * What the organization's own AI cost on Grasp's AI in `month`, in US
 * dollars at list prices: every answered call of its own on Grasp's key.
 */
export const graspAiSpent = async (
  env: Pick<Env, "DB">,
  month: string
): Promise<number> => {
  const [row] = await drizzle(env.DB)
    .select()
    .from(graspAiMonths)
    .where(eq(graspAiMonths.period, month));
  return (row?.spentNanos ?? 0) / nanosPerDollar;
};

/** How long a request may stay out before it needs looking into. */
export const reviewAfterMs = 60 * 60 * 1000;

/** Aggregate only counts for verified usage. A request still pending an
 * hour after dispatch outlived the gateway and needs investigation just
 * like an explicit unknown. Age alone never releases funds. */
export const graspAiMeter = async (env: Pick<Env, "DB">, month: string) => {
  const stale = Date.now() - reviewAfterMs;
  const row = await drizzle(env.DB).get<{
    heldNanos: number;
    review: number;
    reported: number;
    hits: number;
    inputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  }>(sql`
    SELECT coalesce(sum(r.held_nanos), 0) AS heldNanos,
      count(*) FILTER (WHERE r.state = 'review' OR (r.state = 'pending' AND r.created_at < ${stale})) AS review,
      count(*) FILTER (WHERE r.state = 'reported') AS reported,
      count(*) FILTER (WHERE r.state = 'reported' AND u.cache_read_tokens > 0) AS hits,
      coalesce(sum(u.input_tokens) FILTER (WHERE r.state = 'reported'), 0) AS inputTokens,
      coalesce(sum(u.cache_read_tokens) FILTER (WHERE r.state = 'reported'), 0) AS cacheReadTokens,
      coalesce(sum(u.cache_write_tokens) FILTER (WHERE r.state = 'reported'), 0) AS cacheWriteTokens
    FROM grasp_ai_requests r LEFT JOIN model_usage u ON u.id = r.id
    WHERE r.period = ${month}
  `);
  const { heldNanos, ...counts } = row;
  return { ...counts, heldUsd: heldNanos / nanosPerDollar };
};

/**
 * The organization's monthly limit for Grasp's AI, in US dollars: what
 * Grasp's staff set for it (grasp-ai.ts), else the default; the default
 * too where what is stored no longer parses.
 */
export const graspAiLimit = async (
  env: Pick<Env, "DB">
): Promise<{ limitUsd: number; chosen: boolean }> => {
  const [row] = await drizzle(env.DB)
    .select({ value: orgSettings.value })
    .from(orgSettings)
    .where(eq(orgSettings.kind, graspAiLimitKind));
  if (row === undefined) {
    return { limitUsd: graspAi.monthlyLimitUsd, chosen: false };
  }
  let stored: number | undefined;
  try {
    stored = storedGraspLimitSchema.safeParse(JSON.parse(row.value)).data
      ?.limitUsd;
  } catch {
    stored = undefined;
  }
  if (stored === undefined) {
    log.warn("grasp_ai_limit.unreadable", {});
    return { limitUsd: graspAi.monthlyLimitUsd, chosen: false };
  }
  return { limitUsd: stored, chosen: true };
};

/** The organization's use of Grasp's AI in `month` against its limit (`graspAiLimit`). */
export const graspAiMonth = async (
  env: Pick<Env, "DB">,
  month: string
): Promise<{ spentUsd: number; limitUsd: number; reached: boolean }> => {
  const [spentUsd, { limitUsd }] = await Promise.all([
    graspAiSpent(env, month),
    graspAiLimit(env),
  ]);
  return { spentUsd, limitUsd, reached: spentUsd >= limitUsd };
};
