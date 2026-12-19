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

describe("Personal memory use", () => {
  it("keeps the latest 2000 uses across stores and refreshes a reused memory", async () => {
    const { stub } = newWorkspace();
    const ids = Array.from({ length: 2001 }, () => crypto.randomUUID());
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO memory_uses (store, memory, used_at)
         SELECT 'shared', 'confirmed:' || value, key FROM json_each(?)`,
        JSON.stringify(ids)
      );
    });

    const before = await stub.memoriesUsed(2000);
    expect([...before.shared.keys()]).toStrictEqual(ids.slice(1).toReversed());
    const own = crypto.randomUUID();
    const reused = ids[0] ?? "";
    await stub.noteMemoryConfirmations([
      { store: "shared", memory: reused },
      { store: "own", memory: own },
    ]);
    const after = await stub.memoriesUsed(Date.now());
    expect([...after.own.keys()]).toStrictEqual([own]);
    expect([...after.shared.keys()]).toStrictEqual([
      reused,
      ...ids.slice(3).toReversed(),
    ]);
    // A read with an earlier cutoff would expose unpruned rows.
    const earlier = await stub.memoriesUsed(2000);
    expect([...earlier.shared.keys()]).toStrictEqual(ids.slice(3).toReversed());
    expect(before.shared.size).toBe(2000);
  });

  it("keeps the first 2000 of a batch tied at the cutoff, even after pruning", async () => {
    const { stub } = newWorkspace();
    const batch = Array.from({ length: 2001 }, () => ({
      store: "shared" as const,
      memory: crypto.randomUUID(),
    }));
    await stub.noteMemoryConfirmations(batch);
    const uses = await stub.memoriesUsed(Date.now());
    expect([...uses.shared.keys()]).toStrictEqual(
      batch.slice(0, 2000).map(({ memory }) => memory)
    );
    const count = await runInDurableObject(
      stub,
      (_instance, state) =>
        state.storage.sql.exec("SELECT count(*) AS kept FROM memory_uses").one()
          .kept
    );
    expect(count).toBe(2000);
  });

  it("ignores late memory uses after erasure starts, including after a restart", async () => {
    const { stub } = newWorkspace();
    const memory = crypto.randomUUID();
    await stub.noteMemoryConfirmations([{ store: "shared", memory }]);
    // The erasure was interrupted between recording its start and wiping storage.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.kv.put("erasing", true);
    });
    await evictDurableObject(stub);
    await stub.noteMemoryConfirmations([{ store: "own", memory }]);
    const uses = await stub.memoriesUsed(Date.now());
    expect([...uses.shared.keys()]).toStrictEqual([memory]);
    expect(uses.own.size).toBe(0);
  });

  it("rejects malformed memory ids before updating the snapshot", async () => {
    const { stub } = newWorkspace();
    const memory = crypto.randomUUID();
    await stub.noteMemoryConfirmations([
      { store: "shared", memory },
      { store: "own", memory: "invalid" },
    ]);
    const uses = await stub.memoriesUsed(Date.now());
    expect([...uses.shared.keys()]).toStrictEqual([memory]);
    expect(uses.own.size).toBe(0);
  });
});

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
      // The schema before the migration that ends them (0052).
      migrateOnWake(state, {
        journal: {
          entries: migrations.journal.entries.filter(
            ({ tag }) => tag < "0052_chat_app_chats_gone"
          ),
        },
        migrations: migrations.migrations,
      });
      for (const statement of [
        `INSERT INTO chats (id, title, created_at, person_id, via, thread) VALUES ('grasp', 'Plans', 1, '${person}', 'web', NULL), ('direct', 'Microsoft Teams', 2, '${person}', 'teams', NULL), ('group', 'Microsoft Teams group chat', 3, '${person}', 'teams', '19:group@thread.v2'), ('forgetting', 'Microsoft Teams', 4, '${person}', 'teams', NULL)`,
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
      .then(() => "made")
      .catch((error: unknown) => error);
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
