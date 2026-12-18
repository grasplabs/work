/**
 * The rules every Worker's wrangler config (and any env in it that sets its
 * own) must follow, as a pure check over one config's text:
 * - turns off the platform's own log line per invocation, and
 * - redacts query strings, which carry OAuth codes and states and bearer
 *   links, so request URLs and secrets stay out of Workers Logs (threat
 *   model R17);
 * - turns off preview URLs, which would serve every uploaded version,
 *   older ones included, at an address of its own, and its workers.dev
 *   address;
 * - is wrangler.jsonc, never TOML;
 * - declares its routes under `routes` alone, never wrangler's singular
 *   `route`, which the admin's deploy wouldn't read;
 * - binds, in every env, each rate limit the top level binds, with the
 *   same limit: an env inherits none, so one left out is no limit there;
 * - for a platform Worker (the admin, the deployer, the router, the
 *   gateway, the schemas), names every Cloudflare resource and every Worker it
 *   binds, and declares the routes it answers on, as the shared names
 *   module (@grasp-os/shared/names) does, and traces the share of
 *   requests its stage gets (`traceSampleRate` of the shared
 *   trace-sampling module), at the top level for production and in
 *   `env.staging` for staging;
 * - across the platform's configs, binds the deployer from the admin's
 *   alone, and gives the deployer the admin's Access application, set, and
 *   its MCP's, another one, in each stage (`deployerErrors`);
 * - for the admin, binds only what its pages need, never the deploy
 *   pipeline's (`adminBindingErrors`);
 * - keeps, in every stage, main's Durable Object migrations first and
 *   unchanged, so merging branches in another order can't drop one.
 * `check-wrangler-configs.ts` runs it on every wrangler config in the repo.
 */
import {
  clientsNamespace,
  platformDatabaseName,
  platformWorkerName,
  platformWorkers,
  stages,
  releaseManifestsQueueName,
  releasesBucketName,
  researchAudioBucketName,
  storeSecretName,
  adminHost,
  clientDomain,
  packageBuilderContainerName,
  packagesBucketName,
  platformMailSender,
  platformRoutes,
} from "@grasp-os/shared/names";
import type { PlatformWorker, Stage } from "@grasp-os/shared/names";
import { traceSampleRate } from "@grasp-os/shared/trace-sampling";

import { parseJsonc } from "./jsonc.ts";

// Read by the scripts that take a config as JSONC, as they always have.
export { parseJsonc } from "./jsonc.ts";

/** `value[key]` when value is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

const observabilityErrors = (
  where: string,
  observability: unknown
): string[] => [
  ...(field(field(observability, "logs"), "invocation_logs") === false
    ? []
    : [`${where}: set observability.logs.invocation_logs to false.`]),
  ...(field(observability, "redact_query_string") === true
    ? []
    : [`${where}: set observability.redact_query_string to true.`]),
];

const previewUrlErrors = (where: string, previewUrls: unknown): string[] =>
  previewUrls === false ? [] : [`${where}: set preview_urls to false.`];

/**
 * No Worker here has a workers.dev address: each is reached at its own
 * routes, through a binding, or through the clients' dispatch namespace.
 */
const workersDevErrors = (where: string, workersDev: unknown): string[] =>
  workersDev === false ? [] : [`${where}: set workers_dev to false.`];

/**
 * Wrangler's singular `route`, refused: one form only, `routes`, which
 * every deploy reads, the admin's and the deployer's cf ones included (scripts/cf-worker.ts).
 */
const routeErrors = (where: string, config: unknown): string[] =>
  field(config, "route") === undefined
    ? []
    : [`${where}: declare routes under "routes", not "route".`];

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** `config`'s rate limits: each binding's name, with its limit as words. */
const rateLimitsOf = (config: unknown): Map<string, string> =>
  new Map(
    list(field(config, "ratelimits")).map((limit) => {
      const simple = field(limit, "simple");
      return [
        String(field(limit, "name")),
        `${String(field(simple, "limit"))} a ${String(field(simple, "period"))} s`,
      ];
    })
  );

/**
 * Each of the top level's rate limits (`top`) that `env` doesn't bind
 * with the same limit. Wrangler gives an env none of the top level's, so
 * one missing there leaves its endpoints unlimited in that stage.
 */
const rateLimitErrors = (
  where: string,
  top: Map<string, string>,
  env: unknown
): string[] => {
  const own = rateLimitsOf(env);
  return [...top]
    .filter(([name, limit]) => own.get(name) !== limit)
    .map(
      ([name, limit]) =>
        `${where}: bind rate limit ${name} as the top level does (${limit}), with its own namespace_id.`
    );
};

