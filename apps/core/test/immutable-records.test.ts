/**
 * The records independent workflows freeze (migrations 0080, 0089, 0095
 * and 0101) can't be rewritten by an insert either: whatever form asks to
 * write over a key a table already holds, primary, unique or the implicit
 * rowid, the database refuses it and the row stays as it was. A new key is
 * written as before. Nor can a plain update rewrite a row, or a delete
 * remove it.
 */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

type Row = Record<string, string | number | null>;

interface ImmutableTable {
  table: string;
  /** The primary key's columns. */
  key: readonly string[];
  /** What a row needs to exist first, for one fresh ID. */
  parents: (id: string) => readonly { table: string; row: Row }[];
  /** A row of the table for one fresh ID. */
  row: (id: string) => Row;
  /**
   * Columns a rewrite would change: none of a key's, or the rewrite would
   * be a new row rather than one over this one.
   */
  change: Row;
  /** Another unique index's key, which REPLACE would delete by too. */
  otherKey?: {
    columns: readonly string[];
    /** A row under a new primary key that takes `row`'s other key. */
    row: (row: Row) => Row;
    /** `row` with a new other key, so only its primary key collides. */
    freed: (row: Row) => Row;
  };
}

const workflow = (id: string) => ({
  table: "workflow_resources",
  row: { id: `wf-${id}`, name: `wf-${id}`, owner_id: "owner", created_at: 1 },
});

const receipt = (id: string): Row => ({
  id: `receipt-${id}`,
  invoker_type: "app",
  invoker_id: `app-${id}`,
  idempotency_key: `key-${id}`,
  workflow_resource_id: `wf-${id}`,
  workflow_resource_version: 1,
  manifest_hash: "manifest",
  principal_id: "principal",
  authority_generation: 1,
  input_hash: "input",
  created_at: 1,
});

const tables: readonly ImmutableTable[] = [
  {
    table: "workflow_resource_versions",
    key: ["workflow_resource_id", "version"],
    parents: (id) => [workflow(id)],
    row: (id) => ({
      workflow_resource_id: `wf-${id}`,
      version: 1,
      contract_version: "1.0.0",
      definition: "{}",
      definition_hash: "definition",
      contract: "{}",
      contract_hash: "contract",
      manifest: "{}",
      manifest_hash: "manifest",
      author_id: "author",
      created_at: 1,
    }),
    change: { manifest: '{"actions":[]}', manifest_hash: "tampered" },
    otherKey: {
      columns: ["workflow_resource_id", "contract_version"],
      row: (row) => ({ ...row, version: 2 }),
      freed: (row) => ({ ...row, contract_version: "2.0.0" }),
    },
  },
  {
    table: "workflow_start_receipts",
    key: ["id"],
    parents: (id) => [workflow(id)],
    row: receipt,
    change: { input_hash: "tampered", manifest_hash: "tampered" },
    otherKey: {
      columns: [
        "invoker_type",
        "invoker_id",
        "principal_id",
        "idempotency_key",
      ],
      row: (row) => ({ ...row, id: `${String(row.id)}-again` }),
      freed: (row) => ({
        ...row,
        idempotency_key: `${String(row.idempotency_key)}-again`,
      }),
    },
  },
  {
    table: "workflow_resource_params",
    key: ["workflow_resource_id", "revision"],
    parents: (id) => [workflow(id)],
    row: (id) => ({
      workflow_resource_id: `wf-${id}`,
      revision: 1,
      values: "{}",
      set_by: "author",
      set_at: 1,
    }),
    change: { values: '{"limit":1000}', set_by: "someone-else" },
  },
  {
    table: "workflow_catalog_contracts",
    key: ["key"],
    parents: () => [],
    row: (id) => ({
      key: `contract-${id}`,
      kind: "tool",
      contract: "{}",
      fingerprint: "fingerprint",
      published_by: "admin",
      published_at: 1,
    }),
    change: { contract: '{"tampered":true}', fingerprint: "tampered" },
  },
  {
    table: "workflow_resource_runs",
    key: ["id"],
    parents: (id) => [
      workflow(id),
      { table: "workflow_start_receipts", row: receipt(id) },
    ],
    row: (id) => ({
      id: `receipt-${id}`,
      workflow_resource_id: `wf-${id}`,
      version: 1,
      manifest_hash: "manifest",
      build_hash: "build",
      principal_id: "principal",
      status: "done",
      created_at: 1,
      ended_at: 2,
    }),
    change: { build_hash: "tampered", status: "starting", ended_at: null },
  },
];

