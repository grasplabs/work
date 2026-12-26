import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseSync } from "oxc-parser";
import { describe, expect, it } from "vite-plus/test";

import { cfWorker, deployedWorker } from "./cf-worker.ts";
import type { DeployInputs } from "./cf-worker.ts";

// The admin's and the deployer's Workers as cf deploys them
// (scripts/cf-worker.ts), from their real wrangler.jsonc: each stage's
// names as built, and as deployed what a deploy looked up filled in in the
// built config, optional secrets the store lacks left out, a required one
// stopping it, a queue the account lacks not consumed, and the settings
// keep_vars used to keep.

/** App `app`'s real wrangler.jsonc. */
const configOf = (app: string): string =>
  readFileSync(
    path.join(import.meta.dirname, `../apps/${app}/wrangler.jsonc`),
    "utf-8"
  );

const adminText = configOf("admin");
const deployerText = configOf("deployer");

/** `text` without either stage's Access application tag `name`. */
const withoutAudience = (text: string, name = "CF_ACCESS_AUD"): string =>
  text.replaceAll(new RegExp(`^\\s*"${name}": "[^"]+",\\n`, "gmu"), "");

/** Builds the deployer from its config with `from` written as `to`. */
const buildWith = (from: string, to: string) => () =>
  cfWorker(deployerText.replace(from, to), "production");

/** A Worker's config as its build writes it: cf's builders' shapes, as JSON. */
type Built = Record<string, unknown>;

/** A field of a binding, as cf's builders shape it. */
const bindingOf = (
  worker: { env?: unknown },
  name: string
): Record<string, unknown> | undefined => {
  const binding: unknown =
    typeof worker.env === "object" && worker.env !== null
      ? Reflect.get(worker.env, name)
      : undefined;
  return typeof binding === "object" && binding !== null
    ? Object.fromEntries(Object.entries(binding))
    : undefined;
};

/** Every secret the deployer binds, by its binding name. */
const deployerSecrets = [
  "DEPLOYER_API_TOKEN",
  "ROUTER_KEY",
  "CLIENT_KEY",
  "ADMIN_KEY",
  "APP_OAUTH_CLIENTS",
  "OPENAI_API_KEY",
  "DISCORD_ALERTS_WEBHOOK",
];
/** And the admin's own. */
const adminSecrets = ["STRIPE_RESTRICTED_KEY", "ATTIO_READ_KEY"];
/** Each stage's names for them in the store. */
const productionSecrets = [...deployerSecrets, ...adminSecrets];
const stagingSecrets = productionSecrets.map((name) => `${name}_STAGING`);
/** Every secret both stages bind, as STORED_SECRETS lists them. */
const everySecret = [...productionSecrets, ...stagingSecrets].join(",");

const deployed: DeployInputs = {
  SECRETS_STORE_ID: "store-1",
  ROUTER_HOSTS_ID: "hosts-1",
  STORED_SECRETS: everySecret,
  QUEUES: "grasp-release-manifests,grasp-release-manifests-staging",
};

/**
 * The Worker in `text` for `stage` as the deploy deploys it: built (the
 * build writes cf's config as JSON), then filled in with `inputs`.
 */
const deploy = (
  text: string,
  stage: "production" | "staging",
  inputs: DeployInputs = deployed
): Built => {
  const built: unknown = structuredClone(cfWorker(text, stage));
  if (typeof built !== "object" || built === null) {
    throw new TypeError("a build writes an object");
  }
  return deployedWorker(Object.fromEntries(Object.entries(built)), inputs);
};

/** The queues `worker` consumes. */
const consumers = (worker: { triggers?: unknown }) =>
  Array.isArray(worker.triggers)
    ? worker.triggers.filter(
        (each: unknown) =>
          typeof each === "object" &&
          each !== null &&
          Reflect.get(each, "type") === "queue"
      )
    : undefined;

/** The deployer's consumer of queue `name`, as cf takes it. */
const consumer = (name: string) => [
  {
    type: "queue",
    name,
    maxBatchTimeout: 0,
    maxConcurrency: 1,
    maxRetries: 0,
  },
];

