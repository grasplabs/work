---
title: Data
description: Tables, validators, access rules, queries, writes and schema migrations for an App's store.
sidebar:
  order: 3
---

Each App has its own isolated store. Tables, indexes and access rules live in the App's definition, Grasp generates `server/schema.ts` from that definition, and server functions read and write records through `ctx.db`.

## Tables and fields

A table is a named set of fields, each typed with `v` from `@grasp-os/sdk/app`. Every stored record also carries four host-managed fields (`_id`, `_ownerId` for the person who inserted it, `_createdAt` and `_updatedAt`). `_rev` is reserved internally by Grasp, cannot be declared as a field, and is not returned on records.

Change tables through Grasp's definition tools (`addTable`, `addField`, `changeField`, `renameField`, `renameTable`, `moveField`, `addIndex`, `addSearchIndex`, `removeTable`, `removeField`, `removeIndex`, `removeSearchIndex`, or several at once with `changeDefinition`). Tables and fields keep stable IDs across renames, so existing records, values, indexes and access rules follow automatically. Every change reports its effect on existing records, such as when a new required field needs a default or backfill answer.

Grasp generates `server/schema.ts` from the definition.

```ts server/schema.ts
import { defineSchema, defineTable, rows, v } from "@grasp-os/sdk/app";

export default defineSchema({
  tasks: defineTable({
    title: v.string().trim().min(1).max(200),
    done: v.boolean().default(false),
    due: v.timestamp().nullable().default(null),
    hours: v.number().min(0).default(0),
    project: v.id("projects").nullable().default(null),
  })
    .index("by_done", ["done", "_createdAt"])
    .access({ read: "appMembers", write: "appMembers" }),
  projects: defineTable({
    name: v.string().trim().min(1).max(100),
    summary: v.string().max(500).optional(),
    lead: v.person().nullable().default(null),
    teamId: v.string().nullable().default(null),
  })
    .searchIndex(["name"])
    .access({
      read: "appMembers",
      write: "appMembers",
      rows: {
        read: [
          rows.owner(),
          rows.person("lead"),
          rows.team("teamId"),
          rows.role("builder"),
        ],
        write: [rows.owner(), rows.role("builder")],
      },
    }),
});
```

Never edit `server/schema.ts`. Share validators and constants across server modules, migrations and tests through `values.ts` at the App root. Pages cannot import this file. For validation in a page, import `v` from `@grasp-os/sdk/app`.

### Value types and constraints

`v` validates JSON values on every write, query argument and declared return.

| Category | Validators |
| --- | --- |
| Primitives and composites | `v.string()`, `v.number()`, `v.boolean()`, `v.null()`, `v.literal(value)`, `v.enum([...])`, `v.array(item)`, `v.object(shape)`, `v.record(value)`, `v.union(...)`, `v.json()` |
| Grasp domain types | `v.id(table, options?)`, `v.timestamp()` (UTC ms since epoch), `v.duration()` (positive whole ms), `v.money()` (`{ minorUnits, currency }` ISO 4217), `v.person()`, `v.file()` (`{ id }`, grants no access on its own), `v.schedule()` (`{ cron, timeZone }`), `v.model()`, `v.template()` |

Modifiers return new immutable schemas so base validators can be shared safely.

- `.nullable()` allows `null`.
- `.optional()` allows a field to be omitted.
- `.default(value)` supplies a value when a field is omitted (never for `null`, `""` or `0`), and cannot be combined with `.optional()`.
- Strings support `.trim()`, `.min()`, `.max()` and at most one format (`.email()`, `.date()`, `.datetime()`, `.url()` or `.segment()`).
- Numbers support `.integer()`, `.min()` and `.max()`. Arrays support `.min()` and `.max()`.
- Objects are strict (unknown keys are refused) and support `.extend()`, `.omit()`, `.pick()` and `.partial()`.

A `v.id(table)` field enforces referential integrity. By default (`onDelete: "restrict"`), deleting a record is refused while another record references its ID. Passing `{ onDelete: "cascade" }` deletes referring records along with the target record, up to 10,000 total records in a cascade. Larger deletions belong in a workflow in batches.