/** What `file`'s config, whose text is `text`, breaks of the rules above. */
export const wranglerConfigErrors = (file: string, text: string): string[] => {
  if (file.endsWith(".toml")) {
    return [`${file}: use wrangler.jsonc, as every Worker here does.`];
  }
  const config = parseJsonc(text);
  const errors = [
    ...observabilityErrors(file, field(config, "observability")),
    ...previewUrlErrors(file, field(config, "preview_urls")),
    ...workersDevErrors(file, field(config, "workers_dev")),
    ...routeErrors(file, config),
  ];
  // An environment that sets its own observability, preview_urls or
  // workers_dev replaces the top level's.
  const envs = field(config, "env") ?? {};
  for (const name of Object.keys(envs)) {
    const env = field(envs, name);
    const where = `${file} (env ${name})`;
    const observability = field(env, "observability");
    if (observability !== undefined) {
      errors.push(...observabilityErrors(where, observability));
    }
    const previewUrls = field(env, "preview_urls");
    if (previewUrls !== undefined) {
      errors.push(...previewUrlErrors(where, previewUrls));
    }
    const workersDev = field(env, "workers_dev");
    if (workersDev !== undefined) {
      errors.push(...workersDevErrors(where, workersDev));
    }
    errors.push(
      ...routeErrors(where, env),
      ...rateLimitErrors(where, rateLimitsOf(config), env)
    );
  }
  return errors;
};

/** The admin's config, the deployer's one caller. */
const adminConfig = "apps/admin/wrangler.jsonc";

/** The deployer's config. */
const deployerConfig = "apps/deployer/wrangler.jsonc";
const labConfig = "apps/research/wrangler.jsonc";

/** The deployer's one entrypoint, its interface (apps/deployer/src/deployer.ts). */
const deployerEntrypoint = "Deployer";

/** The platform Workers' configs, by file. */
const platformConfigs: Readonly<Record<string, PlatformWorker>> = {
  [adminConfig]: "admin",
  [deployerConfig]: "deployer",
  [labConfig]: "interview-lab",
  "apps/router/wrangler.jsonc": "router",
  "apps/gateway/wrangler.jsonc": "gateway",
  "apps/schemas/wrangler.jsonc": "schemas",
};

/**
 * Every route `config` declares under `routes` (wrangler's singular
 * `route` is refused on its own, `routeErrors`), as one line to compare
 * and show: each pattern, its zone, and whether it's a Custom Domain. A
 * route given as a string is its pattern.
 */
const routesText = (config: unknown): string =>
  list(field(config, "routes"))
    .map((route) => (typeof route === "string" ? { pattern: route } : route))
    .map((route) =>
      [
        String(field(route, "pattern")),
        ...(field(route, "zone_name") === undefined
          ? []
          : [`zone ${String(field(route, "zone_name"))}`]),
        ...(field(route, "custom_domain") === true ? ["custom domain"] : []),
      ].join(" ")
    )
    .join(", ") || "none";

/** The config keys that bind something, or run something on their own. */
const bindingKeys = [
  "d1_databases",
  "r2_buckets",
  "kv_namespaces",
  "durable_objects",
  "migrations",
  "dispatch_namespaces",
  "services",
  "secrets_store_secrets",
  "ratelimits",
  "queues",
  "workflows",
  "triggers",
  "send_email",
  "analytics_engine_datasets",
  "hyperdrive",
  "vectorize",
  "ai",
  "browser",
  "mtls_certificates",
  "tail_consumers",
  "unsafe",
  "containers",
  "worker_loaders",
  "assets",
  "pipelines",
  "images",
  "version_metadata",
] as const;

/** The only keys the static-only schemas Worker may set in each stage. */
const schemasAllowedKeys: Record<Stage, ReadonlySet<string>> = {
  production: new Set([
    "$schema",
    "name",
    "compatibility_date",
    "workers_dev",
    "preview_urls",
    "routes",
    "assets",
    "observability",
    "env",
  ]),
  staging: new Set([
    "name",
    "workers_dev",
    "preview_urls",
    "routes",
    "observability",
  ]),
};

/** The only keys `assets` on the schemas Worker may set. */
const schemasAllowedAssetKeys = new Set([
  "directory",
  "html_handling",
  "not_found_handling",
]);

