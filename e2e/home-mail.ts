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

import { execute, executeInObject, quoted } from "./connections-seed.ts";
import { apiOf } from "./people.ts";
import type { Person } from "./people.ts";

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
    `INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, account_name, connected_by, created_at, updated_at) VALUES (${[
      quoted(connection),
      quoted("microsoft"),
      quoted("personal"),
      quoted(person.userId),
      quoted("active"),
      quoted("native"),
      quoted("microsoft-365"),
      quoted(`account-${connection}`),
      quoted(account),
      quoted(person.userId),
      now,
      now,
    ].join(", ")})`
  );
  return connection;
};

/** Runs `queries` in `person`'s own Workspace object. */
const inWorkspace = async (
  person: Person,
  queries: { sql: string; params: unknown[] }[]
): Promise<void> => {
  await executeInObject("Workspace", `person:${person.userId}`, queries);
};

/** A reply ready to `recipients`, as the draft `revision`. */
const reply = (revision: string, recipients: HomeRecipients): HomePrepared =>
  homePreparedSchema.parse({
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
  });

/**
 * Puts one mail on `person`'s Home, its reply ready to `recipients`.
 * `redraft` has the next run of their brief make that reply anew, to
 * others, while Home is open: from the first `making` until `made`, Home
 * sees it under way.
 */
export const mailFor = async (
  person: Person,
  subject: string,
  recipients: HomeRecipients
) => {
  const connectionId = await ownMailbox(person, `${randomUUID()}@acme.test`);
  const now = new Date();
  const key = `mail:${connectionId}/${randomUUID()}`;
  const at = now.toISOString();
  const brief: HomeBrief = homeBriefSchema.parse({
    format: homeBriefFormat,
    madeAt: at,
    since: new Date(now.getTime() - 24 * 60 * 60_000).toISOString(),
    entries: [
      {
        kind: "reply",
        key,
        text: subject,
        at,
        latestAt: at,
        cites: [{ key: `sync:${connectionId}/1/mail`, connectionId }],
        dismissLabel: null,
        card: "needs_reply",
        priority: 1,
        consultSkills: [],
        skills: "",
        needsCalendar: false,
        declineSuitable: false,
        thread: "thread-1",
        version: 1,
        bodyLength: 31,
        people: recipients.to,
        related: [],
        from: "Lena de Vries",
        subject,
        summary: null,
        snippet: "Can you come by next Tuesday?",
        mailUrl: null,
        messages: 1,
      },
    ],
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
  let state: string;
  try {
    const { items } = await api.waiting.list();
    const item = items.find(
      (each) => each.kind === "brief" && each.entry.key === key
    );
    if (item?.kind !== "brief" || item.state === null) {
      throw new Error(`The mail “${subject}” isn't on Home`);
    }
    ({ state } = item);
  } finally {
    core[Symbol.dispose]();
  }
  await inWorkspace(person, [
    {
      sql: "INSERT INTO home_cards (card_key, state, prepared) VALUES (?, ?, ?)",
      params: [key, state, JSON.stringify(reply("first", recipients))],
    },
  ]);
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
          params: [JSON.stringify(reply("second", next)), key],
        },
        {
          sql: "UPDATE home_briefs SET claim = NULL, claimed_at = NULL WHERE id = 1",
          params: [],
        },
      ]);
    },
  };
};