### Naming and schema limits

Table, field and index names must start with an ASCII letter, contain only ASCII letters, digits or underscores (up to 64 characters), and remain unique ignoring case. Field names cannot start with `_` and cannot be `AND`, `OR` or `NOT` in any case.

Each App store supports up to 64 tables, up to 32 indexes per table (up to 16 fields per index, and up to 256 physical indexes across the store including retained indexes), and one search index per table covering 1 to 8 text fields (strings, string enums or templates).

## Who may read and write

Use `setAccess` to declare who may read and write each table. Grasp writes the modes into `.access(...)` in `server/schema.ts` and enforces them in the store on every read and write, regardless of what a server function requests.

| Mode | Who can access |
| --- | --- |
| `owner` | Only the person who inserted the record (`_ownerId`) |
| `appMembers` | Everyone with a role in the App (builders and admins included) |
| `appBuilders` | The App's builders (company admins count as builders on every App) |
| `none` | Nobody (the default when `read`, `write` or `.access()` is omitted) |

If the caller cannot read the table, a read fails with `data.access_denied`. Within a readable table, owner restrictions and row rules hide individual records. For a hidden record, `ctx.db.get` returns `null` and queries omit it.

### Row rules

Row rules narrow a table whose `read` or `write` mode is `appMembers` or `appBuilders` down to specific rows. Each direction (`rows.read` and `rows.write`) lists between 1 and 8 rules from `rows` (`@grasp-os/sdk/app`), and a caller matches a row when any rule in the list admits them.

| Rule | Admits |
| --- | --- |
| `rows.owner()` | The person who inserted the row (`_ownerId`) |
| `rows.person(field)` | The person referenced by a `v.person()` field on the row |
| `rows.team(field)` | Any member of the team whose ID is stored in a text field on the row |
| `rows.role(role)` | Everyone with App role `"builder"` or `"user"` (`"user"` includes every App member) |

If you set `rows.read` without `rows.write`, the read rules apply to writes too. If you omit `rows.read`, reading follows the table's `read` mode alone. A direction with row rules cannot use `owner` (include `rows.owner()` in the rule list instead) or `none`.

Writing a row requires passing both read and write rules before and after the change. Attempting to patch, replace or delete a row that is missing or hidden by read or write rules fails with `data.conflict`. Attempting a write that the table mode disallows or that would move the row outside the caller's rules fails with `data.write_denied`.

### Sensitive tables

Passing `sensitive: true` to `setAccess` adds `.sensitive()` to the table in `server/schema.ts`. For a sensitive table, change history records only which fields changed and never their values, and every read is written to the audit log with who read, through which function, and counts (never field values). Once a table is declared sensitive in any published version, it stays sensitive permanently.

## Reading

`ctx.db.get(table, id)` fetches a single record by ID. `ctx.db.query(table)` builds a query chain that executes only when you call a terminal method.

```ts server/reads.ts
import {
  paginationOptionsValidator,
  paginationResultValidator,
  v,
} from "@grasp-os/sdk/app";
import { doc, query } from "@server/_generated/server";

export const get = query({
  args: { id: v.id("tasks") },
  returns: doc("tasks").nullable(),
  handler: async (ctx, args) => await ctx.db.get("tasks", args.id),
});

export const done = query({
  args: { pagination: paginationOptionsValidator },
  returns: paginationResultValidator(doc("tasks")),
  handler: async (ctx, args) =>
    await ctx.db
      .query("tasks")
      .withIndex("by_done", (range) => range.eq("done", true))
      .order("desc")
      .paginate(args.pagination),
});

export const overdue = query({
  args: { now: v.timestamp() },
  returns: v.array(doc("tasks")).max(50),
  handler: async (ctx, args) =>
    await ctx.db
      .query("tasks")
      .withIndex("by_done", (range) => range.eq("done", false))
      .filter({ due: { lt: args.now } })
      .take(50),
});

export const searchProjects = query({
  args: { text: v.string().trim().min(1).max(256) },
  returns: v.array(doc("projects")).max(20),
  handler: async (ctx, args) =>
    await ctx.db.search("projects", args.text).take(20),
});
```

