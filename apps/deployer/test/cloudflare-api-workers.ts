/**
 * The fake Cloudflare API's Worker routes (test/cloudflare-api.ts):
 * scripts, versions, deployments, assets, secrets, schedules, Workflows and
 * D1 queries.
 */
import { env } from "cloudflare:workers";
import { z } from "zod";

import { envelope, notFound, refusal, text } from "./cloudflare-api-kit.ts";
import type {
  AccountState,
  ApiCall,
  DeploymentState,
  Json,
  Route,
  ScriptState,
  UploadState,
  VersionState,
} from "./cloudflare-api-kit.ts";
import { sqlStatements } from "./sql-statements.ts";

/**
 * The upload's `code_update_strategy` as the API takes it: `immediate`
 * alone (the API refuses a `max_delay` with it), or `deferred` with an
 * optional `max_delay` of 0 to 86,400 seconds; or none, for the default.
 */
const codeUpdateStrategySchema = z
  .union([
    z.strictObject({ mode: z.literal("immediate") }),
    z.strictObject({
      mode: z.literal("deferred"),
      max_delay: z.number().min(0).max(86_400).multipleOf(0.001).optional(),
    }),
  ])
  .optional();

/** Why an upload is refused, or what it uploaded. */
const readUpload = async (
  account: AccountState,
  form: unknown
): Promise<UploadState | Response> => {
  if (!(form instanceof FormData)) {
    return refusal(400, 10_000, "Expected multipart form data");
  }
  const metadataPart = form.get("metadata");
  if (!(metadataPart instanceof Blob)) {
    return refusal(400, 10_000, "Missing metadata part");
  }
  const metadata = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await metadataPart.text()));
  const modules = await Promise.all(
    [...form.entries()]
      .filter(([name]) => name !== "metadata")
      .map(async ([name, part]) => ({
        name,
        type: part instanceof Blob ? part.type : "",
        content: part instanceof Blob ? await part.text() : part,
      }))
  );
  if (!modules.some(({ name }) => name === metadata.main_module)) {
    return refusal(400, 10_021, "No such module: the main module");
  }
  if (
    !codeUpdateStrategySchema.safeParse(metadata.code_update_strategy).success
  ) {
    return refusal(400, 10_000, "Invalid code_update_strategy");
  }
  const assets = z
    .object({ jwt: z.string().optional() })
    .optional()
    .parse(metadata.assets);
  if (assets?.jwt !== undefined && account.spent.has(assets.jwt)) {
    return refusal(400, 100_312, "Assets completion token already used");
  }
  if (assets?.jwt !== undefined && !account.completions.has(assets.jwt)) {
    return refusal(400, 10_000, "Invalid assets completion token");
  }
  return { metadata, modules };
};

/**
 * Marks `script` changed now, as the API's `modified_on` moves: later
 * than its last change, however close the two.
 */
const touch = (script: ScriptState): void => {
  const last =
    script.modifiedOn === undefined ? 0 : Date.parse(script.modifiedOn);
  script.modifiedOn = new Date(Math.max(Date.now(), last + 1)).toISOString();
};

const bindingsSchema = z
  .array(z.object({ type: z.string(), name: z.string() }).loose())
  .default([]);

/** The secrets an upload's bindings set. */
const secretsOf = ({ metadata }: UploadState) => {
  const secrets = new Map<string, string>();
  for (const binding of bindingsSchema.parse(metadata.bindings)) {
    if (binding.type === "secret_text") {
      secrets.set(
        binding.name,
        typeof binding.text === "string" ? binding.text : ""
      );
    }
  }
  return secrets;
};

const newVersion = (
  script: ScriptState,
  upload: UploadState,
  secrets: Map<string, string>
): VersionState => {
  const version = {
    ...upload,
    id: crypto.randomUUID(),
    number: script.versions.length + 1,
    secrets,
  };
  script.versions.push(version);
  return version;
};

