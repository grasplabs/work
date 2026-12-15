import type { PersonaVersion } from "@grasp-os/shared/interview-lab";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { legacyAuthor } from "../src/db/legacy.ts";
import type { StudyInterview } from "../src/record.ts";
import { rowOf } from "../src/record.ts";
import {
  create,
  manage,
  resetLab,
  stephen,
  storedInterview,
} from "./interview.ts";

const day = 86_400_000;
const lab = () => env.LAB.getByName("research");

// The study's storage before its Drizzle schema, statement for statement
// as the last release made it.
const legacySchema = `CREATE TABLE interviews(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, review INTEGER, contact_expires INTEGER
);
CREATE TABLE anonymous_benchmarks(id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE recipients(id TEXT PRIMARY KEY, email TEXT NOT NULL);
CREATE INDEX recipient_email ON recipients(email);
CREATE INDEX expiry ON interviews(expires);
CREATE INDEX due ON interviews(review) WHERE review IS NOT NULL;
CREATE INDEX contact_due ON interviews(contact_expires) WHERE contact_expires IS NOT NULL;
CREATE TABLE access_log(at INTEGER NOT NULL, staff TEXT NOT NULL, action TEXT NOT NULL, interview TEXT);
CREATE INDEX recent_access ON access_log(interview,at);
CREATE INDEX log_age ON access_log(at);
CREATE TABLE audio(
  key TEXT PRIMARY KEY, interview TEXT, attempt INTEGER, id TEXT, at INTEGER, durationMs INTEGER,
  bytes INTEGER, channels INTEGER, digest TEXT, cleanup INTEGER,
  UNIQUE(interview,id)
);
CREATE INDEX audio_cleanup ON audio(cleanup) WHERE cleanup IS NOT NULL;
CREATE TABLE email_limits (key TEXT PRIMARY KEY, used INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX email_expiry ON email_limits(expires);`;

const persona = (
  id: string,
  version: number,
  archived = false
): PersonaVersion => ({
  id,
  version,
  archived,
  createdAt: version * 1000,
  name: `Mara Smit ${version}`,
  title: "Dispatch coordinator",
  company: "Canal Parcel",
  team: "City routes",
  kind: "own",
  background: "You plan the first deliveries from a Utrecht depot.",
  facts: ["I group overnight orders by postcode in the route planner."],
});

/**
 * Rewrites the object's storage as the last release kept it: its tables
 * and indexes, and the key-value entries beside them, with no alarm.
 */
