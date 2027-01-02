# Grasp

The product is Grasp. `grasp-os` and `@grasp-os/*` are code names; text clients read says Grasp, never its old names Grasp Work or Grasp OS. `vp run check:product-name` holds every file in `apps/`, `packages/` and `e2e/`, and the root `README.md`, to that, comments (wrapped ones too) and tests included; of a translation catalog it reads the messages, not the translator comments, which come from the source comments it reads already. Lint rule `grasp/no-old-product-name` says the same of strings in the editor.

A client is a company that runs Grasp; the admin's pages call it an organization. Each client is its own deployment in Grasp's Cloudflare account: the deployer places it in its stage's Workers for Platforms namespace and provisions its own core and connect Workers, D1 databases and R2 buckets (`apps/deployer/src/hosting/`). Staff choose its jurisdiction when they create it, Cloudflare's EU jurisdiction or none, and it is fixed once provisioned. An on-prem client's install sets itself up.

Clients customise Grasp through configuration and in-product content (Apps, workflows, skills), never through code in this repo. If content needs a platform code change, the platform is missing a capability: fix the platform.

## Repository

| Path | What it is |
| --- | --- |
| `apps/core` | Core Worker: sign-in, chats, the Brain, Apps, workflows, model gateway, audit log |
| `apps/connect` | Connect Worker: the connector layer, the only place OAuth tokens live |
| `apps/web` | The frontend: a React SPA, served as static files by core |
| `apps/docs` | SDK docs, for people and the agent; every deployment serves them at `/docs` |
| `apps/admin` | Grasp's admin (TanStack Start): the staff pages, chat and MCP that provision clients, roll out releases and manage every client, through the deployer |
| `apps/research` | Recorded research interviews with personal links and isolated storage. Its pages use the web app's own interview, by the `exports` of `apps/web/package.json` alone. Only the admin binds its staff entrypoint, which verifies the Access token again. |
| `apps/deployer` | The deployer: the deploy pipeline (release imports, provisioning, rollouts, alerts), a Worker with no address that only the admin reaches, through its binding |
| `apps/router` | Stateless router: `*.<domain>` to each client's core, plus the OAuth relay and inbound mail |
| `apps/gateway` | The gateway, holding no secret of a client's: how its core reaches its own connect inside the namespace, sends its mail (`Mail`, with each organization's quota, which the deployer sets through `MailControl`) and builds its packages (`Builder`, a container per build, with npm tarballs from the package store) |
| `apps/schemas` | The definition schemas (`app.v1.json`, `workflow.v1.json`, `soul.v1.json`, `package.v1.json`), served as static files at `<domain>/schemas/*`, the URLs their `$schema` names: an assets-only Worker with no code |
| `packages/sdk` | `@grasp-os/sdk`: the server, page, workflow and connector SDK, the only API App code sees |
| `packages/runtime` | `@grasp-os/runtime`: what the SDK re-exports, and the hosts, pages and checks only platform code imports |
| `packages/compiler` | `@grasp-os/compiler`: builds and checks App code and pages, in its own isolate |
| `packages/builder` | `@grasp-os/builder`: the package builder, which bundles an App's approved npm packages, one process per build, in a container on Cloudflare and as a process on-prem |
| `packages/sandbox` | `@grasp-os/sandbox`: the on-prem sandbox's supervisor, a Node program beside core that runs untrusted isolates in workerd processes of their own and kills the one whose call passes its bounds |
| `packages/workerflow` | `@grasp-os/workerflow`: durable workflow runs, one SQLite Durable Object per run, nothing of Grasp's domain |
| `packages/workflow-schema` | `@grasp-os/workflow-schema`: a workflow's JSON form, its schema, checks and translation to TypeScript |
| `packages/brain` | `@grasp-os/brain`: the Brain, the company's memory, a Durable Object store reached only through its contract |
| `packages/embed` | `@grasp-os/embed`: a Durable Object that runs an embedding model compiled to WebAssembly |
| `packages/chat` | `@grasp-os/chat`: Vercel's Chat SDK on workerd, its state in Durable Objects |
| `packages/ui` | `@grasp-os/ui`: Damsko, Grasp's design system, installed as source from its registry (StyleX); draws `apps/web` and `apps/admin` |
| `packages/souls` | `@grasp-os/souls`: how a Soul is drawn, its head and its whole figure, live on one WebGL2 context, by an engine copied as it is (`src/engine`); which one a stored look is |
| `packages/app-kit` | `@grasp-os/app-kit`: the component kit for App pages (the registry's default components, Tailwind v4) and its SDK-bound parts |
| `packages/connectors/*` | One folder per built-in SDK connector. Vendor MCP entries export `defineConnector` from `index.ts` and ship only a manifest. Packages with their own tools export their entry through `package.json`. |
| `packages/mail` | `@grasp-os/mail`: the one mail sender (what an organization's mail may be) and its transport, Cloudflare's Email Sending |
| `packages/shared` | `@grasp-os/shared`: types and Zod schemas |
| `e2e` | Playwright journeys (`*.e2e.ts`; the admin's in `e2e/admin`) |
| `scripts` | Repo tooling, run by Node directly (TypeScript, no build step): a folder per kind of work (`checks`, `deploy`, `dev`, `evals`, `release`, `seed`, `test-runs`, `workerd` and so on), with what they share and the few that fit none beside them |

Workspace packages export TypeScript source; there is no library build step. Each Worker keeps its Drizzle schemas and migrations in `src/db`; core has one folder per database (D1 and each Durable Object class's SQLite).

## Commands

Vite+ (`vp`) is the toolchain (docs in `node_modules/vite-plus/docs`). Run from the repo root:

- `vp install`: install dependencies and the git hooks.
- `vp check` (`--fix` to fix): format, lint (Ultracite, `@shadcn/lint`, the repo's `grasp/*` rules) and type-check.
- `vp test <files>`; `vp test --project <name>` runs one test project (see Testing).
- `vp run -r build`: build everything.
- `vp run e2e`, `vp run e2e:admin`: Playwright.
- `vp run smoke:workerd <dir>`: boot a built release's core on plain workerd (the on-prem profile), after `vp run release:build --out <dir>`.
- `vp run dev`: the frontend on localhost:5173 with core and connect behind it on localhost:8787. Any address at `acme.test` signs in; admin@acme.test is an admin. `vp -C apps/admin dev` runs the admin, with the deployer beside it.
- `vp run seed` fills a running dev stack with a demo company; `vp run seed:onboarding` fills a fresh one halfway through onboarding (staff sign in as staff@grasp.test); `vp run seed:brain` fills a fresh one with a full Brain (`/brain`) and the draft workflows that serve its goals. To start over, stop dev and delete `apps/core/.wrangler/state`. `vp run seed:admin` fills a running admin dev server's local state, the deployer's database beside it (`apps/admin/.cloudflare/state`).
- After changing a `wrangler.jsonc`: `vp run -r typegen`. After changing a schema: `vp run -r db:generate`. After changing frontend text: `vp run -r i18n:extract`.
- Repo checks CI runs, among others: `check:docs`, `check:product-name`, `check:migrations`, `check:ui`, `check:app-kit`, `check:runtime-boundary`, `check:secrets` (each `vp run <name>`).

CI fails when generated files (Worker types, route trees, migrations, catalogs) are not committed.

## Repo rules

- **Commits and PR titles** follow Conventional Commits (`feat(core): …`); the scope is the app or package. PRs are squash-merged, so the title is the commit on `main` and the release note. A `commit-msg` hook and CI enforce it.
- **No AI attribution** in commits or pull requests (`check:attribution`).
- **Never skip the git hooks** (`--no-verify`) and never loosen a lint rule to make code pass: fix the code.
- **Dependencies**: versions live in the `catalog` in `pnpm-workspace.yaml`, pinned exactly, referenced as `catalog:`. New versions wait 3 days (pnpm and Renovate). Only packages allowed under `allowBuilds` run install scripts.
- **No dev docs in the repo**: plans, ADRs and design notes live outside it. Markdown is allowed only where `scripts/checks/check-docs.ts` lists it: above all this file, skills and the SDK docs in `apps/docs/content/` (`check:docs`). SDK docs change in the pull request that changes what they describe; their code examples are type-checked. Put the why in code comments and PR descriptions.
- **Secrets**: never commit secrets, client names or client configuration; secretlint runs on every commit and in CI. Local secrets go in each app's `.dev.vars` (see its `.dev.vars.example`). Deploy secrets live in 1Password Environments; authenticate Wrangler through the 1Password shell plugin.
- **Hard cuts in code**: no backwards compatibility, legacy fallbacks, backfills, shims, feature flags, kill switches or dead code. Refuse an old stored format clearly (bump the format, "publish again"). Anything kept for a while names the release that removes it.
- **Stored data**: pre-launch, a change and its migration ship together as a hard cut. A deploy may fail requests in flight, and a release that changes a database cannot be rolled back or restored automatically: the way back is a fix that rolls forward. Once Grasp has clients, this is replaced by expand-then-contract again, with its check (removed in #2984: restore it from history then). A migration on `main` never changes, and one a branch adds must apply to rows already written and lose none it does not delete, update or drop itself (`vp run check:migrations`). A test of a migration alone goes once the migration is on `main`; what the schema holds is tested on today's schema.
- **A person in a column**: a new column that holds a member's ID is `user_id`, one that holds an entry of the onboarding's list of people is `roster_person_id`, and who made or last changed a row is `created_by` and `updated_by`. A role of its own keeps its name (`owner_id`, `approved_by`). An older name (`person_id`, or `person`, which is an entry of that list in the onboarding and a member elsewhere) changes only with a migration that rebuilds its table anyway.

## Architecture

### Boundaries

- In a client's deployment, every external call goes through connect and every model call through core's model gateway. Exceptions: sign-in, where core calls the identity provider's token and key endpoints, and the onboarding interview's live conversation (audio, typed text and the context the agent is told), which goes between the browser and Grasp's ElevenLabs agent.
- Agents and Apps start with access to nothing; every resource needs an explicit permission. The one exception is the Brain: every agent, App and workflow reads it by default, as the person it acts for in that person's own chat, otherwise only what everyone in the company may read.
- Anything that runs on its own is a workflow. The one exception is a person's routine (`apps/core/src/chat/routines.ts`), as it is only a question of theirs, asked at a set time in a new chat of their own and held to all a chat is held to. A chat may ask one of its person's own Souls for a part of its work (`apps/core/src/chat/ask-soul.ts`): in a chat of its own that they can open, never further than one step, and stopped with the chat that asked. Pages never run in the background or register hooks. Generated workflow code imports only `@grasp-os/sdk/workflow` (`check:runtime-boundary`).
- The admin and the deployer are two Workers that import nothing of each other's (`no-restricted-imports`): the admin reaches the deployer only through its service binding to the `Deployer` entrypoint, forwarding the staff member's Access token, which the deployer verifies again on every read and act (`apps/deployer/src/deployer.ts`). Only the admin binds it, and it has no address (`check:wrangler-configs`). What both need is in `packages/shared/src/deployer/`, which no other app imports: the interface, the codes and the words both show, and the few helpers both run (Secrets Store reads, failure codes, reading cores within a deadline, the client domain, a core's address). Each keeps its own database, schema and audit log. The staff Access check shared with Interview Lab lives in `packages/shared/src/access-token.ts`.
- Use only platform APIs that also run on workerd; platform services sit behind adapter interfaces so the on-prem profile can swap them.
- Jurisdiction is set when a resource is created: the deployer creates D1 and R2 in the client's jurisdiction; core and connect create Durable Objects in the EU unless `DURABLE_OBJECT_JURISDICTION` is `none` (`apps/core/src/platform/durable-objects.ts`).
- A Worker has 128 MB of memory. Measure memory on Cloudflare, not only locally: Cloudflare counts a WebAssembly memory at its full size. No containers without the owner's explicit approval.

### State

- **Each entity owns its state in its own Durable Object.** A chat keeps its transcript in its `ChatSession`, an App its draft in its own object (`AppPreview`), a workflow its draft in its draft object (`DraftWatch`), and each run its checkpoints in its run object. D1 holds only what is queried across entities: lists, roles, versions, grants. New entities follow this pattern.
- Content only one person may read (their chats, their personal documents) is stored only where that person alone can reach it, such as their own Workspace object.
- Store a fact once and change it only by an explicit act. Never derive state from build status, timing or another store's rows. Content never changes under a person because something in the background changed (except a person's Home brief, which refreshes from newly synced mail and calendar once they have set up Home).
- A check that guards a write is part of that write: compare-and-set in the same statement or transaction. Never read a set and write to its members in a later statement.
- An audited change writes its audit event in the same transaction, to its database's or object's outbox (`apps/core/src/audit/outbox.ts`, `audit/object-outbox.ts`); drains deliver it to the audit log at least once. One event per action, with who, what and counts, not one per affected item.
- References use stable IDs; a rename changes only a label.
- A failed operation leaves the person able to continue, with a plain message saying what to do next.

### Chat, agents, models and connectors

- The chat runs on the agent harness pi (`@earendil-works/pi-durable`, `apps/core/src/chat/harness.ts`). pi owns the transcript, compaction and resuming a cut-off turn; use its defaults and its own entries for context edits. Add no own caps beyond stopping a turn that stands still, never ends, or costs `unattendedMostUsd` unattended, and never rewrite its history.
- Every chat acts as the platform assistant (its permissions, approvals and audit). It answers as Stephen; a chat with a teammate (`ChatBinding.about`) answers as that teammate: core tells the model its name and role, and for its owner its playbook, read again for each request and kept nowhere in the chat (`apps/core/src/chat/teammate.ts`). Agents are records and settings; they do not take part in chats (`packages/shared/src/agents.ts`).
- A conversation in a chat app (Teams, Slack) is not a chat: no list, search or address in the web app shows it (`shownInGrasp` in `apps/core/src/chat/workspace.ts`).
- Chat titles and recall decisions use the turn's own model for Personal AI and the organization's small model otherwise (`smallInTurn` in `apps/core/src/models/models.ts`). Home and other background tasks use the organization's small model. For Grasp AI this is `graspAi.small` or, where Grasp has no key for it, the cheapest model of the main provider (`smallModelOf` in `apps/core/src/models/ai-model-choice.ts`).
- Connectors: every tool the catalogue serves and the admin allows works, with no hand-kept lists of tools. The only refusal is by name, for what Grasp never does (deleting, payments, sharing, permission changes, settings, forwarding, mail rules and webhooks: `isNeverTool` in `packages/runtime/src/connector/tool-rules.ts`).

### How we build

- Simplest design that is secure. No features, settings or toggles nobody asked for; validate input at the boundary only; a fixed choice is a constant in code.
- Make a change only when it is clearly better overall and makes nothing worse. When reworking code, drop what has little value and say so in the pull request.
- One system per job: use or extend the mechanism that exists before adding one. Prefer a proven package over own code. Use a library's defaults and documented surface, and change our design so it works as designed.
- Don't patch dependencies or work around them downstream. The exceptions say why in place: `patchedDependencies` in `pnpm-workspace.yaml`, the WebAssembly builds in `packages/compiler/oxc-wasm` and `packages/compiler/tsrs-wasm`, `packages/runtime/src/app/isolate/hardening.ts`, `packages/compiler/src/esbuild-node.ts`, and core's `test/module-loads.ts` and `test/reset-storage.ts`.
- Code that reads a standard format (Markdown, URLs, MIME, email headers) uses a conformant parser or follows the specification's grammar exactly.
- Allow and audit over blocking: block only where the risk is severe and obvious. No arbitrary caps on how much someone may store or list; paging covers size. Limits that protect the platform (request bodies, model tokens, uploads) stay.
- All React is compiled by the React Compiler and the build fails on what it can't compile. Don't write `useMemo`, `useCallback` or `memo`; fix the component. A kit component that uses a library the compiler lists as incompatible may opt out alone with `"use no memo"`, a comment and an entry in the compiler's `kitOptOuts`. App code never opts out.

## Design

Two design systems, one on each side of an App page's frame.

- **Damsko** (`packages/ui`) draws `apps/web` and `apps/admin`: its components, icons (`@grasp-os/ui/lib/icons`) and tokens, styled with StyleX. Neither app imports the kit, Lucide or Tailwind, nor writes class lists (`no-restricted-imports`, `grasp/no-class-strings`).
- **Don't hand-edit `packages/ui`.** It is Damsko's source at the pin in `packages/ui/damsko.json`, byte for byte (`vp run check:ui`); `vp run ui:update [commit|tag]` reinstalls every item at once. A change a feature needs before Damsko has it goes under `packages/ui/src`, listed in `packages/ui/local-changes.json` (`path`, `reason`, `since`), proposed to Damsko with `vp run ui:propose`, and dropped once Damsko has it. `check:ui` fails on an unlisted difference or a stale entry, and names one older than 14 days.
- Place a Damsko component through its `style` prop with StyleX layout styles from `stylex.create` in the page's file or the feature's styles module, never a wrapper element. Inline style objects are refused (`grasp/no-inline-styles`, `scripts/lint/layout-style.ts`). A need no component covers is a component in the feature that owns it. Damsko knows nothing of Grasp: its own words come from `apps/web/src/frame/ui-words.tsx`.
- **The kit** (`packages/app-kit`) is for App pages and is not Grasp's look: every component the registry installs for its default style, and its theme, byte for byte but for the changes `packages/app-kit/local-changes.json` lists (`vp run check:app-kit`; update with `vp run app-kit:update`). A change needs a reason the page frame (core's `pageFramePolicy`) or the React Compiler gives. Add no token, variant or component of Grasp's own; its own parts are the SDK-bound data table, form and Markdown.
- **What App pages can import from the kit and the page-side SDK** (the kit's modules, `@grasp-os/sdk/app`, `@grasp-os/sdk/app/react`, and the libraries a page can name, at their major version, or minor below 1.0.0) is listed in `packages/app-kit/kit.api.md`, which the compiler's build writes (`node packages/compiler/build.ts`). When you change it, commit the report and add an entry on top of `packages/app-kit/CHANGELOG.md` saying what an App must change, before → after. A change of behaviour the types don't show needs an entry too. CI fails a stale report, and a report whose hash the newest entry doesn't name (`vp run check:kit-changelog`).
- Components own their look: a page picks a variant and size and places it with layout classes. The compiler's design checks (`packages/compiler/src/classes.ts`) refuse a class of look or an inline style on a kit component; a page's own elements and components take any Tailwind class and style, and its packages' stylesheets' classes. In the repo's own code `@shadcn/lint` refuses restyling, arbitrary values and raw colours.
- **Motion**: every answer of the interface is over within 300 ms, on Damsko's `duration` tokens (`grasp/no-slow-motion`). Under reduced motion nothing slides, grows or glides.

## Writing in the product

- Card and list descriptions (skills, Apps, workflows, agents) are one short sentence of 5–7 words summarizing what the item does—never multi-clause essays or trigger instructions that truncate in a list row.
- Plain words first. Say what happened and what to do next; never lead with a raw error code.
- Alerts never name "the admin" as the actor.
- The frontend speaks English, German, Dutch, Spanish and French through Lingui. Every new message needs all four translations in the same pull request; `apps/web/src/locales/locales.test.ts` fails on a missing message or a dropped placeholder.
- Dutch and Spanish use the informal form ("je", "tú") in a businesslike tone. A few older strings still use "u" or "usted": fix them when you touch them.
- German says "Sie" and French "vous". In the interviews, and in words the app offers a person to say to Grasp, German says "du".
- JSX text in `<Trans>`; attributes and strings with `t` from `useLingui()`; outside components `msg`, read with `i18n._()` when rendering, never at module load.
- Whole sentences only, never glued fragments. Counts go through `plural`; lists through `formatList` (`apps/web/src/format.ts`). Name placeholders after what they hold (`{date}`, not `{0}`).
- Not translated: product and company names, people's names, what someone typed, core's own error messages, and text whose exact words are recorded.
- What a person reads for a core error code is the page's, keyed by the code in `apps/web/src/errors/error-words.ts` (read through its `failureText` or `codeText`); core's English stays for the API and the agent, and shows only for a code with no words there.
- The admin (`apps/admin`, Grasp's staff, English only) has no Lingui: for a code of a family in `packages/shared` it shows that family's English (`family.create(code).message`), never a copy of its own; the admin's own codes keep their words beside the action that answers them.
- `packages/shared/src/deployer/` is the contract between the admin and the deployer: the interface of the deployer's `Deployer` entrypoint, the codes both sides record, and the words both show for them (an alert and a screen say the same), so those words live there rather than beside one side's action.
- `@grasp-os/app-kit` stays free of Lingui: its data table and form fields take `text` to say things otherwise.

## Testing

Test what the code does, at real boundaries, never how it does it.

- **Integration tests in workerd are the default.** Go in through public interfaces: a Worker request, an RPC call, a Durable Object, a workflow run. Mock only outside systems (model providers, Microsoft Graph, a connector's MCP server), never our own modules.
- **Playwright for critical user journeys only**, with a trace as the artifact. **Unit tests only for pure logic**, in Node: in a package whose tests run in workerd (all but connect, for now), a file that needs nothing of workerd is named `*.node.test.ts` and runs in the root's `scripts` project; a new such package is added to that project's include in the root `vite.config.ts`. One whose subject is how the runtime behaves (streams, `fetch` and `Response`, cancellation) stays in workerd.
- **Security-critical code starts from its threat model**: write the ways it can fail, attacks included, first.
- **Durability is tested by breaking things**: kill a run mid-step, restart, replay, retry with the same idempotency key. Concurrency and recovery claims need a deterministic race or integration test through the real path.
- **Tests are deterministic.** A test settles what it starts. No wall-clock assertions (pass a clock in) and no `Math.random`. A test that reaches a real network fails: core's chat scenario tests (`chat-scenarios-*.test.ts`) run behind `apps/core/test/network-guard.ts` and a scripted model (`test/model-provider.ts`), and connect's tests in workerd, but for the live ones, behind `apps/connect/test/network-guard.ts`.
- **A retry is never the fix.** CI retries a failed test once (most Playwright projects twice) and `scripts/test-runs/flaky-reporter.ts` names it: fix the flake.
- No tautological, change-detector or absence tests. A bug fix extends the behaviour test that should have caught it; never a test named after a bug.
- Keep suites flat, use async/await, never commit `.only` or `.skip`.
- The builds (the release and its checks, the admin and the deployer with the platform's dry-run deploy, the package builder's image), the full suite and the end-to-end tests run in the merge queue (and by hand and nightly), on the tree that lands, never on a pull request's head; WebKit's end-to-end tests need a Mac, so they run only by hand and nightly. Before calling work done, run `vp check` on the files you changed and the tests that cover the change: the files you added or edited and those that exercise the code you touched (`vp test --project <name> --maxWorkers=2 <file>…`), not whole projects. CI's `static` job checks the types of the whole repository, so it also covers the callers you didn't touch. Core's four projects are more than five hours of test time on their own, and the queue runs them on the tree that lands. Projects are listed in `test.projects` in `vite.config.ts`, each named after its package (`@grasp-os/core`) or its config (`@grasp-os/core:pages`, `admin`, `deployer`, `scripts`). A change under `apps/core`, `packages/shared` or `packages/runtime` can reach `@grasp-os/core`, `@grasp-os/core:pages`, `@grasp-os/core:stephen` and `@grasp-os/core:on-prem`: look for the files that cover it in all four. A package's `*.node.test.ts` files run with `vp test --project scripts <package dir>`. A change under `apps/admin` or `apps/deployer` also needs that app's real build (`vp build --mode staging` in it, as CI's `admin-build` job does: the admin's refuses a Worker-only module without its server-only marker); the admin's tests run the deployer beside the admin, so a change under `apps/deployer` reaches both `deployer` and `admin`. Run Playwright locally when `apps/web`, `apps/admin` or `e2e/` changed.

## Branches, review and release

Trunk-based: `main` is the only long-lived branch.

1. Branch from `main` as `<type>/<kebab-description>` (`feat/audit-export`), with the commit types. A pre-push hook and CI check the name.
2. Open a **draft** pull request into `main`. CI runs the fast checks: format, lint, types and generated files (`static`, `generated`, `wasm`); nothing is built.
3. Have the diff reviewed by a reviewer that didn't write it (a fresh agent with no context from the author is fine) for correctness, simplicity and security. Fix and review again until a round finds nothing of medium severity or worse.
4. The `Review tier` workflow labels it `Complexity: Low`, `Medium` or `High`, and `Security` by paths and size; it never lowers a label. Add `Security` yourself when it changes who can see or do what (permissions, audiences, staff access, sign-in, tokens, the sandbox, secrets, the audit log, egress, CI), and `Complexity: High` for a schema change with data risk, a cross-app or SDK contract, workflow durability or a risk of data loss. Never remove or lower one.
5. `Security` and `Complexity: High` pull requests keep the review loop of step 3: a reviewer that didn't write it, fix and review again until a round finds nothing of medium severity or worse. A `Security` pull request also needs a security review that starts from its threat model; one for a Linear issue labelled Security waits for a person's review.
6. CODEOWNERS are requested as reviewers; no approval is required. Resolve every review thread: an open one keeps the pull request out of the queue.
7. Add it to the merge queue with `gh pr merge --squash --auto --match-head-commit <sha>`. The queue runs the builds, the full suite and the end-to-end tests on top of the latest `main` and squash-merges.

Nobody pushes to `main`. Organization admins can bypass the ruleset in an emergency; GitHub records it. The rules live in `.github/rulesets/` and the deployment environments (who approves production, which branches reach each environment's secrets) in `.github/environments/`; apply changes with `vp run github:setup`. CI's nightly run fails when GitHub's environments or rulesets differ from those files (except in who may bypass a ruleset, which GitHub shows only an admin's `node scripts/github-setup.ts --check`). A CI job that holds secrets or an OIDC token runs no dependency's build: it sets up with `secrets: true` (`.github/actions/setup`) and takes what it deploys from a job without secrets, as an artifact it treats as untrusted (`scripts/deploy/platform-artifact.ts`): only the build's code and static files, never a config or a script. The one exception is Stephen's eval against a real model, which runs core's tests: its own environment (`stephen-eval`) holds only that model's key and the eval's settings.

Conflicts: rebase on `main`. For generated files take either side and regenerate (`vp install`, `vp run -r typegen`, `vp run -r build`). For migrations keep `main`'s, delete your branch's and run `vp run -r db:generate` again.

Keeping pull requests moving:

- **Don't stack pull requests that add migrations.** Each one is based on `main` and merges before the next one that touches the same database is written. A stack of them renumbers and rebases after every merge.
- **Review before the queue.** While a pull request is a draft, run only the tests of what you changed. Have it reviewed (step 3) and fix what the review finds before adding it to the queue: the builds and the full suite run there, and nowhere before it.
- **Group cleanups by area.** Removals that touch the same tables or the same module go in one pull request, not one each: every pull request pays for a review and a run of the merge queue.

**Release flow.** Every merge to `main` is a release, built once. CI publishes it to staging only when that build equals what the merge queue tested for the same commit (`release-as-tested`) and staging's router, gateway, schemas, deployer and admin deployed first, in that order (`deploy-platform`); a merge outside the queue publishes nothing. The staging deployer puts it on Edge and rolls it out to staging's clients. The manual Promote release workflow copies a release staging ran to production, with a second person's approval; production's deployer puts it on Edge. A deployer imports a release only with GitHub's proof that CI published that very manifest from main and, in production, that an approved Promote release run did (`apps/deployer/src/releases/proof.ts`): a write to a releases bucket alone ships nothing. Staff promote releases Edge → Beta → Stable in each admin. A change to Stable is confirmed in a dialog that shows its cautions, then made, audited and alerted in one batch. A client that has a maintenance window takes deploys only inside it; staff can deploy outside it for an urgent release. Production's router, gateway, schemas, deployer and admin deploy only through the manual Deploy platform workflow, with a second person's approval. CI deploys no client: the deployers roll releases out.

## Working from Linear

Work is planned in Linear (team GRA), not in this repo.

- Pick up only issues in **Todo**; parent issues are containers.
- Move the issue to **In Progress** when you start and to **In Review** with the pull request linked; branch names and PR titles don't carry the issue ID.
- Record a decision or a change of scope as a comment on the issue. File a follow-up as an issue linked to the one it extends before starting it.
- When your issue is **Done**, move any issue it blocked to **Todo** once all of its blockers are done.
- If an issue's scope conflicts with this file or the code, raise it in the issue.

<!-- ultracite:start — generated by `ultracite init --agents universal` (Ultracite 7.12.0), condensed: the lint enforces most of it -->

## Code standards (Ultracite)

Ultracite's presets for Oxlint and Oxfmt load through Vite+ in `vite.config.ts`; `vp check --fix` fixes most issues. Full reference: `node_modules/ultracite/skills/ultracite/references/code-standards.md`. Beyond what the linter catches, attend to business logic, naming, data flow and API design, edge cases and error states, accessibility, and comments on complex logic.

<!-- ultracite:end -->
