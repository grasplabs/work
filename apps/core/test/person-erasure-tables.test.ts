import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { organizationId } from "../src/auth/auth.ts";
import { chatsOf } from "../src/chat-source-keys.ts";
import { erasureInventory } from "../src/person-erasure-inventory.ts";
import {
  channelWorkspaceId,
  personalWorkspaceId,
} from "../src/personal-workspace.ts";
import { finishedByTheClock } from "./brain-own-store.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";

// Every table of core's database that the inventory files as erased
// (person-erasure-inventory.ts), but for the two whose rows stay
// (`rowsStay`), holds a row of the person here, and none once they are
// erased. A table filed there that has no seed below fails.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A row to insert, by column. */
type Row = Record<string, string | number | null>;

/** What a person's rows are made of. */
interface Seeding {
  userId: string;
  email: string;
  /** In every row that has room for it, and nobody else's. */
  tag: string;
  now: number;
  /** Late enough that no clock task finds the row due meanwhile. */
  later: number;
  /** The user ID of a colleague who invited them. */
  inviter: string;
}

const seedingOf = (
  { userId, person }: Person,
  { userId: inviter }: Person
): Seeding => {
  const now = Date.now();
  return {
    userId,
    email: String(person.email),
    tag: `seed-${userId}`,
    now,
    later: now + 86_400_000,
    inviter,
  };
};

/** The company's own rows that a person's rows refer to, by their tag. */
const companyRows = ({ tag, now, later }: Seeding): [string, Row][] => [
  [
    "teams",
    {
      id: tag,
      name: tag,
      member_count: 0,
      organization_id: organizationId,
      created_at: now,
    },
  ],
  [
    "apps",
    {
      id: tag,
      name: tag,
      description: "",
      owner_id: "someone",
      created_at: now,
    },
  ],
  [
    "app_webhooks",
    {
      id: tag,
      app_id: tag,
      url: "https://hooks.example/forms",
      events: "[]",
      created_by: "someone",
      created_at: now,
    },
  ],
  [
    "workflow_resources",
    { id: tag, name: tag, owner_id: "someone", created_at: now },
  ],
  [
    "workflow_start_receipts",
    {
      id: tag,
      invoker_type: "person",
      invoker_id: "someone",
      idempotency_key: tag,
      workflow_resource_id: tag,
      workflow_resource_version: 1,
      manifest_hash: "m",
      principal_id: "someone",
      authority_generation: 1,
      input_hash: "h",
      created_at: now,
    },
  ],
  [
    "workflow_resource_runs",
    {
      id: tag,
      workflow_resource_id: tag,
      version: 1,
      manifest_hash: "m",
      build_hash: "b",
      principal_id: "someone",
      status: "complete",
      created_at: now,
    },
  ],
  [
    "workflow_decisions",
    {
      id: tag,
      resource_run_id: tag,
      step: "task:ask",
      deciders: "person:someone",
      description: "Approve?",
      status: "approved",
      opened_at: now,
      expires_at: later,
    },
  ],
];

/**
 * A person's row in each table their removal empties, before their
 * erasure. Signing in made their `members` row.
 */
const seedsBeforeRemoval: Record<string, (of: Seeding) => Row | null> = {
  members: () => null,
  team_members: ({ userId, tag, now }) => ({
    id: tag,
    team_id: tag,
    user_id: userId,
    membership_key: tag,
    created_at: now,
  }),
  directory_memberships: ({ tag }) => ({ membership_key: tag }),
  team_pins: ({ userId, tag, now }) => ({
    team_id: tag,
    user_id: userId,
    kept: 1,
    pinned_at: now,
  }),
};

/**
 * A person's row in each table their erasure empties. In the order they are
 * inserted, a row after the one it refers to.
 */