### Indexes, filters and limits

Queries follow the chosen index's order (or creation time when no index is chosen), breaking ties by `_id`, ascending unless `.order("desc")` is set. Inside `.withIndex(name, range)`, narrow leading index fields with `.eq(field, value)` in order, followed optionally by a lower bound (`.gt` or `.gte`) and upper bound (`.lt` or `.lte`) on the next field.

`.filter(...)` takes a declarative filter object (never a callback function) over scalar fields. A bare value checks equality. Condition objects support `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in` and `exists`, combined with `AND`, `OR` and `NOT`.

- `eq` with a non-null value, `neq` with a non-null value, `gt`, `gte`, `lt` and `lte` match only fields holding a non-null value. `{ neq: null }` matches any non-null value.
- Bare `null`, `{ eq: null }` and `in` containing `null` match explicit `null` only.
- `{ exists: false }` matches omitted optional fields only, while `{ exists: true }` matches either `null` or a value.
- A filter may nest up to 8 levels deep with up to 64 total conditions and logic nodes, and a query binds at most 64 parameter values.

The query terminals are `take(n)`, `first()`, `unique()` (returns the single match or `null`, failing with `data.not_unique` if more than one matches), `collect()` (all matches), `count()`, `paginate()`, `aggregate()` and `group()`.

Every terminal is bounded by what it examines, not by how many rows it returns. One read examines at most 10,000 index entries and 16 MiB of UTF-8 JSON documents, failing with `data.scan_limit` rather than returning partial results. Use `collect()` only for bounded lists, index hot filters so ranges stay selective, and page with `paginate()` for tables that grow. A live query pushed to a Page in the browser is also capped at 256 KiB per push.

### Pagination

Accept `paginationOptionsValidator` and return `paginationResultValidator(doc("..."))`, passing `args.pagination` straight to `.paginate(args.pagination)` without stripping fields. `pageSize` defaults to 50.

On a Page, `usePaginatedQuery` subscribes to each loaded page independently and passes `endCursor` to keep earlier pages pinned at the boundary where the next page starts. That prevents duplicates or skipped rows as records are inserted, updated or deleted, and re-renders only affected pages. If a pinned page grows past platform bounds, the host returns `splitCursor` so the client splits it cleanly.

### Full-text search

Tables with `.searchIndex([...fields])` support `ctx.db.search(table, text)`, returning matches ranked best match first (ties broken by `_id`). Every word in `text` must match across the indexed fields, with the final word matched as a prefix and ignoring case and accents.

A search accepts up to 8 words and 256 characters, and text with no words returns no matches. `search` supports `.filter(...)`, `.with(...)` and record terminals (`take`, `first`, `count`, `collect`, `paginate`), and does not support `.order(...)`, `.unique()`, `.aggregate()` or `.group()`. Matching more than the scan bound fails with `data.scan_limit`. Because relevance shifts on writes, a search pagination cursor whose anchor record is deleted or stops matching fails with `data.cursor_expired`, signaling the caller to restart from the first page.

### Totals, groups and related records

`aggregate` computes `{ operation: "count" }`, `{ operation: "sum", field }` (returning `0` when empty), or `{ operation: "min" | "max", field }` (returning `null` when empty) over any declared numeric field (never managed fields).

`group` groups records by one or more scalar fields (`by`), ordered by key, computing `count` plus optional `sum`, `avg`, `min` and `max` over declared numeric fields. Empty sums are `0`, while empty `avg`, `min` and `max` are `null`.

`.with(...fields)` batch-loads records referenced by `v.id(...)` fields (or arrays of `v.id(...)` fields) and attaches them under `_with`, enforcing the caller's read access to each target table. Each entry is the related record (or array of records and `null`s), `null` when the target is missing, deleted or hidden by row rules or owner access, or `{ _withheld: true }` when the caller cannot read that table at all.

