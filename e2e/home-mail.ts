import { randomUUID } from "node:crypto";

import {
  homeBriefFormat,
  homeBriefSchema,
  homePreparedSchema,
} from "@grasp-os/shared/home-preferences";
import type {
  HomeBrief,
  HomePrepared,
  HomeRecipients,
} from "@grasp-os/shared/home-preferences";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { execute, executeInObject, quoted } from "./connections-seed.ts";
import { apiOf } from "./people.ts";
import type { Person } from "./people.ts";

/** A list as Cap'n Web writes it: in a list of its own, to tell it from its other values. */
const listSchema = z
  .tuple([z.array(z.string())])
  .transform(([addresses]) => addresses);

/** A call of `home.sendReply` as Cap'n Web writes it (core-answers.ts). */
const callSchema = z.tuple([
  z.string(),
  z.tuple([
    z.literal("pipeline"),
    z.number(),
    z.array(z.string()),
    z.tuple([
      z.object({
        recipients: z.object({
          to: listSchema,
          cc: listSchema,
          bcc: listSchema,
        }),
      }),
    ]),
  ]),
]);

// A mail on a person's Home with its reply ready, as a brief that was made
// leaves them (core's home-brief.ts, home-drafts.ts): on a mailbox of the
// person's own, in their own Workspace object. The local stack reaches no
// mailbox to sync, and what the models make of a mail is core's own tests'.

/** A mailbox of `person`'s own, connected, as connect keeps it: its connection's ID. */
export const ownMailbox = async (
  person: Person,
  account: string
): Promise<string> => {
  const connection = randomUUID();
  const now = String(Date.now());
  await execute(
    `INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, account_name, account_email, connected_by, created_at, updated_at) VALUES (${[
      quoted(connection),
      quoted("microsoft"),
      quoted("personal"),
      quoted(person.userId),
      quoted("active"),
      quoted("native"),
      quoted("microsoft-365"),
      quoted(`account-${connection}`),
      quoted(account),
      quoted(account),
      quoted(person.userId),
      now,
      now,
    ].join(", ")})`
  );
  return connection;
};

/**
 * Lets Grasp write to others for `person` alone, as an admin's choice for a
 * team of theirs, beside those another scene chose: Send is then there to
 * press. Nothing leaves: their mailbox (`ownMailbox`) has no account behind it.
 */
export const maySend = async (person: Person): Promise<void> => {
  const team = randomUUID();
  const now = String(Date.now());
  await execute(
    [
      `INSERT INTO teams (id, name, organization_id, created_at) SELECT ${quoted(team)}, ${quoted(`Senders ${team}`)}, id, ${now} FROM organizations LIMIT 1`,
      `INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (${quoted(randomUUID())}, ${quoted(team)}, ${quoted(person.userId)}, ${now})`,
      `INSERT INTO tool_class_settings (tool_class, who, teams, changed_by, changed_at) VALUES ('reach-others', 'teams', ${quoted(JSON.stringify([team]))}, 'e2e', ${now}) ON CONFLICT (tool_class) DO UPDATE SET who = excluded.who, teams = json_insert(teams, '$[#]', ${quoted(team)})`,
    ].join("; "),
    "core"
  );
};

/** Who each reply `page` gives to core goes to, as its calls say it: from before it opens. */
export const repliesOf = (page: Page): HomeRecipients[] => {
  const replies: HomeRecipients[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      const said = String(payload);
      if (said.includes('"sendReply"')) {
        const call = callSchema.parse(JSON.parse(said));
        replies.push(call[1][3][0].recipients);
      }
    });
  });
  return replies;
};

/** Runs `queries` in `person`'s own Workspace object. */
const inWorkspace = async (
  person: Person,
  queries: { sql: string; params: unknown[] }[]
): Promise<void> => {
  await executeInObject("Workspace", `person:${person.userId}`, queries);
};

