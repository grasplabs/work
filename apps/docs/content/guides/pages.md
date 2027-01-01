---
title: Pages
description: Build React Pages that subscribe to live queries, call server functions, and style safely with the App kit.
sidebar:
  order: 4
---

Pages are the React routes people open inside Grasp. Every Page runs in an isolated sandboxed frame and reads or writes App data exclusively through your App's public server functions. Pages have no direct network access.

The one network exception is embedded media. Images, audio, and video elements (`<img src="https://...">`) can load from any `https://` URL (never plain `http://`) without sending a referrer header. Because the browser contacts that host directly, never place sensitive App data in a media URL.

Import React hooks and `GraspError` from `@grasp-os/sdk/app/react`. See the [React API reference](/reference/react) for full hook signatures and options.

## Organize routes and files

Each Page is a [TanStack Router](https://tanstack.com/router) file route under `src/routes/` that exports `Route`. Put shared UI components in `src/components/` and client helper modules in `src/lib/`.

```text
src/routes/__root.tsx         Optional layout wrapping every Page
src/routes/index.tsx          /
src/routes/tasks.$taskId.tsx  /tasks/$taskId with a typed taskId parameter
```

Grasp generates the route tree automatically from `src/routes/`, so route paths, links, and parameters are statically typed across your Pages.

## Read live data

Call `useQuery` to subscribe a Page to a public query from `@server/_generated/api`. It returns `undefined` while loading, then the query's validated result, and automatically re-renders whenever data read by that query changes. Users never manually refresh a Page.

Pass `"skip"` in place of the arguments object to pause the subscription until required inputs are ready. A `null` return value comes from your query itself, so always distinguish loading with `result === undefined`. If a query fails or the caller loses access, `useQuery` throws a `GraspError` during render to the Page's error boundary.

```ts server/details.ts
import { v } from "@grasp-os/sdk/app";
import { doc, query } from "@server/_generated/server";

export const get = query({
  args: { id: v.id("tasks") },
  returns: doc("tasks").nullable(),
  handler: async (ctx, args) => await ctx.db.get("tasks", args.id),
});
```

```tsx src/routes/tasks.$taskId.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { Skeleton } from "@grasp-os/app-kit/components/skeleton";
import { useMutation, useQuery } from "@grasp-os/sdk/app/react";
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
  // Route params arrive as plain strings. The server validates the task ID
  // and checks read access on every call.
  params: { parse: ({ taskId }) => ({ taskId: taskId as Id<"tasks"> }) },
  component: Task,
});
```

When a list can show hundreds of rows with buttons or other controls, give each row its own component. Pass the record and a shared handler that takes the record's ID (`<TaskRow key={task._id} onComplete={completeTask} task={task} />`). This lets React reuse controls whose inputs stay the same. Passing a new function, object or array on every update can make a control render again. For short lists, inline rows in `.map()` are fine.

For growing lists, pair a paginated query with `usePaginatedQuery(ref, args, { initialPageSize })`. It subscribes to each loaded page independently so inserts, updates, and deletes never duplicate or drop items across page boundaries, and exposes `items`, `hasMore`, `isLoading`, and `loadMore`.

## Run mutations and actions

`useMutation` and `useAction` return stable async functions that call the server function, resolve with its validated return value, and reject with `GraspError` if the call fails.

`useMutation` normally waits for affected live queries on this page to catch up with the commit. If a subscription is deferred or too many saves are waiting, the mutation can resolve first. Other pages update independently. Use the mutation's return value when you need an ID immediately, and render the list from `useQuery` as updates arrive.

`useAction` resolves with the action's return value. Each nested mutation commits separately. For long-running foreground work with live progress, use `useStream` as shown in [Server functions](/guides/server-functions#stream-progress-from-foreground-actions).

### Apply optimistic updates only when requested

By default, wait for Grasp to commit a mutation and show a pending state on the triggering control (as `DataTable` and `SubmitButton` do). Add an `optimisticUpdate` only when someone explicitly asks for a specific interaction to reflect its change immediately before the server responds.

```tsx src/routes/open.tsx
import { Button } from "@grasp-os/app-kit/components/button";
import { useMutation, useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";
import type { Id } from "@server/_generated/dataModel";
import { createFileRoute } from "@tanstack/react-router";

const OpenTasks = () => {
  const tasks = useQuery(api.tasks.list, { done: false });
  const complete = useMutation(api.tasks.complete);
  // Explicitly requested so completed tasks disappear from the list immediately.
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

An `optimisticUpdate` callback runs against `localStore` on this Page only.

- `localStore.getQuery(ref, args)` reads a currently mounted query's visible result.
- `localStore.setQuery(ref, args, value)` replaces that query's visible result until the mutation settles.
- `localStore.getAllQueries(ref)` returns every mounted instance of a query across all arguments, including every loaded page of `usePaginatedQuery`.

Always return new objects or arrays rather than mutating values read from `localStore`, and read current state from `localStore` inside the callback because Grasp replays pending optimistic layers over newer server pushes. Optimistic mutations from a Page are sent sequentially in call order so the latest change wins. When the mutation commits, Grasp's authoritative result replaces the optimistic layer. If the mutation fails, Grasp restores server results and rejects the promise as usual. Skip optimistic updates whenever the server computes the result (such as totals, conditional rejections, or records hidden from the Page). Actions do not accept `optimisticUpdate`.

## Navigate between Pages

Use TanStack Router's `Link` for navigation links and `useNavigate` for programmatic navigation. Both are typed from your files in `src/routes/`.

```tsx src/routes/index.tsx
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { useQuery } from "@grasp-os/sdk/app/react";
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

Grasp syncs your App's active route with the browser address bar so Back, Forward, reloads, and shared links open the exact same Page. Only user clicks or keystrokes add browser history entries. Programmatic navigations replace the current entry.

Anyone with access to your App can open any route URL directly with arbitrary parameters. Never perform writes, send notifications, or start workflows during render, inside a mount effect, or inside a route loader. Trigger side effects only from explicit user interactions, and enforce authorization inside your server functions on every call.

## Read the signed-in user

Call `useUser()` to inspect the active user's `id`, `name`, `email`, and App `roles` (`"builder"` and `"user"`). It returns `undefined` while loading. Use `useUser()` only to tailor the interface (such as showing or hiding builder controls). Never rely on a Page to enforce permissions because only `ctx.auth.getUser()` on the server is trusted.

If your App declares `bindings: { people: true }` in `grasp.config.ts`, `usePeople()` returns a read-only organization directory (`find`, `search`, and `team`, up to 100 members per read) callable from event handlers or effects. Guests receive `permission.denied` on every directory read.

## Use npm packages

Pages can import any npm package approved by the App's builder. Request packages through `tools.buildResolveDependencies({ app, purpose, dependencies: [{ name: "date-fns", range: "^4.1.0" }] })`. After the builder approves the request card in chat, import the package or any of its exported subpaths (`date-fns/format`) on your next write without another approval. Package aliases such as `{ name: "tints", range: "npm:@acme/colors@^1.0.0" }` are imported under the alias name (`tints`) and checked and approved as the underlying package. Approved packages remain available until explicitly removed with `remove`, which also requires builder approval.

```text
import { formatDistanceToNow } from "date-fns";
```

Grasp tree-shakes each approved package to the exports your App imports and runs React packages against the kit's React runtime. Follow these module and asset rules when importing packages.

- Prefer named imports over namespace imports (`import * as`) so unused code is excluded from your bundle.
- CommonJS packages (such as `lodash`) support named, default, and namespace imports, but `export * from` a CommonJS package is refused at compile time. Re-export individual names instead.
- Importing a missing named export from an ES module fails compilation. CommonJS export names are resolved at runtime, so a misspelled import evaluates to `undefined` rather than failing compilation.
- Importing an unapproved package fails compilation and prompts you to request approval.
- Packages that require host-access Node.js modules (`fs`, `net`, `child_process`, `http`, `os`) fail compilation. Choose a browser-compatible build or alternative package.
- Pure-JavaScript Node.js built-ins are bundled automatically unless the package depends on an npm package of the same name (`buffer`, `events`, `stream`, `path`, `util`, `url`, `zlib`, `crypto` hashes, HMACs, and random values, `string_decoder`, `assert`, `querystring`, `timers`, `punycode`, and a scrubbed `process` with an empty `process.env`). Use browser `crypto.subtle` for cryptographic operations outside hashes, HMACs, and random bytes.
- `react-dom/server` renders with the kit's React and loads only on Pages whose packages import it.
- Packages shipping `bundledDependencies` bundle them privately so only that package can import them.
- Packages flagged as malware are refused, and any approved package revoked later disables the App's Pages and server functions until it is removed.
- Package stylesheets imported by package code or directly by a Page (`import "some-package/styles.css"`) bundle together with their local `@import`s and apply before Page CSS. Classes declared in those stylesheets can be used in Page JSX.
- Local assets referenced through CSS `url()`, JS imports (`import icon from "./icon.svg"`), or `new URL("./file.wasm", import.meta.url)` (fonts, images, audio, video, and WebAssembly) bundle and serve alongside the Page.
- Remote stylesheets and fonts never load. External `@import` rules are stripped, and remote `url(https://...)` references remain as written, which the frame allows for images and blocks for fonts.
- `@import` of non-CSS files, native Node addons (`.node`), HTML files, XML files, and unsupported asset types fail compilation. Importing stylesheets or browser assets in server code also fails compilation.

## Style Pages with the App kit

Build Pages with `@grasp-os/app-kit`, which provides the registry's `base-nova` components in neutral light and dark themes, Geist typography, and five chart color tokens (`--chart-1` through `--chart-5`). Import UI primitives from `@grasp-os/app-kit/components/<name>`, such as buttons, inputs, selects, tables, cards, tabs, dialogs, toasts, charts, and messages. Registry props, variants, and sizes apply as documented.

Build charts by importing Recharts primitives from `recharts` (provided by the kit) and binding series colors through the chart config (`color: "var(--chart-1)"` and `fill="var(--color-<key>)"`).

In addition to standard registry primitives, the kit exports three SDK-bound modules.

- `DataTable` (`@grasp-os/app-kit/components/data-table`) renders a paginated query with server-backed search, sorting, and filtering, deriving cell display and inline editors from the query's `returns` validator.
- Form controls (`@grasp-os/app-kit/form`) connect registry fields directly to `useForm` from `@grasp-os/sdk/app/react`.
- `Markdown` (`@grasp-os/app-kit/components/markdown`) safely renders AI model output.

### Browser frame capabilities and limits

The sandboxed Page frame restricts browser APIs to protect users.

- Native HTML form submission is disabled. Multi-step questionnaires invoke `onSubmit` with `new FormData(event.currentTarget)` without triggering browser form submission.
- Clipboard writes (`navigator.clipboard.writeText(text)` and code block copy buttons) succeed only inside a user click handler. Clipboard reads are never permitted.
- Client-side file downloads (such as chart image exports or CSV downloads) succeed only inside a user click handler, at most one file per click, using a `Blob` object URL on a link with a `download` attribute (`link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }))`, `link.download = "tasks.csv"`, `link.click()`). Grasp limits file size to the App file limit, tells the person when a file is larger, and sanitizes filenames by cutting them to 200 characters and appending `.txt` to executable or browser-rendered extensions. `data:` URLs, links with a `target`, and cancelled clicks do not save files.

### Layout and class rules

Lay out Pages using Tailwind utility classes on plain HTML elements (`flex`, `grid`, `gap-4`, `p-6`) and render Page titles with `<h1 className="text-2xl font-semibold tracking-tight">`.

Don't add a page-wide Refresh button, such as one at the top right beside the title. Grasp's own bar already reloads the App, and live queries update by themselves. A button that runs one slow action again, such as rebuilding a report, belongs beside the result it changes and says what it does.

Kit components own their visual appearance. When calling a kit component, pass only layout classes (margin, size, position, flex or grid placement, and text alignment) and select look through its `variant` and `size` props. Visual utility classes (`<TableCell className="font-medium">`) and inline `style` props (`<Button style={{ background: "teal" }}>`) on kit components fail compilation and name the variants to use instead. Style inner content on a plain element inside the component (`<TableCell><span className="font-medium">`). Inline `style` props forwarded through a spread (`<Button {...props}>`) are not inspected statically.

On plain HTML elements (`div`, `canvas`, `svg`), your own components, and third-party package components, you can use any Tailwind utility, arbitrary values (`w-[320px]`, `bg-[#0b3d2e]`), Tailwind palette colors (`bg-emerald-500`), classes declared in imported package stylesheets (`leaflet-container`), and inline `style` for values computed at runtime such as rotation or coordinates. Unknown Tailwind classes fail compilation with nearest-match suggestions unless declared in an imported package stylesheet. Inline `<style>` elements are refused because they would override kit styles across the Page.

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

## Render AI model answers

Call the workspace model from an action through `ctx.ai.generate` after declaring `binding.model` in `grasp.config.ts` and getting admin approval. Display turns with `Message`, `Bubble`, and `Markdown` inside a `ghost` bubble to render headings, lists, tables, links, and highlighted code blocks.

```ts grasp.config.ts
import { binding, defineApp } from "@grasp-os/sdk/app";

export default defineApp({
  bindings: { model: binding.model({ maxOutputTokens: 2000 }) },
});
```

```ts server/assistant.ts
import { v } from "@grasp-os/sdk/app";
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
import { useAction } from "@grasp-os/sdk/app/react";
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

When displaying streaming text, pass `isAnimating` while output is still arriving (`<Markdown isAnimating={growing}>{text}</Markdown>`). Incomplete Markdown constructs (unclosed bold text, links, tables, or code fences) render smoothly, and code block copy buttons remain disabled until the closing fence arrives.

Because model output is untrusted text, `Markdown` enforces strict safety rules that Pages cannot disable.

- Raw HTML renders as literal text rather than DOM elements.
- Links render as label text beside the URL because Pages cannot open arbitrary external URLs directly.
- Images render as alt text beside the URL and never fetch remote resources, preventing model-generated URLs from leaking conversation contents to external hosts.
- Oversized or pathological text falls back to plain text if it exceeds 60,000 characters, 3,000 inline delimiter or bracket marks (`*`, `_`, `~`, `` ` ``, `[`), 500 footnote markers (`[^`), or 20 nesting levels. Code very dense in those marks can also trigger plain-text fallback.
- Streamdown props that alter sanitization (custom plugins, URL transforms, and allowed tags) are blocked, built-in link and image renderers always override custom `components`, and `Markdown` accepts layout classes only like every other kit component.