const writeLegacy = (
  state: DurableObjectState,
  records: StudyInterview[],
  now: number
) => {
  const { sql, kv } = state.storage;
  // Children first: the revisions refer to their persona.
  for (const table of [
    "persona_revisions",
    ...sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('persona_revisions', 'sqlite_sequence') AND name NOT LIKE '_cf_%'"
      )
      .toArray()
      .map(({ name }) => name),
  ]) {
    sql.exec(`DROP TABLE "${table}"`);
  }
  sql.exec(legacySchema);
  const [first, second] = records;
  if (!first || !second) {
    throw new Error("Missing interviews");
  }
  for (const [seq, record] of [
    [5, first],
    [9, second],
  ] as const) {
    sql.exec(
      "INSERT INTO interviews(seq, id, expires, review, contact_expires) VALUES (?, ?, ?, ?, ?)",
      seq,
      record.id,
      record.expiresAt,
      record.reviewAt,
      record.email === undefined ? null : record.createdAt + 30 * day
    );
    kv.put(record.id, record);
    kv.put(`row:${record.id}`, rowOf(record));
  }
  sql.exec(
    "INSERT INTO recipients VALUES (?, ?)",
    first.id,
    "alex@example.com"
  );
  sql.exec(
    "INSERT INTO audio VALUES ('stored', ?, 1, 'clip-1', ?, 10000, 320044, 2, 'digest', NULL), ('pending', ?, 2, 'clip-2', ?, 4000, 128044, 2, 'digest-2', ?), ('deleting', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?)",
    first.id,
    now - 1000,
    first.id,
    now,
    now + 60_000,
    now - 5000
  );
  sql.exec(
    "INSERT INTO access_log VALUES (?, 'researcher@grasp.test', 'create', ?), (?, 'researcher@grasp.test', 'settings', NULL)",
    now - 2 * day,
    first.id,
    now - day
  );
  sql.exec(
    "INSERT INTO email_limits VALUES ('daily', 3, ?)",
    now + 12 * 3_600_000
  );
  sql.exec(
    "INSERT INTO anonymous_benchmarks VALUES ('benchmark', ?)",
    JSON.stringify({ durationMs: 604_000 })
  );
  // The interviewer pinned when each version was first used.
  const { agentId, label: _, ...metadata } = stephen;
  kv.put(`version:${stephen.label}`, {
    ...metadata,
    agent: agentId,
    rubricRevision: "research-2",
  });
  kv.put("version:Old", "agent_old");
  kv.put("settings", {
    paused: false,
    publicRegistration: true,
    versions: [stephen.label, "Never used"],
    retentionDays: 1825,
    dailyLimit: 50,
  });
  kv.put("persona:p1", persona("p1", 2));
  kv.put("revision:p1:1", persona("p1", 1));
  kv.put("persona:p2", persona("p2", 1, true));
  kv.put("catalogVersion", 3);
  kv.put("personaSeedVersion", 2);
  kv.put("content:guide", { published: true });
};

/** Ends the object, so the next call builds it again from its storage. */
const restart = async () => {
  await runInDurableObject(lab(), (_, state) => {
    state.abort("upgrade");
  }).catch(() => {});
};

const snapshot = async (ids: string[]) =>
  await runInDurableObject(lab(), async (_, state) => {
    const { sql } = state.storage;
    const all = <T extends Record<string, SqlStorageValue>>(query: string) =>
      sql.exec<T>(query).toArray();
    return {
      tables: all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '_legacy_%'"
      ),
      kv: [...state.storage.kv.list()],
      alarm: await state.storage.getAlarm(),
      interviews: ids.map((id) => storedInterview(state, id)),
      index: all(
        "SELECT id, seq, recipient_email AS email FROM interviews ORDER BY seq"
      ),
      versions: all(
        "SELECT label, agent_id AS agent, prompt_version AS prompt, voice, provider_retention_days AS retention, created_by AS author, archived_at AS archived FROM interviewer_versions ORDER BY label"
      ),
      settings: all(
        "SELECT paused, registration_open AS open, active_versions_json AS versions, retention_days AS retention, daily_limit AS daily FROM settings"
      ),
      personas: all(
        "SELECT id, version, archived_at IS NOT NULL AS archived FROM personas ORDER BY id"
      ),
      revisions: all(
        "SELECT persona_id AS id, version, json_extract(data_json, '$.name') AS name, created_at AS at FROM persona_revisions ORDER BY persona_id, version"
      ),
      clips: all(
        "SELECT object_key AS key, interview_id AS interview, clip_id AS clip, status, duration_ms AS ms, cleanup_at IS NOT NULL AS due FROM audio_clips ORDER BY object_key"
      ),
      log: all(
        "SELECT interview_id AS interview, action FROM access_log ORDER BY accessed_at"
      ),
      limits: all("SELECT key, count FROM rate_limits"),
      benchmarks: all("SELECT id, data_json AS data FROM benchmarks"),
    };
  });