const deploy = (
  script: ScriptState,
  versions: DeploymentState["versions"],
  annotations: Json
): DeploymentState => {
  const deployment = {
    id: crypto.randomUUID(),
    created_on: new Date().toISOString(),
    versions,
    annotations,
  };
  script.deployments.unshift(deployment);
  return deployment;
};

/** The version all of `script`'s traffic goes to, if one does. */
const deployedVersion = (script: ScriptState): VersionState | undefined => {
  const [only] = script.deployments[0]?.versions ?? [];
  return script.versions.find(({ id }) => id === only?.version_id);
};

const sameSecrets = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a].every(([name, value]) => b.get(name) === value);

/**
 * Changes `script`'s secrets as the API does: on a new version made from
 * the latest one and deployed at once, refused while the latest isn't the
 * one deployed (an uploaded version waiting for its deployment).
 */
const changeSecrets = (
  script: ScriptState,
  change: (secrets: Map<string, string>) => void
): Response | undefined => {
  const latest = script.versions.at(-1);
  if (latest === undefined || deployedVersion(script) !== latest) {
    return refusal(
      400,
      10_215,
      "Secret edit failed. You attempted to modify a secret, but the latest version of your Worker isn't currently deployed."
    );
  }
  const secrets = new Map(latest.secrets);
  change(secrets);
  const version = newVersion(script, latest, secrets);
  deploy(script, [{ version_id: version.id, percentage: 100 }], {});
  touch(script);
  return undefined;
};

/** The script a route names, or the API's refusal. */
const scriptOf = (
  account: AccountState,
  params: Record<string, string>
): ScriptState | Response =>
  account.scripts.get(params.script ?? "") ??
  refusal(404, 10_007, "This Worker does not exist on your account.");

const isDatabase = (value: unknown): value is D1Database =>
  typeof value === "object" &&
  value !== null &&
  "prepare" in value &&
  "batch" in value;

/** The real D1 databases the fake keeps its databases in (vite.test.config.ts). */
const clientD1Count = 24;

/** The real D1 database number `slot`. */
const clientD1 = (slot: number): D1Database => {
  const database: unknown = Reflect.get(env, `CLIENT_D1_${slot}`);
  if (!isDatabase(database)) {
    throw new TypeError(`Expected the fake's D1 database as CLIENT_D1_${slot}`);
  }
  return database;
};

/** What `emptied` drops: a trigger, view or table, by its name. */
interface Dropped {
  type: string;
  name: string;
  sql: string | null;
}

/**
 * `tables` ordered so each comes before the tables its foreign keys name
 * (SQLite refuses to drop a table whose parent is gone), each table's
 * parents read from SQLite itself: a `PRAGMA foreign_key_list` statement
 * per table, as D1 allows it. D1 refuses the pragma as a table-valued
 * function (`pragma_foreign_key_list(…)` in a SELECT: SQLITE_AUTH), as the
 * admin's e2e stack does.
 */
const childrenFirst = async (
  database: D1Database,
  tables: readonly Dropped[]
): Promise<Dropped[]> => {
  const lists =
    tables.length === 0
      ? []
      : await database.batch<{ table: string }>(
          tables.map(({ name }) =>
            database.prepare(
              `PRAGMA foreign_key_list("${name.replaceAll('"', '""')}")`
            )
          )
        );
  const results = tables.flatMap(({ name }, index) =>
    (lists[index]?.results ?? []).map(({ table }) => ({
      child: name,
      parent: table,
    }))
  );
  const ordered: Dropped[] = [];
  let left = [...tables];
  while (left.length > 0) {
    const names = new Set(left.map(({ name }) => name));
    // A table no table still left names as its parent goes next.
    const free = left.filter(
      ({ name }) =>
        !results.some(
          ({ child, parent }) =>
            parent === name && child !== name && names.has(child)
        )
    );
    // A cycle of foreign keys: whatever is left goes as it is.
    const next = free.length > 0 ? free : left;
    ordered.push(...next);
    left = left.filter((table) => !next.includes(table));
  }
  return ordered;
};

