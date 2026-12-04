---
title: Pages
description: React components people open in Grasp, which read and write through the App's server functions and stay up to date.
sidebar:
  order: 4
---

A Page is what people see of your App: a route of its own small React app, which Grasp runs inside the product. A Page reads and writes only through your App's server functions: it has no network of its own and no access to anything else.

## Routes are files

Each Page is a [TanStack Router](https://tanstack.com/router) file route in `src/routes/`. Its file name is its address, and it exports its `Route`:

```text
src/routes/__root.tsx         The layout around every Page (optional)
src/routes/index.tsx          /
src/routes/tasks.$taskId.tsx  /tasks/$taskId, with the task's ID as a parameter
```

Grasp generates the route tree from these files, as TanStack does in any project, so a route's parameters are typed. The App's own components go in `src/components/`, and the rest of its code in `src/lib/`.

## Reading data

`useQuery` subscribes to a query. It returns `undefined` while the query loads, then the query's result, and renders again whenever that result changes: nobody refreshes a Page in Grasp.

```tsx src/routes/tasks.$taskId.tsx
import { useMutation, useQuery } from "@grasp-os/sdk/react";
import { Button } from "@grasp-os/app-kit/components/button";
import { Skeleton } from "@grasp-os/app-kit/components/skeleton";
import { api } from "@server/_generated/api";
import type { Id } from "@server/_generated/dataModel";
import { createFileRoute } from "@tanstack/react-router";

const Task = () => {
  const { taskId } = Route.useParams();
  const task = useQuery(api.details.get, { id: taskId });
  const complete = useMutation(api.tasks.complete);
  if (task === undefined) {
    return <Skeleton className="m-6 h-9 w-64" />;
  }
  if (task === null) {
    return <p className="p-6">This task is gone.</p>;
  }
  return (
    <main className="p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">{task.title}</h1>
        <Button
          disabled={task.done}
          onClick={async () => await complete({ id: task._id })}
        >
          Complete
        </Button>
      </header>
    </main>
  );
};

export const Route = createFileRoute("/tasks/$taskId")({
  // A task's ID, read from the address as text: the server checks it is
  // a task's, and one the person may read, on every call.
  params: { parse: ({ taskId }) => ({ taskId: taskId as Id<"tasks"> }) },
  component: Task,
});
```

```ts server/details.ts
import { v } from "@grasp-os/sdk";
import { doc, query } from "@server/_generated/server";

export const get = query({
  args: { id: v.id("tasks") },
  returns: doc("tasks").nullable(),
  handler: async (ctx, args) => await ctx.db.get("tasks", args.id),
});
```

Pass `"skip"` instead of the arguments to read nothing yet. A query that fails throws to the Page's error boundary.

## Writing data

`useMutation` and `useAction` return a function that calls the mutation or action and resolves with what it returned, once Grasp has committed it. Every Page that reads the data it changed updates on its own.

### Showing a change at once

Every add, edit and delete a Page makes shows its result at once: pass `optimisticUpdate` with the mutation's call, or to `useForm`. It changes what the Page's queries show right away; Grasp's own result replaces it once it includes the change, and a failure takes it back. Leave it out only where the Page can't tell the result (a value the server assigns that the Page shows), and from a form that closes or moves on once saved, such as a dialog's: it waits for Grasp's answer, its button showing it saves. Actions take none.

A new record gets its ID on the Page, from `newId`, so it is a whole record at once: the Page shows it under that ID, and a change to it made before Grasp answers is sent after the add. Here one query answers the tasks and how many are done:

```ts server/board.ts
import { v } from "@grasp-os/sdk";
import { doc, mutation, query } from "@server/_generated/server";

export const overview = query({
  args: {},
  returns: v.object({
    tasks: v.array(doc("tasks")).max(100),
    done: v.number().integer().min(0),
  }),
  handler: async (ctx) => {
    const tasks = await ctx.db.query("tasks").order("desc").take(100);
    return { tasks, done: tasks.filter((task) => task.done).length };
  },
});

export const add = mutation({
  args: { id: v.id("tasks"), title: v.string().trim().min(1).max(200) },
  returns: v.id("tasks"),
  handler: async (ctx, { id, title }) =>
    await ctx.db.insert("tasks", { title }, { id }),
});

export const remove = mutation({
  args: { id: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.delete("tasks", args.id);
    return null;
  },
});
```

```tsx src/routes/board.tsx
import { newId, useForm, useMutation, useQuery } from "@grasp-os/sdk/react";
import type { OptimisticLocalStore } from "@grasp-os/sdk/react";
import { Button } from "@grasp-os/app-kit/components/button";
import {
  Form,
  FormError,
  SubmitButton,
  TextField,
} from "@grasp-os/app-kit/form";
import { api } from "@server/_generated/api";
import type { Doc } from "@server/_generated/dataModel";
import { createFileRoute } from "@tanstack/react-router";

/** Shows the tasks as `change` makes them, the count worked out again from them. */
const showTasks = (
  localStore: OptimisticLocalStore,
  change: (tasks: Doc<"tasks">[]) => Doc<"tasks">[]
) => {
  const board = localStore.getQuery(api.board.overview);
  if (board !== undefined) {
    const tasks = change(board.tasks);
    const done = tasks.filter((task) => task.done).length;
    localStore.setQuery(api.board.overview, {}, { tasks, done });
  }
};

const Board = () => {
  const board = useQuery(api.board.overview);
  const remove = useMutation(api.board.remove);
  const form = useForm(api.board.add, {
    // A function: each entry gets a new ID as the form clears.
    defaultValues: () => ({ id: newId("tasks"), title: "" }),
    resetOnSuccess: true,
    optimisticUpdate: (localStore, { id, title }) =>
      showTasks(localStore, (tasks) => [
        {
          _id: id,
          _ownerId: "",
          _createdAt: Date.now(),
          _updatedAt: Date.now(),
          title,
          done: false,
        },
        ...tasks,
      ]),
  });
  return (
    <main className="flex flex-col gap-4 p-6">
      <p>{board && `${board.done} of ${board.tasks.length} done`}</p>
      <Form form={form}>
        <TextField form={form} label="Task" name="title" />
        <FormError form={form} />
        <SubmitButton form={form}>Add</SubmitButton>
      </Form>
      {board?.tasks.map((task) => (
        <div className="flex items-center gap-2" key={task._id}>
          <span className="flex-1">{task.title}</span>
          <Button
            onClick={async () =>
              await remove(
                { id: task._id },
                {
                  optimisticUpdate: (localStore, { id }) =>
                    showTasks(localStore, (tasks) =>
                      tasks.filter((each) => each._id !== id)
                    ),
                }
              )
            }
            variant="outline"
          >
            Delete
          </Button>
        </div>
      ))}
    </main>
  );
};

export const Route = createFileRoute("/board")({ component: Board });
```

- **Read what you change from `localStore` each time the update runs**: it runs again over newer results. `getQuery` reads a result as the Page shows it, `setQuery` shows another, and `getAllQueries` gives one query's results for every argument (a `usePaginatedQuery` list's pages). Only queries the Page shows change. Return new values; never change what you read.
- **Add** the record under its `newId` where the query would put it: on top of a list newest first, in the first page of a paginated one, and only in results whose arguments it matches. **Edit**: change the field in each result that holds the record. **Delete**: take it out of each.
- **Totals**: when one query answers a list and totals worked out from it, change both in the same `setQuery`, working them out again from the rows the update holds. A total over more rows than the Page loads moves by the row's amount.
- **With an update** the control the person used stays enabled, a form clears at once (`resetOnSuccess`), and nothing shows a spinner. A Page's mutations with an update are sent in the order made. If one fails, its change goes back and the App's message shows: a form shows it, with what was typed back in its fields; a call rejects with it. `DataTable` does the same for a cell whose `edit` passes an update.

