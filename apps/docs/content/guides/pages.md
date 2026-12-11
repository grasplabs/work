---
title: Pages
description: React components people open in Grasp, which read and write through the App's server functions and stay up to date.
sidebar:
  order: 4
---

A Page is what people see of your App: a route of its own small React app, which Grasp runs inside the product. A Page reads and writes only through your App's server functions: it has no network of its own and no access to anything else. The one exception is what it shows: images, sounds and videos load from any `https://` address (`<img src="https://…">`), never plain `http://`. Such an address reaches the site it names, so put nothing in one that the site shouldn't see; the request carries no referrer.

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
import { Button } from "@grasp-os/app-kit/components/button";
import { Skeleton } from "@grasp-os/app-kit/components/skeleton";
import { useMutation, useQuery } from "@grasp-os/sdk/react";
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

`useMutation` and `useAction` return a function that calls the mutation or action and resolves with what it returned, once Grasp has committed it. Every Page that reads the data it changed updates on its own. A mutation resolves only once this Page's queries show its change, as Grasp saved it (a name its server trimmed shows trimmed), so code after `await` never sees what was there before; an action resolves with its result, and what its mutations changed shows as it arrives.

### Showing a change at once, when asked

A change shows once Grasp has saved it and the Page's queries have its result, which takes a moment: meanwhile, show that it is saving on the control that made it, as `DataTable` and a form's `SubmitButton` do. Every Page works this way. Only when the person asks for a specific action to show its change at once, pass `optimisticUpdate` with that mutation's call, and add none they didn't ask for. It changes what the Page's queries show at once, and Grasp's own result takes its place as the mutation resolves. If the mutation fails, the Page shows Grasp's results again and the call rejects as it would without one.

```tsx src/routes/open.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { useMutation, useQuery } from "@grasp-os/sdk/react";
import { api } from "@server/_generated/api";
import type { Id } from "@server/_generated/dataModel";
import { createFileRoute } from "@tanstack/react-router";

const OpenTasks = () => {
  const tasks = useQuery(api.tasks.list, { done: false });
  const complete = useMutation(api.tasks.complete);
  // Asked for: a completed task leaves the list at once.
  const completeAtOnce = async (id: Id<"tasks">) =>
    await complete(
      { id },
      {
        optimisticUpdate: (localStore) => {
          const open = localStore.getQuery(api.tasks.list, { done: false });
          if (open !== undefined) {
            localStore.setQuery(
              api.tasks.list,
              { done: false },
              open.filter((task) => task._id !== id)
            );
          }
        },
      }
    );
  return (
    <ul className="flex flex-col gap-2 p-6">
      {tasks?.map((task) => (
        <li className="flex items-center justify-between gap-4" key={task._id}>
          {task.title}
          <Button onClick={async () => await completeAtOnce(task._id)}>
            Complete
          </Button>
        </li>
      ))}
    </ul>
  );
};

export const Route = createFileRoute("/open")({ component: OpenTasks });
```

`getQuery` reads a query's result as the Page shows it now and `setQuery` shows another; `getAllQueries` gives every result of one query whatever its arguments, a `usePaginatedQuery` list's pages among them. Only queries the Page shows change, and only on this Page. Return new values rather than change the one you read, and read what you change from `localStore` each time: the update runs again over newer results. A Page's mutations with an optimistic update are sent in the order they were made, each once the one before has answered, so the last change is the one kept. Even when asked, leave it out where the server decides the result (a total it computes, a check that may refuse, records the Page can't see); actions take none.

## Moving between Pages

Pages link to each other with TanStack's `Link`, and move in code with its `useNavigate`, typed by the routes the App has:

