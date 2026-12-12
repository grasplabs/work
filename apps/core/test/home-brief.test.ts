import { homeBriefLimits } from "@grasp-os/shared/home-brief";
import type { HomeBriefView } from "@grasp-os/shared/home-brief";
import { chatIdSchema, workspaceIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatAgentId, chatAuthority } from "../src/agent-scope.ts";
import { workspace } from "../src/durable-objects.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { requireWorkContext } from "../src/work-contexts.ts";
import { codeStep, says } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import { openRpc, outcome, signedInApi } from "./sign-in.ts";

// A person's Home brief (home-brief-rpc.ts, home-brief-writer.ts). Its
// threat model comes first:
// - Reading the brief asks a model or a connection, or starts a run, so
//   opening Home spends tokens or reads someone's mail unasked.
// - The brief's turn works outside the chat its checks are made for (a
//   context core never verified), or its chat shows on the person's
//   surfaces (their list, search, the Brain's capture of their chats).
// - Two refreshes at once both run the brief, or one runs again and again,
//   spending without bound.
// - One person reads, rates, snoozes, dismisses or reopens another's
//   notices, or names another's personal connection for their own brief.
// - What the model answers is taken as it is: a notice of a connection the
//   run never read, a link that runs script, more notices than the bound.
// - Settings take any shape, or rules pile up past their bound.
// - What is kept of a person outlives their erasure.

const idp = mockIdp();

/** Signing people in, chats and turns can be slow on CI. */
const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

const hourMs = 3_600_000;

/** `ms` from now, as ISO 8601. */
const fromNow = (ms: number): string => new Date(Date.now() + ms).toISOString();

/** Core's env with connect's calls, by method name, noted in `connect`. */
const countingConnect = () => {
  const connect: string[] = [];
  const counted: Env = {
    ...env,
    CONNECT: new Proxy(env.CONNECT, {
      get: (target, name): unknown => {
        const value: unknown = Reflect.get(target, name);
        return typeof value === "function"
          ? (...args: unknown[]): unknown => {
              connect.push(String(name));
              return Reflect.apply(value, target, args);
            }
          : value;
      },
    }),
  };
  return { counted, connect };
};

/** `person`'s brief once its run is no longer running. */
const settled = async (person: Person): Promise<HomeBriefView> =>
  await vi.waitFor(
    async () => {
      const view = await person.api.home.read();
      expect(view.runStatus).not.toBe("running");
      return view;
    },
    { timeout: 45_000, interval: 50 }
  );

/** A notice of `userId`'s for `dayKey`, kept as a brief would: its ID. */
const cardFor = async (userId: string, dayKey: string): Promise<string> => {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO home_brief_cards (id, user_id, day_key, kind, connection_id, source_id, source_name, source_logo, source_account, source_url, title, summary, payload_json, status, snooze_until, feedback, created_at, updated_at) VALUES (?, ?, ?, 'notice', NULL, 'mail', 'Mail', NULL, NULL, NULL, 'A notice', 'What it says', '{}', 'open', NULL, NULL, ?, ?)"
  )
    .bind(id, userId, dayKey, now, now)
    .run();
  return id;
};

