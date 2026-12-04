# The App kit's changelog

What changed in what an App page imports from the kit and the page-side SDK (`kit.api.md` beside this file), newest first. It is for the agent that fixes an App whose draft no longer builds after a platform release: it gets the entries added since the App last built, with the build's type errors.

Each entry:

- `## <what changed>`, the newest on top.
- `Surface: <hash>`: the hash of the `kit.api.md` it describes, as `vp run check:kit-changelog` names it.
- For each change, what an App using the old form changes to: before → after, in code.
- A `Behaviour:` line for each change the types don't show: a new default, a new look, a prop that now does something else.

A change of behaviour alone needs an entry too, with the hash of the entry below it.

## A mutation's form can show its result at once, and a page can make a new record's ID

Surface: d3da3384f87e4f3a

- Nothing to change: a mutation's `useForm` options take `optimisticUpdate`, typed by `MutationFormOptions` from `@grasp-os/sdk/react`, given the arguments the form sends. `useForm(api.tasks.add, { defaultValues, resetOnSuccess: true })` → `useForm(api.tasks.add, { defaultValues, resetOnSuccess: true, optimisticUpdate: (localStore, args) => localStore.setQuery(api.tasks.list, {}, [taskOf(args), ...open]) })`. An action's form takes none.
- Nothing to change: `newId(table)` from `@grasp-os/sdk/react` makes a new record's ID on the page, and `ctx.db.insert(table, fields, { id })` inserts under it, so a page shows and acts on the record before the mutation answers. `useForm`'s `defaultValues` may be a function, asked again each time the form starts over: `defaultValues: () => ({ id: newId("tasks"), title: "" })`.
- Behaviour: a form with an `optimisticUpdate` takes a submission as done once it is sent: its fields don't lock, `SubmitButton` shows no spinner, `resetOnSuccess` resets the fields at once, and the next submit is a new submission, sent after the one before. If the save fails, the change goes back, what was typed comes back (unless the person has typed something new since), and the form shows why: beside the fields while they hold what it sent, otherwise in `FormError`. `onSuccess` still runs once the save is confirmed. A form without one locks and waits as before.
- Behaviour: an insert under an ID a record holds already fails with `data.conflict`, and one not shaped as a record ID with `contract.invalid_write`.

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