## Moving between Pages

Pages link to each other with TanStack's `Link`, and move in code with its `useNavigate`, typed by the routes the App has:

```tsx src/routes/index.tsx
import { useQuery } from "@grasp-os/sdk/react";
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { api } from "@server/_generated/api";
import { createFileRoute, Link } from "@tanstack/react-router";

const Tasks = () => {
  const tasks = useQuery(api.tasks.list, { done: false });
  if (tasks === undefined) {
    return <Spinner className="m-6" />;
  }
  return (
    <main className="flex flex-col gap-2 p-6">
      {tasks.map((task) => (
        <Link key={task._id} params={{ taskId: task._id }} to="/tasks/$taskId">
          {task.title}
        </Link>
      ))}
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Tasks });
```

Where the App is shows in Grasp's address, so Back, Forward, a reload and a shared link all land on the same Page. Only a person's own click or key adds to their history: a Page that moves on its own takes the place of the one it was on.

Anyone the App is shared with can open any of its routes from a link, with any parameters. So a Page changes nothing as it loads, in its component, an effect or a loader: it writes, sends or starts something only when the person acts on it. Who may do what is decided in your server functions, on every call.

## Who is using it

`useUser` returns who is using the Page: their name, email and roles in the App. Use it to show things, never to decide what someone may do: that belongs in a server function, with `ctx.auth.getUser()`, which a Page can't change.

