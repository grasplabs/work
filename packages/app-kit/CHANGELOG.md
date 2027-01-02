# The App kit's changelog

What changed in what an App page imports from the kit and the page-side SDK (`kit.api.md` beside this file), newest first. It is for the agent that fixes an App whose draft no longer builds after a platform release: it gets the entries added since the App last built, with the build's type errors.

Each entry:

- `## <what changed>`, the newest on top.
- `Surface: <hash>`: the hash of the `kit.api.md` it describes, as `vp run check:kit-changelog` names it.
- For each change, what an App using the old form changes to: before → after, in code.
- A `Behaviour:` line for each change the types don't show: a new default, a new look, a prop that now does something else.

A change of behaviour alone needs an entry too, with the hash of the entry below it.

## A data table draws only the rows that changed

Surface: 5600ace3e4c263db

- Existing pages need no edits.
- Behaviour: `DataTable` calls `args` when the search settles or the sort or filters change, no longer for each key typed in the search box. Keep `args` to what the query takes.
- Behaviour: a record a page changes in place can leave stale values in the table until the query's next result, even when the page draws its table again. Save the change with a mutation, or show it with an optimistic update: `row.stage = "won"` → `await save({ id: row._id, stage: "won" })`.

## Server functions throw KnownError

Surface: 5600ace3e4c263db

- `import { AppError } from "@grasp-os/sdk/app"` → `import { KnownError } from "@grasp-os/sdk/app"`.
- `throw new AppError(code, message, details)` → `throw new KnownError(code, message, details)`. Update `instanceof AppError` → `instanceof KnownError` too.
- Behaviour: `error.name` is now `"KnownError"`.

## The SDK's own type files are in folders

Surface: 1b1c219ba1960a80

- Existing pages need no edits: every import path of the SDK and the kit stays the same.

## Types an App never names are tidied

Surface: 77c54844127b11b5

- Existing calls need no edits.

## Number and date inputs never lose what a person typed

Surface: f1a67f9aefdc98d0

- Behaviour: a number or date that can't be read (`100e`, half a date) is refused at its field or cell. Before, it saved as empty.
- Behaviour: a date input takes years of four digits (`max` is 9999-12-31 unless a field sets it). Before, typing on after the year changed the year.
- Behaviour: `FormError` speaks the page's language (English, German, Dutch, Spanish, French). Its props still say things otherwise.

## Forms save a field the person emptied

Surface: f1a67f9aefdc98d0

- `TextField` and `TextareaField` take a nullable text field. Existing pages need no edits.
- Behaviour: a form bound to a mutation or action sends an optional field the person emptied as `null` where it is nullable, and other text as `""`. Before, the field was left out and the old value stayed.
- Behaviour: an optional field that held a value and can't be empty (a date, number, choice, relation or file, or text with a minimum or a format) now says so when emptied, in a form that creates a record too. To let people clear it, use `v.timestamp().optional()` → `v.timestamp().nullable().optional()` in the mutation's `args`, and make the table's field nullable.

## Brain accepts open kinds and attributes

Surface: 406abb7735bf0e6b

- Give exhaustive kind lookups a fallback, for example `labels[kind]` → `labels.get(kind) ?? kind` with a `Map<string, string>`.
- Behaviour: Apps can write and find new kinds. Undeclared fields hold multiple text values. Existing calls need no edits.

## Brain recall can cite organization records

Surface: 41445c6166f953cc

- Exhaustive producer maps need one more entry, for example `{ ...labels }` → `{ ...labels, record: "Organization record" }`.
- Behaviour: recall can return organizational facts within the reader’s audience. Existing calls need no edits.

## App imports move under `@grasp-os/sdk/app`

Surface: bf94a1e0e57d83f0

- Values, schema, bindings and types use `@grasp-os/sdk` → `@grasp-os/sdk/app`.
- React hooks use `@grasp-os/sdk/react` → `@grasp-os/sdk/app/react`.
- App tests use `@grasp-os/sdk/testing` → `@grasp-os/sdk/app/testing`.
- Keep importing functions such as `query` from `@server/_generated/server`. Grasp regenerates the underlying `@grasp-os/sdk/server` → `@grasp-os/sdk/app/server` imports.
- Behaviour: the old paths no longer resolve. Update imports and re-exports in editable files before rebuilding. The package name and workflow and connector paths stay the same.

## Brain requests and results follow the same contract

Surface: 3e80fefc02f72d5d