/** Whether `entry` is a virtual table (an FTS5 index, say). */
const isVirtual = ({ sql }: Dropped): boolean =>
  sql?.startsWith("CREATE VIRTUAL TABLE") === true;

/**
 * Drops everything in `database`: triggers and views first, then virtual
 * tables, then plain tables, each before the tables its foreign keys name
 * (`childrenFirst`).
 */
const emptied = async (database: D1Database): Promise<void> => {
  const { results } = await database
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND type IN ('table', 'view', 'trigger')"
    )
    .all<Dropped>();
  const tables = results.filter(
    (entry) => entry.type === "table" && !isVirtual(entry)
  );
  const drops = [
    ...results.filter(({ type }) => type !== "table"),
    ...results.filter((entry) => entry.type === "table" && isVirtual(entry)),
    ...(await childrenFirst(database, tables)),
  ].map(({ type, name }) =>
    database.prepare(
      `DROP ${type.toUpperCase()} IF EXISTS "${name.replaceAll('"', '""')}"`
    )
  );
  if (drops.length > 0) {
    await database.batch([
      database.prepare("PRAGMA defer_foreign_keys = true"),
      ...drops,
    ]);
  }
};

/**
 * The slot each fake database of this test keeps its data in, by its id:
 * across every account, so no two databases share one.
 */
const slots = new Map<string, number>();

/** Frees every slot, once a test's accounts are gone (test/cloudflare-api.ts). */
export const forgetDatabases = (): void => {
  slots.clear();
};

/** Frees the slot of the fake database `uuid`, once it is deleted. */
export const forgetDatabase = (uuid: string): void => {
  slots.delete(uuid);
};

/**
 * The real D1 database the fake database `uuid` keeps its data in: its
 * own, emptied when it's first used, so no two databases the fake holds,
 * in any account, see each other's tables.
 */
const databaseOf = async (uuid: string): Promise<D1Database> => {
  const held = slots.get(uuid);
  if (held !== undefined) {
    return clientD1(held);
  }
  const taken = new Set(slots.values());
  const slot = Array.from({ length: clientD1Count }, (_, index) => index).find(
    (index) => !taken.has(index)
  );
  if (slot === undefined) {
    throw new Error(
      `The fake holds at most ${clientD1Count} databases at once`
    );
  }
  slots.set(uuid, slot);
  const database = clientD1(slot);
  await emptied(database);
  return database;
};

/**
 * The name of the last migration fake database `uuid` recorded, as core
 * reads its own (core's src/provision-probe.ts): null when it records
 * none, or has no record of them at all.
 */
export const lastMigrationOf = async (uuid: string): Promise<string | null> => {
  const database = await databaseOf(uuid);
  const table = await database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'"
    )
    .first();
  return table === null
    ? null
    : await database
        .prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")
        .first<string>("name");
};

/** The startup time every script upload answers with, as Cloudflare measures one. */
export const scriptStartupTimeMs = 230;

/**
 * The secrets an upload into a dispatch namespace runs with: the ones its
 * bindings set, and every one the script's version before held that it
 * names no binding of, as Cloudflare carries it over (staging's connect
 * held a secret through every upload that no longer gave it, December
 * 2026): a secret goes only by its own removal.
 */
const carriedOver = (
  script: ScriptState,
  upload: UploadState
): Map<string, string> => {
  const named = new Set(
    bindingsSchema.parse(upload.metadata.bindings).map(({ name }) => name)
  );
  const before = [...(script.versions.at(-1)?.secrets ?? [])];
  return new Map([
    ...before.filter(([name]) => !named.has(name)),
    ...secretsOf(upload),
  ]);
};

/**
 * A script upload into `scripts` (the account's own, or a dispatch
 * namespace's, whose secrets carry over: `carriedOver`): live at once,
 * running the Durable Object migrations it carries only from the tag the
 * script is at, as the API checks it.
 */