/** How many rows of `userId`'s each Home brief table keeps. */
const keptOf = async (userId: string) => {
  const count = async (table: string) =>
    await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`)
      .bind(userId)
      .first<number>("n");
  return {
    preferences: await count("home_preferences"),
    runs: await count("home_brief_runs"),
    cards: await count("home_brief_cards"),
  };
};

/** The brief's answer, as the model gives it. */
const briefAnswer = (connectionId: string) =>
  says(
    JSON.stringify({
      summary: "One mail needs an answer today.",
      notices: [
        {
          connectionId,
          title: "Ben asked about INV-7",
          summary: "He wants to know when it is paid.",
          sourceUrl: "https://mail.example/messages/1",
          facts: [{ label: "From", value: "Ben" }],
        },
        // Of a connection the run never read: dropped.
        {
          connectionId: "connection-elsewhere",
          title: "Elsewhere",
          summary: "Not read by this run.",
        },
        // A link that would run script: kept without it.
        {
          connectionId,
          title: "A link",
          summary: "Its link isn't one to open.",
          sourceUrl: "data:text/html,<script>alert(1)</script>",
        },
      ],
    })
  );

const empty = { enabledConnectionIds: [], focusRules: [], muteRules: [] };
describe("the Home brief", slow, () => {
  it("writes the brief only when asked, through the person's own chat's reads, in a chat no surface of theirs shows, and reads it back asking nothing", async () => {
    const person = await signedInApi(idp, "user");
    const mail = await mailConnection([], mailWithSearch, {
      owner: person.userId,
    });
    await person.api.home.savePreferences(
      { ...empty, enabledConnectionIds: [mail.id] },
      empty
    );
    const provider = await fakeProvider(
      codeStep(
        `return await tools.connectionsCall({ connection: ${JSON.stringify(mail.id)}, action: "mail.search", input: { query: "today" } });`
      ),
      briefAnswer(mail.id)
    );

    // Reading Home asks no model and no connection, and starts nothing.
    const { counted, connect } = countingConnect();
    const { core } = await openRpc(person.session, { coreEnv: counted });
    const counting = core.authenticate();
    const before = await counting.home.read();
    expect({
      runStatus: before.runStatus,
      cards: before.cards,
      connect,
      model: provider.requests.length,
      searched: await mail.searched(),
    }).toStrictEqual({
      runStatus: "idle",
      cards: [],
      connect: [],
      model: 0,
      searched: [],
    });

    const asked = await person.api.home.refresh();
    expect(asked.runStatus).toBe("running");
    const view = await settled(person);
    const [first, second, ...more] = view.cards;
    expect({
      runStatus: view.runStatus,
      summaryText: view.summaryText,
      first: first && {
        connectionId: first.connectionId,
        title: first.title,
        source: first.source.id,
        payload: first.payload,
        status: first.status,
      },
      second: second?.title,
      more,
      // Read through the person's own connection, as their chat's code reads it.
      searched: await mail.searched(),
      nextRefreshAt: view.nextRefreshAt !== null,
    }).toStrictEqual({
      runStatus: "ready",
      summaryText: "One mail needs an answer today.",
      first: {
        connectionId: mail.id,
        title: "Ben asked about INV-7",
        payload: { facts: [{ label: "From", value: "Ben" }] },
        status: "open",
        source: "mail",
      },
      second: "A link",
      more: [],
      searched: ["today"],
      nextRefreshAt: true,
    });

    // Read back, still asking nothing.
    const requests = provider.requests.length;
    connect.length = 0;
    const after = await counting.home.read();
    const stored = await env.DB.prepare(
      "SELECT source_url FROM home_brief_cards WHERE user_id = ?"
    )
      .bind(person.userId)
      .all();
    expect({
      links: stored.results,
      cards: after.cards.length,
      connect,
      model: provider.requests.length,
    }).toStrictEqual({
      links: [{ source_url: null }, { source_url: null }],
      cards: 2,
      connect: [],
      model: requests,
    });

    // The brief's chat is the person's, held by its own object, so the
    // agent's work there is checked as in any chat of theirs; but no
    // surface of theirs shows it.
    const workspaceId = personalWorkspaceId(person.userId);
    const chatId = await workspace(env, workspaceId).ensureHomeBriefChat(
      person.userId
    );
    await requireWorkContext(
      env,
      chatAuthority({ agentId: chatAgentId, personId: person.userId }),
      {
        type: "chat",
        workspaceId: workspaceIdSchema.parse(workspaceId),
        chatId: chatIdSchema.parse(chatId),
      }
    );
    const [listed, archived, found, opened] = await Promise.all([
      person.api.chats.list(),
      person.api.chats.list({ archived: true }),
      person.api.chats.search("brief"),
      outcome(person.api.chats.summary(chatId)),
    ]);
    expect({ listed, archived, found, opened }).toStrictEqual({
      listed: [],
      archived: [],
      found: [],
      opened: "agent.chat_not_found",
    });
  });

  it("runs one brief for refreshes at once, and none again within its cooldown", async () => {
    const person = await signedInApi(idp, "user");
    const mail = await mailConnection([], mailWithSearch, {
      owner: person.userId,
    });
    await person.api.home.savePreferences(
      { ...empty, enabledConnectionIds: [mail.id] },
      empty
    );
    const provider = await fakeProvider(briefAnswer(mail.id));

    const [one, two] = await Promise.all([
      outcome(person.api.home.refresh()),
      outcome(person.api.home.refresh()),
    ]);
    const view = await settled(person);
    expect({
      one,
      two,
      runStatus: view.runStatus,
      // One turn, answered once: a second would have found no reply.
      model: provider.requests.length,
    }).toStrictEqual({ one: "ok", two: "ok", runStatus: "ready", model: 1 });

    await expect(outcome(person.api.home.refresh())).resolves.toBe(
      "home.refresh_cooldown"
    );
    expect(provider.requests).toHaveLength(1);
  });

  it("writes an empty brief at once, asking no model, for a person with no connection to read", async () => {
    const person = await signedInApi(idp, "user");
    const provider = await fakeProvider();

    const view = await person.api.home.refresh();
    expect({
      runStatus: view.runStatus,
      summaryText: view.summaryText,
      cards: view.cards,
      model: provider.requests.length,
      nextRefreshAt: view.nextRefreshAt,
    }).toStrictEqual({
      runStatus: "ready",
      summaryText: null,
      cards: [],
      model: 0,
      nextRefreshAt: null,
    });
  });

  it("keeps a person's brief theirs alone: nobody else reads, rates or sets aside their notices, or names their connection", async () => {
    const ann = await signedInApi(idp, "user");
    const bob = await signedInApi(idp, "admin");
    const annMail = await mailConnection([], mailWithSearch, {
      owner: ann.userId,
    });
    const { dayKey } = await ann.api.home.read();
    const card = await cardFor(ann.userId, dayKey);

    const refusals = await Promise.all([
      outcome(
        bob.api.home.savePreferences(
          {
            enabledConnectionIds: [annMail.id],
            focusRules: [],
            muteRules: [],
          },
          empty
        )
      ),
      outcome(
        bob.api.home.setFeedback({
          cardId: card,
          feedback: "down",
          muteRule: "Ann's mail",
        })
      ),
      outcome(
        bob.api.home.snooze({ cardId: card, snoozeUntil: fromNow(hourMs) })
      ),
      outcome(bob.api.home.dismiss({ cardId: card })),
      outcome(bob.api.home.reopen({ cardId: card })),
    ]);
    const [bobs, anns] = await Promise.all([
      bob.api.home.read(),
      ann.api.home.read(),
    ]);
    expect({
      refusals,
      bobCards: bobs.cards,
      bobMutes: bobs.preferences.muteRules,
      ann: anns.cards.map(({ id, status, feedback }) => ({
        id,
        status,
        feedback,
      })),
    }).toStrictEqual({
      refusals: [
        "home.connection_not_accessible",
        "home.card_not_found",
        "home.card_not_found",
        "home.card_not_found",
        "home.card_not_found",
      ],
      bobCards: [],
      bobMutes: [],
      ann: [{ id: card, status: "open", feedback: null }],
    });
  });

  it("saves what a person chose, refuses any other shape, and keeps their feedback with what they leave out", async () => {
    const person = await signedInApi(idp, "user");
    const mail = await mailConnection([], mailWithSearch, {
      owner: person.userId,
    });
    const saved = await person.api.home.savePreferences(
      {
        enabledConnectionIds: [mail.id],
        focusRules: ["  Invoices  "],
        muteRules: ["Newsletters"],
      },
      empty
    );
    await expect(
      outcome(person.api.home.savePreferences(empty, empty))
    ).resolves.toBe("home.invalid_preferences");
    const tooMany = Array.from(
      { length: homeBriefLimits.maxRulesPerList + 1 },
      (_, index) => `rule ${index}`
    );
    const refused = await Promise.all(
      [
        { enabledConnectionIds: [], focusRules: tooMany, muteRules: [] },
        {
          enabledConnectionIds: [],
          focusRules: ["x".repeat(homeBriefLimits.maxRuleLength + 1)],
          muteRules: [],
        },
        { enabledConnectionIds: [], focusRules: ["A", "a"], muteRules: [] },
        {
          enabledConnectionIds: [mail.id, mail.id],
          focusRules: [],
          muteRules: [],
        },
        { enabledConnectionIds: [], focusRules: [], muteRules: [], more: 1 },
      ].map(
        async (prefs) =>
          // SAFETY: shapes the API refuses, as a page could send them.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          await outcome(person.api.home.savePreferences(prefs as never, saved))
      )
    );
    expect({ saved, refused }).toStrictEqual({
      saved: {
        enabledConnectionIds: [mail.id],
        focusRules: ["Invoices"],
        muteRules: ["Newsletters"],
      },
      refused: Array.from({ length: 5 }, () => "home.invalid_preferences"),
    });

    const { dayKey } = await person.api.home.read();
    const card = await cardFor(person.userId, dayKey);
    const up = await person.api.home.setFeedback({
      cardId: card,
      feedback: "up",
    });
    const down = await person.api.home.setFeedback({
      cardId: card,
      feedback: "down",
      muteRule: "Calendar reminders",
    });
    // The same rule again, in another case: kept once.
    const again = await person.api.home.setFeedback({
      cardId: card,
      feedback: null,
      muteRule: "calendar REMINDERS",
    });
    const [view, invalid] = await Promise.all([
      person.api.home.read(),
      outcome(
        // SAFETY: feedback the API refuses, as a page could send it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        person.api.home.setFeedback({ cardId: card, feedback: "meh" } as never)
      ),
    ]);
    expect({
      up: up.feedback,
      down: down.preferences.muteRules,
      again: again.preferences.muteRules,
      kept: view.cards.map(({ feedback }) => feedback),
      invalid,
    }).toStrictEqual({
      up: "up",
      down: ["Newsletters", "Calendar reminders"],
      again: ["Newsletters", "Calendar reminders"],
      kept: [null],
      invalid: "home.invalid_feedback",
    });

    // Leaving out more than the bound is refused.
    await person.api.home.savePreferences(
      {
        enabledConnectionIds: [],
        focusRules: [],
        muteRules: tooMany.slice(0, homeBriefLimits.maxRulesPerList),
      },
      view.preferences
    );
    await expect(
      outcome(
        person.api.home.setFeedback({
          cardId: card,
          feedback: "down",
          muteRule: "One more",
        })
      )
    ).resolves.toBe("home.rules_limit_reached");
    const afterRefusal = await person.api.home.read();
    expect(afterRefusal.cards[0]?.feedback).toBeNull();
  });

  it("snoozes a notice within its bounds, brings it back once its snooze runs out, and dismisses and reopens it", async () => {
    const person = await signedInApi(idp, "user");
    const { dayKey } = await person.api.home.read();
    const card = await cardFor(person.userId, dayKey);

    const bounds = await Promise.all(
      [
        fromNow(1000),
        fromNow(homeBriefLimits.maxSnoozeMs + hourMs),
        "soon",
      ].map(
        async (snoozeUntil) =>
          await outcome(person.api.home.snooze({ cardId: card, snoozeUntil }))
      )
    );
    const snoozed = await person.api.home.snooze({
      cardId: card,
      snoozeUntil: fromNow(hourMs),
    });
    // A company day passes while the reminder is still pending.
    await env.DB.prepare(
      "UPDATE home_brief_cards SET day_key = '2000-01-01' WHERE id = ?"
    )
      .bind(card)
      .run();
    const carried = await person.api.home.read();
    expect(carried.cards.map(({ status }) => status)).toStrictEqual([
      "snoozed",
    ]);
    // Its snooze ran out.
    await env.DB.prepare(
      "UPDATE home_brief_cards SET snooze_until = ? WHERE id = ?"
    )
      .bind(Date.now() - 1000, card)
      .run();
    const lapsed = await person.api.home.read();
    const dismissed = await person.api.home.dismiss({ cardId: card });
    const reopened = await person.api.home.reopen({ cardId: card });
    const afterReopen = await person.api.home.read();
    expect({
      visible: afterReopen.cards.map(({ id }) => id),
      bounds,
      snoozed: snoozed.status,
      lapsed: lapsed.cards.map(({ status, snoozeUntil }) => ({
        status,
        snoozeUntil,
      })),
      dismissed: dismissed.status,
      reopened: { status: reopened.status, snoozeUntil: reopened.snoozeUntil },
    }).toStrictEqual({
      visible: [card],
      bounds: [
        "home.invalid_snooze",
        "home.invalid_snooze",
        "home.invalid_snooze",
      ],
      snoozed: "snoozed",
      lapsed: [{ status: "open", snoozeUntil: null }],
      dismissed: "dismissed",
      reopened: { status: "open", snoozeUntil: null },
    });
  });

  it("erases a person's brief with them: what they chose, their run and its notices", async () => {
    const admin = await signedInApi(idp, "admin");
    const gone = await signedInApi(idp, "user");
    await fakeProvider();
    await gone.api.home.savePreferences(
      {
        enabledConnectionIds: [],
        focusRules: ["Invoices"],
        muteRules: [],
      },
      empty
    );
    const view = await gone.api.home.refresh();
    await cardFor(gone.userId, view.dayKey);
    const before = await keptOf(gone.userId);

    await admin.api.members.remove(gone.userId);
    await admin.api.members.erase(gone.userId, String(gone.person.name));
    expect({ before, after: await keptOf(gone.userId) }).toStrictEqual({
      before: { preferences: 1, runs: 1, cards: 1 },
      after: { preferences: 0, runs: 0, cards: 0 },
    });
  });
});