const seeds: Record<string, (of: Seeding) => Row | Row[] | Promise<Row>> = {
  sessions: ({ userId, tag, now, later }) => ({
    id: tag,
    token: tag,
    user_id: userId,
    expires_at: later,
    created_at: now,
    updated_at: now,
  }),
  accounts: ({ userId, email, tag, now }) => ({
    id: tag,
    account_id: tag,
    provider_id: "seeded",
    user_id: userId,
    verified_email: email,
    created_at: now,
    updated_at: now,
  }),
  personal_accounts: ({ userId, tag }) => ({
    connection_id: tag,
    user_id: userId,
  }),
  personal_ai_settings: ({ userId, now }) => ({
    user_id: userId,
    enabled: 1,
    updated_at: now,
  }),
  source_reader_tokens: ({ userId, tag, now }) => ({
    key: tag,
    person: userId,
    token: tag,
    created_at: now,
  }),
  sign_in_addresses: ({ userId, tag }) => ({
    user_id: userId,
    address: `${tag}@acme.test`,
  }),
  directory_people: ({ userId, tag }) => ({
    provider: "microsoft",
    tenant: "tenant",
    account_id: tag,
    department: "",
    enabled: 1,
    user_id: userId,
  }),
  directory_group_members: ({ tag }) => ({
    provider: "microsoft",
    tenant: "tenant",
    group_id: "group",
    account_id: tag,
  }),
  channel_accounts: ({ userId, tag, now }) => ({
    id: tag,
    platform: "slack",
    platform_user_id: tag,
    user_id: userId,
    linked_at: now,
    linked_how: "link",
  }),
  channel_links: ({ userId, tag, now, later }) => ({
    secret_hash: tag,
    platform: "slack",
    platform_user_id: tag,
    name: tag,
    email_hash: "h",
    created_at: now,
    expires_at: later,
    used_at: now,
    used_by: userId,
  }),
  channel_conversations: ({ userId, tag, now }) => ({
    platform: "slack",
    thread_id: tag,
    user_id: userId,
    created_at: now,
    last_message_at: now,
  }),
  channel_threads: ({ userId, tag, now }) => ({
    user_id: userId,
    platform: "slack",
    thread_id: tag,
    chat_id: crypto.randomUUID(),
    direct: 1,
    created_at: now,
  }),
  chat_workflow_offers: ({ userId, tag, now, later }) => ({
    id: tag,
    user_id: userId,
    workspace_id: personalWorkspaceId(userId),
    chat_id: tag,
    workflow_id: tag,
    workflow_name: "Report",
    input: "{}",
    created_at: now,
    expires_at: later,
  }),
  invitations: ({ email, tag, now, later, inviter }) => ({
    id: tag,
    organization_id: organizationId,
    // Its case is whatever the admin typed.
    email: email.toUpperCase(),
    status: "accepted",
    expires_at: later,
    created_at: now,
    inviter_id: inviter,
  }),
  notifications: ({ userId, tag, now }) => ({
    id: tag,
    person_id: userId,
    type: "app_shared",
    created_at: now,
    updated_at: now,
  }),
  home_item_state: ({ userId, tag, now }) => ({
    user_id: userId,
    item_id: tag,
    status: "dismissed",
    updated_at: now,
  }),
  home_brief_due: ({ userId, now, later }) => ({
    user_id: userId,
    due_at: later,
    marked_at: now,
  }),
  stephen_requests: ({ userId, tag }) => ({
    id: tag,
    day: new Date().toISOString().slice(0, 10),
    place: "slack",
    person_id: userId,
    kind: "question",
    outcome: "answered",
    tools: "[]",
    missing: "[]",
  }),
  stephen_request_cards: ({ tag, now }) => ({
    key: tag,
    request_id: tag,
    created_at: now,
  }),
  brain_sync_sources: ({ userId, tag, now, later }) => ({
    connection_id: tag,
    feed: "mail",
    place: "inbox",
    person_id: userId,
    provider: "microsoft",
    account: tag,
    listing: 1,
    listing_open: 0,
    due_at: later,
    last_success_at: now,
    added: 0,
    changed: 0,
    removed: 0,
    relisting: 0,
    relist_at: later,
    leaves_owed: 0,
    dropped: 0,
    relist_catch_up: 0,
  }),
  brain_sync_items: ({ tag }) => ({
    connection_id: tag,
    feed: "mail",
    item_id: tag,
    place: "inbox",
    key: tag,
    generation: 1,
    store: "own",
    listing: 1,
  }),
  brain_sync_picks: ({ userId, tag }) => ({
    connection_id: tag,
    feed: "mail",
    version: 1,
    places: "[]",
    person_id: userId,
  }),
  brain_sync_sequences: ({ tag }) => ({
    connection_id: tag,
    feed: "mail",
    place: "inbox",
    sequence: 1,
    source: tag,
  }),
  capture_generations: ({ userId, tag }) => ({
    source_id: tag,
    person_id: userId,
    connection_id: tag,
    generation: 1,
    forgotten: 0,
    erasing: 0,
    revision: 1,
  }),
  capture_consents: ({ userId, tag }) => ({
    connection_id: tag,
    revision: 1,
    consent: "{}",
    person_id: userId,
  }),
  agents: ({ userId, tag, now }) => ({
    id: tag,
    name: tag,
    face: "orb",
    job: "Answers",
    state: "draft",
    owner_id: userId,
    made_by: userId,
    made_at: now,
    changed_by: userId,
    changed_at: now,
  }),
  agent_documents: ({ userId, tag, now }) => ({
    id: tag,
    agent_id: tag,
    name: "Notes",
    type: "text/plain",
    bytes: 1,
    text: "a",
    added_by: userId,
    added_at: now,
  }),
  agent_apps: ({ userId, tag, now }) => ({
    agent_id: tag,
    app: "mail",
    name: "Mail",
    state: "on",
    source: "person",
    changed_by: userId,
    changed_at: now,
  }),
  // For an agent of the company's: their own agents' go with the agent.
  agent_wakes: ({ userId, tag, now }) => ({
    id: tag,
    agent_id: "company-agent",
    cron: "0 9 * * *",
    time_zone: "Europe/Amsterdam",
    person_id: userId,
    opening: "Good morning",
    state: "paused",
    made_by: "someone",
    made_at: now,
    changed_by: "someone",
    changed_at: now,
  }),
  agent_held_starts: ({ userId, tag, now, later }) => ({
    id: tag,
    workspace_id: personalWorkspaceId(userId),
    chat_id: tag,
    agent_id: tag,
    person_id: userId,
    workflow_resource_id: tag,
    input_hash: "h",
    key: tag,
    created_at: now,
    expires_at: later,
  }),
  // Of a chat of theirs in Work, and of one in a chat app.
  chat_audiences: ({ userId, tag, now }) =>
    [personalWorkspaceId(userId), channelWorkspaceId(userId)].map(
      (workspaceId) => ({
        workspace_id: workspaceId,
        chat_id: tag,
        members: "[]",
        outsiders: 0,
        updated_at: now,
      })
    ),
  workflow_decision_confirmations: ({ userId, tag, now, later }) => ({
    token_hash: tag,
    decision_id: tag,
    user_id: userId,
    context_fingerprint: "c",
    response_fingerprint: "r",
    created_at: now,
    expires_at: later,
  }),
  skill_shares: ({ userId, tag, now }) => ({
    id: tag,
    name: tag,
    text: "Theirs",
    requested_by: userId,
    requested_at: now,
    status: "pending",
  }),
  skill_deletions: ({ userId, tag }) => ({ person_id: userId, name: tag }),
  app_webhook_deliveries: ({ userId, tag, now }) => ({
    id: tag,
    webhook_id: tag,
    app_id: tag,
    event: "form.submitted",
    dedupe: tag,
    occurred_at: now,
    delivered_at: now,
    outcome: "delivered",
    person_id: userId,
  }),
  app_frame_codes: ({ userId, tag, later }) => ({
    hash: tag,
    use: "open",
    app_id: tag,
    user_id: userId,
    grant: "{}",
    expires_at: later,
  }),
  brain_hand_overs: ({ userId, tag, now }) => ({
    producer: "chat",
    source_id: `${chatsOf(userId)}${crypto.randomUUID()}/1`,
    noting: tag,
    noted_at: now,
    // On its way, so no clock task ends it first.
    relayed_at: now,
  }),
  // Keyed by a hash of whose store it is (brain/stores.ts).
  brain_own_stores: async ({ userId, now }) => ({
    store: await sha256Hex(userId),
    reported_at: now,
    waiting: 0,
    parked: 0,
    failing: 0,
    not_rebuilt: 0,
    near_limit: 0,
  }),
};

