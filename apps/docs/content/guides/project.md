---
title: An App's project
description: Project layout, generated files, and a Tasks App that the other guides extend.
sidebar:
  order: 1
---

Build a Tasks App that lists open tasks, adds a task and marks it complete. The definition describes the data and access rules. TypeScript files implement the server functions and the page that calls them. Grasp builds and tests the project when you publish it.

```text
grasp.config.ts     Bindings and backfill answers, generated from the definition (read-only)
values.ts           Optional validators and constants shared by server code, migrations and tests
server/schema.ts    Tables, indexes and access rules, generated from the definition (read-only)
server/             Server function modules (queries, mutations and actions)
server/migrations/  Table migration files, one file each directly in this folder
server/_generated/  Generated constructors, references and data model types (read-only)
src/routes/         Pages as TanStack Router file routes
src/components/     Reusable components for Pages
src/lib/            Shared frontend helpers
tests/              App test suites (*.test.ts), run automatically on publish
```

Pages under `src/` are compiled separately from server code. They cannot import modules from `server/` or `@server/_generated/server`, and reach the backend only through `@server/_generated/api` and table types from `@server/_generated/dataModel`.

The examples in the other App guides build on these files. Each example replaces the file with the same name or adds a new one.

## The definition

The App's definition is data stored alongside each version of the App, separate from its source files. It declares every table, field, index, search index, access mode, row rule and sensitivity flag, together with every external binding the App uses (models, connectors, workflows, Brain operations, files, links and people). The App's display name is stored in App settings rather than in the definition.

Every table and field receives a stable internal ID when created. Renaming a table or field updates its label while keeping existing records, indexes, row rules and `v.id(...)` references attached.

Field types in the definition use a compact JSON form matching `v`, omitting flags whose default is `false`. For example, `v.string().trim().max(200).optional()` serializes as `{ "kind": "string", "trim": true, "max": 200, "optional": true }`, `v.string().url()` as `{ "kind": "string", "url": true }`, and `v.json()` as `{ "kind": "json" }`. Workflows declare their `args`, `returns`, `state` and parameters in the same format.

Never edit `grasp.config.ts` or `server/schema.ts` directly. Update the definition with Grasp's definition tools in chat or in the App's Data view.

| Area | Definition tools |
| --- | --- |
| Tables and fields | `addTable`, `renameTable`, `removeTable`, `addField`, `changeField`, `renameField`, `moveField`, `removeField` |
| Access and indexes | `setAccess`, `addIndex`, `removeIndex`, `addSearchIndex`, `removeSearchIndex` |
| Bindings and functions | `addBinding`, `removeBinding`, `bindWorkflow`, `renameFunction` |
| Batch changes | `changeDefinition` (applies multiple operations together) |

Every change is validated against the whole definition. Grasp reports how a change affects existing records, including any required field that needs a default or backfill answer and any change that requires a migration in `server/migrations/`.

### Function IDs and safe renames

Each exported query and mutation also receives a stable ID in the definition on commit, keyed by its path (`tasks.create` for `create` exported from `server/tasks.ts`). Workflows invoke App functions by that ID.

Because editing source files alone looks like removing one export and adding another, call `renameFunction` in the same change whenever you rename or move an exported query or mutation. Its stable ID moves to the new path so workflows calling it continue to work without edits. Publishing a version that drops a function a workflow calls, or changes its arguments or return type incompatibly, is refused and names the affected workflow.

### One-way file generation

From the definition, Grasp generates `grasp.config.ts` and `server/schema.ts` as read-only files. Every version stores them exactly as generated. Generation runs strictly from definition to code, and stable IDs remain in the definition so an exported App stays a plain TypeScript project referencing tables and fields by name.

## The schema

`server/schema.ts` declares the App's tables, generated from the definition. Each field has a `v` validator from `@grasp-os/sdk/app`, and each table declares its indexes and access rules.

```ts server/schema.ts
import { defineSchema, defineTable, v } from "@grasp-os/sdk/app";

export default defineSchema({
  tasks: defineTable({
    title: v.string().trim().min(1).max(200),
    done: v.boolean().default(false),
  })
    .index("by_done", ["done", "_createdAt"])
    .access({ read: "appMembers", write: "appMembers" }),
});
```

Setting `read` and `write` to `"appMembers"` lets everyone with a role in the App (including its builders and admins) read and write tasks. Grasp automatically maintains `_id`, `_ownerId`, `_createdAt` and `_updatedAt` on every record. `_rev` is reserved internally by Grasp, cannot be declared as a field, and is not returned on records. See [Data](/guides/data) for tables, validators, indexes, row rules and migrations, and [`@grasp-os/sdk/app`](/reference/app) for the API reference.

## The config

`grasp.config.ts` holds the App's declared bindings and any schema backfill answers, also generated from the definition. The Tasks App reaches nothing outside its own store yet, so its config is empty.

```ts grasp.config.ts
import { defineApp } from "@grasp-os/sdk/app";

export default defineApp({});
```

By default an App can read company-wide Brain content. Declare any additional resources the App uses. Models, connectors, workflows and extra Brain permissions need approval. People, file and link bindings work as declared, subject to the caller's access. See [binding approvals](/guides/server-functions#call-connectors-and-respect-approvals).

## Server functions