const insertSql = (
  verb: string,
  table: string,
  row: Row,
  tail = "",
  db: D1Database = env.DB
) => {
  const columns = Object.keys(row).map((column) => `"${column}"`);
  return db
    .prepare(
      `${verb} INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})${tail}`
    )
    .bind(...Object.values(row));
};

/** The forms that resolve a conflict instead of failing on it. */
const forms = [
  "INSERT OR REPLACE",
  "REPLACE INTO",
  "INSERT OR IGNORE",
  "ON CONFLICT DO UPDATE",
] as const;

const rewrites = (
  spec: ImmutableTable,
  row: Row,
  target: readonly string[] = spec.key
): Record<(typeof forms)[number], D1PreparedStatement> => {
  const set = Object.keys(spec.change)
    .map((column) => `"${column}" = excluded."${column}"`)
    .join(", ");
  return {
    "INSERT OR REPLACE": insertSql("INSERT OR REPLACE", spec.table, row),
    "REPLACE INTO": insertSql("REPLACE", spec.table, row),
    "INSERT OR IGNORE": insertSql("INSERT OR IGNORE", spec.table, row),
    "ON CONFLICT DO UPDATE": insertSql(
      "INSERT",
      spec.table,
      row,
      ` ON CONFLICT (${target.join(", ")}) DO UPDATE SET ${set}`
    ),
  };
};