/** What the schemas Worker configures beyond serving static assets alone. */
const schemasStaticOnlyErrors = (
  where: string,
  stage: Stage,
  config: unknown
): string[] => {
  if (typeof config !== "object" || config === null) {
    return [];
  }
  const allowed = schemasAllowedKeys[stage];
  const errors: string[] = [];
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) {
      errors.push(
        `${where}: schemas serves static files alone; remove ${key}.`
      );
    }
  }
  if (stage === "production") {
    const assets = field(config, "assets");
    if (typeof assets !== "object" || assets === null) {
      errors.push(`${where}: schemas must configure static assets.`);
    } else {
      for (const key of Object.keys(assets)) {
        if (!schemasAllowedAssetKeys.has(key)) {
          errors.push(
            `${where}: schemas serves static files alone; remove assets.${key}.`
          );
        }
      }
      if (field(assets, "directory") !== "./public") {
        errors.push(
          `${where}: assets.directory is ${String(field(assets, "directory"))}, not ./public.`
        );
      }
      if (field(assets, "html_handling") !== "none") {
        errors.push(
          `${where}: assets.html_handling is ${String(field(assets, "html_handling"))}, not none.`
        );
      }
      if (field(assets, "not_found_handling") !== "none") {
        errors.push(
          `${where}: assets.not_found_handling is ${String(field(assets, "not_found_handling"))}, not none.`
        );
      }
    }
  }
  return errors;
};

const euBuckets: Partial<Record<PlatformWorker, (stage: Stage) => string>> = {
  gateway: packagesBucketName,
  "interview-lab": researchAudioBucketName,
};

/**
 * Mail bindings: `TEAMMATE_MAIL` on gateway carries dynamically minted teammate
 * addresses validated per-org and per-stage in gateway's `mail.ts`; every other
 * `send_email` binding (`MAIL`, `RESEARCH_MAIL`) is locked to the stage's one
 * onboarding sender alone.
 */
const sendEmailBindingErrors = (
  where: string,
  worker: PlatformWorker,
  stage: Stage,
  config: unknown
): string[] => {
  const errors: string[] = [];
  const expectedSenders = JSON.stringify([platformMailSender(stage).address]);
  for (const mail of list(field(config, "send_email"))) {
    const bindingName = String(field(mail, "name"));
    const senders = field(mail, "allowed_sender_addresses");
    if (worker === "gateway" && bindingName === "TEAMMATE_MAIL") {
      if (senders !== undefined) {
        errors.push(
          `${where}: ${bindingName} must not restrict allowed_sender_addresses; teammate senders are dynamic per org and checked in src/mail.ts.`
        );
      }
    } else if (JSON.stringify(senders) !== expectedSenders) {
      errors.push(
        `${where}: the senders of ${bindingName} is ${JSON.stringify(senders)}, not ${expectedSenders}.`
      );
    }
  }
  return errors;
};

