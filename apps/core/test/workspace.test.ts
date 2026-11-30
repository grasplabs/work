import { chatIdSchema } from "@grasp-os/shared/ids";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { ChatSearchIndex } from "../src/chat-search-index.ts";
import { migrateOnWake } from "../src/db/migrate.ts";
import type { Migrations } from "../src/db/migrate.ts";
import migrations from "../src/db/workspace/migrations/migrations.js";
import { workspace } from "../src/durable-objects.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";

/** A new person's own workspace, as `stub`, its chats to be theirs. */
const newWorkspace = () => {
  const person = `person-${crypto.randomUUID()}`;
  return { stub: workspace(env, personalWorkspaceId(person)), person };
};

/** The migrations the previous release shipped: all but the newest. */
const previousRelease: Migrations = {
  journal: { entries: migrations.journal.entries.slice(0, -1) },
  migrations: migrations.migrations,
};

/**
 * The migrations before this release's hard cut of the chats kept before
 * each chat's own object held its transcript (`0049`), which deletes them:
 * what an older migration's test reads its rows by.
 */
const beforeTheCut: Migrations = {
  journal: {
    entries: migrations.journal.entries.filter(
      ({ tag }) => tag < "0049_chat_list_and_search"
    ),
  },
  migrations: migrations.migrations,
};

/** A release that adds one migration after this release's. */
const withMigration = (tag: string, sql: string, idx?: number): Migrations => {
  const next = idx ?? migrations.journal.entries.length;
  return {
    journal: { entries: [...migrations.journal.entries, { idx: next, tag }] },
    migrations: {
      ...migrations.migrations,
      [`m${String(next).padStart(4, "0")}`]: sql,
    },
  };
};

/** A release after this one, which adds a column the code doesn't know yet. */
const nextRelease = (): Migrations =>
  withMigration(
    "next_release",
    "ALTER TABLE `chats` ADD `pinned` integer DEFAULT 0 NOT NULL;"
  );

/** Replaces the object's storage with what `release` would have left. */
const migrateTo = async (
  stub: ReturnType<typeof newWorkspace>["stub"],
  release: Migrations,
  { fromScratch }: { fromScratch: boolean }
) => {
  await runInDurableObject(stub, async (_instance, state) => {
    if (fromScratch) {
      await state.storage.deleteAll();
    }
    migrateOnWake(state, release);
  });
  await evictDurableObject(stub);
};