const putScript = async (
  account: AccountState,
  scripts: Map<string, ScriptState>,
  name: string,
  call: ApiCall,
  { dispatch }: { dispatch: boolean }
): Promise<Response> => {
  const upload = await readUpload(account, call.body);
  if (upload instanceof Response) {
    return upload;
  }
  account.scriptUploads.push({
    script: name,
    live: Object.fromEntries(
      [...scripts].map(([other, state]) => [other, deployedVersion(state)?.id])
    ),
  });
  const script = scripts.get(name) ?? {
    versions: [],
    deployments: [],
    schedules: [],
  };
  const migrations = z
    .object({ old_tag: z.string().optional(), new_tag: z.string() })
    .loose()
    .optional()
    .parse(upload.metadata.migrations);
  if (migrations !== undefined && migrations.old_tag !== script.migrationTag) {
    return refusal(400, 10_079, "Migration tag precondition failed");
  }
  if (migrations !== undefined) {
    script.migrationTag = migrations.new_tag;
  }
  // A completion token names one upload's files: spent once it's taken.
  const jwt = z
    .object({ jwt: z.string().optional() })
    .optional()
    .parse(upload.metadata.assets)?.jwt;
  if (jwt !== undefined) {
    account.spent.add(jwt);
  }
  scripts.set(name, script);
  const version = newVersion(
    script,
    upload,
    dispatch ? carriedOver(script, upload) : secretsOf(upload)
  );
  deploy(script, [{ version_id: version.id, percentage: 100 }], {});
  touch(script);
  return envelope({ id: name, startup_time_ms: scriptStartupTimeMs });
};

/**
 * An upload session's answer as Cloudflare sends it: its errors, messages
 * and result info null rather than empty (seen on a real account, GRA-430).
 */
const sessionEnvelope = (result: Json): Response =>
  Response.json({
    success: true,
    errors: null,
    messages: null,
    result_info: null,
    result,
  });

/** Opens an assets upload session for the files `json`'s manifest lists that the account lacks. */
const openAssetsSession = (account: AccountState, json: Json): Response => {
  const { manifest } = z
    .object({
      manifest: z.record(
        z.string(),
        z.object({ hash: z.string(), size: z.number() })
      ),
    })
    .parse(json);
  const missing = [
    ...new Set(
      Object.values(manifest)
        .map(({ hash }) => hash)
        .filter((hash) => !account.assets.has(hash))
    ),
  ];
  const jwt = `assets-${crypto.randomUUID()}`;
  if (missing.length === 0) {
    account.completions.add(jwt);
    return sessionEnvelope({ jwt, buckets: [] });
  }
  account.sessions.set(jwt, new Set(missing));
  // Two files a bucket, so an upload takes several.
  const buckets = Array.from(
    { length: Math.ceil(missing.length / 2) },
    (_, index) => missing.slice(index * 2, index * 2 + 2)
  );
  return sessionEnvelope({ jwt, buckets });
};

/** Takes a bucket of an upload session's files; the last completes it. */
const uploadAssetFiles = (account: AccountState, call: ApiCall): Response => {
  const jwt = (call.headers.get("authorization") ?? "").replace(
    /^Bearer /u,
    ""
  );
  const pending = account.sessions.get(jwt);
  if (
    pending === undefined ||
    call.query.get("base64") !== "true" ||
    !(call.body instanceof FormData)
  ) {
    return refusal(400, 10_000, "Invalid upload");
  }
  for (const [hash, part] of call.body.entries()) {
    if (part instanceof Blob && pending.delete(hash)) {
      account.assets.set(hash, part.type);
    }
  }
  if (pending.size > 0) {
    return Response.json(
      { success: true, errors: [], messages: [], result: { jwt: null } },
      { status: 202 }
    );
  }
  account.sessions.delete(jwt);
  const completion = `complete-${crypto.randomUUID()}`;
  account.completions.add(completion);
  return Response.json(
    { success: true, errors: [], messages: [], result: { jwt: completion } },
    { status: 201 }
  );
};