/**
 * The erased tables whose rows stay, with nothing of the person in them but
 * their ID and name (`users`, tested in person-erasure.test.ts) or who asked
 * taken off (`teammate_drafts`, cleared by the teammate that holds the
 * draft, tested in teammates.test.ts).
 */
const rowsStay = ["users", "teammate_drafts"];

/** Core's tables the inventory files as erased. */
const erasedTables = Object.entries(erasureInventory).flatMap(([table, kind]) =>
  table.startsWith("core.") && "erased" in kind
    ? [table.slice("core.".length)]
    : []
);

const seededTables = [
  ...Object.keys(seedsBeforeRemoval),
  ...Object.keys(seeds),
];

const insert = async (table: string, row: Row): Promise<void> => {
  const columns = Object.keys(row);
  await env.DB.prepare(
    `INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
  )
    .bind(...Object.values(row))
    .run();
};

/** Inserts the rows of `of` before their removal. */
const seedBeforeRemoval = async (of: Seeding): Promise<void> => {
  for (const [table, row] of companyRows(of)) {
    // oxlint-disable-next-line no-await-in-loop -- a row after the one it refers to
    await insert(table, row);
  }
  for (const [table, seed] of Object.entries(seedsBeforeRemoval)) {
    const row = seed(of);
    if (row !== null) {
      // oxlint-disable-next-line no-await-in-loop -- a row after the one it refers to
      await insert(table, row);
    }
  }
};

/** Inserts the rows of `of` in the tables their erasure empties. */
const seed = async (of: Seeding): Promise<void> => {
  for (const [table, rowsOf] of Object.entries(seeds)) {
    // oxlint-disable-next-line no-await-in-loop -- a row after the one it refers to
    for (const row of [await rowsOf(of)].flat()) {
      // oxlint-disable-next-line no-await-in-loop -- a row after the one it refers to
      await insert(table, row);
    }
  }
};

/** How many rows of each seeded table name `of` in any column: only those with one. */
const rowsNaming = async (of: Seeding): Promise<Record<string, number>> => {
  const names = [of.userId, of.email.toLowerCase(), await sha256Hex(of.userId)];
  const read = await env.DB.batch(
    seededTables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`))
  );
  return Object.fromEntries(
    seededTables.flatMap((table, index) => {
      const naming = (read[index]?.results ?? []).filter((row) => {
        const text = JSON.stringify(row).toLowerCase();
        return names.some((name) => text.includes(name.toLowerCase()));
      });
      return naming.length > 0 ? [[table, naming.length]] : [];
    })
  );
};

