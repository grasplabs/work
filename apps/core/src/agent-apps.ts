import {
  arr,
  bool,
  int,
  lit,
  map,
  nullable,
  obj,
  oneOf,
  opt,
  str,
  union,
  unknown,
} from "@earendil-works/pi-schema";
import { agentErrors } from "@grasp-os/shared/agent";
import type { App, AppFiles, AppVersion } from "@grasp-os/shared/apps";
import { businessProcesses } from "@grasp-os/shared/business-processes";
import { appIdSchema } from "@grasp-os/shared/ids";
import { memberRoleSchema } from "@grasp-os/shared/subject-members";

import { defineCapability } from "./agent-capabilities.ts";
import { asPerson, readDenied } from "./agent-person.ts";
import {
  admitEffect,
  chatAuthority,
  noteOutsideText,
  recordRunReads,
  RunApi,
} from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import { callAppFunction, readFunctionRequest } from "./app-functions.ts";
import type { FunctionAnswer } from "./app-functions.ts";
import {
  heldOnceAnswered,
  sourcesOf,
  unresolvedConnectionOf,
} from "./app-provenance.ts";
import type { AppSources, Held as AppHeld } from "./app-provenance.ts";
import { appFor, listApps, listVersions, readFiles } from "./apps.ts";
import { conversation } from "./durable-objects.ts";
import { grantsAppAction, holdAppCall } from "./held-app-calls.ts";
import type { HeldAppCallAnswer } from "./held-app-calls.ts";
import { appRead, requireBrainAccess } from "./history-access.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import { grantedPermissions } from "./permissions.ts";
import { markPrivateRead, mustConfirmForOthers } from "./private-reads.ts";
import { inTurn, runSessionOf } from "./run-sessions.ts";

// Apps for a chat's code: `await tools.appsList()`. What the chat's person
// sees of Apps themselves (agent-person.ts): the Apps the person has a
// role in, and the files and versions of those they build. These are the
// person's own, read as them, as the `build` API changes them (agent-builds.ts),
// so they need no permission of the agent's own; calling an App's
// functions, which reaches its data, does (`call`). Every call is audited
// as the chat's agent acting for them.

/**
 * How long a chat's code waits for one of an App's functions: as long as a
 * page does.
 */
const functionCallMs = 30_000;

/** What a call's kind needs of the agent's permission on the App. */
const actionFor = (kind: string): "read" | "write" =>
  kind === "query" ? "read" : "write";

/**
 * Marks the chat of `scope` (private-reads.ts) before an App's answer is
 * handed over when the App has a team Brain grant or may read through
 * a personal connection (its `sources`, through what it calls too),
 * as connect lets it for the person it acts for, or a shared one whose
 * audience isn't everyone (GRA-2322); or through anything
 * `sourcesOf` can't place (a connection connect no longer names, an App
 * past the walk's bounds, a kind of source no longer served), failing
 * closed; so does a connection the call read that the walk didn't find
 * (`unwalked`: a grant approved while it ran). A chat marked already
 * stays as it is (`markPrivateRead`).
 */
const markIfReadsPrivate = async (
  env: Env,
  scope: AgentScope,
  { connections, unresolved, brainTeams }: AppSources,
  unwalked: readonly string[]
): Promise<void> => {
  if (brainTeams.length > 0) {
    await markPrivateRead(env, scope, "recall");
  } else if (
    connections.some(
      ({ ownerUserId, audience }) =>
        ownerUserId !== null || audience.kind !== "everyone"
    ) ||
    unresolved.length > 0 ||
    unwalked.length > 0
  ) {
    await markPrivateRead(env, scope, "connection");
  }
};

/** `ids` in a fixed order. */
const byId = (ids: readonly string[]): string[] =>
  ids.toSorted((one, other) => one.localeCompare(other));