/**
 * The id the fake gives script `scriptName`'s Durable Object namespace of
 * class `className`, as Cloudflare gives each class a script binds of its
 * own one.
 */
export const objectNamespaceId = (scriptName: string, className: string) =>
  `do-${scriptName}-${className}`;

/**
 * `script`'s settings as the API reads them back: its latest version's
 * bindings, its secrets by name and type alone, its compatibility, limits
 * and observability. A Durable Object binding of its own class carries
 * its namespace's id (`objectNamespaceId`), as Cloudflare's does, when
 * the script is named: one that names no script, or names itself.
 */
const settingsOf = (
  script: ScriptState | Response,
  scriptName?: string
): Response => {
  if (script instanceof Response) {
    return script;
  }
  const latest = script.versions.at(-1);
  const metadata = latest?.metadata ?? {};
  return envelope({
    compatibility_date: metadata.compatibility_date ?? null,
    compatibility_flags: metadata.compatibility_flags ?? [],
    limits: metadata.limits ?? {},
    observability: metadata.observability ?? null,
    bindings: [
      ...bindingsSchema
        .parse(metadata.bindings)
        .filter(({ type }) => type !== "secret_text")
        .map((binding) =>
          scriptName !== undefined &&
          binding.type === "durable_object_namespace" &&
          (binding.script_name === undefined ||
            binding.script_name === scriptName) &&
          typeof binding.class_name === "string"
            ? {
                ...binding,
                namespace_id: objectNamespaceId(scriptName, binding.class_name),
              }
            : binding
        ),
      ...[...(latest?.secrets.keys() ?? [])].map((name) => ({
        name,
        type: "secret_text",
      })),
    ],
  });
};

/**
 * Sets and removes `script`'s secrets as `json`'s merge patch says, in one
 * new version: a secret set to null is removed, one it doesn't name kept.
 */
const patchSecrets = (script: ScriptState | Response, json: Json): Response => {
  if (script instanceof Response) {
    return script;
  }
  const { secrets } = z
    .object({
      secrets: z.record(
        z.string(),
        z
          .object({ type: z.literal("secret_text"), text: z.string() })
          .nullable()
      ),
    })
    .parse(json);
  return (
    changeSecrets(script, (held) => {
      for (const [name, secret] of Object.entries(secrets)) {
        if (secret === null) {
          held.delete(name);
        } else {
          held.set(name, secret.text);
        }
      }
    }) ?? envelope([])
  );
};