/** `config`'s names that aren't what @grasp-os/shared/names gives `worker` in `stage`. */
const stageNameErrors = (
  where: string,
  worker: PlatformWorker,
  stage: Stage,
  config: unknown
): string[] => {
  const errors: string[] = [];
  const expect = (what: string, actual: unknown, expected: string): void => {
    if (actual !== expected) {
      errors.push(`${where}: ${what} is ${String(actual)}, not ${expected}.`);
    }
  };
  expect("name", field(config, "name"), platformWorkerName(worker, stage));
  // The stage it serves, for each Worker that reads it: every one but
  // the admin, whose pages show the deployer's, and the schemas, which
  // serve static files and run no code. Hold the schemas to that: no
  // `main`, no `assets.binding`, and no binding of any other kind.
  if (worker === "schemas") {
    errors.push(...schemasStaticOnlyErrors(where, stage, config));
  } else if (worker !== "admin") {
    expect("vars.STAGE", field(field(config, "vars"), "STAGE"), stage);
  }
  // Where it answers: without routes a deploy uploads it and serves it
  // nowhere; with another stage's, it takes that stage's traffic.
  expect(
    "routes",
    routesText(config),
    routesText({ routes: platformRoutes(worker, stage) })
  );
  for (const binding of list(field(config, "dispatch_namespaces"))) {
    expect(
      "the dispatch namespace",
      field(binding, "namespace"),
      clientsNamespace(stage)
    );
  }
  // Every Worker it binds is one of its own stage's platform Workers.
  const ownStage = platformWorkers.map((each) =>
    platformWorkerName(each, stage)
  );
  for (const service of list(field(config, "services"))) {
    const name = field(service, "service");
    if (typeof name !== "string" || !ownStage.includes(name)) {
      errors.push(
        `${where}: ${String(field(service, "binding"))} binds ${String(name)}, not one of ${ownStage.join(", ")}.`
      );
    }
  }
  // Every secret by its stage's name in the one Secrets Store, so a
  // staging deploy never writes or reads what production does.
  for (const secret of list(field(config, "secrets_store_secrets"))) {
    const binding = field(secret, "binding");
    expect(
      `the Secrets Store secret of ${String(binding)}`,
      field(secret, "secret_name"),
      storeSecretName(String(binding), stage)
    );
  }
  // The stage's share of requests traced: staging's set in env.staging,
  // as one inherited from the top level would be production's.
  const sampled: unknown = field(
    field(field(config, "observability"), "traces"),
    "head_sampling_rate"
  );
  if (sampled !== traceSampleRate(stage)) {
    errors.push(
      `${where}: observability.traces.head_sampling_rate is ${String(sampled)}, not ${traceSampleRate(stage)}.`
    );
  }
  // Keep package tarballs and research recordings in separate EU buckets.
  for (const bucket of list(field(config, "r2_buckets"))) {
    const bucketName = euBuckets[worker];
    if (bucketName) {
      expect(
        `the bucket of ${String(field(bucket, "binding"))}`,
        field(bucket, "bucket_name"),
        bucketName(stage)
      );
      expect(
        `the jurisdiction of ${String(field(bucket, "binding"))}`,
        field(bucket, "jurisdiction"),
        "eu"
      );
    }
  }
  // The package builder's containers in the stage's own application,
  // named after the builder rather than the Worker.
  for (const container of list(field(config, "containers"))) {
    if (worker === "gateway") {
      expect(
        `the container application of ${String(field(container, "class_name"))}`,
        field(container, "name"),
        packageBuilderContainerName(stage)
      );
    }
  }
  errors.push(...sendEmailBindingErrors(where, worker, stage, config));
  if (worker === "admin" || worker === "deployer") {
    const vars = field(config, "vars");
    expect(
      "vars.CLIENT_DOMAIN",
      field(vars, "CLIENT_DOMAIN"),
      clientDomain(stage)
    );
    expect("vars.ADMIN_HOST", field(vars, "ADMIN_HOST"), adminHost(stage));
    for (const database of list(field(config, "d1_databases"))) {
      expect(
        "the D1 database",
        field(database, "database_name"),
        platformDatabaseName(worker, stage)
      );
    }
  }
  if (worker === "deployer") {
    for (const bucket of list(field(config, "r2_buckets"))) {
      expect(
        "the releases bucket",
        field(bucket, "bucket_name"),
        releasesBucketName(stage)
      );
    }
    for (const consumer of list(field(field(config, "queues"), "consumers"))) {
      expect(
        "the release manifests' queue",
        field(consumer, "queue"),
        releaseManifestsQueueName(stage)
      );
    }
  }
  return errors;
};

/** Every rate limit namespace id `config` uses, in every stage. */
const rateLimitIds = (config: unknown): string[] => {
  const envs: unknown = field(config, "env");
  const stagesOf: unknown[] =
    typeof envs === "object" && envs !== null ? Object.values(envs) : [];
  return [config, ...stagesOf].flatMap((each) =>
    list(field(each, "ratelimits")).flatMap((limit) => {
      const id = field(limit, "namespace_id");
      return typeof id === "string" ? [id] : [];
    })
  );
};

const bindingNamesOf = (value: unknown, kind: string, key: string): string[] =>
  (kind === "durable_objects"
    ? list(field(field(value, kind), "bindings"))
    : list(field(value, kind))
  ).map((each) => String(field(each, key)));

/**
 * The Durable Object bindings and containers the top level declares that
 * staging doesn't: wrangler inherits neither into an environment, so a
 * staging deploy would go without them.
 */
const notInStaging = (
  file: string,
  config: unknown,
  staging: unknown
): string[] =>
  [
    ["durable_objects", "name", "Durable Object binding"],
    ["containers", "class_name", "container of"],
    ["send_email", "name", "send_email binding"],
  ].flatMap(([kind = "", key = "", what = ""]) => {
    const own = bindingNamesOf(staging, kind, key);
    return bindingNamesOf(config, kind, key)
      .filter((name) => !own.includes(name))
      .map(
        (name) =>
          `${file} (env staging): declare the ${what} ${name} as the top level does, as an environment inherits none.`
      );
  });

/**
 * What platform config `file` (text `text`) names otherwise than the
 * shared names module does, in either stage; nothing for any other config.
 */