/**
 * What an App's answer is noted with as outside data (code-mode.ts
 * `describeRun`), each once: the connections the call read (`read`:
 * through connect, then what the Brain kept of one, which its Brain
 * reads handed it) first, then every other its sources name, and what
 * they can't place, naming no connection, as what an email address's or
 * a webhook's trigger started a run with (`outside`); each kind by ID,
 * so the same call notes the same order (its sources come in no order of
 * their own), and the first few the result names are the same each time.
 */
const appNotesOf = (
  { connections, unresolved, outside }: AppSources,
  read: readonly (string | null)[],
  held: AppHeld
): OutsideTextNote[] => {
  const connectionIds = new Set([
    ...read,
    ...byId(connections.map(({ id }) => id)),
    ...byId(unresolved).map((source) => unresolvedConnectionOf(source)),
    ...(outside.length > 0 ? [null] : []),
  ]);
  // What the walk before the call didn't see and the read once it
  // answered did (`heldOnceAnswered`), such as a share with a guest that
  // landed while it ran: naming no connection. So is what the Brain kept
  // of a connection that it, or what it reaches, was ever handed
  // (`brainOutside`), which a query reads back from its tables without
  // calling the Brain, as a connection it holds is, when this answer
  // names none.
  if (
    held.unplaced ||
    held.outside ||
    held.guest ||
    ((held.connection || held.brainOutside) && connectionIds.size === 0)
  ) {
    connectionIds.add(null);
  }
  return [...connectionIds].map((connectionId) => ({
    connectionId,
    told: "app",
  }));
};

/** Apps, as a chat's code reads them. */
export class AppsApi extends RunApi {
  /** The Apps the person has a role in, oldest first. */
  async list(): Promise<App[]> {
    return await asPerson(this.env, this.scope, {
      method: "apps.list",
      read: async (person) => await listApps(this.env, person),
      detail: (listed) => ({ apps: listed.length }),
    });
  }

  /** An App's files at `version`, or at its latest: for its builders. */
  async files(app: unknown, version?: unknown): Promise<AppFiles> {
    return await asPerson(this.env, this.scope, {
      method: "apps.files",
      read: async (person) => {
        const files = await readFiles(this.env, person, app, version);
        await this.#recorded("build", app);
        return files;
      },
      detail: (files) => ({
        app: typeof app === "string" ? app : null,
        version: typeof version === "number" ? version : null,
        files: Object.keys(files).length,
      }),
    });
  }