describe("the interview lab's Worker for cf", () => {
  const labText = configOf("research");

  it.each(["production", "staging"] as const)(
    "deploys %s without provider credentials and binds only its own stage's keys",
    (stage) => {
      const lab = deploy(labText, stage, { ...deployed, STORED_SECRETS: "" });
      const admin = cfWorker(adminText, stage);
      const configured = deploy(labText, stage, {
        ...deployed,
        STORED_SECRETS: "LAB_ELEVENLABS_KEY,LAB_ELEVENLABS_KEY_STAGING",
      });
      expect({
        service: bindingOf(admin, "INTERVIEW_LAB"),
        assets: lab.assets,
        files: bindingOf(lab, "ASSETS"),
        sender: bindingOf(lab, "RESEARCH_MAIL")?.allowedSenderAddresses,
        metadata: bindingOf(lab, "VERSION_METADATA"),
        object: bindingOf(lab, "LAB"),
        classes: lab.exports,
        unconfigured: [
          "LAB_MISTRAL_KEY",
          "LAB_ELEVENLABS_KEY",
          "LAB_TURNSTILE_SECRET",
        ].map((key) => bindingOf(lab, key)),
        voice: bindingOf(configured, "LAB_ELEVENLABS_KEY")?.secretName,
        // Public, so a plain setting of the stage's own.
        siteKey: bindingOf(lab, "LAB_TURNSTILE_SITE_KEY"),
      }).toStrictEqual({
        service: { type: "worker", worker: lab.name, exportName: "LabAdmin" },
        assets: { runWorkerFirst: true },
        files: { type: "assets" },
        sender: [
          stage === "staging"
            ? "onboarding@mail.staging.joingrasp.app"
            : "onboarding@mail.joingrasp.app",
        ],
        metadata: { type: "version-metadata" },
        object: {
          type: "durable-object",
          worker: lab.name,
          exportName: "InterviewLab",
        },
        classes: {
          InterviewLab: { type: "durable-object", storage: "sqlite" },
        },
        unconfigured: [undefined, undefined, undefined],
        voice:
          stage === "production"
            ? "LAB_ELEVENLABS_KEY"
            : "LAB_ELEVENLABS_KEY_STAGING",
        siteKey: {
          type: "text",
          value:
            stage === "production"
              ? "0x4AAAAAAGvviztnG_qsoIo-"
              : "0x4AAAAAAGvviW9EA0HY7qNg",
        },
      });
    }
  );
});

describe("the admin's Worker for cf", () => {
  it("names every resource for its stage, binds the deployer's entrypoint, and answers on its own hostname alone", () => {
    const production = cfWorker(adminText, "production");
    const staging = cfWorker(adminText, "staging");
    expect({
      names: [production.name, staging.name],
      databases: [
        bindingOf(production, "ADMIN_DB"),
        bindingOf(staging, "ADMIN_DB"),
      ],
      deployers: [production, staging].map((worker) => {
        const binding = bindingOf(worker, "DEPLOYER");
        return [binding?.worker, binding?.exportName];
      }),
      routers: [
        bindingOf(production, "ROUTER")?.worker,
        bindingOf(staging, "ROUTER")?.worker,
      ],
      adminKeys: [
        bindingOf(production, "ADMIN_KEY")?.secretName,
        bindingOf(staging, "ADMIN_KEY")?.secretName,
      ],
      // Its own pages have no objects, runs, crons or queues: the
      // deployer's.
      exports: [production.exports, staging.exports],
      background: staging.triggers?.filter((each) => each.type !== "fetch"),
      domains: [production.domains, staging.domains],
      routes: [production, staging].map((worker) =>
        worker.triggers?.filter((each) => each.type === "fetch")
      ),
      traced: [production, staging].map(
        (worker) => worker.observability?.traces?.headSamplingRate
      ),
    }).toStrictEqual({
      names: ["grasp-admin", "grasp-admin-staging"],
      databases: [
        { type: "d1", name: "grasp-admin-db" },
        { type: "d1", name: "grasp-admin-db-staging" },
      ],
      deployers: [
        ["grasp-deployer", "Deployer"],
        ["grasp-deployer-staging", "Deployer"],
      ],
      routers: ["grasp-router", "grasp-router-staging"],
      adminKeys: ["ADMIN_KEY", "ADMIN_KEY_STAGING"],
      exports: [{}, {}],
      background: [],
      domains: [[], []],
      routes: [
        [
          {
            type: "fetch",
            pattern: "admin.joingrasp.app/*",
            zone: "joingrasp.app",
          },
        ],
        [
          {
            type: "fetch",
            pattern: "admin.staging.joingrasp.app/*",
            zone: "joingrasp.app",
          },
        ],
      ],
      traced: [0.1, 1],
    });
  });

  it("leaves out an optional secret of its own the store lacks", () => {
    expect(
      bindingOf(
        deploy(adminText, "staging", {
          ...deployed,
          STORED_SECRETS: everySecret
            .split(",")
            .filter((name) => name !== "STRIPE_RESTRICTED_KEY_STAGING")
            .join(","),
        }),
        "STRIPE_RESTRICTED_KEY"
      )
    ).toBeUndefined();
  });

  it("stops a deploy of a stage without its Access application, or its MCP's, but still builds it", () => {
    expect(() => deploy(withoutAudience(adminText), "staging")).toThrow(
      "Set CF_ACCESS_AUD in grasp-admin-staging's wrangler.jsonc"
    );
    expect(() =>
      deploy(withoutAudience(adminText, "CF_ACCESS_MCP_AUD"), "production")
    ).toThrow("Set CF_ACCESS_MCP_AUD in grasp-admin's wrangler.jsonc");
    expect(cfWorker(withoutAudience(adminText), "staging").name).toBe(
      "grasp-admin-staging"
    );
  });
});

