---
title: Data
description: Tables, fields and indexes; who may read and write them; and how server functions read and write records.
sidebar:
  order: 3
---

Each App has a store of its own. Its definition declares its tables and who may read and write each, Grasp generates `server/schema.ts` from it, and you read and write records from server functions through `ctx.db`.

## Tables and fields

A table is a set of fields, each typed with `v`. Every record also has the fields Grasp keeps for it: `_id`, `_ownerId` (who inserted it), `_createdAt` and `_updatedAt`. (`_rev` is reserved internally by Grasp, so no table may declare a field named `_rev`, and it is not returned on records.)

Tables live in the App's definition. Grasp adds and changes them with its definition tools: `addTable` adds a table, `addField` a field, `changeField` gives a field another type, `renameField` renames one and `renameTable` a table (their IDs stay, so their records, values, indexes and rules follow them), `addIndex` adds an index and `addSearchIndex` the table's search index. A field's type is written as code writes it, such as `v.string().max(200)`. Each change answers what it does to the records the App already holds: a field they lack, for instance, takes a default or an answer to fill it in.

From the definition, Grasp generates `server/schema.ts`:

```ts server/schema.ts
import { defineSchema, defineTable, v } from "@grasp-os/sdk";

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
  })
    .searchIndex(["name"])
    .access({ read: "appMembers", write: "appBuilders" }),
});
```

`v` has the types you'd expect (`string`, `number`, `boolean`, `literal`, `enum`, `array`, `object`, `record`, `union`, `null`, and `json` for any JSON value) and some that mean something to Grasp: `id` for a record of a table, `timestamp`, `duration`, `money`, `person`, `file` and `schedule`. Constraints such as `.min()`, `.max()` and `.trim()`, and a string's format (`.email()`, `.date()`, `.datetime()`, `.url()`, `.segment()`), are checked on every write, `.nullable()` allows `null`, and `.default()` fills in a value a write leaves out.

To share constants with your server code, such as a field's type, put them in a module of your own (`values.ts`, say): the generated schema is never edited.

## Who may read and write

`setAccess` declares, per table, who may read it and who may write it, and the schema's `.access()` holds it:

| Mode          | Who                                              |
| ------------- | ------------------------------------------------ |
| `owner`       | the person who inserted the record               |
| `appMembers`  | everyone with a role in the App                  |
| `appBuilders` | the App's builders; an admin is one on every App |
| `none`        | nobody; a mode left out is `none`                |

Row rules narrow a table its members read to the rows that name them: the person a field holds, a team, or the record's owner. A table can also be declared sensitive: its change history keeps no values, every read of it is recorded, and it stays sensitive.

The store checks this on every read and write, whatever the function asks. A record someone may not see is missing to them: `get` returns `null`, and queries leave it out.

## Reading

`ctx.db.get` reads one record by its ID. `ctx.db.query` reads many: pick an index with `withIndex`, narrow it, order it and read it with a terminal.

```ts server/reads.ts
import {
  paginationOptionsValidator,
  paginationResultValidator,
  v,
} from "@grasp-os/sdk";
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
```

The terminals are `take(n)`, `first()`, `unique()`, `collect()` (all of them), `count()` and `paginate()`, which pages through a table of any size. As in Convex, a read is bounded by what it reads, not by what it answers: one terminal examines at most 10,000 index entries and 16 MiB of records, and fails with `data.scan_limit` rather than answer part. So `collect()` is fine for a list you know stays small, and `paginate()` is for one that grows. Index your reads: a range on an index is as cheap on the thousandth page as on the first, while `filter` checks records one by one.

Pass `args.pagination` on to `paginate` as it came. A Page's `usePaginatedQuery` follows each loaded page as a live query of its own, and once it loads the next page it gives the one before an `endCursor`: that page then holds every record up to where the next starts, however many, so records saved, moved or deleted never show twice or go missing between pages, and a change re-renders only the pages it touched.

A table with a search index can be searched by its words with `ctx.db.search("projects", text)`, best match first.

### Totals, groups and related records

`aggregate` counts the records a query reads (`{ operation: "count" }`), or sums them, or finds the least or greatest value of one of their number fields (`"sum"`, `"min"`, `"max"`, with its `field`). `group` counts them per distinct value of one or more fields (`by`), with each group's `sum`, `avg`, `min` and `max` of number fields, ordered by key. `.with(...)` loads, with each record a terminal returns, the records its `v.id` fields name, under `_with`: the record, `null` for one the person may not see or that's gone, or `{ _withheld: true }` when they can't read that table at all.

```ts server/reports.ts
import { v } from "@grasp-os/sdk";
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

They are bounded as every terminal is: by the 10,000 index entries and 16 MiB a read examines, not by how many records or groups they answer. `aggregate` and `group` fail with `data.scan_limit` rather than total part of a table, so a report over more records than that is a workflow's, in pages. Each ID `.with` looks up, and each related record it loads, counts toward the same bound as the records the read examined itself.

## Writing

Mutations write through `ctx.db`:

- `insert(table, fields)` adds a record and returns its ID; the caller owns it.
- `patch(table, id, fields)` sets some fields and leaves the others as they are. `{ unset: [...] }` as a fourth argument removes optional fields.
- `replace(table, id, fields)` sets all of them.
- `delete(table, id)` removes the record.

```ts server/projects.ts
import { v } from "@grasp-os/sdk";
import { mutation } from "@server/_generated/server";

export const assign = mutation({
  args: { task: v.id("tasks"), project: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("tasks", args.task, { project: args.project });
    return null;
  },
});
```

A mutation is one transaction: if a table it read changes before it commits, Grasp runs it again, so what it decides from its reads always holds. Between mutations, the last write wins. When two people change the same field of a record at once, the later save stays, and the record's history keeps the earlier value and who changed it. A change to a record that's gone fails with `data.conflict`.

Change only what someone edited, so two people who edit different fields of a record both keep their changes. A form does this for you: `useForm` sends the fields its mutation requires, and only the optional fields the person changed. An editing mutation takes the record's ID and its fields as optional, and patches what it gets:

```ts server/edits.ts
import { v } from "@grasp-os/sdk";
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

Grasp applies most changes to the schema on its own as a version is published: a new table, a new optional or defaulted field, a field widened so every value it holds still fits, a renamed table or field (by its ID, so its records and values follow), and changed access, row rules and indexes. A table or field the definition removes is kept in the store with its values, so a later version that brings it back finds them. A field records may lack that the version requires takes its default, or an answer: a value given with the change, filled into each record that lacks it. A field narrowed or given another type needs a migration, and so does a required field with neither; publishing without one is refused with `migration.required`, naming each table.

A migration is the default export of one file in `server/migrations/`, `server/migrations/<name>.ts`, never in a folder. It transforms one table's records from the schema the store holds (`fromSchema`, the 64-character lower-case hexadecimal SHA-256 hash of the published version's schema) to the version's own (`toSchema`, a different 64-character lower-case hexadecimal SHA-256 hash; a save whose migration names another valid 64-character hex hash tells you the hash to set), one record at a time, with nothing else to reach: its handler takes the record's fields as `input` declares them and returns exactly the fields `output` declares, the table's own, and Grasp keeps each record's managed fields itself. Its `fixtures` are records it runs on as the version is sealed, before it touches the store: at least one, each with the fields it should give (`expect`) when you say. A migration whose fixture fails runs on no records, and its version can't be published.

```ts server/migrations/hours-from-text.ts
import { defineMigration, v } from "@grasp-os/sdk";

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