## npm packages

A Page can use any npm package the App's builder approved. Ask for it with `env.build.resolveDependencies(app, { purpose, dependencies: [{ name: "date-fns", range: "^4.1.0" }] })`: the builder approves it on a card in the chat, and from your next write on you import it by name, as anywhere else. Packages add up: what is approved stays until you take it out with `remove`, which the builder approves the same way.

```text
import { formatDistanceToNow } from "date-fns";
```

It is bundled into the App's build, down to what the App's code imports of it, and runs on the kit's React: import the names you use rather than the whole package (`import * as`), which takes all of it. A CommonJS package (lodash) is imported the same way, by name, by default or whole; `export * from` it is refused, as its names are only known once it runs, so re-export it by name. An import of a name an ES module package doesn't export is refused when the Page compiles. A CommonJS package's names exist only once it runs, so a name it doesn't have isn't refused: check its spelling, as it is `undefined` when the Page runs. An import of a package that isn't approved is refused when the Page compiles, saying to ask for it. So is one that is approved but can't run in a Page, saying why: a package made for Node.js needs its modules (`fs`, `stream`), which a Page doesn't have, so look for a browser build of it or another package. A package reported as malware is refused, and one revoked later stops the App's Pages and server functions until it is removed.

## How Pages look

Pages are built from `@grasp-os/app-kit`: every component of the registry's default style (`base-nova`), as its CLI installs them, in their neutral theme, light and dark, set in Geist. Buttons, inputs, selects, tables, cards, tabs, dialogs, toasts, charts, messages and more, each under `@grasp-os/app-kit/components/<name>`, with their own variants, sizes and props, so the registry's docs and examples hold as written. Charts import recharts' parts from `recharts`, which the kit provides, and colour their series through the chart's config (`color: "var(--chart-1)"`, then `fill="var(--color-<key>)"`). A Page's frame submits no form and has no clipboard, so the questionnaire's last step calls its `onSubmit` with the answers (`new FormData(event.currentTarget)`) without a submission, and the code block's copy button does nothing. Beside the components are the two parts bound to the SDK, drawn with the registry's components: `DataTable` (`@grasp-os/app-kit/components/data-table`), a list of records over a paginated query, searched, sorted and filtered by the query itself, with each cell shown and edited as the query's `returns` declares it; and the form and its fields (`@grasp-os/app-kit/form`), each a registry field on a value `useForm` holds. And `Markdown` (`@grasp-os/app-kit/components/markdown`), the registry's own for a model's answer, below.