const without = (names: readonly string[]): string =>
  everySecret
    .split(",")
    .filter((name) => !names.includes(name))
    .join(",");

const settings = (stage: "production" | "staging") => {
  const worker = cfWorker(deployerText, stage);
  return Object.fromEntries(
    [
      "STAGE",
      "CF_ACCESS_AUD",
      "CF_ACCESS_MCP_AUD",
      "CF_ACCESS_ISS",
      "CLIENT_DOMAIN",
      "ADMIN_HOST",
    ].map((name) => [name, bindingOf(worker, name)?.value])
  );
};

describe("the deployer's Worker for cf", () => {
  it("names every resource for its stage, answers on no route, and traces its stage's share of requests, from the stage's view of wrangler.jsonc", () => {
    const production = cfWorker(deployerText, "production");
    const staging = cfWorker(deployerText, "staging");
    expect({
      names: [production.name, staging.name],
      databases: [bindingOf(production, "DB"), bindingOf(staging, "DB")],
      namespaces: [
        bindingOf(production, "DISPATCHER")?.namespace,
        bindingOf(staging, "DISPATCHER")?.namespace,
      ],
      // The gateway's named entrypoint, not its default (connect's door).
      mailControls: [production, staging].map((worker) => {
        const binding = bindingOf(worker, "MAIL_CONTROL");
        return [binding?.worker, binding?.exportName];
      }),
      routerKeys: [
        bindingOf(production, "ROUTER_KEY")?.secretName,
        bindingOf(staging, "ROUTER_KEY")?.secretName,
      ],
      tokens: [
        bindingOf(production, "DEPLOYER_API_TOKEN")?.secretName,
        bindingOf(staging, "DEPLOYER_API_TOKEN")?.secretName,
      ],
      runs: [
        bindingOf(production, "ADMIN_RUNS")?.worker,
        bindingOf(staging, "ADMIN_RUNS")?.worker,
      ],
      live: [
        bindingOf(production, "ADMIN_LIVE")?.worker,
        bindingOf(staging, "ADMIN_LIVE")?.worker,
      ],
      stages: [
        bindingOf(production, "STAGE")?.value,
        bindingOf(staging, "STAGE")?.value,
      ],
      // Reached by the admin's binding alone: no route, no domain.
      domains: [production.domains, staging.domains],
      routes: [production, staging].map((worker) =>
        worker.triggers?.filter((each) => each.type === "fetch")
      ),
      workersDev: [production.workersDev, staging.workersDev],
      // Inherited by staging from the top level, as Wrangler does.
      crons: staging.triggers?.filter((each) => each.type === "scheduled")
        .length,
      redacted: staging.observability?.redactQueryString,
      traced: [production, staging].map(
        (worker) => worker.observability?.traces?.headSamplingRate
      ),
    }).toStrictEqual({
      names: ["grasp-deployer", "grasp-deployer-staging"],
      databases: [
        { type: "d1", name: "grasp-deployer-db" },
        { type: "d1", name: "grasp-deployer-db-staging" },
      ],
      namespaces: ["grasp-clients", "grasp-clients-staging"],
      mailControls: [
        ["grasp-gateway", "MailControl"],
        ["grasp-gateway-staging", "MailControl"],
      ],
      routerKeys: ["ROUTER_KEY", "ROUTER_KEY_STAGING"],
      tokens: ["DEPLOYER_API_TOKEN", "DEPLOYER_API_TOKEN_STAGING"],
      runs: ["grasp-deployer", "grasp-deployer-staging"],
      live: ["grasp-deployer", "grasp-deployer-staging"],
      stages: ["production", "staging"],
      domains: [[], []],
      routes: [[], []],
      workersDev: [false, false],
      crons: 1,
      redacted: true,
      traced: [0.1, 1],
    });
  });

  it("fills in the store and the hostname map a deploy looked up, and declares its classes as exports", () => {
    const worker = deploy(deployerText, "production");
    expect({
      store: bindingOf(worker, "CLIENT_KEY"),
      hosts: bindingOf(worker, "ROUTER_HOSTS"),
      exports: worker.exports,
    }).toStrictEqual({
      store: {
        type: "secrets-store-secret",
        storeId: "store-1",
        secretName: "CLIENT_KEY",
      },
      hosts: { type: "kv", id: "hosts-1" },
      exports: {
        AdminRuns: { type: "durable-object", storage: "sqlite" },
        AdminLive: { type: "durable-object", storage: "sqlite" },
      },
    });
  });

  it("leaves out optional secrets the store lacks, and stops on a required one", () => {
    const withoutOptional = everySecret
      .split(",")
      .filter((name) => name !== "DISCORD_ALERTS_WEBHOOK")
      .join(",");
    const withoutRequired = everySecret
      .split(",")
      .filter((name) => name !== "DEPLOYER_API_TOKEN")
      .join(",");
    expect({
      optional: bindingOf(
        deploy(deployerText, "production", {
          ...deployed,
          STORED_SECRETS: withoutOptional,
        }),
        "DISCORD_ALERTS_WEBHOOK"
      ),
      // Staging's, under its staging name, is optional just the same.
      stagingOptional: bindingOf(
        deploy(deployerText, "staging", {
          ...deployed,
          STORED_SECRETS: everySecret
            .split(",")
            .filter((name) => name !== "DISCORD_ALERTS_WEBHOOK_STAGING")
            .join(","),
        }),
        "DISCORD_ALERTS_WEBHOOK"
      ),
      // A build knows nothing of the store: every binding stays.
      build: bindingOf(
        cfWorker(deployerText, "production"),
        "DISCORD_ALERTS_WEBHOOK"
      )?.storeId,
    }).toStrictEqual({
      optional: undefined,
      stagingOptional: undefined,
      build: "account-secrets-store",
    });
    expect(() =>
      deploy(deployerText, "production", {
        ...deployed,
        STORED_SECRETS: withoutRequired,
      })
    ).toThrow("Secrets Store doesn't have DEPLOYER_API_TOKEN");
  });

  it("deploys each stage when the store lacks only the other stage's secrets", () => {
    expect({
      production: deploy(deployerText, "production", {
        ...deployed,
        STORED_SECRETS: without(stagingSecrets),
      }).name,
      staging: deploy(deployerText, "staging", {
        ...deployed,
        STORED_SECRETS: without(productionSecrets),
      }).name,
    }).toStrictEqual({
      production: "grasp-deployer",
      staging: "grasp-deployer-staging",
    });
  });

  it("binds the alert mail only once the deploy passes who it's from and its one mailbox, to those alone", () => {
    const mail = {
      ALERTS_MAIL_FROM: "alerts@mail.grasp.test",
      ALERTS_MAIL_TO: "ops@grasp.test",
    };
    const configured = deploy(deployerText, "staging", {
      ...deployed,
      ...mail,
    });
    expect({
      binding: bindingOf(configured, "ALERTS_MAIL"),
      from: bindingOf(configured, "ALERTS_MAIL_FROM")?.value,
      to: bindingOf(configured, "ALERTS_MAIL_TO")?.value,
      onlyFrom: bindingOf(
        deploy(deployerText, "staging", {
          ...deployed,
          ALERTS_MAIL_FROM: mail.ALERTS_MAIL_FROM,
        }),
        "ALERTS_MAIL"
      ),
      unset: bindingOf(deploy(deployerText, "production"), "ALERTS_MAIL"),
    }).toStrictEqual({
      binding: {
        type: "send-email",
        destinationAddress: "ops@grasp.test",
        allowedSenderAddresses: ["alerts@mail.grasp.test"],
      },
      from: "alerts@mail.grasp.test",
      to: "ops@grasp.test",
      onlyFrom: undefined,
      unset: undefined,
    });
  });

  it("consumes each stage's release manifests' queue once the account has it, and keeps the CPU limit", () => {
    const queues = "grasp-release-manifests,grasp-release-manifests-staging";
    expect({
      production: consumers(
        deploy(deployerText, "production", { ...deployed, QUEUES: queues })
      ),
      staging: consumers(
        deploy(deployerText, "staging", { ...deployed, QUEUES: queues })
      ),
      // Not made yet: left out, as a deploy naming it stops.
      missing: consumers(
        deploy(deployerText, "staging", { ...deployed, QUEUES: "" })
      ),
      // A build knows nothing of the account's queues: the consumer stays.
      build: consumers(cfWorker(deployerText, "staging")),
      limits: deploy(deployerText, "staging").limits,
    }).toStrictEqual({
      production: consumer("grasp-release-manifests"),
      staging: consumer("grasp-release-manifests-staging"),
      missing: [],
      build: consumer("grasp-release-manifests-staging"),
      limits: { cpuMs: 120_000 },
    });
  });

  it.each([
    ['"queues":', '"tail_consumers": [], "queues":', "tail_consumers"],
    ['"queues":', '"routes": ["a.example/*"], "queues":', "routes"],
    [
      '"max_retries":',
      '"dead_letter_queue": "lost", "max_retries":',
      "queues.consumers.dead_letter_queue",
    ],
    ['"new_sqlite_classes":', '"new_classes":', "migrations.new_classes"],
  ])(
    "refuses a setting it doesn't translate, rather than deploy without it: %s as %s",
    (from, to, setting) => {
      expect(buildWith(from, to)).toThrow(`doesn't translate ${setting} of`);
    }
  );

  it("refuses a var that isn't text, rather than bind it as text", () => {
    expect(buildWith('"STAGE": "production"', '"STAGE": false')).toThrow(
      "STAGE isn't text"
    );
  });

  it("gives staging no mail binding of production's when its own environment names none", () => {
    const text = configOf("research").replace(
      /"send_email": \[\s*\{[^}]*staging[^}]*\},\s*\],/u,
      ""
    );
    expect(
      (["production", "staging"] as const).map(
        (stage) =>
          bindingOf(cfWorker(text, stage), "RESEARCH_MAIL")
            ?.allowedSenderAddresses
      )
    ).toStrictEqual([["onboarding@mail.joingrasp.app"], undefined]);
  });

  it("refuses the one address mail may go to, rather than let it go to anyone", () => {
    expect(() =>
      cfWorker(
        configOf("research").replaceAll(
          '"allowed_sender_addresses":',
          '"destination_address": "a@example.com", "allowed_sender_addresses":'
        ),
        "staging"
      )
    ).toThrow("doesn't translate send_email.destination_address of");
  });

  it("runs the Worker first on the paths a config names", () => {
    const text = configOf("research").replaceAll(
      '"run_worker_first": true',
      '"run_worker_first": ["/api/*"]'
    );
    expect(cfWorker(text, "staging").assets).toStrictEqual({
      runWorkerFirst: ["/api/*"],
    });
  });

  it("defers its runs' code updates in both stages, as upload metadata cf deploys with", () => {
    const deferred = {
      metadata: { code_update_strategy: { mode: "deferred", max_delay: 900 } },
    };
    expect({
      production: cfWorker(deployerText, "production").unsafe,
      staging: cfWorker(deployerText, "staging").unsafe,
    }).toStrictEqual({ production: deferred, staging: deferred });
  });

  it("takes every setting from the stage's vars in wrangler.jsonc", () => {
    expect({
      production: settings("production"),
      staging: settings("staging"),
    }).toStrictEqual({
      production: {
        STAGE: "production",
        // The admin's Access application's, whose tokens it verifies.
        CF_ACCESS_AUD:
          "f705b1fe8dc1f56f61dac257540c7f07cf0ae16dce5e7cd16ddc661f64cbaa0b",
        // The admin MCP's, whose tokens it takes for the grid read alone.
        CF_ACCESS_MCP_AUD:
          "d745ebf4216142ac4c747930ce6a1993a5c83c6b0bc19aab56de30fa3b98d553",
        CF_ACCESS_ISS: "https://grasp-work.cloudflareaccess.com",
        CLIENT_DOMAIN: "joingrasp.app",
        ADMIN_HOST: "admin.joingrasp.app",
      },
      staging: {
        STAGE: "staging",
        CF_ACCESS_AUD:
          "f870c08651e77786cbaba19b27325e449ecda68cbe5c86b7e696f5b1d1a16337",
        CF_ACCESS_MCP_AUD:
          "025e0a3c7198f77c03f0a444253675ecebd72883017b8e070d4d42c89e8008dc",
        CF_ACCESS_ISS: "https://grasp-work.cloudflareaccess.com",
        CLIENT_DOMAIN: "staging.joingrasp.app",
        ADMIN_HOST: "admin.staging.joingrasp.app",
      },
    });
  });

  it("stops a deploy of a stage without the admin's Access application, which it verifies tokens with, but still builds it", () => {
    expect(() => deploy(withoutAudience(deployerText), "production")).toThrow(
      "Set CF_ACCESS_AUD in grasp-deployer's wrangler.jsonc"
    );
    expect(cfWorker(withoutAudience(deployerText), "production").name).toBe(
      "grasp-deployer"
    );
  });

  it("stops a deploy that wasn't given what it needs to look up, rather than deploy a placeholder", () => {
    const { ROUTER_HOSTS_ID: _hosts, ...withoutHosts } = deployed;
    const { QUEUES: _queues, ...withoutQueues } = deployed;
    const { SECRETS_STORE_ID: _store, ...withoutStore } = deployed;
    const { STORED_SECRETS: _stored, ...withoutStored } = deployed;
    expect(() => deploy(deployerText, "staging", withoutHosts)).toThrow(
      "ROUTER_HOSTS_ID isn't set"
    );
    expect(() => deploy(deployerText, "staging", withoutQueues)).toThrow(
      "QUEUES isn't set"
    );
    expect(() => deploy(adminText, "staging", withoutStore)).toThrow(
      "SECRETS_STORE_ID isn't set"
    );
    expect(() => deploy(adminText, "staging", withoutStored)).toThrow(
      "STORED_SECRETS isn't set"
    );
  });

  it("stops a staging deploy whose store lacks a required secret, naming its staging name", () => {
    expect(() =>
      deploy(deployerText, "staging", {
        ...deployed,
        STORED_SECRETS: everySecret
          .split(",")
          .filter((name) => name !== "CLIENT_KEY_STAGING")
          .join(","),
      })
    ).toThrow("Secrets Store doesn't have CLIENT_KEY_STAGING");
  });
});

