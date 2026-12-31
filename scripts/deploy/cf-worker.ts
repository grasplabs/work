/**
 * The platform Workers as Cloudflare's cf CLI deploys
 * them (each app's cloudflare.config.ts), read from each one's
 * wrangler.jsonc, which stays the one source of its bindings: the tests'
 * pool, typegen and check:wrangler-configs read it too. cf's config has
 * no Wrangler environments, so this:
 *
 * - takes the stage's view of wrangler.jsonc (the top level for production,
 *   `env.staging` over it for staging, as Wrangler merges them);
 * - declares each Durable Object class the migrations create, and each
 *   Workflow, as an export of cf's exports model (both Workers are new on
 *   Grasp's account: nothing there was migrated the classic way),
 *   a class a migration deleted as a `deleted` tombstone;
 * - declares where it answers: wrangler.jsonc's Custom Domain routes as
 *   cf's `domains`, any other route as a fetch trigger, so every deploy
 *   applies them (without them it is uploaded and served nowhere);
 * - passes the Durable Objects' `code_update_strategy` as upload metadata,
 *   cf's `unsafe.metadata`, as cf's config has no field of its own for it
 *   and its deploy takes the strategy from there.
 *
 * A build (`vp build --mode <stage>`, in a job without secrets) knows
 * nothing of the account: the store and the hostname map stay
 * placeholders, every secret and queue consumer stays bound. The deploy
 * fills in what only it can look up (`deployedWorker`, through
 * scripts/deploy/cf-deploy.ts) in the config the build wrote, whose bindings and
 * triggers have the shapes cf's builders give them here:
 *
 * - the account's Secrets Store, the stage's hostname map, the store's
 *   secrets and the account's queues (`DeployInputs`), leaving out bindings
 *   to optional secrets the store doesn't have yet, and stopping on a
 *   required one, and leaving out the consumer of a queue the account
 *   doesn't have yet;
 * - the alert mail (`ALERTS_MAIL`), bound only once the deploy passes who
 *   it's from and the one staff mailbox it goes to, and to those alone;
 * - and it stops a deploy whose stage sets no Access application in its
 *   vars (`CF_ACCESS_AUD`, `CF_ACCESS_MCP_AUD`, `CF_ACCESS_ISS`): every
 *   request, or every MCP call, would be refused.
 */
import { bindings, exports, triggers } from "cf/config";
import type { WorkerConfig } from "cf/config";

import { parseJsonc } from "../jsonc.ts";
import { optionalSecrets } from "./optional-secrets.ts";

/** What a deploy looked up, which a build doesn't know. */
export interface DeployInputs {
  /** The account's Secrets Store id (the names module's, `secretsStoreId`). */
  SECRETS_STORE_ID?: string;
  /** The stage's router hostname map's KV namespace id. */
  ROUTER_HOSTS_ID?: string;
  /** The names of the secrets the store has, comma-separated. */
  STORED_SECRETS?: string;
  /** The names of the account's queues, comma-separated. */
  QUEUES?: string;
  /**
   * Who the deployer's alert mail is from (an address on a domain onboarded
   * to Cloudflare's Email Sending) and the one staff mailbox it goes to,
   * from the stage's 1Password Environment: kept out of this public repo.
   */
  ALERTS_MAIL_FROM?: string;
  ALERTS_MAIL_TO?: string;
}

/**
 * The vars without which the admin refuses every request, or every MCP
 * call (its src/access.ts), and the deployer every read and act (its
 * src/deployer.ts).
 */
const accessVars = [
  "CF_ACCESS_AUD",
  "CF_ACCESS_MCP_AUD",
  "CF_ACCESS_ISS",
] as const;

type Stage = "production" | "staging";
type Json = Record<string, unknown>;
type Env = NonNullable<WorkerConfig["env"]>;
type Exports = NonNullable<WorkerConfig["exports"]>;