```tsx src/routes/index.tsx
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { useQuery } from "@grasp-os/sdk/react";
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

A Page can use any npm package the App's builder approved. Ask for it with `tools.buildResolveDependencies({ app, purpose, dependencies: [{ name: "date-fns", range: "^4.1.0" }] })`: the builder approves it on a card in the chat, and from your next write on you import it by name, as anywhere else, or by any subpath it exports (`date-fns/format`) with no new request. An npm alias stands for another package under a name of its own: `{ name: "tints", range: "npm:@acme/colors@^1.0.0" }` is imported as `tints`, and checked and approved as the package it stands for. Packages add up: what is approved stays until you take it out with `remove`, which the builder approves the same way.

```text
import { formatDistanceToNow } from "date-fns";
```

It is bundled into the App's build, down to what the App's code imports of it, and runs on the kit's React: import the names you use rather than the whole package (`import * as`), which takes all of it. A CommonJS package (lodash) is imported the same way, by name, by default or whole; `export * from` it is refused, as its names are only known once it runs, so re-export it by name. An import of a name an ES module package doesn't export is refused when the Page compiles. A CommonJS package's names exist only once it runs, so a name it doesn't have isn't refused: check its spelling, as it is `undefined` when the Page runs. An import of a package that isn't approved is refused when the Page compiles, saying to ask for it. So is one that is approved but can't run in a Page, saying why: a package made for Node.js that needs its modules that reach the machine (`fs`, `net`, `child_process`, `http`, `os`), which a Page doesn't have, so look for a browser build of it or another package. Node.js's modules that need no machine are bundled with the package that imports them, unless it depends on an npm package of that name itself: `buffer`, `events`, `stream`, `path`, `util`, `url`, `zlib`, `crypto` (its hashes, HMACs and random values; for the rest, the browser's `crypto.subtle`), `string_decoder`, `assert`, `querystring`, `timers`, `punycode`, and a `process` that tells nothing of the machine (`process.env` is empty). A package that renders React to HTML (`react-dom/server`) renders with the kit's React too, loaded only by a Page whose packages use it. A package that ships its own dependencies inside it (`bundledDependencies`) builds with them, and only it reaches them. A package reported as malware is refused, and one revoked later stops the App's Pages and server functions until it is removed.

A package's stylesheets load with it: one its code imports, or one the Page imports for what it does (`import "some-package/styles.css"`), is bundled with the `@import`s it makes of its own, and applies before the Page's own CSS. The classes it declares are the Page's to write (How Pages look, below). The fonts, images, sounds, videos and WebAssembly a stylesheet points at with `url()`, a package's code imports (`import icon from "./icon.svg"`) or finds with `new URL("./file.wasm", import.meta.url)` are bundled beside it and served with the Page. No stylesheet or font loads from another site: an `@import` of a stylesheet there is left out, and a `url(https://…)` stays as written, which the Page's frame loads as an image and refuses as a font. An `@import` of anything but a stylesheet is refused. A native Node.js addon (`.node`), an HTML or XML file, or a file of any other type is refused when the Page compiles, saying which; so is a stylesheet or such a file in server code, which runs on no page.

## How Pages look

Pages are built from `@grasp-os/app-kit`: every component of the registry's default style (`base-nova`), as its CLI installs them, in their neutral theme, light and dark, set in Geist, with five chart colours of their own hue (`--chart-1` to `--chart-5`). Buttons, inputs, selects, tables, cards, tabs, dialogs, toasts, charts, messages and more, each under `@grasp-os/app-kit/components/<name>`, with their own variants, sizes and props, so the registry's docs and examples hold as written. Charts import recharts' parts from `recharts`, which the kit provides, and colour their series through the chart's config (`color: "var(--chart-1)"`, then `fill="var(--color-<key>)"`). A Page's frame submits no form, so the questionnaire's last step calls its `onSubmit` with the answers (`new FormData(event.currentTarget)`) without a submission. It writes to the clipboard on the person's click, and never reads it: the code block's copy button copies, as `navigator.clipboard.writeText(text)` does in a click's handler, and a write with no click is refused. It saves a file it made itself on the person's click, one file a click, as a chart's "save as image" or a table's "export to CSV" does: a link to an address the Page made of the file with a `download` name, clicked by the person or by the Page in a click's handler (`link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }))`, `link.download = "tasks.csv"`, `link.click()`), which Grasp saves for it, no larger than an App's file, under its name made safe for a file (an extension a system runs, or a browser opens as a page, gets `.txt` after it). Any other link saves nothing, a `data:` address or a `target` included, nor one whose click the Page cancels. Beside the components are the two parts bound to the SDK, drawn with the registry's components: `DataTable` (`@grasp-os/app-kit/components/data-table`), a list of records over a paginated query, searched, sorted and filtered by the query itself, with each cell shown and edited as the query's `returns` declares it; and the form and its fields (`@grasp-os/app-kit/form`), each a registry field on a value `useForm` holds. And `Markdown` (`@grasp-os/app-kit/components/markdown`), the registry's own for a model's answer, below.

There are no layout components: lay a Page out with Tailwind's layout classes on plain elements (`flex`, `grid`, `gap-4`, `p-6`), and give it its title as a heading (`<h1 className="text-2xl font-semibold tracking-tight">`). Leave the kit components' look to them: where a Page calls a kit component it gives it layout classes alone (margin, size, position, flex and grid placement, text alignment), never a class of look or an inline `style`, even where the registry's docs show one. `<TableCell className="font-medium">` and `<Button style={{ background: "teal" }}>` are refused, naming the variants to pick instead; put the look on a plain element inside or around it (`<TableCell><span className="font-medium">`). A `style` handed on in a spread (`<Button {...props}>`) isn't read.

Everything else is the Page's own: its plain elements (`div`, `canvas`, `svg`), its own components and a package's take any class Tailwind makes, a value of their own (`w-[320px]`, `bg-[#0b3d2e]`), Tailwind's palette (`bg-emerald-500`), and an inline `style` for what is only known as the Page runs (a position, a turn, a size). A class Tailwind doesn't make is refused as a slip, with the nearest it makes, unless a stylesheet of the App's packages declares it: import the stylesheet (`import "leaflet/dist/leaflet.css"`) and its classes (`leaflet-container`) are the Page's to write too. A `<style>` element is refused: it would restyle the whole Page, the kit's components with it.

```tsx src/components/gauge.tsx
import { Button } from "@grasp-os/app-kit/components/button";

export const Gauge = ({
  turn,
  onReset,
}: {
  turn: number;
  onReset: () => void;
}) => (
  <div className="flex items-center gap-4">
    <div
      className="size-24 rounded-full border-8 border-emerald-500 bg-[conic-gradient(var(--chart-1),var(--chart-2))]"
      style={{ transform: `rotate(${turn}deg)` }}
    />
    <Button className="ml-auto" onClick={onReset} variant="outline">
      Reset
    </Button>
  </div>
);
```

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
import { Bubble, BubbleContent } from "@grasp-os/app-kit/components/bubble";
import { Button } from "@grasp-os/app-kit/components/button";
import { Markdown } from "@grasp-os/app-kit/components/markdown";
import { Message, MessageContent } from "@grasp-os/app-kit/components/message";
import { Textarea } from "@grasp-os/app-kit/components/textarea";
import { useAction } from "@grasp-os/sdk/react";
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

Text that is still growing shows as it grows, as the registry's streaming example does: pass `isAnimating` while it does (`<Markdown isAnimating={growing}>{text}</Markdown>`). Half-written Markdown (bold, a link, a table or a code fence not closed yet) shows as it will end, and the code block's copy button waits for the fence to close. The text is the model's, so it is shown as Markdown alone: HTML in it shows as text, a link as its words with its address beside them (a Page opens no link by itself), and an image too: an image the text names is never loaded, as its address could carry what the text holds to the site it names. Very large or pathological text shows as plain text: more than 60,000 characters, more than 3,000 emphasis, code or bracket marks (`*`, `_`, `~`, `` ` ``, `[`), or nesting deeper than 20 levels. Code very dense in such marks can reach that too, and then shows as plain text. A Page can't turn that off: `Markdown` refuses Streamdown's props that would change it (its plugins, URL transform and allowed tags), and its own link and image win over a Page's `components`, which otherwise restyle the elements. Like every kit component, `Markdown` takes layout classes alone.