Put server functions in `.ts` files under `server/`. Grasp skips the schema, generated modules and migrations when looking for functions. Each function declares `args` with `v`, and Grasp validates every call before running the handler.

Declaring `returns` is optional. When you include `returns`, Grasp validates the handler's return value on every call and `DataTable` derives column types from it. When you omit `returns`, callers receive the TypeScript type inferred from the handler.

```ts server/tasks.ts
import { v } from "@grasp-os/sdk/app";
import { doc, mutation, query } from "@server/_generated/server";

export const list = query({
  args: { done: v.boolean() },
  returns: v.array(doc("tasks")).max(100),
  handler: async (ctx, args) =>
    await ctx.db
      .query("tasks")
      .withIndex("by_done", (range) => range.eq("done", args.done))
      .order("desc")
      .take(100),
});

export const add = mutation({
  args: { title: v.string().trim().min(1).max(200) },
  returns: v.id("tasks"),
  handler: async (ctx, args) =>
    await ctx.db.insert("tasks", { title: args.title }),
});

export const complete = mutation({
  args: { id: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("tasks", args.id, { done: true });
    return null;
  },
});
```

Each function's path combines its module path under `server/` with its export name, producing `tasks.list`, `tasks.add` and `tasks.complete`.

Declare every server function directly as `export const name = query({ ... })` (or `mutation`, `action`, `internalQuery`, `internalMutation`, `internalAction`) imported by name from `@server/_generated/server`. Grasp discovers functions from syntax without executing the module, so functions created through a renamed constructor alias or helper wrapper are not registered and block publishing. See [Server functions](/guides/server-functions) for queries, mutations, actions, internal functions and errors.

## A Page

Each Page is a [TanStack Router](https://tanstack.com/router) file route under `src/routes/`. `src/routes/index.tsx` serves `/`, and Grasp generates the route tree automatically without a separate route registry.

```tsx src/routes/index.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { useMutation, useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";
import { createFileRoute } from "@tanstack/react-router";

const Tasks = () => {
  const tasks = useQuery(api.tasks.list, { done: false });
  const add = useMutation(api.tasks.add);
  const complete = useMutation(api.tasks.complete);
  return (
    <main className="flex flex-col gap-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
        <Button onClick={async () => await add({ title: "A new task" })}>
          Add a task
        </Button>
      </header>
      {tasks === undefined ? (
        <Spinner />
      ) : (
        <ul>
          {tasks.map((task) => (
            <li
              key={task._id}
              className="flex items-center justify-between gap-4"
            >
              {task.title}
              <Button
                variant="outline"
                onClick={async () => await complete({ id: task._id })}
              >
                Complete
              </Button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Tasks });
```

`useQuery` returns `undefined` while loading. When you select **Complete**, the mutation marks that task done. The subscribed query then removes it from the list of open tasks. See [Pages](/guides/pages) for live updates and forms, and [the React reference](/reference/react) for hook signatures.

## What Grasp generates

Grasp maintains four generated modules in `server/_generated/`, rebuilt automatically on every save and again when a version is published.

| Module | Used in | Contents |
| --- | --- | --- |
| `@server/_generated/server` | `server/` | Schema-typed constructors (`query`, `mutation`, `action`, `internalQuery`, `internalMutation`, `internalAction`, `doc`) and context types (`QueryCtx`, `MutationCtx`, `ActionCtx`, `CallerCtx`) |
| `@server/_generated/api` | Pages (`src/`) and `tests/` | Public function references (`api`), bound workflow references (`workflows`), and client-safe file or link binding references (`bindings`) |
| `@server/_generated/internal` | `server/` | Internal function references (`internal`) for server-to-server calls |
| `@server/_generated/dataModel` | `server/` and Pages (`src/`) | `Doc<"table">`, `Id<"table">`, `TableNames`, plus `DataModel` for server code only |

Only generated code imports runtime values from [`@grasp-os/sdk/app/server`](/reference/server). In your server functions, import constructors and context types from `@server/_generated/server` so they reflect your App's tables and bindings.

In Pages and root `.d.ts` declaration files, import `Doc`, `Id` and `TableNames` from `@server/_generated/dataModel`. Use `Doc<"tasks">["title"]` to reference a field's type. `DataModel` is restricted to server code because Pages do not compile against raw schema definitions.

At runtime, a function reference is a small frozen object containing only its path (`{ name: "tasks.list" }`). Its TypeScript argument and return types come from the function declaration (using `args` and `returns` when declared, or the handler's inferred return type when `returns` is omitted), so changing an argument immediately surfaces type errors in every Page and test that calls it.

Never edit files in `server/_generated/`. Grasp rejects writes to that folder and regenerates it from the version's code and definition on every save and publish.

## Update an older draft

If a build reports that an SDK import has moved, update the import in the file it names. Use `@grasp-os/sdk/app` for validators and types, `@grasp-os/sdk/app/react` for hooks and `@grasp-os/sdk/app/testing` for tests. Keep `@server/_generated/*` imports as they are. Check the draft again before publishing.

A published version keeps the SDK it was built with. Restoring an older version to a draft brings back its source, so check those imports too.

Continue to [Server functions](/guides/server-functions), [Data](/guides/data), [Pages](/guides/pages) or [Testing](/guides/testing) to extend this Tasks App.