/** The placeholders wrangler.jsonc names instead of per-account ids. */
const storePlaceholder = "account-secrets-store";
const hostsPlaceholder = "router-hosts-namespace";

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` when it's an object, else an empty one. */
const objectOf = (value: unknown): Json => (isJson(value) ? value : {});

const list = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isJson) : [];

const text = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(text) : [];

/** Keys Wrangler doesn't inherit from the top level into an environment. */
const notInherited = new Set([
  "vars",
  "version_metadata",
  "d1_databases",
  "r2_buckets",
  "kv_namespaces",
  "durable_objects",
  "workflows",
  "dispatch_namespaces",
  "secrets_store_secrets",
  "ratelimits",
  "services",
  "queues",
  "send_email",
]);

/** Settings by name: `true` for one read whole, else the settings within it. */
interface Settings {
  readonly [name: string]: true | Settings;
}

/**
 * Every setting of a wrangler.jsonc this knows, a list's as its entries'.
 * Not translated on purpose: `$schema`, a migration's `tag`, and
 * `migrations_dir` and `assets.directory`, which the deploy applies and the
 * build writes themselves.
 */
const knownSettings: Settings = {
  $schema: true,
  name: true,
  main: true,
  compatibility_date: true,
  compatibility_flags: true,
  workers_dev: true,
  preview_urls: true,
  vars: true,
  observability: {
    enabled: true,
    redact_query_string: true,
    logs: { invocation_logs: true },
    traces: { enabled: true, head_sampling_rate: true },
  },
  assets: { binding: true, directory: true, run_worker_first: true },
  version_metadata: { binding: true },
  d1_databases: { binding: true, database_name: true, migrations_dir: true },
  r2_buckets: { binding: true, bucket_name: true, jurisdiction: true },
  kv_namespaces: { binding: true, id: true },
  dispatch_namespaces: { binding: true, namespace: true },
  services: { binding: true, service: true, entrypoint: true },
  secrets_store_secrets: { binding: true, store_id: true, secret_name: true },
  durable_objects: {
    bindings: { name: true, class_name: true },
    code_update_strategy: true,
  },
  migrations: {
    tag: true,
    new_sqlite_classes: true,
    deleted_classes: true,
  },
  workflows: { binding: true, name: true, class_name: true },
  send_email: { name: true, allowed_sender_addresses: true },
  ratelimits: {
    name: true,
    namespace_id: true,
    simple: { limit: true, period: true },
  },
  routes: { pattern: true, zone_name: true, custom_domain: true },
  triggers: { crons: true },
  queues: {
    consumers: {
      queue: true,
      max_batch_timeout: true,
      max_concurrency: true,
      max_retries: true,
    },
  },
  limits: { cpu_ms: true },
};

/**
 * The settings in `value` that aren't among `known`, each by its path; none
 * by name (`""`) where `value` or an entry of it holds no settings, as a
 * route written as text.
 */
const unknownSettings = (value: unknown, known: Settings): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap((entry) =>
    isJson(entry)
      ? Object.entries(entry).flatMap(([name, setting]) => {
          const within = Object.hasOwn(known, name) ? known[name] : undefined;
          if (within === undefined) {
            return [name];
          }
          return within === true
            ? []
            : unknownSettings(setting, within).map((path) =>
                path === "" ? name : `${name}.${path}`
              );
        })
      : [""]
  );

/** `config`'s view for `stage`: an environment over the top level, as Wrangler merges them. */
const stageView = (config: Json, stage: Stage): Json => {
  const { env: environments, ...production } = config;
  if (stage === "production") {
    return production;
  }
  const env = objectOf(environments).staging;
  if (!isJson(env)) {
    throw new Error("wrangler.jsonc has no env.staging");
  }
  const inherited = Object.fromEntries(
    Object.entries(production).filter(([key]) => !notInherited.has(key))
  );
  return { ...inherited, ...env };
};

/**
 * The Durable Object classes `config`'s migrations create, each still live
 * or deleted. cf retires a deleted class's namespace only from a `deleted`
 * tombstone in `exports`: left out, its namespace is an orphan and the
 * deploy stops.
 */
const durableObjectClasses = (
  config: Json
): Map<string, "live" | "deleted"> => {
  const classes = new Map<string, "live" | "deleted">();
  for (const migration of list(config.migrations)) {
    for (const name of strings(migration.new_sqlite_classes)) {
      classes.set(name, "live");
    }
    for (const name of strings(migration.deleted_classes)) {
      classes.set(name, "deleted");
    }
  }
  return classes;
};

/** Its vars: every setting of the Worker's, per stage, in wrangler.jsonc. */
const textBindings = (config: Json): Env => {
  const env: Env = {};
  for (const [key, value] of Object.entries(objectOf(config.vars))) {
    if (typeof value !== "string") {
      throw new TypeError(
        `${key} isn't text: scripts/deploy/cf-worker.ts binds no other var`
      );
    }
    env[key] = bindings.text(value);
  }
  return env;
};