- Existing calls need no edits.
- Behaviour: skill selection checks the 2,000-character limit before trimming spaces. Pass the selected skill to `skills.read` with its exact name. Fixtures and live calls enforce the same skill name rules.
- Behaviour: a recall can now return passages from all source kinds listed by the SDK, including `channel`, `kickoff`, `roster` and `connected`. The reader's access still applies. Reading a `connected` passage marks the App as holding outside data.
- Behaviour: recall and entity lookups now exclude files synced from selected places on shared connections.

## A connector binding names a contract of Grasp's catalog only

Surface: 489d8595f7df4dd5

- Composio is gone, and with it its contracts and types: before `binding.connector("calendar", { contract: "composio.googlecalendar@1", actions: ["GOOGLECALENDAR_EVENTS_LIST"] })` → after `binding.connector("calendar", { contract: "google-workspace.calendar.calendars.events@1", actions: ["list"] })`: a contract the release's catalog lists (`ConnectorContract`), with its own actions. An app with no such contract has none to bind. `ComposioContract` and `ComposioCall` are gone: before `const call: ComposioCall = …` → after the action's own type, as `ctx.connections.<alias>.<action>` returns it.
- Behaviour: a binding to a `composio.<toolkit>@1` contract is served by nothing, and its calls fail as a missing connection's do.

## A run is never `compensating`

Surface: 3b4d956739defc89

- An App that reads a run's `compensating` status drops it: before `if (run.status === "compensating") { show(run.cause, run.activity, run.originalError) }` → after nothing; a run's status is never `compensating`, and `workflow.compensation_failed` is gone, as is `workflow.control_rolling_back`, which refused a pause, resume or cancel. The `run` query's snapshot has no `compensation`, the `runs` query takes no `status: "compensating"` and lists no such row, and a run's history has no `compensating` lifecycle row and no `compensation` rows.
- Behaviour: a run that is cancelled ends `cancelled`, and one that fails ends `failed` with what it failed with: nothing undoes a run's steps on its own. Undoing is a workflow's own `catch` steps, shown as its steps.

## Permissions are bindings, and each kind has one name

Surface: 3fb97b68c3570e9b

- An App's declarations are bindings: before `import { permission } from "@grasp-os/sdk"` and `permission.connection("mail", { contract, actions })` → after `import { binding } from "@grasp-os/sdk"` and `binding.connector("mail", { contract, actions })`; `permission.ai(...)` → `binding.model(...)`; `permission.brain`, `.workflow`, `.files` and `.links` → `binding.brain`, `.workflow`, `.files` and `.links`.
- `defineApp({ permissions })` → `defineApp({ bindings })`, each kind under its one name: before `defineApp({ permissions: { ai: …, connections: [mail] } })` → after `defineApp({ bindings: { model: …, connectors: [mail] } })`.
- `permissions` from `@server/_generated/api` → `bindings`: before `import { permissions } from "@server/_generated/api"` and `useUpload(permissions.files)` → after `import { bindings } from "@server/_generated/api"` and `useUpload(bindings.files)`. The same for `client.files.download(bindings.files, file)` and `client.links.open(bindings.links, { url })`.
- A workflow's declarations are bindings too: `defineWorkflow({ permissions })` → `defineWorkflow({ bindings })`, with `ai` → `model` and `connections` → `connectors`.
- Behaviour: `ctx.ai`, `ctx.connections.<alias>`, `ctx.brain`, `ctx.files` and `ctx.workflows` are called as before. A declaration grants nothing: an admin still grants each.

## An App's name is no longer part of its config

Surface: 3fb97b68c3570e9b

- `defineApp` takes no `name`: before `defineApp({ name: "Tasks", bindings })` → after `defineApp({ bindings })`, and `defineApp({})` for an App that declares nothing. The App's name is its settings', where it is renamed.

## The platform statistics binding is gone

Surface: 3fb97b68c3570e9b

- `permission.grasp()` and `ctx.grasp.statistics.read(...)` are removed, with no replacement: before `defineApp({ permissions: { grasp: permission.grasp() } })` → after nothing declared, and no call of `ctx.grasp`.

## A mutation's `ctx.sendEvent` is awaited, and its refusal can be caught

Surface: e204e0d8bac13bf0

- `ctx.sendEvent(...)` in a mutation returns a promise: before `ctx.sendEvent(e, { runId, data })` → after `await ctx.sendEvent(e, { runId, data })`, in an `async` handler.
- Behaviour: the event is staged as the mutation calls it, in order with its workflow starts and `ctx.notifyPeople`, and a refusal (`permission.not_allowed`, `permission.unavailable`, `contract.invalid_args`, `function.call_limit`) rejects the call, which the handler may catch. Before, every event was staged after the handler returned, after its starts and notifications, and a refusal failed the whole mutation.

## A Page copies and saves the files it makes, on the person's click

Surface: e204e0d8bac13bf0