```ts server/reports.ts
import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const openHours = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) =>
    await ctx.db
      .query("tasks")
      .withIndex("by_done", (range) => range.eq("done", false))
      .aggregate({ operation: "sum", field: "hours" }),
});

export const hoursByProject = query({
  args: {},
  returns: v.array(
    v.object({
      project: v.id("projects").nullable(),
      tasks: v.number(),
      hours: v.number(),
    })
  ),
  handler: async (ctx) => {
    const groups = await ctx.db
      .query("tasks")
      .group({ by: ["project"], sum: ["hours"] });
    return groups.map(({ key, count, sum }) => ({
      project: key.project,
      tasks: count,
      hours: sum.hours,
    }));
  },
});

export const recentWithProjects = query({
  args: {},
  returns: v.array(
    v.object({ title: v.string(), project: v.string().nullable() })
  ),
  handler: async (ctx) => {
    const tasks = await ctx.db
      .query("tasks")
      .order("desc")
      .with("project")
      .take(20);
    return tasks.map(({ title, _with }) => ({
      title,
      project:
        _with.project === null || "_withheld" in _with.project
          ? null
          : _with.project.name,
    }));
  },
});
```

`aggregate`, `group` and `.with` share the same 10,000-entry and 16 MiB scan limit as every other read terminal. `aggregate` and `group` fail with `data.scan_limit` rather than computing a partial total, so reports spanning larger tables belong in a workflow reading in pages. Every ID `.with` looks up and every related record it loads counts toward that read's scan budget.

## Writing

Mutations write through `ctx.db`. All writes are staged while the handler runs and commit atomically once it returns.

| Method | Behavior |
| --- | --- |
| `ctx.db.insert(table, fields)` | Inserts a new record with defaults applied, sets `_ownerId` to the caller, and returns the minted `Id<table>` |
| `ctx.db.patch(table, id, fields, options?)` | Updates the specified fields and leaves all other fields untouched. Pass `{ unset: ["field"] }` as the fourth argument to remove optional fields |
| `ctx.db.replace(table, id, fields)` | Replaces every declared field on the record |
| `ctx.db.delete(table, id)` | Deletes the record (subject to `v.id` referential integrity and cascade limits) |

```ts server/projects.ts
import { v } from "@grasp-os/sdk/app";
import { mutation } from "@server/_generated/server";

export const assign = mutation({
  args: { task: v.id("tasks"), project: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("tasks", args.task, { project: args.project });
    return null;
  },
});

export const clearSummary = mutation({
  args: { project: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("projects", args.project, {}, { unset: ["summary"] });
    return null;
  },
});
```

### Transactions, conflicts and partial edits

Each mutation runs as a single serializable transaction. If a table the mutation read changes before commit, Grasp retries the mutation automatically so decisions made from its reads always hold. If the handler throws, no writes are committed.

Across separate mutations, last write wins per patched field. When two people update the same field concurrently, the later commit stays and the record's history keeps the earlier value and who changed it. Patching, replacing or deleting a record that is gone (or hidden by row rules) fails with `data.conflict`.

Patch only the fields someone actually edited so concurrent edits to different fields both survive. `useForm` handles this automatically by sending required mutation arguments together with only the optional fields the person modified. Write editing mutations with the record ID and optional fields, then pass the received fields straight to `ctx.db.patch`.

An argument the person empties is sent too: a nullable field as `null`, and other text as `""`. Make every optional argument they may clear `.nullable().optional()`, and its field in the table nullable, unless it is text that may be empty. Without `.nullable()`, a date, number, choice, relation or file, and text with a minimum or a format such as an email, can't be saved empty: the form says so at the field. The same holds for a form that creates a record and starts with an optional field filled in.