/**
 * Every module `file` imports or re-exports, by its specifier, as oxc
 * parses it: type-only ones too, and a dynamic import of a string.
 */
const importsOf = (file: string): string[] => {
  const source = readFileSync(file, "utf-8");
  const { module, errors } = parseSync(file, source);
  if (errors.length > 0) {
    throw new Error(`${file} doesn't parse: ${errors[0]?.message ?? ""}`);
  }
  const dynamic = module.dynamicImports.flatMap(({ moduleRequest }) => {
    const written = source.slice(moduleRequest.start, moduleRequest.end);
    const quoted = /^["'`](?<specifier>[^"'`]+)["'`]$/u.exec(written);
    return quoted?.groups?.specifier === undefined
      ? []
      : [quoted.groups.specifier];
  });
  return [
    ...module.staticImports.map(({ moduleRequest }) => moduleRequest.value),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest }) =>
        moduleRequest === null ? [] : [moduleRequest.value]
      )
    ),
    ...dynamic,
  ];
};

/** The workspace packages `entry` reaches through its relative imports. */
const workspaceImports = (entry: string): string[] => {
  const seen = new Set<string>();
  const found = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    for (const specifier of importsOf(file)) {
      if (specifier.startsWith("@grasp-os/")) {
        found.add(specifier);
      } else if (specifier.startsWith(".")) {
        const target = path.resolve(path.dirname(file), specifier);
        if (existsSync(target)) {
          visit(target);
        }
      }
    }
  };
  visit(entry);
  return [...found];
};

// Vite's Cloudflare plugin loads cloudflare.config.ts on its own, before
// the Worker's modules are built: a workspace package the config reached
// would bring in modules only the Worker's build can load, and the dev
// server and build would fail to start.
describe("the cf configs as Vite's Cloudflare plugin loads them", () => {
  it("load from their own files and the repo's scripts alone, reaching no workspace package", () => {
    expect(
      ["admin", "deployer", "research"].flatMap((app) =>
        workspaceImports(
          path.join(import.meta.dirname, `../apps/${app}/cloudflare.config.ts`)
        )
      )
    ).toStrictEqual([]);
  });
});