/** Its D1 databases, R2 buckets, KV namespaces, dispatch namespaces and the Workers it binds. */
const storageBindings = (config: Json): Env => {
  const env: Env = {};
  if (isJson(config.assets)) {
    env[text(config.assets.binding)] = bindings.assets();
  }
  if (isJson(config.version_metadata)) {
    env[text(config.version_metadata.binding)] = bindings.versionMetadata();
  }
  for (const database of list(config.d1_databases)) {
    env[text(database.binding)] = bindings.d1({
      name: text(database.database_name),
    });
  }
  for (const bucket of list(config.r2_buckets)) {
    env[text(bucket.binding)] = bindings.r2({
      name: text(bucket.bucket_name),
      ...(bucket.jurisdiction === undefined
        ? {}
        : { jurisdiction: text(bucket.jurisdiction) }),
    });
  }
  for (const namespace of list(config.kv_namespaces)) {
    env[text(namespace.binding)] = bindings.kv({ id: text(namespace.id) });
  }
  for (const namespace of list(config.dispatch_namespaces)) {
    env[text(namespace.binding)] = bindings.dispatchNamespace({
      namespace: text(namespace.namespace),
    });
  }
  for (const service of list(config.services)) {
    env[text(service.binding)] = bindings.worker({
      worker: text(service.service),
      // A named entrypoint (the gateway's `MailControl`), or the default.
      ...(service.entrypoint === undefined
        ? {}
        : { exportName: text(service.entrypoint) }),
    });
  }
  return env;
};

/**
 * Its queue consumers, each one the build declares: the deploy leaves out
 * one of a queue the account doesn't have (`deployedWorker`).
 */
const queueTriggers = (config: Json): NonNullable<WorkerConfig["triggers"]> =>
  list(objectOf(config.queues).consumers).map((consumer) =>
    triggers.queue({
      name: text(consumer.queue),
      ...(consumer.max_batch_timeout === undefined
        ? {}
        : { maxBatchTimeout: Number(consumer.max_batch_timeout) }),
      ...(consumer.max_concurrency === undefined
        ? {}
        : { maxConcurrency: Number(consumer.max_concurrency) }),
      ...(consumer.max_retries === undefined
        ? {}
        : { maxRetries: Number(consumer.max_retries) }),
    })
  );

/**
 * Its Secrets Store bindings, each one wrangler.jsonc names, in the store
 * it names (the placeholder, which the deploy fills in).
 */
const secretBindings = (config: Json): Env => {
  const env: Env = {};
  for (const secret of list(config.secrets_store_secrets)) {
    env[text(secret.binding)] = bindings.secretsStoreSecret({
      storeId: text(secret.store_id),
      secretName: text(secret.secret_name),
    });
  }
  return env;
};

/** Where it answers: its Custom Domains, and its other routes. */
const addresses = (
  config: Json
): { domains: string[]; routes: WorkerConfig["triggers"] } => {
  const routes = list(config.routes);
  return {
    domains: routes
      .filter((route) => route.custom_domain === true)
      .map((route) => text(route.pattern)),
    routes: routes
      .filter((route) => route.custom_domain !== true)
      .map((route) =>
        triggers.fetch({
          pattern: text(route.pattern),
          ...(route.zone_name === undefined
            ? {}
            : { zone: text(route.zone_name) }),
        })
      ),
  };
};

