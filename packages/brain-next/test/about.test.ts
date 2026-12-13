import { onlyInOwnStore } from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import migrations from "../src/db/migrations/migrations.js";
import { audience, readerOf, shared, unique } from "./entity-helpers.ts";
import { exportSettled, restoredAfterLoss } from "./export-reads.ts";
import { copyOf } from "./store-copy.ts";

// Await rejected RPCs as plain promises so only the assertion handles them.
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

// A shared audience must never admit private facts, even if a caller
// leaves the group out or tries the separate instructions entrypoint.
const about = { at: "2026-12-01T10:00:00Z", pending: true, title: "Review" };

describe("private facts on the current source", () => {
  it("keeps facts only in a person's own sync group", async () => {
    const group = unique("sync:mail");
    const source = `${group}/event`;
    const added = {
      source,
      text: "Review",
      change: unique("read"),
      about,
      access: audience("company"),
    };
    await expect(called(shared().addSource(added))).rejects.toThrow(
      onlyInOwnStore
    );
    await expect(
      called(shared().addSource({ ...added, group }))
    ).rejects.toThrow(onlyInOwnStore);
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const personal = { ...added, access: { kind: "owner" as const, person } };
    await expect(called(own.addSource(personal))).rejects.toThrow(
      onlyInOwnStore
    );
    const instructions = { ...personal, source: unique("instructions:own") };
    await expect(called(own.addInstructions(instructions))).rejects.toThrow(
      "about"
    );
    await expect(own.addSource({ ...personal, group })).resolves.toMatchObject({
      source,
      version: 1,
    });
  });

  it("keeps an existing source and its readers when the store gains mail and event facts", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const source = unique("sync:old");
    const text = "Existing correspondence";
    await own.addSource({
      source,
      change: unique("read"),
      text,
      access: { kind: "owner", person },
    });
    // Put the populated table back in its shape before 0035, then apply
    // the shipped statements with the current pointer and file still held.
    const row = await runInDurableObject(own, (_store, state) => {
      const { sql } = state.storage;
      return state.storage.transactionSync(() => {
        sql.exec("DROP INDEX current_versions_about_idx");
        sql.exec("ALTER TABLE current_versions DROP COLUMN about_kind");
        sql.exec("ALTER TABLE current_versions DROP COLUMN about_at");
        sql.exec("ALTER TABLE current_versions DROP COLUMN about");
        for (const statement of migrations.migrations.m0035.split(
          "--> statement-breakpoint"
        )) {
          sql.exec(statement);
        }
        return sql
          .exec(
            "SELECT version, about_kind, about_at, about FROM current_versions JOIN source_versions ON version_row = row WHERE current_versions.source = ?",
            source
          )
          .one();
      });
    });
    expect(row).toStrictEqual({
      version: 1,
      about_kind: null,
      about_at: null,
      about: null,
    });
    await expect(
      own.readVersion({ source, version: 1, reader: readerOf(person) })
    ).resolves.toMatchObject({ text });
  });

  it("removes the facts with the pointer on removal and erasure", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:calendar");
    const add = async (source: string) =>
      await own.addSource({
        source,
        group,
        about,
        change: unique("read"),
        text: "Review",
        access: { kind: "owner", person },
      });
    const removed = `${group}/removed`;
    const erased = `${group}/erased`;
    await add(removed);
    await add(erased);
    const remaining = async () =>
      await runInDurableObject(own, (_store, state) =>
        state.storage.sql
          .exec(
            "SELECT source FROM current_versions WHERE about IS NOT NULL ORDER BY source"
          )
          .toArray()
      );
    await expect(remaining()).resolves.toStrictEqual([
      { source: erased },
      { source: removed },
    ]);
    await own.removeSources({ sources: [removed] });
    await expect(remaining()).resolves.toStrictEqual([{ source: erased }]);
    await own.eraseSource({ source: erased, reason: "deleted" });
    await expect(remaining()).resolves.toStrictEqual([]);
  });

  it("restores a source's current version without any private facts", async () => {
    // Only the shared store accepts an export restore.
    const empty = await copyOf(shared());
    const source = unique("document");
    await shared().addSource({
      source,
      change: "first",
      text: "Review",
      access: audience("company"),
    });
    const { id } = await shared().startExport("test");
    await expect(exportSettled(shared, id)).resolves.toBe("done");
    await expect(restoredAfterLoss(shared, id, empty)).resolves.toBe("done");
    const restored = await runInDurableObject(shared(), (_store, state) =>
      state.storage.sql
        .exec(
          "SELECT source, about_kind, about_at, about FROM current_versions WHERE source = ?",
          source
        )
        .one()
    );
    expect(restored).toStrictEqual({
      source,
      about_kind: null,
      about_at: null,
      about: null,
    });
  });
});