const refusal = async (statement: D1PreparedStatement): Promise<string> => {
  try {
    await statement.run();
    return "written";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

const seeded = async (spec: ImmutableTable): Promise<Row> => {
  const id = crypto.randomUUID();
  const row = spec.row(id);
  // In order, parents first, as one transaction.
  await env.DB.batch([
    ...spec
      .parents(id)
      .map((parent) => insertSql("INSERT", parent.table, parent.row)),
    insertSql("INSERT", spec.table, row),
  ]);
  return row;
};

/** A table's rows, each with its rowid. */
const rowsOf = async (table: string, db: D1Database = env.DB) => {
  const { results } = await db
    .prepare(`SELECT rowid AS row_id, * FROM ${table} ORDER BY rowid`)
    .all();
  return results;
};

const rowidOf = async (spec: ImmutableTable, row: Row): Promise<number> => {
  const found = await env.DB.prepare(
    `SELECT rowid AS id FROM ${spec.table} WHERE ${spec.key.map((column) => `"${column}" = ?`).join(" AND ")}`
  )
    .bind(...spec.key.map((column) => row[column]))
    .first<{ id: number }>();
  if (found === null) {
    throw new Error(`No ${spec.table} row seeded`);
  }
  return found.id;
};

/**
 * Whether `outcome` is the table's own refusal by the trigger of the key
 * of `columns`: not SQLite's, nor another key's trigger.
 */
const refusedBy = (
  outcome: string,
  table: string,
  columns: readonly string[]
) =>
  outcome.includes(
    `UNIQUE constraint failed: ${columns.map((column) => `${table}.${column}`).join(", ")} (${table} `
  );

describe("immutable records", () => {
  it.each(tables)(
    "$table refuses every insert over a key it holds",
    async (spec) => {
      // Each attempt collides on one key only, so it's that key's
      // trigger that must refuse it.
      const overwrites: Record<
        string,
        { key: readonly string[]; statement: (row: Row) => D1PreparedStatement }
      > = {};
      const { otherKey } = spec;
      for (const form of forms) {
        overwrites[form] = {
          key: spec.key,
          statement: (row) =>
            rewrites(spec, {
              ...(otherKey === undefined ? row : otherKey.freed(row)),
              ...spec.change,
            })[form],
        };
        if (otherKey !== undefined) {
          overwrites[`${form}, other unique key`] = {
            key: otherKey.columns,
            statement: (row) =>
              rewrites(
                spec,
                { ...otherKey.row(row), ...spec.change },
                otherKey.columns
              )[form],
          };
        }
      }
      const outcomes: Record<string, { refused: boolean; unchanged: boolean }> =
        {};
      for (const [form, { key, statement }] of Object.entries(overwrites)) {
        // Each against a row of its own, so none sees what another wrote.
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        const row = await seeded(spec);
        // oxlint-disable-next-line no-await-in-loop -- see above
        const before = await rowsOf(spec.table);
        // oxlint-disable-next-line no-await-in-loop -- see above
        const outcome = await refusal(statement(row));
        // oxlint-disable-next-line no-await-in-loop -- see above
        const after = await rowsOf(spec.table);
        outcomes[form] = {
          // The table's own refusal, read as the unique violation it is,
          // and told from SQLite's by what it adds.
          refused: refusedBy(outcome, spec.table, key),
          unchanged: JSON.stringify(after) === JSON.stringify(before),
        };
      }
      expect(outcomes).toStrictEqual(
        Object.fromEntries(
          Object.keys(overwrites).map((form) => [
            form,
            { refused: true, unchanged: true },
          ])
        )
      );
    }
  );

  it.each(tables)(
    "$table refuses a new key under an old row's rowid",
    async (spec) => {
      const row = await seeded(spec);
      const rowid = await rowidOf(spec, row);
      // Everything else about it new: its parents, every key but the rowid.
      const fresh = crypto.randomUUID();
      const parents = spec
        .parents(fresh)
        .map((parent) => insertSql("INSERT", parent.table, parent.row));
      if (parents.length > 0) {
        await env.DB.batch(parents);
      }
      const before = await rowsOf(spec.table);
      const replace = await refusal(
        insertSql("INSERT OR REPLACE", spec.table, {
          rowid,
          ...spec.row(fresh),
        })
      );
      const replaceInto = await refusal(
        insertSql("REPLACE", spec.table, { rowid, ...spec.row(fresh) })
      );
      // Nor rowid -1, which every insert that names none has to its
      // triggers: a row there would match, and refuse, them all.
      const reserved = await refusal(
        insertSql("INSERT", spec.table, { rowid: -1, ...spec.row(fresh) })
      );
      const after = await rowsOf(spec.table);
      // The old row still there, its key is still taken: nothing can be
      // written under it in its place.
      const again = await refusal(
        insertSql("INSERT", spec.table, { ...row, ...spec.change })
      );
      expect({
        replace: refusedBy(replace, spec.table, ["rowid"]),
        replaceInto: refusedBy(replaceInto, spec.table, ["rowid"]),
        reserved: reserved.includes(`${spec.table} keep rowid -1`),
        unchanged: JSON.stringify(after) === JSON.stringify(before),
        again: again.includes(`UNIQUE constraint failed: ${spec.table}.`),
      }).toStrictEqual({
        replace: true,
        replaceInto: true,
        reserved: true,
        unchanged: true,
        again: true,
      });
    }
  );

  it.each(tables)("$table refuses an update and a delete", async (spec) => {
    const row = await seeded(spec);
    const before = await rowsOf(spec.table);
    const where = `WHERE ${spec.key.map((column) => `"${column}" = ?`).join(" AND ")}`;
    const key = spec.key.map((column) => row[column]);
    const set = Object.keys(spec.change).map((column) => `"${column}" = ?`);

    const outcomes = {
      update: await refusal(
        env.DB.prepare(
          `UPDATE ${spec.table} SET ${set.join(", ")} ${where}`
        ).bind(...Object.values(spec.change), ...key)
      ),
      delete: await refusal(
        env.DB.prepare(`DELETE FROM ${spec.table} ${where}`).bind(...key)
      ),
    };

    // By the table's own triggers, which a migration that rebuilds the
    // table has to make again.
    expect({
      refused: Object.entries(outcomes)
        .filter(([, outcome]) => outcome.includes("SQLITE_CONSTRAINT_TRIGGER"))
        .map(([write]) => write),
      rows: await rowsOf(spec.table),
    }).toStrictEqual({ refused: ["update", "delete"], rows: before });
  });

  it.each(tables)("$table takes a new key", async (spec) => {
    const first = await seeded(spec);
    const second = await seeded(spec);
    const stored = await rowsOf(spec.table);
    expect(
      stored.filter((written) =>
        [first, second].some((row) =>
          spec.key.every((column) => written[column] === row[column])
        )
      )
    ).toHaveLength(2);
  });
});