describe("Workspace schema", () => {
  it("migrates a fresh workspace before its first call", async () => {
    const { stub, person } = newWorkspace();
    const chat = await stub.createChat("Plans", person);
    expect(chat).toMatchObject({ title: "Plans" });
  });

  it("migrates a workspace on the previous release's schema when it wakes up", async () => {
    const { stub, person } = newWorkspace();
    await migrateTo(stub, previousRelease, { fromScratch: true });

    const chat = await stub.createChat("Plans", person);
    expect(chat).toMatchObject({ title: "Plans" });
  });

  it("ends the hidden chats the release before kept for a chat app's conversations, keeps their IDs and search entries from any chat in Grasp, and leaves a chat in Grasp and a deletion under way", async () => {
    const { stub, person } = newWorkspace();
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAll();
      migrateOnWake(state, previousRelease);
      for (const statement of [
        `INSERT INTO chats (id, title, created_at, person_id, agent_id, via, thread) VALUES ('grasp', 'Plans', 1, '${person}', 'agent-1', 'web', NULL), ('direct', 'Microsoft Teams', 2, '${person}', 'agent-1', 'teams', NULL), ('group', 'Microsoft Teams group chat', 3, '${person}', 'agent-1', 'teams', '19:group@thread.v2'), ('forgetting', 'Microsoft Teams', 4, '${person}', 'agent-1', 'teams', NULL)`,
        "INSERT INTO chat_request_keys (kind, key, chat_id, at) VALUES ('send', 'key-grasp', 'grasp', 1), ('send', 'key-direct', 'direct', 1)",
        `INSERT INTO chat_deletes (chat_id, person, actor, audited, next_at) VALUES ('forgetting', '{}', '{}', 0, 1)`,
      ]) {
        state.storage.sql.exec(statement);
      }
      // Each indexed as the release before indexed what was said.
      const index = new ChatSearchIndex(state.storage.sql, "test");
      index.add("grasp", 1, "quarterly plans");
      index.add("direct", 1, "teamsonlyword budget");
      index.add("group", 1, "teamsonlyword offsite");
    });

    await runInDurableObject(stub, (_instance, state) => {
      migrateOnWake(state, migrations);
    });

    const rows = await runInDurableObject(stub, (_instance, state) => {
      const all = (query: string) => state.storage.sql.exec(query).toArray();
      return {
        chats: all("SELECT id FROM chats ORDER BY id"),
        keys: all("SELECT chat_id AS id FROM chat_request_keys"),
        deleting: all("SELECT chat_id AS id FROM chat_deletes"),
        gone: all("SELECT id FROM deleted_chats ORDER BY id"),
      };
    });
    expect(rows).toStrictEqual({
      chats: [{ id: "grasp" }],
      keys: [{ id: "grasp" }],
      deleting: [{ id: "forgetting" }],
      gone: [{ id: "direct" }, { id: "forgetting" }, { id: "group" }],
    });

    // A chat in Grasp is never made under a hidden chat's ID.
    const reused = await stub
      .createChat("Plans", person, undefined, undefined, {
        id: chatIdSchema.parse("direct"),
        key: "start-1",
      })
      .then(
        () => "made",
        (error: unknown) => error
      );
    expect(reused).toMatchObject({ code: "agent.chat_not_found" });

    // What a new chat in Grasp says is found as its own, and none of its
    // index entries is a hidden chat's.
    const chat = await stub.createChat("Trip", person);
    const found = await runInDurableObject(stub, (_instance, state) => {
      const index = new ChatSearchIndex(state.storage.sql, "test");
      index.add(chat.id, 1, "trip notes");
      index.add(chat.id, 2, "more trip notes");
      return {
        teams: [...index.saying("teamsonlyword").keys()],
        trip: [...index.saying("trip").keys()],
      };
    });
    expect(found).toStrictEqual({
      teams: ["direct", "group"],
      trip: [chat.id],
    });
    await expect(
      stub.searchChats(person, "teamsonlyword")
    ).resolves.toStrictEqual([]);
  });

  it("keeps chats that have a person and an agent, and drops those without, with their rows, when chats take both for good", async () => {
    const { stub, person } = newWorkspace();
    // The schema as it was before chats had to have both.
    const before = migrations.journal.entries.findIndex(
      ({ tag }) => tag === "0007_chat_owner_required"
    );
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAll();
      migrateOnWake(state, {
        journal: { entries: migrations.journal.entries.slice(0, before) },
        migrations: migrations.migrations,
      });
      for (const statement of [
        `INSERT INTO chats (id, title, created_at, person_id, agent_id) VALUES ('owned', 'Owned', 1, '${person}', 'agent-1'), ('nobodys', 'Nobody', 2, NULL, NULL), ('no-agent', 'No agent', 3, '${person}', NULL)`,
        "INSERT INTO chat_messages (chat_id, message, created_at) VALUES ('owned', '{\"n\":1}', 1), ('nobodys', '{}', 2), ('owned', '{\"n\":2}', 3), ('no-agent', '{}', 4)",
        "INSERT INTO chat_sources (chat_id, source_id, created_at) VALUES ('owned', 'collection-1', 1), ('nobodys', 'collection-1', 1), ('no-agent', 'collection-2', 1)",
      ]) {
        state.storage.sql.exec(statement);
      }
    });
    // The migrations after, on the same object: up to this release's cut.
    await runInDurableObject(stub, (_instance, state) => {
      migrateOnWake(state, beforeTheCut);
    });
    await runInDurableObject(stub, (_instance, state) => {
      const rows = (query: string) => state.storage.sql.exec(query).toArray();
      expect({
        chats: rows(
          "SELECT id, title, person_id AS personId, agent_id AS agentId FROM chats ORDER BY id"
        ),
        messages: rows(
          "SELECT chat_id AS chatId, message FROM chat_messages ORDER BY id"
        ),
        sources: rows("SELECT chat_id AS chatId FROM chat_sources"),
      }).toStrictEqual({
        chats: [
          {
            id: "owned",
            title: "Owned",
            personId: person,
            agentId: "agent-1",
          },
        ],
        messages: [
          { chatId: "owned", message: '{"n":1}' },
          { chatId: "owned", message: '{"n":2}' },
        ],
        sources: [{ chatId: "owned" }],
      });
      // Its rows still refer to a chat that exists, and must.
      expect(() => {
        state.storage.transactionSync(() => {
          state.storage.sql.exec(
            "INSERT INTO chat_messages (chat_id, message, created_at) VALUES ('nobodys', '{}', 5)"
          );
        });
      }).toThrow(/FOREIGN KEY/u);
      expect(() => {
        state.storage.transactionSync(() => {
          state.storage.sql.exec(
            `INSERT INTO chats (id, title, created_at, person_id) VALUES ('half', 'Half', 6, '${person}')`
          );
        });
      }).toThrow(/NOT NULL/u);
    });
  });

  it("ends every chat kept before each chat's own object held its transcript, with every row that names it, and leaves a deletion under way to finish", async () => {
    const { stub, person } = newWorkspace();
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.deleteAll();
      migrateOnWake(state, beforeTheCut);
      for (const statement of [
        `INSERT INTO chats (id, title, created_at, person_id, agent_id, last_at) VALUES ('kept', 'Kept', 1, '${person}', 'agent-1', 1), ('going', 'Going', 1, '${person}', 'agent-1', 1)`,
        `INSERT INTO chat_messages (id, chat_id, message, created_at) VALUES (1, 'kept', '{"role":"user"}', 1), (2, 'kept', '{"role":"assistant"}', 2)`,
        "INSERT INTO chat_search_text (message_id, chat_id, said, folded) VALUES (1, 'kept', 'Hello', 'hello')",
        "INSERT INTO chat_sources (chat_id, source_id, created_at) VALUES ('kept', 'collection-1', 1)",
        "INSERT INTO chat_run_sources (chat_id, run_id, source_id) VALUES ('kept', 'run-1', 'collection-1')",
        "INSERT INTO chat_files (id, chat_id, message_id, name, type, bytes, text, created_at) VALUES ('file-1', 'kept', 1, 'a.txt', 'txt', 1, 'a', 1)",
        "INSERT INTO held_app_calls (id, chat_id, agent_id, person_id, app_id, function, kind, request, request_hash, held_at, status) VALUES ('held-1', 'kept', 'agent-1', 'someone', 'app-1', 'notes.create', 'mutation', '{}', 'hash', 1, 'waiting')",
        `INSERT INTO chat_deletes (chat_id, person, actor, audited, next_at) VALUES ('going', '{}', '{}', 1, 1)`,
      ]) {
        state.storage.sql.exec(statement);
      }
    });
    await evictDurableObject(stub);

    // Waking up on this release's code applies the cut.
    const added = await stub.createChat("New", person);
    const left = await runInDurableObject(stub, (_instance, state) => {
      const count = (table: string) =>
        state.storage.sql
          .exec<{ count: number }>(`SELECT count(*) AS count FROM ${table}`)
          .one().count;
      return {
        chats: state.storage.sql
          .exec<{ id: string }>("SELECT id FROM chats")
          .toArray()
          .map(({ id }) => id),
        rows: ["chat_messages"].map(count),
        deleting: state.storage.sql
          .exec<{ id: string }>("SELECT chat_id AS id FROM chat_deletes")
          .toArray()
          .map(({ id }) => id),
      };
    });

    expect(left).toStrictEqual({
      chats: [added.id],
      rows: [0],
      deleting: ["going"],
    });
  });

  it("keeps working when the code is rolled back after an additive migration", async () => {
    const { stub, person } = newWorkspace();
    const before = await stub.createChat("Before the release", person);
    await migrateTo(stub, nextRelease(), { fromScratch: false });

    // Waking up again on this release's code leaves the newer schema alone.
    const after = await stub.createChat("After the rollback", person);
    expect(after).toMatchObject({ title: "After the rollback" });
    await runInDurableObject(stub, (_instance, state) => {
      const rows = state.storage.sql
        .exec("SELECT title, pinned FROM chats ORDER BY rowid")
        .toArray();
      expect(rows).toStrictEqual([
        { title: before.title, pinned: 0 },
        { title: after.title, pinned: 0 },
      ]);
    });
  });

  it("rolls back a failing migration and reports its error", async () => {
    const { stub, person } = newWorkspace();
    await stub.createChat("Before the release", person);
    const broken = withMigration(
      "broken",
      "ALTER TABLE `chats` ADD `pinned` integer;\n--> statement-breakpoint\nALTER TABLE `missing` ADD `x` integer;"
    );

    await runInDurableObject(stub, (_instance, state) => {
      expect(() => {
        migrateOnWake(state, broken);
      }).toThrow(/no such table: missing/u);
      // Nothing of the failed migration stays, not even its first statement.
      const columns = state.storage.sql
        .exec("SELECT name FROM pragma_table_info('chats')")
        .toArray()
        .map(({ name }) => name);
      expect(columns).not.toContain("pinned");
    });
    const after = await stub.createChat("After the failure", person);
    expect(after).toMatchObject({ title: "After the failure" });
  });

  it("refuses a migration history that doesn't match the code", async () => {
    const { stub } = newWorkspace();
    await migrateTo(stub, withMigration("ours", "SELECT 1;"), {
      fromScratch: false,
    });

    await runInDurableObject(stub, (_instance, state) => {
      expect(() => {
        migrateOnWake(state, withMigration("theirs", "SELECT 1;"));
      }).toThrow(/applied as ours/u);
    });
  });

  it("refuses a migration that comes before one already applied", async () => {
    const { stub } = newWorkspace();
    const next = migrations.journal.entries.length;
    await migrateTo(stub, withMigration("later", "SELECT 1;", next + 1), {
      fromScratch: false,
    });

    await runInDurableObject(stub, (_instance, state) => {
      expect(() => {
        migrateOnWake(state, withMigration("earlier", "SELECT 1;", next));
      }).toThrow(/comes before/u);
    });
  });
});