describe("the tables erasing a person empties", () => {
  it("has a seed for every table the inventory files as erased", () => {
    expect([...seededTables, ...rowsStay].toSorted()).toStrictEqual(
      erasedTables.toSorted()
    );
  });

  it("leaves no row of theirs in any of them, and every row of someone else's", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const theirs = seedingOf(person, admin);
    const others = seedingOf(other, admin);
    await seedBeforeRemoval(theirs);
    await seedBeforeRemoval(others);
    await seed(others);
    const beforeRemoval = await rowsNaming(theirs);
    const othersBefore = await rowsNaming(others);

    await admin.api.members.remove(person.userId);
    // After their removal, which empties some of these tables too: each is
    // the erasure's to empty, whatever came back since.
    await seed(theirs);
    const beforeErasure = await rowsNaming(theirs);
    await admin.api.members.erase(person.userId, String(person.person.name));
    await finishedByTheClock(person.userId);

    expect({
      beforeRemoval: Object.keys(beforeRemoval).filter((table) =>
        Object.hasOwn(seedsBeforeRemoval, table)
      ),
      beforeErasure: Object.keys(beforeErasure),
      after: await rowsNaming(theirs),
      othersBefore: Object.keys(othersBefore),
      othersAfter: await rowsNaming(others),
    }).toStrictEqual({
      beforeRemoval: Object.keys(seedsBeforeRemoval),
      beforeErasure: Object.keys(seeds),
      after: {},
      othersBefore: seededTables,
      othersAfter: othersBefore,
    });
  });
});