/** Its Durable Objects, Workflows and rate limits, and the exports they need. */
const classBindings = (
  config: Json,
  worker: string
): { env: Env; exports: Exports } => {
  const env: Env = {};
  const declared: Exports = Object.fromEntries(
    [...durableObjectClasses(config)].map(([className, state]) => [
      className,
      state === "live"
        ? exports.durableObject({ storage: "sqlite" })
        : exports.durableObject({ state: "deleted" }),
    ])
  );
  for (const object of list(objectOf(config.durable_objects).bindings)) {
    env[text(object.name)] = bindings.durableObject({
      worker,
      exportName: text(object.class_name),
    });
  }
  for (const workflow of list(config.workflows)) {
    const exportName = text(workflow.class_name);
    env[text(workflow.binding)] = bindings.workflow({
      name: text(workflow.name),
      worker,
      exportName,
    });
    declared[exportName] = exports.workflow({ name: text(workflow.name) });
  }
  for (const mail of list(config.send_email)) {
    env[text(mail.name)] = bindings.sendEmail({
      allowedSenderAddresses: strings(mail.allowed_sender_addresses),
    });
  }
  for (const limit of list(config.ratelimits)) {
    const simple = objectOf(limit.simple);
    // Cloudflare takes a rate limit's period in 10 or 60 seconds alone.
    const period = simple.period === 10 ? 10 : 60;
    if (simple.period !== period) {
      throw new Error(`${text(limit.name)}'s period isn't 10 or 60 seconds`);
    }
    env[text(limit.name)] = bindings.rateLimit({
      namespace: text(limit.namespace_id),
      simple: { limit: Number(simple.limit), period },
    });
  }
  return { env, exports: declared };
};

/** A Worker for cf in `stage`, as it builds, from `wranglerText` (its wrangler.jsonc). */
export const cfWorker = (wranglerText: string, stage: Stage): WorkerConfig => {
  const config = stageView(objectOf(parseJsonc(wranglerText)), stage);
  const name = text(config.name);
  const unknown = unknownSettings(config, knownSettings);
  if (unknown.length > 0) {
    throw new Error(
      `scripts/deploy/cf-worker.ts doesn't translate ${unknown.join(", ")} of ${name}'s wrangler.jsonc: add it there, or the deploy leaves it out`
    );
  }
  const observability = objectOf(config.observability);
  // The stage's share of requests traced, held to
  // @grasp-os/shared/trace-sampling by check:wrangler-configs, as this
  // file reaches no workspace package.
  const sampleRate = objectOf(observability.traces).head_sampling_rate;
  if (typeof sampleRate !== "number") {
    throw new TypeError(
      `Set observability.traces.head_sampling_rate in ${name}'s wrangler.jsonc for ${stage}`
    );
  }
  const codeUpdate = objectOf(config.durable_objects).code_update_strategy;
  const classes = classBindings(config, name);
  const { domains, routes } = addresses(config);
  return {
    name,
    compatibilityDate: text(config.compatibility_date),
    compatibilityFlags: strings(config.compatibility_flags),
    entrypoint: text(config.main),
    // Vite writes the client files into the prebuilt Worker's assets directory.
    ...(isJson(config.assets)
      ? {
          assets: {
            runWorkerFirst: Array.isArray(config.assets.run_worker_first)
              ? strings(config.assets.run_worker_first)
              : config.assets.run_worker_first === true,
          },
        }
      : {}),
    workersDev: config.workers_dev === true,
    previewUrls: config.preview_urls === true,
    observability: {
      enabled: observability.enabled === true,
      redactQueryString: observability.redact_query_string === true,
      logs: {
        invocationLogs: objectOf(observability.logs).invocation_logs === true,
      },
      traces: {
        enabled: objectOf(observability.traces).enabled === true,
        headSamplingRate: sampleRate,
      },
    },
    domains,
    triggers: [
      ...(routes ?? []),
      ...strings(objectOf(config.triggers).crons).map((schedule) =>
        triggers.scheduled({ schedule })
      ),
      ...queueTriggers(config),
    ],
    ...(objectOf(config.limits).cpu_ms === undefined
      ? {}
      : { limits: { cpuMs: Number(objectOf(config.limits).cpu_ms) } }),
    ...(codeUpdate === undefined
      ? {}
      : { unsafe: { metadata: { code_update_strategy: codeUpdate } } }),
    env: {
      ...textBindings(config),
      ...storageBindings(config),
      ...secretBindings(config),
      ...classes.env,
    },
    exports: classes.exports,
  };
};