export const platformNameErrors = (file: string, text: string): string[] => {
  const worker = platformConfigs[file];
  if (worker === undefined) {
    return [];
  }
  const config = parseJsonc(text);
  const staging = field(field(config, "env"), "staging");
  return [
    ...stageNameErrors(file, worker, "production", config),
    ...(staging === undefined
      ? [`${file}: add env.staging, the staging platform's names.`]
      : [
          ...stageNameErrors(
            `${file} (env staging)`,
            worker,
            "staging",
            staging
          ),
          ...notInStaging(file, config, staging),
        ]),
  ];
};

/**
 * Each stage's Durable Object migrations in `config`, by where they're
 * declared: the top level's, and each env's own or else the top level's,
 * which an env inherits.
 */
const migrationsByStage = (config: unknown): Map<string, unknown[]> => {
  const top = list(field(config, "migrations"));
  const envs: unknown = field(config, "env");
  return new Map([
    ["", top],
    ...Object.keys(typeof envs === "object" && envs !== null ? envs : {}).map(
      (name): [string, unknown[]] => [
        ` (env ${name})`,
        list(field(field(envs, name), "migrations") ?? top),
      ]
    ),
  ]);
};

/**
 * Where `file`'s migrations on this branch (`branchText`) don't start with
 * main's (`mainText`), unchanged and in order: Cloudflare applies each tag
 * once, so a branch merged after another that added one must list that one
 * first, or the merge silently drops it.
 *
 * One exception: the admin's config declaring no migration at all. Its
 * Durable Objects moved to the deployer, and its script is deleted and
 * created fresh, so it applies no tag of main's. Every other config, and
 * the admin's once it declares any, is held to main's list.
 */
export const migrationOrderErrors = (
  file: string,
  mainText: string,
  branchText: string
): string[] => {
  const branch = migrationsByStage(parseJsonc(branchText));
  if (
    file === adminConfig &&
    [...branch.values()].every((migrations) => migrations.length === 0)
  ) {
    return [];
  }
  return [...migrationsByStage(parseJsonc(mainText))].flatMap(
    ([where, onMain]) => {
      const own = branch.get(where) ?? [];
      const kept = onMain.every(
        (migration, at) => JSON.stringify(migration) === JSON.stringify(own[at])
      );
      return kept
        ? []
        : [
            `${file}${where}: list main's migrations (${onMain.map((each) => String(field(each, "tag"))).join(", ")}) first, unchanged, then this branch's.`,
          ];
    }
  );
};

/**
 * Rate limit namespace ids every platform config and stage shares: they're
 * the account's, so staging and production need ids of their own.
 */