There are no layout components: lay a Page out with Tailwind's layout classes on plain elements (`flex`, `grid`, `gap-4`, `p-6`), and give it its title as a heading (`<h1 className="text-2xl font-semibold tracking-tight">`). Leave the components' look to them: where a Page calls a kit component it gives it layout classes alone (margin, size, position, flex and grid placement, text alignment), never a class of look, even where the registry's docs show one. `<TableCell className="font-medium">` is refused; put the look on a plain element inside it (`<TableCell><span className="font-medium">`). Grasp's checks refuse raw colours, arbitrary values and restyled components, and name the variant or theme colour to use instead.

## A model's answer

An App that answers with a model asks it in an action, with `ctx.ai.generate`, and shows the conversation as the registry's examples do: each turn a `Message`, the person's words in a `Bubble`, and the answer as `Markdown` in a `ghost` bubble, which draws headings, lists, tables, links and fenced code (through the code block) from the model's text.

```ts grasp.config.ts
import { defineApp, permission } from "@grasp-os/sdk";

export default defineApp({
  name: "Tasks",
  permissions: { ai: permission.ai({ maxOutputTokens: 2000 }) },
});
```

```ts server/assistant.ts
import { v } from "@grasp-os/sdk";
import { action } from "@server/_generated/server";

export const ask = action({
  args: { question: v.string().trim().min(1).max(2000) },
  returns: v.string(),
  handler: async (ctx, args) =>
    await ctx.ai.generate({ prompt: args.question }),
});
```

```tsx src/routes/ask.tsx
import { useAction } from "@grasp-os/sdk/react";
import { Bubble, BubbleContent } from "@grasp-os/app-kit/components/bubble";
import { Button } from "@grasp-os/app-kit/components/button";
import { Markdown } from "@grasp-os/app-kit/components/markdown";
import { Message, MessageContent } from "@grasp-os/app-kit/components/message";
import { Textarea } from "@grasp-os/app-kit/components/textarea";
import { api } from "@server/_generated/api";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

const Ask = () => {
  const ask = useAction(api.assistant.ask);
  const [question, setQuestion] = useState("");
  const [turn, setTurn] = useState<{ question: string; answer: string }>();
  return (
    <main className="flex flex-col gap-6 p-6">
      {turn !== undefined && (
        <>
          <Message align="end">
            <MessageContent>
              <Bubble>
                <BubbleContent>{turn.question}</BubbleContent>
              </Bubble>
            </MessageContent>
          </Message>
          <Message>
            <MessageContent>
              <Bubble variant="ghost">
                <BubbleContent>
                  <Markdown>{turn.answer}</Markdown>
                </BubbleContent>
              </Bubble>
            </MessageContent>
          </Message>
        </>
      )}
      <Textarea
        aria-label="Question"
        value={question}
        onChange={(event) => setQuestion(event.target.value)}
      />
      <Button
        className="self-end"
        disabled={question.trim() === ""}
        onClick={async () =>
          setTurn({ question, answer: await ask({ question }) })
        }
      >
        Ask
      </Button>
    </main>
  );
};

export const Route = createFileRoute("/ask")({ component: Ask });
```

Text that is still growing shows as it grows, as the registry's streaming example does: pass `isAnimating` while it does (`<Markdown isAnimating={growing}>{text}</Markdown>`). Half-written Markdown (bold, a link, a table or a code fence not closed yet) shows as it will end, and the code block's copy button waits for the fence to close. The text is the model's, so it is shown as Markdown alone: HTML in it shows as text, a link as its words with its address beside them (a Page opens no link by itself), and an image from another server is never loaded. Very large or pathological text shows as plain text: more than 60,000 characters, more than 3,000 emphasis, code or bracket marks (`*`, `_`, `~`, `` ` ``, `[`), or nesting deeper than 20 levels. Code very dense in such marks can reach that too, and then shows as plain text. A Page can't turn that off: `Markdown` refuses Streamdown's props that would change it (its plugins, URL transform and allowed tags), and its own link wins over a Page's `components`, which otherwise restyle the elements. Like every kit component, `Markdown` takes layout classes alone.