/** A reply ready to `recipients`, as the draft `revision`, kept as core does: with what it rests on (home-brief-cache.ts `keptPreparedSchema`), here nothing. */
const reply = (
  revision: string,
  recipients: HomeRecipients
): HomePrepared & { pins: unknown[] } => ({
  ...homePreparedSchema.parse({
    revision,
    confidence: "high",
    whyContext: null,
    recommendation: null,
    reply: "Hi Lena,\n\nTuesday works.",
    decline: null,
    options: [],
    ask: null,
    slots: [],
    followUps: [],
    recipients,
    sender: recipients.to[0] ?? null,
    sources: [],
  }),
  pins: [],
});

/**
 * Puts a mail on `person`'s Home, its reply ready to `recipients`, and one
 * for each of `others`, by subject, after it, with the same reply ready.
 * `redraft` has the next run of their brief make that reply anew, to
 * others, while Home is open: from the first `making` until `made`, Home
 * sees it under way.
 */
export const mailFor = async (
  person: Person,
  subject: string,
  recipients: HomeRecipients,
  others: readonly string[] = []
) => {
  const connectionId = await ownMailbox(person, `${randomUUID()}@acme.test`);
  const now = new Date();
  const mails = [subject, ...others].map((about) => ({
    about,
    key: `mail:${connectionId}/${randomUUID()}`,
  }));
  const at = now.toISOString();
  const brief: HomeBrief = homeBriefSchema.parse({
    format: homeBriefFormat,
    madeAt: at,
    since: new Date(now.getTime() - 24 * 60 * 60_000).toISOString(),
    entries: mails.map(({ about, key }, index) => ({
      kind: "reply",
      key,
      text: about,
      at,
      latestAt: at,
      cites: [{ key: `sync:${connectionId}/${index + 1}/mail`, connectionId }],
      dismissLabel: null,
      card: "needs_reply",
      priority: Math.min(index + 1, 5),
      consultSkills: [],
      skills: "",
      needsCalendar: false,
      needsBrain: false,
      earlier: [],
      written: [],
      declineSuitable: false,
      thread: `thread-${index}`,
      version: 1,
      bodyLength: 31,
      people: recipients.to,
      related: [],
      from: "Lena de Vries",
      subject: about,
      summary: null,
      snippet: "Can you come by next Tuesday?",
      mailUrl: null,
      messages: 1,
    })),
    sources: [],
    unreachable: 0,
  });
  await inWorkspace(person, [
    {
      // Refreshed just now: nothing makes it anew beside the test.
      sql: "INSERT INTO home_briefs (id, brief, made_by, auto_refreshed_at) VALUES (1, ?, 'e2e', ?) ON CONFLICT (id) DO UPDATE SET brief = excluded.brief, claim = NULL, claimed_at = NULL, auto_refreshed_at = excluded.auto_refreshed_at",
      params: [JSON.stringify(brief), now.getTime()],
    },
  ]);
  const { core, api } = apiOf(person);
  const states = new Map<string, string>();
  try {
    const { items } = await api.waiting.list();
    for (const item of items) {
      if (item.kind === "brief" && item.state !== null) {
        states.set(item.entry.key, item.state);
      }
    }
  } finally {
    core[Symbol.dispose]();
  }
  await inWorkspace(
    person,
    mails.map(({ about, key }) => {
      const state = states.get(key);
      if (state === undefined) {
        throw new Error(`The mail “${about}” isn't on Home`);
      }
      return {
        sql: "INSERT INTO home_cards (card_key, state, prepared) VALUES (?, ?, ?)",
        params: [key, state, JSON.stringify(reply("first", recipients))],
      };
    })
  );
  return {
    /** A run makes their brief from now on. */
    making: async () => {
      await inWorkspace(person, [
        {
          sql: "UPDATE home_briefs SET claim = 'e2e', claimed_at = ? WHERE id = 1",
          params: [Date.now()],
        },
      ]);
    },
    /** It is done, and the reply was drafted anew to `next`. */
    made: async (next: HomeRecipients) => {
      await inWorkspace(person, [
        {
          sql: "UPDATE home_cards SET prepared = ? WHERE card_key = ?",
          params: [JSON.stringify(reply("second", next)), mails[0]?.key],
        },
        {
          sql: "UPDATE home_briefs SET claim = NULL, claimed_at = NULL WHERE id = 1",
          params: [],
        },
      ]);
    },
  };
};