export const sharedRateLimitIds = (
  configs: readonly { file: string; text: string }[]
): string[] => {
  const ids = configs.flatMap(({ text }) => rateLimitIds(parseJsonc(text)));
  return [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
};

/** `config`'s view in `stage`: its top level, or `env.staging`. */
const inStage = (config: unknown, stage: Stage): unknown =>
  stage === "production" ? config : field(field(config, "env"), "staging");

/** The Worker names `config` binds, in every stage. */
const boundWorkers = (config: unknown): string[] =>
  stages.flatMap((stage) =>
    list(field(inStage(config, stage), "services")).flatMap((service) => {
      const name = field(service, "service");
      return typeof name === "string" ? [name] : [];
    })
  );

/** Only the admin may bind these services. Both verify its staff tokens,
 * and only the deployer also accepts its separate MCP audience. */
export const adminServiceErrors = (
  configs: readonly { file: string; text: string }[]
): string[] => {
  const callers = (["deployer", "interview-lab"] as const).flatMap((worker) => {
    const names = new Set(
      stages.map((stage) => platformWorkerName(worker, stage))
    );
    return configs
      .filter(
        ({ file, text }) =>
          file !== adminConfig &&
          boundWorkers(parseJsonc(text)).some((name) => names.has(name))
      )
      .map(
        ({ file }) =>
          `${file}: binds the ${worker}, which only the admin calls (${adminConfig}).`
      );
  });
  const admin = configs.find(({ file }) => file === adminConfig);
  const services = configs.filter(
    ({ file }) => file === deployerConfig || file === labConfig
  );
  if (admin === undefined) {
    return callers;
  }
  const access = stages.flatMap((stage) => {
    const own = field(inStage(parseJsonc(admin.text), stage), "vars");

    const set = ["CF_ACCESS_AUD", "CF_ACCESS_ISS", "CF_ACCESS_MCP_AUD"].flatMap(
      (name) => {
        const value = field(own, name);
        if (typeof value !== "string" || value === "") {
          return [
            `${adminConfig} (${stage}): set vars.${name}, the ${stage} admin's Access application's.`,
          ];
        }
        return services.flatMap(({ file, text }) => {
          const forwarded = field(inStage(parseJsonc(text), stage), "vars");
          if (file === labConfig && name === "CF_ACCESS_MCP_AUD") {
            return field(forwarded, name) === undefined
              ? []
              : [
                  `${file} (${stage}): remove vars.CF_ACCESS_MCP_AUD. Only staff pages call LabAdmin.`,
                ];
          }
          return field(forwarded, name) === value
            ? []
            : [
                `${file} (${stage}): vars.${name} is ${String(field(forwarded, name))}, not the admin's ${value}.`,
              ];
        });
      }
    );
    const mcp = field(own, "CF_ACCESS_MCP_AUD");
    return mcp === field(own, "CF_ACCESS_AUD")
      ? [
          ...set,
          `${adminConfig} (${stage}): vars.CF_ACCESS_MCP_AUD is the pages' application's: the MCP needs its own.`,
        ]
      : set;
  });
  return [...callers, ...access];
};

/**
 * What the admin may bind, in every stage: its own database, its MCP's
 * rate limit, the deployer, the lab (at `LabAdmin`) and the router
 * (at its default one), and the secrets its own pages read. Never the deploy pipeline's: the clients' namespace, the hostname
 * map, the releases bucket, objects, crons, queues or a deploy secret,
 * which are the deployer's alone, so an admin compromised holds none.
 */
const adminBindings: Readonly<Record<string, readonly string[]>> = {
  d1_databases: ["ADMIN_DB"],
  ratelimits: ["ADMIN_MCP_RATE_LIMIT"],
  services: ["DEPLOYER", "ROUTER", "INTERVIEW_LAB"],
  secrets_store_secrets: [
    "ADMIN_KEY",
    "OPENAI_API_KEY",
    "STRIPE_RESTRICTED_KEY",
    "ATTIO_READ_KEY",
  ],
};

/** The Worker and entrypoint each of the admin's service bindings must reach, in `stage`. */
const adminServices = (
  stage: Stage
): Readonly<Record<string, { service: string; entrypoint?: string }>> => ({
  DEPLOYER: {
    service: platformWorkerName("deployer", stage),
    entrypoint: deployerEntrypoint,
  },
  INTERVIEW_LAB: {
    service: platformWorkerName("interview-lab", stage),
    entrypoint: "LabAdmin",
  },
  ROUTER: { service: platformWorkerName("router", stage) },
});

/** A binding's name, whichever key its kind names it by. */
const bindingName = (binding: unknown): string => {
  const name = field(binding, "binding") ?? field(binding, "name");
  return typeof name === "string" ? name : "(unnamed)";
};

/** What the admin's config (`text`) binds beyond `adminBindings`, in either stage. */
export const adminBindingErrors = (file: string, text: string): string[] => {
  if (file !== adminConfig) {
    return [];
  }
  const config = parseJsonc(text);
  return stages.flatMap((stage) => {
    const view = inStage(config, stage);
    const where = `${file} (${stage})`;
    return bindingKeys.flatMap((key) => {
      const value = field(view, key);
      if (value === undefined) {
        return [];
      }
      const allowed = adminBindings[key];
      if (allowed === undefined || !Array.isArray(value)) {
        return [
          `${where}: binds ${key}, which only the deployer may: the admin binds ${Object.keys(adminBindings).join(", ")} alone.`,
        ];
      }
      const named = value
        .map(bindingName)
        .filter((name) => !allowed.includes(name))
        .map(
          (name) =>
            `${where}: binds ${name} in ${key}; the admin may bind ${allowed.join(", ")} there alone.`
        );
      // Each service binding at its own Worker and entrypoint.
      const targets =
        key === "services"
          ? value.flatMap((service) => {
              const expected = adminServices(stage)[bindingName(service)];
              return expected === undefined ||
                (field(service, "service") === expected.service &&
                  field(service, "entrypoint") === expected.entrypoint)
                ? []
                : [
                    `${where}: ${bindingName(service)} binds ${expected.service}${expected.entrypoint === undefined ? "'s default entrypoint" : ` at ${expected.entrypoint}`} alone.`,
                  ];
            })
          : [];
      return [...named, ...targets];
    });
  });
};