export const workerRoutes: Route[] = [
  {
    method: "DELETE",
    path: /^\/workers\/scripts\/(?<script>[^/]+)$/u,
    answer: ({ account, params }) =>
      account.scripts.delete(params.script ?? "") ? envelope(null) : notFound(),
  },
  {
    method: "PUT",
    path: /^\/workers\/scripts\/(?<script>[^/]+)$/u,
    answer: async ({ account, call, params }) =>
      await putScript(account, account.scripts, params.script ?? "", call, {
        dispatch: false,
      }),
  },
  {
    method: "GET",
    path: /^\/workers\/services\/(?<script>[^/]+)$/u,
    answer: ({ account, params }) => {
      const script = scriptOf(account, params);
      if (script instanceof Response) {
        return script;
      }
      return envelope({
        id: params.script,
        default_environment: {
          environment: "production",
          script: { migration_tag: script.migrationTag ?? null },
        },
      });
    },
  },
  {
    method: "GET",
    path: /^\/workers\/scripts\/(?<script>[^/]+)\/deployments$/u,
    answer: ({ account, params }) => {
      const script = scriptOf(account, params);
      return script instanceof Response
        ? script
        : envelope({ deployments: script.deployments });
    },
  },
  {
    method: "POST",
    path: /^\/workers\/scripts\/(?<script>[^/]+)\/deployments$/u,
    answer: ({ account, call, params, json }) => {
      const script = scriptOf(account, params);
      if (script instanceof Response) {
        return script;
      }
      const { versions, annotations } = z
        .object({
          strategy: z.literal("percentage"),
          versions: z.array(
            z.object({ version_id: z.string(), percentage: z.number() })
          ),
          annotations: z.record(z.string(), z.unknown()).default({}),
        })
        .parse(json);
      const total = versions.reduce(
        (sum, { percentage }) => sum + percentage,
        0
      );
      const known = versions.every(({ version_id }) =>
        script.versions.some(({ id }) => id === version_id)
      );
      if (total !== 100 || !known) {
        return refusal(400, 10_000, "Invalid deployment");
      }
      // Going back to a version from before a secret changed would revert
      // it: refused unless forced.
      const current = deployedVersion(script);
      const target = script.versions.find(
        ({ id }) => id === versions[0]?.version_id
      );
      const reverts =
        current !== undefined &&
        target !== undefined &&
        target.number < current.number &&
        !sameSecrets(target.secrets, current.secrets);
      if (reverts && call.query.get("force") !== "true") {
        return refusal(
          400,
          10_220,
          "This deployment would change the Worker's secrets; deploy with force to go ahead"
        );
      }
      return envelope(deploy(script, versions, annotations));
    },
  },
  {
    method: "POST",
    path: /^\/workers\/scripts\/(?<script>[^/]+)\/assets-upload-session$/u,
    answer: ({ account, json }) => openAssetsSession(account, json),
  },
  {
    method: "POST",
    path: /^\/workers\/assets\/upload$/u,
    session: true,
    answer: ({ account, call }) => uploadAssetFiles(account, call),
  },
  {
    method: "POST",
    path: /^\/workers\/scripts\/(?<script>[^/]+)\/subdomain$/u,
    answer: ({ account, params, json }) => {
      const script = scriptOf(account, params);
      if (script instanceof Response) {
        return script;
      }
      script.subdomain = z
        .object({ enabled: z.boolean(), previews_enabled: z.boolean() })
        .parse(json);
      return envelope(script.subdomain);
    },
  },
  {
    method: "PUT",
    path: /^\/workers\/scripts\/(?<script>[^/]+)\/schedules$/u,
    answer: ({ account, params, call }) => {
      const script = scriptOf(account, params);
      if (script instanceof Response) {
        return script;
      }
      script.schedules = z
        .array(z.object({ cron: z.string() }))
        .parse(call.body)
        .map(({ cron }) => cron);
      return envelope({
        schedules: script.schedules.map((cron) => ({ cron })),
      });
    },
  },
  // A database's Time Travel bookmark now, as D1's API answers it.
  {
    method: "GET",
    path: /^\/d1\/database\/(?<database>[^/]+)\/time_travel\/bookmark$/u,
    answer: ({ account, params }) =>
      account.d1.some(({ uuid }) => uuid === params.database)
        ? envelope({ bookmark: `00000001-${crypto.randomUUID()}` })
        : notFound(),
  },
  {
    method: "POST",
    path: /^\/d1\/database\/(?<database>[^/]+)\/query$/u,
    answer: async ({ account, params, json }) => {
      if (!account.d1.some(({ uuid }) => uuid === params.database)) {
        return notFound();
      }
      const d1 = await databaseOf(params.database ?? "");
      try {
        const results = await d1.batch(
          sqlStatements(text(json, "sql")).map((statement) =>
            d1.prepare(statement)
          )
        );
        return envelope(
          results.map(({ results: rows }) => ({
            results: rows,
            success: true,
            meta: {},
          }))
        );
      } catch (error) {
        return refusal(
          400,
          7500,
          error instanceof Error ? error.message : "D1 error"
        );
      }
    },
  },
];