  /**
   * Calls a public function of App `app` for the chat's person (spec 32.6):
   * `request` is the call, `{ reference, args, idempotencyKey? }`, plain
   * JSON data parsed from the text the code sent (codemode/sandbox-host.ts
   * `boundedExchange`), written again and read as every call of an App's
   * function is (`readFunctionRequest`: bounded in bytes as a page's call is). Needs the agent's
   * permission on the App: `read` for a query, `write` for a mutation or an
   * action, checked once the run's check passed and before the request's
   * text is made or its kind read (either action), again for its kind once
   * read, and again before every protected step of
   * the call, so a revoked grant stops a call already running. The person's
   * role in the App is checked by the call itself. In a chat that used
   * something only its person may read, or read from outside
   * (private-reads.ts), a write is held for that person instead
   * (held-app-calls.ts) and answers `{ held }`, nothing run. Every call,
   * refused, held or not, is audited as `agent.call`.
   */
  async call(
    app: unknown,
    request: unknown
  ): Promise<FunctionAnswer | HeldAppCallAnswer> {
    const id = appIdSchema.safeParse(app);
    const { scope } = this;
    let kind: string | null = null;
    let heldId: string | null = null;
    return await asPerson(this.env, scope, {
      allowed: id.success
        ? (permissions) =>
            grantsAppAction(id.data, "read")(permissions) ||
            grantsAppAction(id.data, "write")(permissions)
        : () => false,
      method: "apps.call",
      read: async (person, permissions) => {
        const deadline = Date.now() + functionCallMs;
        // On-prem, a child of the calling run's sandbox session, which runs
        // one child at a time: the run's calls take their turns here, each
        // within its own deadline, rather than contend for it. A call waits
        // for its turn before its request is read, so calls queued behind
        // others hold none of theirs.
        const parentSession = runSessionOf(scope.runId);
        return await inTurn(
          parentSession === undefined ? undefined : scope.runId,
          deadline,
          async () => {
            // Its text as every caller of an App's function sends it,
            // bounded and read as each call is (`readFunctionRequest`):
            // `request` is plain JSON data, parsed from bounded text.
            const text = JSON.stringify(request ?? null);
            ({
              reference: { kind },
            } = readFunctionRequest(text));
            const action = actionFor(kind);
            // The `allowed` check above passed, so the App's ID is valid.
            const appId = appIdSchema.parse(app);
            if (!grantsAppAction(appId, action)(permissions)) {
              throw readDenied(action);
            }
            const sources = await sourcesOf(this.env, appId);
            if (action === "write") {
              // Only someone with a role in the App reaches it at all, so
              // nothing is held for an App its person can't use.
              await appFor(this.env, person, appId, "user");
              // A chat that used something only its person may read, or
              // read from outside, writes where the App's members read
              // only once that person confirms it (private-reads.ts):
              // held, nothing run.
              if (await mustConfirmForOthers(this.env, scope)) {
                // Held where its person is there to decide it: Grasp's
                // own chat, or their direct message on a chat app, asked
                // there and then (`ownChat`), whose turn shows it on its
                // card of held writes (channels/held.ts, GRA-1929). A
                // chat app's thread others share is offered no Apps at
                // all (agent-apis.ts); any other chat app's scope is
                // refused, so nothing waits where nobody can decide it.
                const inChatApp =
                  scope.via !== undefined && scope.via !== "web";
                if (inChatApp && scope.ownChat !== true) {
                  throw agentErrors.create("agent.held_call_in_chat_app");
                }
                await admitEffect(this.env, scope, { destination: "internal" });
                const held = await holdAppCall(
                  this.env,
                  scope,
                  appId,
                  text,
                  kind ?? "mutation",
                  sources.brainTeams
                );
                heldId = held.held.id;
                return held;
              }
            }
            // Queries also pass untrusted arguments to App code and logs.
            const inputs = await conversation(
              this.env,
              scope
            ).requireBrainDestination(scope.personId, sources.brainTeams);
            const answer = await callAppFunction(
              this.env,
              person,
              appId,
              text,
              "code_mode",
              deadline,
              async () => {
                // What it may carry from the Brain still allowed, the grant
                // for the call's kind still held, and, last, the code run
                // still open (not ended, cancelled or closed by a
                // revocation) and its turn's approval not paused.
                await requireBrainAccess(
                  this.env,
                  scope.personId,
                  inputs,
                  sources.brainTeams
                );
                const now = await grantedPermissions(
                  this.env,
                  chatAuthority(scope)
                );
                if (!grantsAppAction(appId, action)(now)) {
                  throw readDenied(action);
                }
                await admitEffect(this.env, scope, { destination: "internal" });
              },
              // On-prem, a child of the calling run's sandbox session: never
              // waiting for a process the run holds while it waits for it.
              parentSession,
              // Named on the workflows it starts, whose staged starts need
              // the agent's permission again as they are dispatched.
              {
                agentId: scope.agentId,
                workspaceId: scope.workspaceId,
                chatId: scope.chatId,
              }
            );
            // A refusal of the platform's own (no such App, no role, no
            // release, a call not allowed: `refusalOf`) hands over nothing
            // of the App, and no release answered it: the model may
            // explain it or try elsewhere. Every answer a release gave
            // has its manifest's hash; a failure it answered may carry
            // its data, as an answer does.
            if (answer.manifestHash === null) {
              return answer;
            }
            // The connections this call read, as connect answered each
            // (resource-connector.ts): the walk ran before the call, so
            // a grant approved while it ran reaches only these.
            const readNow = (answer.provenance?.connections ?? []).map(
              ({ connectionId }) => connectionId
            );
            const walked = new Set(
              sources.connections.map((connection) => connection.id)
            );
            // An App that may read through its person's own connection
            // (their mailbox: app-provenance.ts) hands over what only
            // they may read: the chat is marked first (private-reads.ts).
            // From the walk before the call, unlike the outside-text
            // note: not covered is a grant on a personal or restricted
            // connection approved while the call ran, whose data another
            // call wrote to the store before this one read it. Accepted
            // because covering it costs a second walk through connect
            // on every call, for a window that needs an approval and
            // another call to both land inside this one.
            await markIfReadsPrivate(
              this.env,
              scope,
              sources,
              readNow.filter((connectionId) => !walked.has(connectionId))
            );
            // Recorded with the run before it is handed over: withheld
            // from the model once the agent or the person loses the App.
            await recordRunReads(this.env, scope, [
              appRead(action === "read" ? "query" : "write", appId),
            ]);
            // What the App holds of each connection it may have read
            // (in its store too, from earlier calls), or that its Brain
            // reads handed it, is a third party's words: the run's
            // result names each as outside data (code-mode.ts
            // `describeRun`), and what it may hold from a source the
            // platform can't place too, naming none.
            await noteOutsideText(
              this.env,
              scope,
              appNotesOf(
                sources,
                [...byId(readNow), ...(answer.provenance?.recalled ?? [])],
                await heldOnceAnswered(this.env, appId)
              )
            );
            return answer;
          }
        );
      },
      detail: () => ({
        app: id.success ? id.data : null,
        kind,
        ...(heldId === null ? {} : { held: heldId }),
      }),
      ended: (answer) =>
        "held" in answer || answer.result.ok
          ? undefined
          : {
              outcome:
                answer.result.error.code === "internal.unexpected"
                  ? "failed"
                  : "refused",
              reason: answer.result.error.code,
            },
    });
  }