describe("upgrading a study kept before its schema", () => {
  beforeEach(resetLab);

  it("moves every interview, clip, entry and setting over, losing nothing, and arms its alarm", async () => {
    const now = Date.now();
    const [kept, longer] = [await create(), await create(1825)];
    const ids = [kept.id, longer.id];
    const records = await runInDurableObject(lab(), (_, state) =>
      ids.map((id) => {
        const record = storedInterview(state, id);
        if (!record) {
          throw new Error("Missing interview");
        }
        return record;
      })
    );
    const [first, second] = records;
    if (!first || !second) {
      throw new Error("Missing interviews");
    }
    const legacy = [
      { ...first, email: "Alex@Example.com", delivery: "sent" as const },
      second,
    ];
    await runInDurableObject(lab(), (_, state) => {
      writeLegacy(state, legacy, now);
    });
    await restart();
    const upgraded = await snapshot(ids);
    expect({ ...upgraded, alarm: (upgraded.alarm ?? 0) >= 1 }).toStrictEqual({
      tables: [],
      kv: [],
      alarm: true,
      interviews: legacy,
      index: [
        { id: first.id, seq: 5, email: "alex@example.com" },
        { id: second.id, seq: 9, email: null },
      ],
      versions: [
        {
          label: "Old",
          agent: "agent_old",
          prompt: "unspecified",
          voice: "unspecified",
          retention: 30,
          author: legacyAuthor,
          archived: null,
        },
        {
          label: stephen.label,
          agent: stephen.agentId,
          prompt: stephen.promptVersion,
          voice: stephen.voice,
          retention: 30,
          author: legacyAuthor,
          archived: null,
        },
      ],
      settings: [
        {
          paused: 0,
          open: 1,
          versions: JSON.stringify([stephen.label]),
          retention: 1825,
          daily: 50,
        },
      ],
      personas: [
        { id: "p1", version: 2, archived: 0 },
        { id: "p2", version: 1, archived: 1 },
      ],
      revisions: [
        { id: "p1", version: 1, name: "Mara Smit 1", at: 1000 },
        { id: "p1", version: 2, name: "Mara Smit 2", at: 2000 },
        { id: "p2", version: 1, name: "Mara Smit 1", at: 1000 },
      ],
      clips: [
        {
          key: "deleting",
          interview: null,
          clip: null,
          status: "deleting",
          ms: null,
          due: 1,
        },
        {
          key: "pending",
          interview: first.id,
          clip: "clip-2",
          status: "pending",
          ms: 4000,
          due: 1,
        },
        {
          key: "stored",
          interview: first.id,
          clip: "clip-1",
          status: "stored",
          ms: 10_000,
          due: 0,
        },
      ],
      log: [
        { interview: first.id, action: "create" },
        { interview: null, action: "settings" },
      ],
      limits: [{ key: "daily", count: 3 }],
      benchmarks: [
        // Kept in whole seconds before, now in ten-second steps.
        { id: "benchmark", data: JSON.stringify({ durationMs: 600_000 }) },
      ],
    });
    // Starting again finds nothing more to move and changes nothing.
    await restart();
    await expect(snapshot(ids)).resolves.toStrictEqual(upgraded);
    // Through the staff interface, newest first, as before.
    await expect(manage({ action: "list" })).resolves.toMatchObject({
      rows: [{ id: second.id }, { id: first.id }],
    });
    await expect(manage({ action: "research" })).resolves.toMatchObject({
      settings: { publicRegistration: true, versions: [stephen.label] },
    });
  });

  it("closes public sign-ups when none of their versions was ever used", async () => {
    const { id } = await create();
    await runInDurableObject(lab(), (_, state) => {
      const record = storedInterview(state, id);
      if (!record) {
        throw new Error("Missing interview");
      }
      writeLegacy(state, [record, { ...record, id: crypto.randomUUID() }], 1);
      state.storage.kv.delete(`version:${stephen.label}`);
      state.storage.kv.put("settings", {
        paused: true,
        publicRegistration: true,
        versions: ["Never used"],
        retentionDays: 365,
        dailyLimit: 10,
      });
    });
    await restart();
    await expect(manage({ action: "research" })).resolves.toMatchObject({
      settings: {
        paused: true,
        publicRegistration: false,
        versions: [],
        retentionDays: 365,
        dailyLimit: 10,
      },
    });
  });
});