/**
 * A Workers for Platforms dispatch namespace's user Workers
 * (`namespaces`), at the paths Cloudflare documents for them: the upload,
 * the script's details (its last Durable Object migration), its assets
 * upload session and its secrets. A namespace the account doesn't have is
 * refused, as the API refuses it; a user Worker is never on workers.dev.
 */
const dispatchPath = (rest: string): RegExp =>
  new RegExp(
    `^/workers/dispatch/namespaces/(?<namespace>[^/]+)/scripts/(?<script>[^/]+)${rest}$`,
    "u"
  );

/** The namespace a route names, or the API's refusal. */
const namespaceOf = (
  account: AccountState,
  params: Record<string, string>
): Map<string, ScriptState> | Response =>
  account.namespaces.get(params.namespace ?? "") ??
  refusal(404, 100_119, "Dispatch namespace not found");

/** The user Worker a route names, or the API's refusal. */
const userWorkerOf = (
  account: AccountState,
  params: Record<string, string>
): ScriptState | Response => {
  const scripts = namespaceOf(account, params);
  if (scripts instanceof Response) {
    return scripts;
  }
  return scripts.get(params.script ?? "") ?? notFound();
};

export const dispatchRoutes: Route[] = [
  // The namespace's own details: what Readiness reads as the deployer.
  {
    method: "GET",
    path: /^\/workers\/dispatch\/namespaces\/(?<namespace>[^/]+)$/u,
    answer: ({ account, params }) => {
      const scripts = namespaceOf(account, params);
      return scripts instanceof Response
        ? scripts
        : envelope({
            namespace_name: params.namespace,
            script_count: scripts.size,
          });
    },
  },
  {
    method: "DELETE",
    path: dispatchPath(""),
    answer: ({ account, params }) => {
      const scripts = namespaceOf(account, params);
      if (scripts instanceof Response) {
        return scripts;
      }
      return scripts.delete(params.script ?? "") ? envelope(null) : notFound();
    },
  },
  {
    method: "PUT",
    path: dispatchPath(""),
    answer: async ({ account, call, params }) => {
      const scripts = namespaceOf(account, params);
      return scripts instanceof Response
        ? scripts
        : await putScript(account, scripts, params.script ?? "", call, {
            dispatch: true,
          });
    },
  },
  {
    method: "GET",
    path: dispatchPath(""),
    answer: ({ account, params }) => {
      const scripts = namespaceOf(account, params);
      if (scripts instanceof Response) {
        return scripts;
      }
      const script = scripts.get(params.script ?? "");
      // A script the namespace hasn't got isn't a 404: Cloudflare answers
      // the namespace's own details with a null script, as Grasp's
      // Cloudflare account showed (GRA-430, 28 Oct).
      if (script === undefined) {
        return envelope({ dispatch_namespace: params.namespace, script: null });
      }
      return envelope({
        dispatch_namespace: params.namespace,
        script: {
          id: params.script,
          migration_tag: script.migrationTag ?? null,
          etag: script.versions.at(-1)?.id,
          modified_on: script.modifiedOn ?? null,
        },
      });
    },
  },
  {
    method: "POST",
    path: dispatchPath("/assets-upload-session"),
    answer: ({ account, params, json }) => {
      const scripts = namespaceOf(account, params);
      return scripts instanceof Response
        ? scripts
        : openAssetsSession(account, json);
    },
  },
  {
    method: "GET",
    path: dispatchPath("/settings"),
    answer: ({ account, params }) =>
      settingsOf(userWorkerOf(account, params), params.script),
  },
  // A merge patch, as Wrangler sends it (`putBulkSecrets`).
  {
    method: "PATCH",
    path: dispatchPath("/secrets-bulk"),
    answer: ({ account, call, params, json }) =>
      call.headers
        .get("content-type")
        ?.startsWith("application/merge-patch+json") === true
        ? patchSecrets(userWorkerOf(account, params), json)
        : refusal(415, 10_000, "Expected a JSON merge patch"),
  },
];