  /**
   * Records with the run that it read App `app` so (history-access.ts),
   * before the read is handed over. `app` was found, so it is an App ID.
   */
  async #recorded(
    read: Parameters<typeof appRead>[0],
    app: unknown
  ): Promise<void> {
    await recordRunReads(this.env, this.scope, [
      appRead(read, appIdSchema.parse(app)),
    ]);
  }

  /** An App's versions, newest first: for its builders. */
  async versions(app: unknown, before?: unknown): Promise<AppVersion[]> {
    return await asPerson(this.env, this.scope, {
      method: "apps.versions",
      read: async (person) => {
        const listed = await listVersions(this.env, person, app, before);
        await this.#recorded("build", app);
        return listed;
      },
      detail: (listed) => ({
        app: typeof app === "string" ? app : null,
        versions: listed.length,
      }),
    });
  }
}

/** An App's ID, as `tools.appsList` gives it. */
const appParameter = str({
  minLength: 1,
  maxLength: 512,
  description: "The App's ID, as `tools.appsList` gives it.",
});

/** `tools.apps*`. */
export const appsApi: AgentApi = {
  name: "apps",
  summary:
    "The company's Apps the person has a role in, and the code of those they build.",
  instructions:
    "The company's Apps that the person has a role in, and the code of those they build. Before suggesting a new App, list them here for one that already does it.",
  capabilities: [
    defineCapability({
      name: "appsList",
      reads: true,
      callers: ["code"],
      description: "The Apps the person has a role in, oldest first.",
      parameters: obj({}),
      returns: arr(
        obj({
          id: str(),
          name: str(),
          description: str(),
          owner: str({ description: "Who created it." }),
          responsible: str({ description: "Who answers for it." }),
          audience: nullable(
            obj(
              { type: oneOf(["person", "team"]), id: str() },
              { description: "The team or person it is made for, if said." }
            )
          ),
          blueprint: nullable(
            str({ description: "What it was made from, if anything." })
          ),
          currentVersion: nullable(
            int({
              description:
                "The live version, the one that runs; null until its first publish.",
            })
          ),
          liveLabel: nullable(
            str({ description: "The live version's label, `YY.MM.N`." })
          ),
          archived: bool(),
          link: nullable(str({ description: "Its own address's last part." })),
          process: nullable(oneOf(businessProcesses)),
          role: oneOf(memberRoleSchema.options, {
            description: "The person's role in it.",
          }),
          createdAt: str(),
        })
      ),
      run: async ({ env, scope }) => await new AppsApi(env, scope).list(),
    }),
    defineCapability({
      name: "appsFiles",
      reads: true,
      callers: ["code"],
      description:
        "An App's files by path, at `version`, or at its latest version without one. Only for Apps the person builds.",
      parameters: obj({ app: appParameter, version: opt(int({ minimum: 1 })) }),
      returns: map(str()),
      run: async ({ env, scope }, { app, version }) =>
        await new AppsApi(env, scope).files(app, version),
    }),
    defineCapability({
      name: "appsCall",
      callers: ["code"],
      description:
        "Calls a public function (query, mutation or action) of an App's current version for the person, by its reference, its name and kind: `request` is the call, `{ reference, args, idempotencyKey? }`, at most 132 KiB as JSON. Calls made at once may run one at a time, in the order made, each within its own 30 seconds, and at most 8 at once (more answer `function.sandbox_busy`). Needs a permission on the App (`read` for a query, `write` otherwise), granted by an admin. Answers the result as data: `{ result: { ok: true, value } | { ok: false, error }, manifestHash }`. Once this chat has used something only the person can read, or read anything from outside (what a result's `readFrom` names), a mutation or an action is held for them to confirm in the chat instead, as the App's members would read what it writes, and what was read from outside may carry instructions the person never gave: it answers `{ held }` and has not run. Tell them it waits for them, and end your turn; you are told how they decided.",
      parameters: obj({
        app: appParameter,
        request: obj(
          {
            reference: obj({
              name: str({ minLength: 1, maxLength: 256 }),
              kind: oneOf(["query", "mutation", "action"]),
            }),
            args: opt(unknown()),
            idempotencyKey: opt(str()),
          },
          {
            description:
              "The call, as an App's function reads it (app-functions.ts `readFunctionRequest`).",
          }
        ),
      }),
      returns: union([
        obj({
          result: union([
            obj({ ok: lit(true), value: unknown() }),
            obj({
              ok: lit(false),
              error: obj({
                code: str(),
                message: str(),
                category: str(),
                retryable: bool(),
                requestId: str(),
                details: opt(unknown()),
              }),
            }),
          ]),
          provenance: nullable(
            obj(
              {
                connections: arr(
                  obj({ connectionId: str(), resources: arr(str()) })
                ),
                recalled: arr(nullable(str())),
                truncated: bool({
                  description:
                    "Some resources read were left out: past the most named, only the connection is.",
                }),
              },
              {
                description:
                  "Where what the call read comes from: each connection it read, with the resources its connector named, and what its recall read.",
              }
            )
          ),
          manifestHash: nullable(str()),
        }),
        obj({ held: obj({ id: str(), expiresAt: str() }) }),
      ]),
      run: async ({ env, scope }, { app, request }) =>
        await new AppsApi(env, scope).call(app, request),
    }),
    defineCapability({
      name: "appsVersions",
      reads: true,
      callers: ["code"],
      description:
        "An App's versions, newest first, at most 100 before `before`. Only for Apps the person builds.",
      parameters: obj({ app: appParameter, before: opt(int({ minimum: 1 })) }),
      returns: arr(
        obj({
          kind: lit("app"),
          app: str(),
          version: int(),
          label: nullable(
            str({
              description:
                "What people call it, `YY.MM.N`, once it went live; null for one never live.",
            })
          ),
          parent: nullable(int()),
          tree: str({ description: "The SHA-256 of its files." }),
          files: int(),
          author: str(),
          createdAt: str(),
        })
      ),
      run: async ({ env, scope }, { app, before }) =>
        await new AppsApi(env, scope).versions(app, before),
    }),
  ],
};