```ts server/edits.ts
import { v } from "@grasp-os/sdk/app";
import { mutation } from "@server/_generated/server";

export const editTask = mutation({
  args: {
    id: v.id("tasks"),
    title: v.string().trim().min(1).max(200).optional(),
    due: v.timestamp().nullable().optional(),
  },
  returns: v.null(),
  handler: async (ctx, { id, ...fields }) => {
    await ctx.db.patch("tasks", id, fields);
    return null;
  },
});
```

## Changing the schema

Grasp applies most schema changes automatically when a version is published.

- Adding a table, an optional field or a field with a default applies directly.
- Widening a field type so every existing value remains valid applies directly.
- Renaming a table or field follows its stable ID so records, values, indexes and rules move with it.
- Updating access modes, row rules, indexes and search indexes applies directly.
- Adding a required field (or changing a field) that existing records lack can be backfilled with its default or an explicit `answer` supplied on `addField` or `changeField`.
- Removing a table or field stops new code from reading it while keeping its underlying stored data intact, so a later version that restores it finds its values. A table referenced by another table's `v.id` cannot be removed until that reference is removed, and a field used by an index, search index or row rule cannot be removed until those are updated first.

Narrowing a field, changing its type incompatibly, or requiring a field that existing records lack without a default or answer requires a migration. Publishing without one fails with `migration.required`, naming each affected table.

### Writing a migration

Place each migration in its own file directly under `server/migrations/<name>.ts` (never inside a subfolder), exporting `defineMigration(...)` from `@grasp-os/sdk/app` as the default export. An App may register up to 16 migrations and at most one migration per table in a version.

A migration file may import only `@grasp-os/sdk/app`, `server/schema.ts` and `values.ts` (never server modules or `server/_generated/`). Its `handler` is pure and synchronous with no promises, clock, randomness, database or network access. `ctx` supplies only deterministic metadata (`migration`, `table`, `fromSchema`, `toSchema` and `id`). Grasp preserves managed fields automatically.

- `name` uses lower-case letters, digits and dashes, starting with a letter (up to 64 characters).
- `fromSchema` and `toSchema` are two distinct 64-character lower-case hexadecimal SHA-256 schema hashes (the published schema and the new version's schema). Copy `fromSchema` from `app.provenance.schemaHash` in the published version’s definition export. If you save a draft with a different valid hash for `toSchema`, Grasp reports the target hash to substitute. It cannot infer the source hash for you.
- `input` (optional, required `v.object` when given) validates each stored row before the handler runs. `output` (required `v.object`) must declare the exact fields of the target table in `server/schema.ts`.
- `fixtures` lists 1 to 16 representative records (at most 64 KiB JSON total), each with `row` and optional `expect`. Grasp runs every fixture when sealing the version before touching stored records. If any fixture fails, the migration never runs on live records and the version cannot be published.

This example assumes the published table already has an `hours` field stored as a string. The migration converts it to a number. The introductory Tasks App has no `hours` field, so adding it with a default there needs no migration.

```ts server/migrations/hours-from-text.ts
import { defineMigration, v } from "@grasp-os/sdk/app";

const fields = {
  title: v.string().trim().min(1).max(200),
  done: v.boolean().default(false),
  due: v.timestamp().nullable().default(null),
  project: v.id("projects").nullable().default(null),
};

export default defineMigration({
  name: "hours-from-text",
  table: "tasks",
  // Replace these placeholders with the two differing 64-char lower-case hex SHA-256 hashes.
  fromSchema: "<published-version-64-char-hex-sha256>",
  toSchema: "<this-version-64-char-hex-sha256>",
  input: v.object({ ...fields, hours: v.string() }),
  output: v.object({ ...fields, hours: v.number().min(0).default(0) }),
  fixtures: [
    {
      row: { title: "Plan", hours: "2.5" },
      expect: {
        title: "Plan",
        done: false,
        due: null,
        project: null,
        hours: 2.5,
      },
    },
  ],
  handler: (_ctx, row) => ({
    ...row,
    hours: Math.max(0, Number(row.hours) || 0),
  }),
});
```

See [`@grasp-os/sdk/app`](/reference/app) for the full validator, schema and migration API reference.