- Nothing to change: the code block's copy button and `navigator.clipboard.writeText` take the same arguments.
- Behaviour: the code block's copy button copies its code, and `navigator.clipboard.writeText(text)` and `navigator.clipboard.write(items)` write in a click's handler. Before, the frame had no clipboard and the button did nothing. A write with no click of the person's is refused (`NotAllowedError`), and a Page never reads the clipboard.
- Behaviour: a link to an address the Page made of a file (`URL.createObjectURL`) with a `download` name saves that file on the person's click, or on the Page's own `link.click()` in a click's handler, one file a click: before `link.click()` saved nothing → after it saves `link.download`. Before, every link's click was cancelled, and a chart's or a table's export saved nothing. A link to any other address, a `data:` address included, one with a `target`, a click the Page cancels and a click with no act of the person's still save nothing. A file is saved as plain bytes, at most as large as an App's file, under its name made safe: `report.html` saves as `report.html.txt`.

## Only kit components are held to their look; a Page's own elements take any class and style

Surface: e204e0d8bac13bf0

- An App with an inline `style` on a kit component moves it to a layout class or an element around it: before `<Button style={{ marginTop: 4 }}>` → after `<Button className="mt-1">`. The build now refuses it (`design/no-restyle`, naming the component's variants), where only the lint before a proposal did (`react/forbid-component-props`). A `style` a spread hands it (`<Button {...props}>`) isn't read.
- Behaviour: a Page's plain elements (`div`, `canvas`, `svg`), its own components and a package's take an inline `style` (`<div style={{ height: 320 }}>`), a value of their own (`w-[320px]`, `bg-[#0b3d2e]`) and Tailwind's palette (`bg-emerald-500`). Before, the lint refused every inline `style` (`react/forbid-dom-props`) and the build every `[…]` value (`design/no-arbitrary-values`) and palette colour (`design/no-raw-colors`), wherever it stood.
- Behaviour: a class an approved package's stylesheet declares is no unknown class: once the Page imports the stylesheet (`import "leaflet/dist/leaflet.css"`), `className="leaflet-container"` builds. Before, it was refused (`design/no-unknown-classes`).
- Behaviour: `Markdown` shows an image the text names as its words with its address beside them (`![scan](https://…/scan.png)` → `scan (https://…/scan.png)`), never loading it, as a Page's frame now loads images from any `https://` address. Before, it was an image the frame refused to load, shown as unavailable. A Page that shows an image of its own does so with `<img src="https://…">`.
- Behaviour: the chart colours (`--chart-1` to `--chart-5`, `var(--color-chart-1)`) are five hues, light and dark, where they were five greys.

## A preview's live queries follow its new code at once

Surface: e204e0d8bac13bf0

- Nothing to change: a client transport's `watch` tells `onLost` whether it closed the connection itself to follow everything again (`onLost(true)`). App code makes no client.
- Behaviour: once the preview takes a write of its draft, every `useQuery` on the page reads again on the new code at once, however many writes came in a row. Before, each write within half a minute of the last waited longer, up to many seconds, before its queries read again.

## A download or a link is asked in a click's handler

Surface: 32fcce25b40d6df1

- An App that asks `client.files.download` or `client.links.open` in an `onPointerDown`, `onMouseDown` or `onKeyDown` handler moves the call to the control's `onClick`: before `<Button onPointerDown={() => void client.files.download(permissions.files, file)}>` → after `<Button onClick={() => void client.files.download(permissions.files, file)}>`. A keyboard's Enter or Space on a button, a tap and assistive technology all click it.
- Behaviour: only a click in the App's page counts as the person asking. A download asked on a press alone, on a key, or once the person pressed anything else since their click, is refused with `file.gesture_required`; a link asked that way asks the person first. One click buys one download or link: a label's click and the click it passes to its control are one, and the clicks a held Enter repeats are none.

## A download's signal stops only the waiting

Surface: 32fcce25b40d6df1

- Nothing to change: `client.files.download(resource, file, { signal })` takes the same options. A client transport's `download` no longer takes a signal; App code makes no client.
- Behaviour: a download whose `signal` is already stopped starts nothing; stopped later, it only stops the App waiting, and a save Grasp's page already took goes on.

## A one-time code field no longer widens past its row

Surface: 9d0b46ee1a325bf4

- Nothing to change: `InputOTP` takes the same props.
- Behaviour: `InputOTP` no longer widens its field 40 px past its row as it takes focus (input-otp's `pushPasswordManagerStrategy` is `"none"`, where it was `"increase-width"`). input-otp made room for a password manager's badge that way on any page with 40 px to spare, with or without a password manager: once the page narrowed, the widened field scrolled the page sideways until input-otp's next check, up to a second later. A password manager still fills the field. An App that wants the old behaviour passes `pushPasswordManagerStrategy="increase-width"`.

## A save resolves once the page shows it

Surface: 9d0b46ee1a325bf4

- Nothing to change: a client transport's `watch` callback may answer with a promise, which Grasp waits for before it takes a push as shown. App code makes no client.
- Behaviour: a mutation's call (`useMutation`, a form's submit, a `DataTable` cell's edit) resolves only once every query the page follows that the mutation changed shows its change, as Grasp saved it: code after `await` never sees what was there before, and a value the server changed (a trimmed name) shows as it saved it. Its answer comes a little later than before; what the page shows does not.
- Behaviour: an `optimisticUpdate` shows until its mutation resolves or fails, Grasp's own result showing from then on. Mutations with one are sent in the order made, each once the one before has resolved or failed; what an earlier one saved stays in view while later ones wait.

## A table's cell edit shows as saving, not as done

Surface: d399e97d6c031117

- Nothing to change: `DataTable`'s columns take `edit` as before.
- Behaviour: a `DataTable` cell no longer treats an edit as done before Grasp has it. Its editor closes, and the cell shows the value the person gave in muted text (`text-muted-foreground`), marked busy (`aria-busy`), until the save answers; then Grasp's value as the App's query shows it. Nothing else on the page changes meanwhile, and no spinner shows. Other cells stay editable; the cell itself takes its next edit once the save answers. A refused save shows the cell's value again with its reason under it, as before. An App asked to show the edit's effect on the rest of the page at once (a count, another list) passes its own `optimisticUpdate` in the column's `edit`: `edit: async (row, name) => await rename({ id: row._id, name })` → `edit: async (row, name) => await rename({ id: row._id, name }, { optimisticUpdate: (localStore) => { … } })`.

## A mutation's call can show its result at once

Surface: d399e97d6c031117

- Nothing to change: a mutation's options take `optimisticUpdate` beside `signal` and `idempotencyKey`, typed by `MutationOptions`, `OptimisticUpdate` and `OptimisticLocalStore` from `@grasp-os/sdk/react`. `await add({ title })` → `await add({ title }, { optimisticUpdate: (localStore) => localStore.setQuery(api.tasks.list, { done: false }, [task, ...open]) })`.
- Behaviour: what `useQuery` and `usePaginatedQuery` show includes the updates of mutations still in flight, until Grasp's results include each commit or the mutation fails; `client.query()` still answers Grasp's own result. An action's call refuses `optimisticUpdate`.
- Behaviour: a page's mutations with an optimistic update are sent in the order made, each once the one before has answered; their updates show at once all the same. Mutations without one go at once, as before. One cancelled while it waits is never sent, and its update goes at once. An update gets a copy of the arguments as sent, each time it runs.
- Behaviour: a `DataTable` cell whose edit the row shows at once (an optimistic update) closes its editor and stays usable while it saves, with no spinner. A cell whose row doesn't show the edit yet waits with a spinner as before. Only the cell's latest edit's outcome shows. A failed save shows its reason under the cell and the cell's value again; it no longer opens the editor or moves focus, and the editor, once the person opens it, starts with what was typed.

## An App no longer reaches an outside API by its URL

Surface: 2ec69407c8f6df86

- A connection of the HTTP contract goes: `httpContract`, `HttpContract`, `HttpAnswer`, `HttpRequestInit` and `HttpClient` are gone, and `"http.request@1"` is no contract. An App that called an outside API with `fetch` declares a connector's contract instead and calls its actions: `permission.connection("billing", { contract: httpContract, actions: ["get"] })` with `await ctx.connections.billing.fetch("/v1/invoices")` → `permission.connection("billing", { contract: "composio.stripe@1", actions: ["STRIPE_LIST_INVOICES"] })` with `await ctx.connections.billing.STRIPE_LIST_INVOICES({})`, of a connection an admin made to that connector.
- Behaviour: Grasp has no HTTP connections any more. An App published before this release that calls `fetch` is refused as a permission that isn't bound (`permission.unavailable`) until it is published again without it.

## A page no longer shows elsewhere in Grasp

Surface: 7ec6ed2a71e804a7

- A page that exported where Grasp shows it takes the export out: `export const surface = { kind: "sidebar", title: "All notes" };` → nothing. An App's pages open from the App alone.
- Behaviour: Grasp no longer reads a page's `surface` export. No page shows as an entry in Grasp's sidebar or as the App's own settings (Options), and the build no longer checks the export: one left in is an unused export, and builds.

## Starting point

Surface: 7ec6ed2a71e804a7

The kit as it was when this changelog started. Nothing to change.