/** The names the deploy looked up in `names`, comma-separated. */
const namesIn = (input: keyof DeployInputs, names: string | undefined) => {
  if (names === undefined) {
    throw new Error(`${input} isn't set: the deploy looks it up`);
  }
  return new Set(
    names
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
  );
};

/** An id the deploy looked up, by its input's name. */
const idIn = (input: keyof DeployInputs, id: string | undefined): string => {
  if (id === undefined || id === "") {
    throw new Error(`${input} isn't set: the deploy looks it up`);
  }
  return id;
};

/**
 * The deployer's alert mail's binding (its src/alerts/senders.ts), for
 * the Worker that sends alerts, once the deploy passes
 * who it's from and the one staff mailbox it goes to: it may send from
 * that address and to that mailbox alone, which the Worker reads as
 * `ALERTS_MAIL_FROM` and `ALERTS_MAIL_TO`. Without both, no binding: the
 * mail channel says it isn't set up.
 */
const mailBindings = (inputs: DeployInputs): Env => {
  const from = inputs.ALERTS_MAIL_FROM ?? "";
  const to = inputs.ALERTS_MAIL_TO ?? "";
  return from === "" || to === ""
    ? {}
    : {
        ALERTS_MAIL: bindings.sendEmail({
          destinationAddress: to,
          allowedSenderAddresses: [from],
        }),
        ALERTS_MAIL_FROM: bindings.text(from),
        ALERTS_MAIL_TO: bindings.text(to),
      };
};

/**
 * `built`, a Worker's config as its build wrote it (`cfWorker`'s, in
 * `.cloudflare/output`), with what the deploy looked up in `inputs`: the
 * store and the hostname map filled in; a binding to an optional secret the
 * store lacks left out, and a required one it lacks stopping the deploy;
 * a consumer of a queue the account lacks left out, as a deploy that
 * names it stops; and the alert mail bound. A stage without its Access
 * application stops it: every request would be refused.
 */
export const deployedWorker = (built: Json, inputs: DeployInputs): Json => {
  const name = text(built.name);
  const env = objectOf(built.env);
  // The interview lab accepts the staff pages' tokens alone, never MCP's.
  const lab =
    name === "grasp-interview-lab" || name === "grasp-interview-lab-staging";
  const unset = accessVars.filter(
    (key) =>
      !(lab && key === "CF_ACCESS_MCP_AUD") &&
      text(objectOf(env[key]).value) === ""
  );
  if (unset.length > 0) {
    throw new Error(
      `Set ${unset.join(" and ")} in ${name}'s wrangler.jsonc: without them it refuses everyone, so nothing is deployed`
    );
  }
  const filled: Json = {};
  const missing: string[] = [];
  for (const [binding, value] of Object.entries(env)) {
    const each = objectOf(value);
    if (each.type === "kv" && each.id === hostsPlaceholder) {
      filled[binding] = {
        ...each,
        id: idIn("ROUTER_HOSTS_ID", inputs.ROUTER_HOSTS_ID),
      };
    } else if (each.type !== "secrets-store-secret") {
      filled[binding] = value;
    } else if (
      namesIn("STORED_SECRETS", inputs.STORED_SECRETS).has(
        text(each.secretName)
      )
    ) {
      filled[binding] = {
        ...each,
        storeId:
          each.storeId === storePlaceholder
            ? idIn("SECRETS_STORE_ID", inputs.SECRETS_STORE_ID)
            : each.storeId,
      };
    } else if (!optionalSecrets.has(binding)) {
      // Optional by its binding: its store name is the stage's.
      missing.push(text(each.secretName));
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Secrets Store doesn't have ${missing.join(", ")}: put them in, then deploy again`
    );
  }
  return {
    ...built,
    env: { ...filled, ...mailBindings(inputs) },
    triggers: list(built.triggers).filter(
      (trigger) =>
        trigger.type !== "queue" ||
        namesIn("QUEUES", inputs.QUEUES).has(text(trigger.name))
    ),
  };
};
